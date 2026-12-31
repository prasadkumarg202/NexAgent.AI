// Drives the CRM and the workflow builder in a real browser, with the real worker running the workflows.
// Run "pnpm build" first. Screenshots land in $SHOTS when it is set.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const pg = createRequire(new URL("../packages/server/package.json", import.meta.url))("pg");

const PORT = process.env.E2E_PORT ?? "3943", BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS;
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true }); cpSync("apps/web/public", `${out}/public`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn(process.execPath, [`${out}/server.js`], { env: { ...process.env, NODE_ENV: "production", PORT, HOSTNAME: "127.0.0.1", APP_URL: BASE, SMTP_URL: "" }, stdio: ["ignore", "ignore", "inherit"] });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), row = async (q, p) => (await db.query(q, p)).rows[0];
let browser, worker;
// A stand-in for the AI provider. It picks the budget out of the text it is given, so the result shows that the text arrived.
const model = createServer(async (q, r) => {
  if (q.method === "GET") return r.setHeader("content-type", "application/json").end('{"data":[{"id":"fake"}]}');
  let raw = ""; for await (const c of q) raw += c;
  const asked = JSON.parse(raw).messages.at(-1).content, text = JSON.stringify({ wants: "A flat in Pune", score: 85, summary: `Budget ${asked.match(/(\d+) lakh/)?.[1] ?? "unknown"} lakh.` });
  r.setHeader("content-type", "text/event-stream");
  for (const x of [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 300, completion_tokens: 40 } }]) r.write(`data: ${JSON.stringify(x)}\n\n`);
  r.end("data: [DONE]\n\n");
}).listen(0, "127.0.0.1");
try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + "/api/v1/health")).ok) break; } catch {} assert(i < 60, "server did not start"); await new Promise((r) => setTimeout(r, 250)); }
  const as = (cookie) => async (method, path, body) => { const r = await fetch(BASE + "/api/v1" + path, { method, headers: { origin: BASE, cookie }, body: body && JSON.stringify(body) }); assert(r.ok, `${method} ${path} ${r.status} ${await r.clone().text()}`); return { body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
  const enter = async (path, body) => (await as("")("POST", path, body)).cookie, accept = (url, fullName) => enter("/auth/accept-invite", { token: new URL(url).searchParams.get("token"), fullName, password: PW });
  const root = as(await enter("/auth/login", { email: "root@example.com", password: PW })), plan = await row("select p.id from pricing_plans p join organizations o on o.id = p.owner_org_id where o.type = 'platform' limit 1");
  const ag = (await root("POST", "/agencies", { name: "Coastal Automations", slug: "coastal-crm", contactEmail: "hi@coastal.test", adminEmail: "owner@coastal.test", planId: plan.id, interval: "month" })).body, own = as(await accept(ag.inviteUrl, "Coastal Owner"));
  await own("PUT", `/orgs/${ag.id}/branding`, { displayName: "Coastal Assist", primaryColor: "#0b6e5f", secondaryColor: "#0e7c66" });
  const p2 = (await own("POST", `/orgs/${ag.id}/plans`, { name: "Front desk", description: "", monthlyMinor: 1500000, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} })).body;
  const cu = (await own("POST", `/agencies/${ag.id}/customers`, { name: "Sahyadri Homes", slug: "sahyadri", contactEmail: "desk@sahyadri.test", adminEmail: "boss@sahyadri.test", planId: p2.id, interval: "month" })).body, cookie = await accept(cu.inviteUrl, "Priya Nair");
  const platform = (await root("GET", "/platform/dashboard")).body.platformId, ai = (await root("POST", `/orgs/${platform}/providers`, { kind: "custom", name: "Stand-in", baseUrl: `http://127.0.0.1:${model.address().port}/v1`, shared: true })).body;
  if (!(await as(cookie)("GET", `/orgs/${cu.id}/models`)).body.some((m) => m.model === "fake")) await root("POST", `/providers/${ai.id}/models`, { model: "fake" });
  worker = spawn(process.execPath, ["apps/worker/dist/main.mjs"], { env: { ...process.env, APP_URL: BASE, SMTP_URL: "" }, stdio: ["ignore", "ignore", "inherit"] });

  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const problems = [], ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-IN", timezoneId: "Asia/Kolkata", deviceScaleFactor: shots ? 2 : 1 }), page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if ((m.type() === "error" && !/favicon/.test(m.location().url)) || /React Flow/.test(m.text())) problems.push(`${m.text()} ${m.location().url}`); }); page.on("response", (r) => { if (r.status() >= 500 || r.status() === 404) problems.push(`${r.status()} ${r.url()} on ${page.url()}`); }); page.setDefaultTimeout(10_000);
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: BASE }]);
  const flat = async (name) => { assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
  const button = (name, x = {}) => page.getByRole("button", { name, exact: true, ...x }), dialog = page.getByRole("dialog"), said = (t) => page.getByText(t).first().waitFor(), nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }).click(), P = `${BASE}/portal/sahyadri`;
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

  // ---- CRM
  await page.goto(P); await nav("Contacts"); await said("No contacts yet");
  await page.getByRole("link", { name: "Settings" }).click(); await button("Add field").click(); await dialog.getByLabel("Name").fill("Budget"); await dialog.getByLabel("Kind").selectOption("number"); await dialog.getByRole("button", { name: "Add field" }).click(); await said("Field added"); await flat("crm-settings");
  await nav("Contacts"); await button("Add contact").click(); await dialog.getByRole("button", { name: "Add contact" }).click(); await said("Enter a name, an email address or a phone number.");
  await dialog.getByLabel("Name").fill("Asha Rao"); await dialog.getByLabel("Phone").fill("98000 00001"); await dialog.getByLabel("Tags").fill("Pune, 2BHK"); await dialog.getByLabel("Budget").fill("80"); await dialog.getByRole("button", { name: "Add contact" }).click();
  await page.getByRole("heading", { name: "Asha Rao" }).waitFor(); await said("+919800000001");
  await button("Add lead").click(); await dialog.getByLabel("What they want").fill("2-bedroom flat in Baner"); await dialog.getByLabel("Value in rupees").fill("80,00,000"); await dialog.getByLabel("Score, 0 to 100").fill("70"); await dialog.getByRole("button", { name: "Add lead" }).click(); await said("₹80,00,000");
  await button("Add follow-up").click(); await dialog.getByLabel("What to do").fill("Send the brochure"); await dialog.getByLabel("When").fill(`${day}T11:00`); await dialog.getByRole("button", { name: "Add follow-up" }).click(); await said("Send the brochure");
  await button("Book").click(); await dialog.getByLabel("What it is for").fill("Site visit"); await dialog.getByLabel("Starts").fill(`${day}T16:30`); await dialog.getByLabel("Lead").selectOption({ label: "2-bedroom flat in Baner" }); await dialog.getByLabel("Place or link").fill("Baner office"); await dialog.getByRole("button", { name: "Book it" }).click(); await said("Appointment booked");
  await page.getByText(/Moved “2-bedroom flat in Baner” from New lead to Appointment/).waitFor(); assert.equal((await row("select starts_at from crm_appointments")).starts_at.toISOString(), `${day}T11:00:00.000Z`);
  await page.getByLabel("Add a note").fill("Prefers a call after 6 pm."); await button("Save note").click(); await page.locator("ol").getByText("Prefers a call after 6 pm.").waitFor(); assert.equal(await page.getByLabel("Add a note").inputValue(), ""); await flat("contact");
  await nav("Contacts"); await button("Import").click(); await dialog.getByLabel("CSV file").setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from("\uFEFFName,Mobile,Email,Stage,Budget\nRohan Mehta,9800000002,rohan@x.test,Qualified,95\nMeera Iyer,9800000003,,Contacted,60\nAsha R,9800000001,asha@x.test,,\nBroken,,nope,,\n") });
  await dialog.getByLabel("Add a lead for each new contact").check(); await dialog.getByRole("button", { name: "Import" }).click(); await dialog.getByText("Added 2 contacts and matched 1 contact you already had.").waitFor(); await dialog.getByText("Row 5:").waitFor(); await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("link", { name: "Rohan Mehta" }).waitFor(); await flat("contacts"); await page.getByLabel("Search contacts").fill("meera"); await page.getByRole("button", { name: "Search" }).click(); await page.waitForURL(/q=meera/); assert.equal(await page.locator("tbody tr").count(), 1);
  await nav("Leads"); const col = (n) => page.getByRole("region", { name: n, exact: true }); await col("Contacted").getByRole("link", { name: "Meera Iyer" }).waitFor();
  await col("Contacted").getByRole("combobox").selectOption("qualified"); await said("Moved to Qualified"); await col("Qualified").getByRole("link", { name: "Meera Iyer" }).waitFor();
  await col("Qualified").getByRole("listitem").filter({ hasText: "Rohan Mehta" }).dragTo(col("Converted").getByRole("heading"), { sourcePosition: { x: 6, y: 6 } }); await said("Moved to Converted"); await col("Converted").getByRole("link", { name: "Rohan Mehta" }).waitFor(); await flat("leads");
  assert.deepEqual((await db.query("select stage from crm_leads order by stage")).rows.map((r) => r.stage), ["appointment", "converted", "qualified"]);
  await nav("Appointments"); await page.getByRole("link", { name: "Asha Rao" }).first().waitFor(); await button("Mark done").click(); await said("No open follow-ups"); await flat("appointments");

  // ---- a workflow from a template: tested, published, and started by a real new lead
  await nav("Workflows"); await flat("workflows"); await page.getByRole("listitem").filter({ hasText: "Qualify each chat" }).getByRole("button").click(); await dialog.getByRole("button", { name: "Create" }).click();
  await page.locator(".react-flow__node").first().waitFor(); await said("Nothing is missing."); assert.equal(await page.locator(".react-flow__node").count(), 5); assert.equal(await page.locator(".react-flow__edge").count(), 4); await page.waitForTimeout(400); await flat("builder");
  await button("Test").click(); await button("Run test").click(); await page.getByText("Budget 80 lakh.").first().waitFor({ timeout: 30_000 }); await said("Not really done, because this is a test."); await page.getByText("Finished", { exact: true }).first().waitFor({ timeout: 20_000 }); await flat("builder-test");
  assert.equal((await row("select count(*)::int n from crm_leads")).n, 3, "a test changed the CRM");
  await nav("Workflows"); await page.getByRole("listitem").filter({ hasText: "Tell the team" }).getByRole("button").click(); await dialog.getByRole("button", { name: "Create" }).click();
  await page.getByRole("button", { name: /Tell the team: fill in “Who”/ }).click(); await page.getByRole("checkbox", { name: "Priya Nair" }).check(); await page.getByText("Saved", { exact: true }).waitFor(); await button("Publish").click(); await said("Version 1 is live");
  await nav("Leads"); await button("Add lead").click(); await dialog.getByLabel("Search: Contact").fill("asha"); await dialog.getByLabel("Contact", { exact: true }).selectOption({ label: "Asha Rao, +919800000001" }); await dialog.getByLabel("What they want").fill("Shop in Wakad"); await dialog.getByRole("button", { name: "Add lead" }).click(); await said("Lead added");
  for (let i = 0; !(await row("select 1 from workflow_runs where status = 'completed' and not test")); i++) { assert(i < 60, "the workflow did not run"); await page.waitForTimeout(500); }
  assert.match((await row("select subject from email_outbox where to_email = 'boss@sahyadri.test' and subject like 'New lead%'")).subject, /New lead: Asha Rao/);
  await nav("Workflows"); await page.getByRole("link", { name: "Run history" }).click(); await page.getByRole("row", { name: /Tell the team/ }).getByRole("link").click(); await said("New lead: Asha Rao"); await flat("run");

  // ---- drawn by hand: a webhook that saves a lead and asks before going on
  await nav("Workflows"); await button("New workflow").click(); await dialog.getByLabel("Name").fill("Website form"); await dialog.getByRole("button", { name: "Create" }).click(); await page.locator(".react-flow__node").click();
  await page.getByLabel("Starts when").selectOption("start.webhook"); await button("Add step").click(); await page.getByRole("menuitem", { name: /Save a lead/ }).click(); await page.getByRole("heading", { name: "Save a lead" }).waitFor();
  await page.getByLabel("Name (optional)", { exact: true }).fill("{{trigger.body.name}}"); await page.getByLabel("Phone (optional)").fill("{{trigger.body.phone}}"); const want = page.getByLabel("What they want"); await want.fill("Form: "); await want.locator("..").getByRole("button", { name: "Put in a value" }).click(); await page.getByRole("menuitem", { name: "All the data" }).click(); assert.equal(await want.inputValue(), "Form: {{trigger.body}}"); await want.fill("{{trigger.body.message}}");
  await button("Add a step after “Then”").click(); await page.getByRole("menuitem", { name: /Ask for approval/ }).click(); await page.getByLabel("What needs approval").fill("Discount for {{contact.name}}");
  await button("Add a step after “Approved”").click(); await page.getByRole("menuitem", { name: /Update the lead/ }).click(); await page.getByLabel("Move to").selectOption("qualified"); await page.getByText("Saved", { exact: true }).waitFor();
  // Lines can be drawn with the mouse, and one that would make a circle is refused.
  const dot = (id, h) => page.locator(`.react-flow__node[data-id="${id}"] .react-flow__handle${h}`), draw = async (a, b) => { const [p, q] = [await a.boundingBox(), await b.boundingBox()]; await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2); await page.mouse.down(); await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2, { steps: 12 }); await page.mouse.up(); };
  await page.getByRole("button", { name: /Fit View/i }).click(); await page.waitForTimeout(500); const lines = page.locator(".react-flow__edge"); assert.equal(await lines.count(), 3);
  await draw(dot("approval1", '[data-handleid="refused"]'), dot("save1", ".target")); assert.equal(await lines.count(), 3, "a circle was allowed"); await draw(dot("save1", '[data-handleid="failed"]'), dot("update1", ".target")); await page.waitForTimeout(200); assert.equal(await lines.count(), 4);
  await page.getByText("Saved", { exact: true }).waitFor(); await page.waitForTimeout(1200); await flat("builder-drawn"); await page.reload(); await page.locator(".react-flow__edge").nth(3).waitFor({ state: "attached" });
  await button("Publish").click(); await said("Version 1 is live"); await page.locator('.react-flow__node[data-id="start"]').click(); await button("Make a new address").click(); const hook = await page.getByLabel("Address", { exact: true }).inputValue();
  const post = () => fetch(hook, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "form-1" }, body: JSON.stringify({ name: "Kabir Shah", phone: "9800000009", message: "Plot near Hinjewadi" }) }).then((r) => r.json()); assert.deepEqual(await post(), { ok: true, repeated: false }); assert.deepEqual(await post(), { ok: true, repeated: true });
  for (let i = 0; !(await row("select 1 from workflow_approvals where status = 'pending'")); i++) { assert(i < 60, "nothing asked for approval"); await page.waitForTimeout(500); }
  await nav("Workflows"); await page.getByRole("link", { name: "1 workflow is waiting for an answer" }).click(); await said("Discount for Kabir Shah"); await flat("approvals"); await button("Approve").click(); await dialog.getByLabel("Note").fill("Up to 2 percent"); await dialog.getByRole("button", { name: "Approve" }).click(); await said("Nothing is waiting");
  for (let i = 0; (await row("select l.stage from crm_leads l where title = 'Plot near Hinjewadi'")).stage !== "qualified"; i++) { assert(i < 60, "the approved step did not run"); await page.waitForTimeout(500); }

  // ---- writing first, with an approved template and from a mailbox. The channels are put in place directly, because Meta isn't here.
  const agent = (await row("insert into ai_agents (org_id, name, type, draft) values ($1,'Front desk','support','{}') returning id", [cu.id])).id, line = async (kind, address) => (await row("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted, status) values ($1,$2,$3,'Sales',$4,$4,'x','connected') returning id", [cu.id, agent, kind, address])).id;
  await row("insert into whatsapp_templates (org_id, connection_id, meta_id, name, language, category, status, body, variables) values ($1,$2,'1','visit_offer','en','UTILITY','APPROVED','Hello {{1}}, would you like to visit {{2}} this week?','{1,2}')", [cu.id, await line("whatsapp", "+919811111111")]); await line("email", "sales@sahyadri.test");
  await nav("Workflows"); await button("New workflow").click(); await dialog.getByLabel("Name").fill("Welcome new leads"); await dialog.getByRole("button", { name: "Create" }).click(); await page.locator(".react-flow__node").click(); await page.getByLabel("Starts when").selectOption("start.lead");
  await button("Add step").click(); await page.getByRole("menuitem", { name: /Send a WhatsApp template/ }).click(); await page.getByLabel("Template", { exact: true }).selectOption({ label: "visit_offer (en), from Sales" }); await said("would you like to visit"); await page.getByLabel("Blank {{1}}").fill("{{contact.name}}"); await page.getByLabel("Blank {{2}}").fill("Baner Heights"); await page.waitForTimeout(400); await flat("builder-template");
  await button("Add a step after “Then”").click(); await page.getByRole("menuitem", { name: /Send an email/ }).click(); await page.getByLabel("From", { exact: true }).selectOption({ label: "Sales, sales@sahyadri.test" }); await page.getByLabel("Subject", { exact: true }).fill("Your visit"); await page.getByLabel("Message", { exact: true }).fill("Hi {{contact.name}}"); await page.getByText("Saved", { exact: true }).waitFor(); await button("Publish").click(); await said("Version 1 is live");

  // ---- a phone
  await page.setViewportSize({ width: 390, height: 844 }); const wf = await row("select id from workflows where name = 'Website form'"), c = await row("select id from crm_contacts where name = 'Asha Rao'"), run = await row("select id from workflow_runs where not test limit 1");
  for (const [name, path] of [["contacts", "/contacts"], ["contact", `/contacts/${c.id}`], ["leads", "/leads"], ["appointments", "/appointments"], ["workflows", "/workflows"], ["builder", `/workflows/${wf.id}`], ["versions", `/workflows/${wf.id}/versions`], ["runs", "/workflows/runs"], ["run", `/workflows/runs/${run.id}`], ["approvals", "/workflows/approvals"]]) { await page.goto(P + path); await page.locator("main h1, main .react-flow__node").first().waitFor(); await flat(`phone-${name}`); }
  assert.deepEqual(problems, []); console.log("CRM and workflow browser test passed");
} catch (e) { if (shots && browser) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: `${shots}/failed.png` }).catch(() => {}); throw e; }
finally { await browser?.close(); worker?.kill(); server.kill(); model.close(); await db.end(); }
