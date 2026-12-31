// Drives WhatsApp and email in a real browser, with the real server and worker. Meta is a stand-in, so nothing reaches a real person.
// Run "pnpm build" first. Screenshots land in $SHOTS when it is set.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { cpSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const pg = createRequire(new URL("../packages/server/package.json", import.meta.url))("pg");

const PORT = process.env.E2E_PORT ?? "3942", BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS, SECRET = "c".repeat(32), PHONE = "106540352242922";
const listen = (f) => new Promise((r) => { const s = createServer(f).listen(0, "127.0.0.1", () => r(s)); }), at = (s) => `http://127.0.0.1:${s.address().port}`, body = async (q) => { let raw = ""; for await (const c of q) raw += c; return raw && JSON.parse(raw); };
const model = await listen(async (q, r) => {
  if (q.method === "GET") return r.setHeader("content-type", "application/json").end('{"data":[{"id":"fake"}]}');
  const asked = (await body(q)).messages.at(-1).content, text = /refund/i.test(asked) ? "I'm passing you to the team. [[HANDOFF: Wants a refund]]" : /deliver/i.test(asked) ? "Yes, we deliver to Pune in **two days**." : "We are open from 10 to 7.";
  r.setHeader("content-type", "text/event-stream");
  r.end([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } }].map((x) => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n");
});
const sent = [];
const meta = await listen(async (q, r) => {
  const b = await body(q), path = new URL(q.url, "http://x").pathname, json = (x) => r.setHeader("content-type", "application/json").end(JSON.stringify(x));
  if (path.endsWith("/phone_numbers")) return json({ data: [{ id: PHONE }] });
  if (path.endsWith("/message_templates")) return json({ data: [{ id: "1", name: "order_ready", language: "en", category: "UTILITY", status: "APPROVED", parameter_format: "POSITIONAL", components: [{ type: "BODY", text: "Hello {{1}}, your order is ready to collect." }] }, { id: "2", name: "new_year_offer", language: "en", category: "MARKETING", status: "PENDING", components: [{ type: "BODY", text: "Our new year offers are here." }] }] });
  if (path.endsWith("/messages")) { if (b.type) sent.push(b); return json(b.type ? { messages: [{ id: `wamid.o${sent.length}` }] } : { success: true }); }
  if (b?.webhook_configuration) { const h = b.webhook_configuration, t = await fetch(`${h.override_callback_uri}?hub.mode=subscribe&hub.verify_token=${h.verify_token}&hub.challenge=9`); assert.equal(await t.text(), "9"); }
  json({ success: true, display_phone_number: "+91 98450 12345", verified_name: "Harbour Dental", quality_rating: "GREEN" });
});
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true }); cpSync("apps/web/public", `${out}/public`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const env = { ...process.env, NODE_ENV: "production", APP_URL: BASE, SMTP_URL: "", META_GRAPH_URL: at(meta) + "/v26.0" };
const server = spawn(process.execPath, [`${out}/server.js`], { env: { ...env, PORT, HOSTNAME: "127.0.0.1" }, stdio: ["ignore", "ignore", "inherit"] });
const worker = spawn(process.execPath, ["apps/worker/dist/main.mjs"], { env: { ...env, DATABASE_URL_APP: "unused", DATABASE_URL_AUTH: "unused" }, stdio: ["ignore", "ignore", "inherit"] });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), row = async (q, p) => (await db.query(q, p)).rows[0];
let browser;
try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + "/api/v1/health")).ok) break; } catch {} assert(i < 60, "server did not start"); await new Promise((r) => setTimeout(r, 250)); }
  const as = (cookie) => async (method, path, body) => { const r = await fetch(BASE + "/api/v1" + path, { method, headers: { origin: BASE, cookie }, body: body && JSON.stringify(body) }); assert(r.ok, `${method} ${path} ${r.status} ${await r.clone().text()}`); return { body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
  const enter = async (path, body) => (await as("")("POST", path, body)).cookie, accept = (url, fullName) => enter("/auth/accept-invite", { token: new URL(url).searchParams.get("token"), fullName, password: PW });
  const root = as(await enter("/auth/login", { email: "root@example.com", password: PW })), plan = await row("select p.id from pricing_plans p join organizations o on o.id = p.owner_org_id where o.type = 'platform' limit 1");
  const ag = (await root("POST", "/agencies", { name: "Coastal Automations", slug: "coastal-wa", contactEmail: "hi@coastal.test", adminEmail: "owner@coastal.test", planId: plan.id, interval: "month" })).body, own = as(await accept(ag.inviteUrl, "Coastal Owner"));
  await own("PUT", `/orgs/${ag.id}/branding`, { displayName: "Coastal Assist", primaryColor: "#0b6e5f", secondaryColor: "#0e7c66" });
  const p2 = (await own("POST", `/orgs/${ag.id}/plans`, { name: "Front desk", description: "", monthlyMinor: 1500000, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} })).body;
  const cu = (await own("POST", `/agencies/${ag.id}/customers`, { name: "Harbour Dental", slug: "harbour-wa", contactEmail: "desk@harbour.test", adminEmail: "boss@harbour.test", planId: p2.id, interval: "month" })).body;
  const cookie = await accept(cu.inviteUrl, "Priya Nair"), me = as(cookie), platform = (await root("GET", "/platform/dashboard")).body.platformId;
  const ai = (await root("POST", `/orgs/${platform}/providers`, { kind: "custom", name: "Stand-in", baseUrl: at(model) + "/v1", shared: true })).body;
  if (!(await me("GET", `/orgs/${cu.id}/models`)).body.some((m) => m.model === "fake")) await root("POST", `/providers/${ai.id}/models`, { model: "fake" });
  const agent = (await me("POST", `/orgs/${cu.id}/agents`, { name: "Front desk", type: "support" })).body.id; await me("POST", `/agents/${agent}/publish`);

  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: "en-IN", deviceScaleFactor: shots ? 2 : 1 }), page = await ctx.newPage(), problems = [];
  page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); }); page.setDefaultTimeout(12_000);
  const flat = async (name) => { assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: BASE }]);

  // Connect a number.
  await page.goto(BASE + "/portal/harbour-wa"); await page.getByRole("link", { name: "WhatsApp and email" }).click(); await page.getByText("Nothing connected yet").waitFor(); await page.getByRole("link", { name: "Connect WhatsApp" }).click();
  await page.getByLabel("Phone number ID").fill("12"); await page.getByRole("button", { name: "Check and connect" }).click(); await page.getByText("The phone number ID is a long number.").waitFor();
  await page.getByLabel("Phone number ID").fill(PHONE); await page.getByLabel("WhatsApp Business account ID").fill("102290129340398"); await page.getByLabel("Permanent access token").fill("EAAstand-in-token-0123456789"); await page.getByLabel("App secret").fill(SECRET); await flat("wa-connect");
  await page.getByRole("button", { name: "Check and connect" }).click(); await page.getByText("order_ready").waitFor(); await page.getByText("Connected", { exact: true }).waitFor(); await page.getByText("+919845012345").waitFor(); await flat("wa-channel");
  const id = page.url().split("/").at(-1); let n = 0;
  const hook = async (v) => { const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: PHONE }, ...v } }] }] }); const r = await fetch(`${BASE}/api/v1/webhooks/whatsapp/${id}`, { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex") } }); assert.equal(r.status, 200); };
  const write = (text) => hook({ contacts: [{ wa_id: "919811122233", profile: { name: "Meera Iyer" } }], messages: [{ from: "919811122233", id: `wamid.i${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] });

  // A customer writes, the AI answers, and a person takes over.
  await page.getByRole("link", { name: "Inbox" }).click(); await write("When are you open?");
  await page.getByRole("button", { name: /Meera Iyer/ }).click(); await page.getByRole("log").getByText("We are open from 10 to 7.").waitFor(); await page.getByText("Sent", { exact: true }).waitFor(); assert.equal(sent[0].to, "919811122233");
  await hook({ statuses: [{ id: "wamid.o1", status: "read", timestamp: "1767000000", pricing: { category: "service" } }] }); await page.getByText("Read", { exact: true }).waitFor();
  await write("I want a refund"); await page.getByText("The AI asked for a person: Wants a refund").waitFor(); await page.getByRole("button", { name: "Take over" }).click();
  await page.getByLabel("Your reply").fill("Of course. I'll sort it out today."); await page.getByLabel("Your reply").press("Enter"); await page.getByText("Sent", { exact: true }).nth(1).waitFor(); assert.equal(sent.at(-1).text.body, "Of course. I'll sort it out today.");
  await page.getByRole("button", { name: "Details" }).click(); await page.getByRole("button", { name: "Open a ticket" }).click(); await page.getByLabel("Ticket subject").fill("Refund for Meera"); await page.getByRole("button", { name: "Open ticket" }).click(); await page.getByText("#1, open").waitFor(); await flat("wa-inbox");
  // A day later only a template is allowed.
  await db.query("update channel_contacts set last_inbound_at = now() - interval '25 hours'"); await page.reload(); await page.getByRole("button", { name: "Use a template" }).click(); await page.getByLabel("Blank 1").fill("Meera"); await page.getByText("Hello Meera, your order is ready to collect.").waitFor(); await flat("wa-template");
  await page.getByRole("button", { name: "Send template" }).click(); await page.getByRole("log").getByText("Hello Meera, your order is ready to collect.").waitFor(); for (let i = 0; !sent.at(-1).template; i++) { assert(i < 40, "template was not sent"); await new Promise((r) => setTimeout(r, 250)); }

  // An email waits for approval. The mailbox is stored directly, because the server refuses to connect to this computer.
  const box = await row("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted, status, approve_replies) select org_id, agent_id, 'email', 'Harbour Dental', 'desk@harbour.test', 'desk@harbour.test', secret_encrypted, 'connected', true from channel_connections where id = $1 returning *", [id]);
  await db.query("insert into email_accounts (connection_id, org_id, username, imap_host, imap_port, smtp_host, smtp_port, uid_validity, last_uid, next_poll_at) values ($1,$2,'desk','imap.harbour.test',993,'smtp.harbour.test',465,1,0,'2099-01-01')", [box.id, cu.id]);
  const v = await row("insert into visitors (org_id, agent_id, name, email) values ($1,$2,'Rohan Das','rohan@buyer.test') returning id", [cu.id, agent]); await db.query("insert into channel_contacts (visitor_id, org_id, connection_id, agent_id, address, last_inbound_at) values ($1,$2,$3,$4,'rohan@buyer.test',now())", [v.id, cu.id, box.id, agent]);
  const c = await row("insert into conversations (org_id, agent_id, channel, visitor_id) values ($1,$2,'email',$3) returning id", [cu.id, agent, v.id]), m = await row("insert into messages (org_id, conversation_id, role, content) values ($1,$2,'visitor','Do you deliver to Pune?') returning id", [cu.id, c.id]);
  await db.query("insert into channel_messages (message_id, org_id, conversation_id, connection_id, direction, status, external_id, subject) values ($1,$2,$3,$4,'in','received','<a@buyer.test>','Delivery')", [m.id, cu.id, c.id, box.id]);
  await page.goto(BASE + "/portal/harbour-wa/inbox"); await page.getByRole("button", { name: /To approve\s*1/ }).click(); await page.getByRole("button", { name: /Rohan Das/ }).click(); const draft = page.getByLabel(/The AI wrote this/); await draft.waitFor(); assert.equal(await draft.inputValue(), "Yes, we deliver to Pune in two days."); await flat("email-draft");
  await draft.fill("Yes, we deliver to Pune in two days. Which address?"); await page.getByRole("button", { name: "Approve and send" }).click(); await page.getByText(/^(Sending|Not delivered)/).waitFor(); assert.equal(await draft.count(), 0);
  await page.getByRole("link", { name: "Tickets" }).click(); await page.getByRole("link", { name: "Refund for Meera" }).waitFor(); await flat("tickets"); await page.getByLabel("Status").selectOption("solved"); await page.getByText("Nothing to follow up").waitFor();

  await page.goto(BASE + "/portal/harbour-wa/channels/email"); await page.getByLabel("Email provider").selectOption("hostinger"); assert.equal(await page.getByLabel("Incoming server (IMAP)").inputValue(), "imap.hostinger.com"); await flat("email-connect");
  await page.setViewportSize({ width: 390, height: 780 }); await flat("m-email-connect");
  for (const [path, name, text] of [["channels", "m-channels", "Harbour Dental"], [`channels/${id}`, "m-wa-channel", "order_ready"], [`channels/${box.id}`, "m-mailbox", "imap.harbour.test"], ["tickets?status=solved", "m-tickets", "Refund for Meera"], [`inbox?c=${c.id}`, "m-email-chat", "Do you deliver"]]) { await page.goto(`${BASE}/portal/harbour-wa/${path}`); await page.locator("main").getByText(text).filter({ visible: true }).first().waitFor(); await flat(name); assert(!(await page.locator("body").innerText()).includes("NexAgent"), "platform name leaks"); }
  assert.deepEqual(problems, []);
  console.log("channels e2e passed");
} finally { await browser?.close(); worker.kill(); server.kill(); await db.end(); model.close(); meta.closeAllConnections(); meta.close(); }
