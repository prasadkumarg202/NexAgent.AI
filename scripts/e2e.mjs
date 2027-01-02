// Drives the built app in a real browser through the MVP workflow up to a tested, published agent.
// Run "pnpm build" first. Screenshots land in $SHOTS when it is set.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { chromium } from "playwright";
const pg = createRequire(new URL("../packages/server/package.json", import.meta.url))("pg");

const PORT = process.env.E2E_PORT ?? "3939", BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS;
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true }); cpSync("apps/web/public", `${out}/public`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
// Stands in for Razorpay, so the real worker and the real web app can take a payment.
let link;
const rzp = createServer(async (q, s) => { let b = ""; for await (const c of q) b += c; if (q.method === "POST") link = { ...JSON.parse(b), id: "plink_e2e", short_url: "https://rzp.test/plink_e2e", status: "created" }; s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify(q.method === "POST" ? link : { items: [] })); });
await new Promise((r) => rzp.listen(0, "127.0.0.1", r));
const env = { ...process.env, NODE_ENV: "production", APP_URL: BASE, RAZORPAY_API_URL: `http://127.0.0.1:${rzp.address().port}`, SMTP_URL: "" };
const worker = spawn(process.execPath, ["apps/worker/dist/main.mjs"], { env, stdio: ["ignore", "ignore", "inherit"] });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER });
const server = spawn(process.execPath, [`${out}/server.js`], { env: { ...env, PORT, HOSTNAME: "127.0.0.1" }, stdio: ["ignore", "ignore", "inherit"] });
// A stand-in AI model. It repeats the price it was given, so the test proves that the document reached the model.
const model = createServer(async (req, res) => {
  if (req.method === "GET") return res.end(JSON.stringify({ data: [{ id: "stand-in" }] }));
  let b = ""; for await (const c of req) b += c;
  const price = JSON.parse(b).messages[0].content.match(/Cleaning; Price: (\d+)/)?.[1], words = price ? ["A cleaning costs ", price, " rupees", " [1]."] : ["I don't have ", "that information."];
  res.setHeader("content-type", "text/event-stream");
  for (const w of words) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`); await new Promise((r) => setTimeout(r, 40)); }
  res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 12 } })}\n\ndata: [DONE]\n\n`);
}).listen(0, "127.0.0.1");
let browser;
try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + "/api/v1/health")).ok) break; } catch {} assert(i < 60, "server did not start"); await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ args: ["--host-resolver-rules=MAP *.coastal.test 127.0.0.1"], ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) });
  const problems = [];
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 850 } })).newPage();
    page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
    page.setDefaultTimeout(10_000);
    return page;
  };
  const shot = async (p, name) => { assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
  const go = (p, name) => p.getByRole("button", { name, exact: true }).click();
  const heading = (p, name) => p.getByRole("heading", { level: 1, name }).waitFor();
  const invitation = async (p) => { const v = await p.getByLabel("Invitation link").inputValue(); await go(p, "Done"); return v; };
  const join = async (url, name) => { const p = await open(); await p.goto(url); assert(!(await p.title()).includes("NexAgent")); await shot(p, "invite"); await p.getByLabel("Your name").fill(name); await p.getByLabel("Password").fill(PW); await go(p, "Join"); return p; };

  const admin = await open();
  await admin.goto(BASE); await heading(admin, "AI agents you can sell under your own brand"); assert.match(await admin.title(), /^NexAgent AI: /);
  await admin.getByLabel("Try your agency's name").fill("Coastal"); await admin.locator("figure").getByText("Coastal", { exact: true }).waitFor(); await shot(admin, "home");
  const clip = admin.locator("video:visible"), moving = (want) => clip.evaluate(async (v, w) => { for (let i = 0; i < 50 && !(w ? v.currentTime > 0.2 && !v.paused : v.paused); i++) await new Promise((r) => setTimeout(r, 100)); return !v.paused; }, want);
  assert.equal(await moving(false), false, "the video plays before it is on screen"); await clip.scrollIntoViewIfNeeded(); assert.equal(await moving(true), true, "the video does not play"); await shot(admin, "home-video"); await go(admin, "Pause video"); assert.equal(await moving(false), false, "the video cannot be paused"); await go(admin, "Play video"); assert.equal(await moving(true), true, "the video does not start again"); await admin.evaluate(() => scrollTo(0, 0)); assert.equal(await moving(false), false, "the video plays on after it is scrolled away");
  await admin.setViewportSize({ width: 390, height: 800 }); await shot(admin, "m-home"); await admin.setViewportSize({ width: 1280, height: 850 });
  await admin.getByRole("navigation").getByRole("link", { name: "Sign in" }).click(); await heading(admin, "Sign in"); await admin.getByRole("link", { name: "Sign up" }).waitFor(); await shot(admin, "login");
  await admin.getByLabel("Email").fill("root@example.com"); await admin.getByLabel("Password").fill("wrong"); await go(admin, "Sign in");
  await admin.getByText("don't match an account").waitFor();
  await admin.getByLabel("Password").fill(PW); await go(admin, "Sign in"); await heading(admin, "Dashboard");

  await admin.getByRole("link", { name: "AI models" }).click(); await heading(admin, "AI models"); await shot(admin, "admin-models-empty");
  await admin.getByRole("radio", { name: /OpenAI-compatible/ }).click(); await admin.getByLabel("Name to show").fill("House models"); await admin.getByLabel("Address").fill(`http://127.0.0.1:${model.address().port}/v1`); await go(admin, "Check and connect");
  await admin.getByRole("heading", { name: "House models" }).waitFor(); await go(admin, "Add a model"); await admin.getByLabel("Model ID").fill("stand-in"); await admin.getByRole("dialog").getByRole("button", { name: "Add model" }).click(); await admin.getByRole("cell", { name: "stand-in" }).waitFor(); await shot(admin, "admin-models");

  const makeAgency = async (name) => {
    await admin.goto(BASE + "/admin/agencies"); await go(admin, "New agency"); await go(admin, "Create agency");
    await admin.getByText("Enter at least 2 characters.").waitFor();
    await admin.getByLabel("Agency name").fill(name); await admin.getByLabel("Contact email").fill(`hello@${name.split(" ")[0].toLowerCase()}.test`); await admin.getByLabel("Admin's email").fill(`owner@${name.split(" ")[0].toLowerCase()}.test`);
    if (name.startsWith("Coastal")) await shot(admin, "admin-new-agency");
    await go(admin, "Create agency");
    return join(await invitation(admin), `${name.split(" ")[0]} Owner`);
  };
  // Someone asks for an account, and is let in only after the Super Admin approves.
  const asker = await open(); await asker.goto(BASE); await asker.getByRole("navigation").getByRole("link", { name: "Sign up" }).click(); await heading(asker, "Sign up");
  await go(asker, "Send request"); await asker.getByText("Enter at least 2 characters.").first().waitFor();
  await asker.getByLabel("Agency or business name").fill("Bright Bots"); await asker.getByLabel("Your name").fill("Asha Rao"); await asker.getByLabel("Work email").fill("asha@bright.test"); await asker.getByLabel("What do you want").fill("Chat agents for five clinics in Pune"); await shot(asker, "signup");
  await go(asker, "Send request"); await asker.getByText("Request received").waitFor(); await shot(asker, "signup-sent");
  await admin.goto(BASE + "/admin"); await admin.getByRole("link", { name: "Sign-ups 1 waiting" }).click(); await heading(admin, "Sign-ups"); await shot(admin, "admin-signups");
  await admin.setViewportSize({ width: 390, height: 800 }); await shot(admin, "m-admin-signups"); await admin.setViewportSize({ width: 1280, height: 850 });
  await go(admin, "Decline"); await go(admin, "Move back"); await go(admin, "Approve"); assert.equal(await admin.getByLabel("Web address").inputValue(), "bright-bots"); await shot(admin, "admin-signup-approve");
  await go(admin, "Approve and create"); await admin.getByText("Agency created").waitFor(); const welcome = await invitation(admin);
  await admin.getByText("No requests waiting").waitFor(); await admin.getByRole("link", { name: "Open agency" }).waitFor(); await shot(admin, "admin-signups-answered");
  const bright = await join(welcome, "Asha Rao"); await heading(bright, "Dashboard"); await bright.getByText("Bright Bots").first().waitFor();

  const agency = await makeAgency("Coastal Automations"), rival = await makeAgency("Rival Bots");
  await heading(agency, "Dashboard"); await agency.getByText("Add your first customer").waitFor(); await shot(agency, "agency-empty");

  await agency.getByRole("link", { name: "Branding" }).click(); await heading(agency, "Branding");
  await agency.getByLabel("Name customers see").fill("Coastal Assist"); await agency.getByLabel("Main colour", { exact: true }).fill("#0b6e5f"); await go(agency, "Save branding"); await agency.getByText("Branding saved").first().waitFor(); await shot(agency, "agency-branding");
  await agency.getByRole("link", { name: "Plans" }).click(); await go(agency, "New plan");
  await agency.getByLabel("Name", { exact: true }).fill("Front desk bot"); await agency.getByLabel("Monthly price (₹)").fill("15,000"); await agency.getByLabel("Free trial (days)").fill("0"); await go(agency, "Create plan");
  await agency.getByText("₹15,000").waitFor();
  await agency.getByRole("link", { name: "Customers" }).click(); await go(agency, "New customer");
  await agency.getByLabel("Business name").fill("Harbour Dental"); await agency.getByLabel("Contact email").fill("desk@harbour.test"); await agency.getByLabel("Invite their admin").fill("boss@harbour.test"); await agency.locator("select").first().selectOption({ index: 1 }); await go(agency, "Create customer");
  const invite = await invitation(agency);
  await agency.getByRole("link", { name: "Harbour Dental" }).click(); await heading(agency, "Harbour Dental");
  const customerUrl = agency.url();
  await go(agency, "Record a payment"); await agency.getByLabel("Bank or UPI reference").fill("UTR900001"); await agency.locator("form").getByRole("button", { name: "Record payment" }).click();
  await agency.getByText("UTR900001").waitFor(); await agency.getByText("Renews on").waitFor(); await shot(agency, "agency-customer");
  await agency.getByRole("link", { name: "Dashboard" }).click(); await heading(agency, "Dashboard"); assert.match(await agency.locator("dl").first().innerText(), /₹15,000/); await shot(agency, "agency-dashboard");

  const boss = await join(invite, "Harbour Boss"); await heading(boss, "Harbour Dental");
  await boss.waitForFunction(() => document.title === "Coastal Assist");
  assert(!(await boss.content()).includes("NexAgent"), "platform name leaks into a customer page"); await shot(boss, "customer-portal");

  // knowledge
  await boss.getByRole("link", { name: "Knowledge" }).click(); await heading(boss, "Knowledge"); await go(boss, "New knowledge base"); await boss.getByLabel("Name", { exact: true }).fill("Prices and services"); await go(boss, "Create"); await heading(boss, "Prices and services");
  const kbUrl = boss.url();
  await boss.locator("input[type=file]").setInputFiles([{ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from("Treatment,Price\nCleaning,900\nRoot canal,6500\n") }, { name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") }]);
  await boss.getByText("Ready", { exact: true }).waitFor({ timeout: 20_000 }); await boss.getByText("This file is damaged").waitFor({ timeout: 20_000 });
  await boss.getByLabel("Question").fill("How much is a cleaning?"); await go(boss, "Search"); await boss.getByText("Treatment: Cleaning; Price: 900").waitFor(); await shot(boss, "knowledge");
  // agent
  await boss.getByRole("link", { name: "Agents" }).click(); await heading(boss, "Agents"); await go(boss, "New agent"); await boss.getByLabel("Agent name").fill("Front desk"); await go(boss, "Create agent"); await heading(boss, "Front desk");
  const agentUrl = boss.url();
  await boss.getByLabel("Instructions").fill("Too short"); await go(boss, "Save draft"); await boss.getByText("Write at least a sentence").first().waitFor();
  await boss.getByLabel("Instructions").fill("You are the front desk assistant for Harbour Dental in Vizag."); await boss.getByLabel("Prices and services").check(); await boss.getByLabel("My team has set hours").check();
  await boss.getByLabel("Message", { exact: true }).fill("How much is a cleaning?"); await go(boss, "Send");
  await boss.getByText("A cleaning costs 900 rupees.").waitFor(); await boss.getByText("From prices.csv").waitFor(); await boss.getByText("912 tokens").click(); await boss.getByText("stand-in").last().waitFor(); await shot(boss, "agent-builder");
  assert(!(await boss.content()).includes("[1].")); assert(!(await boss.content()).includes("NexAgent"));
  await go(boss, "Publish"); await boss.getByText("Version 1 is live").waitFor(); await boss.getByText("This is what visitors get.").waitFor();
  await boss.getByLabel("Personality").fill("Warm and formal."); await go(boss, "Publish"); await boss.getByText("Version 2 is live").waitFor();
  await boss.getByRole("link", { name: "Versions" }).click(); await heading(boss, "Versions of Front desk"); await boss.getByText("Personality changed").waitFor(); await shot(boss, "agent-versions");
  // a deleted document is no longer used
  await boss.goto(kbUrl); await boss.getByRole("row", { name: /prices.csv/ }).getByRole("button", { name: "Delete" }).click(); await boss.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click(); await boss.getByText("Document deleted").waitFor();
  await boss.goto(agentUrl); await boss.getByLabel("Message", { exact: true }).fill("How much is a cleaning?"); await go(boss, "Send"); await boss.getByText("I don't have that information.").waitFor();
  await boss.getByRole("link", { name: "AI models" }).click(); await heading(boss, "AI models"); await boss.getByRole("cell", { name: "House models" }).waitFor(); await shot(boss, "customer-models");
  await agency.goto(customerUrl); await agency.getByRole("link", { name: "Open their portal" }).click(); await heading(agency, "Agents"); await agency.getByRole("link", { name: "Front desk" }).waitFor();
  for (const [path, n] of [[agentUrl, "m-agent"], [kbUrl, "m-knowledge"], ["/portal/harbour-dental/models", "m-models"]]) { await boss.setViewportSize({ width: 390, height: 800 }); await boss.goto(new URL(path, BASE).href); await shot(boss, n); }
  await boss.setViewportSize({ width: 1280, height: 850 });

  // Getting paid: tax details, a gateway, an online payment, usage and a branded domain.
  await agency.goto(BASE + "/agency/coastal-automations/payments"); await agency.getByLabel("Business name").fill("Coastal Automations Pvt Ltd"); await agency.getByLabel("GSTIN").fill("27AAPFU0939F1ZX"); await agency.getByLabel("GST rate (%)").fill("18"); await go(agency, "Save details");
  await agency.getByText("This GSTIN isn't valid").waitFor(); await agency.getByLabel("GSTIN").fill("27AAPFU0939F1ZV"); await go(agency, "Save details"); await agency.getByText("Details saved").first().waitFor();
  await go(agency, "Connect Razorpay"); await agency.getByLabel("Key ID").fill("rzp_test_e2e12345"); await agency.getByLabel("Key secret").fill("a-key-secret"); await agency.getByLabel("Webhook secret").fill("a-webhook-secret"); await go(agency, "Check and save"); await agency.getByText("Test, no real money").waitFor(); await shot(agency, "agency-payments");
  await agency.goto(BASE + "/agency/coastal-automations/customers"); await go(agency, "New customer");
  await agency.getByLabel("Business name").fill("Lakeside Clinic"); await agency.getByLabel("Contact email").fill("desk@lakeside.test"); await agency.getByLabel("Invite their admin").fill("boss@lakeside.test"); await agency.locator("select").first().selectOption({ index: 1 }); await go(agency, "Create customer");
  const buyer = await join(await invitation(agency), "Lakeside Boss"); await heading(buyer, "Lakeside Clinic");
  await buyer.getByRole("link", { name: "Your subscription" }).click(); await buyer.getByText("Payment due").first().waitFor(); await shot(buyer, "customer-subscription");
  await buyer.getByRole("link", { name: /^INV\// }).click(); await buyer.getByText("₹17,700").first().waitFor(); assert.match(await buyer.locator("article").innerText(), /CGST 9%[\s\S]*SGST 9%/);
  await buyer.route("https://rzp.test/**", (r) => r.fulfill({ status: 302, headers: { location: link.callback_url } }));
  await go(buyer, "Pay ₹17,700"); await buyer.getByText("Checking for your payment").waitFor(); await buyer.getByText("To pay").waitFor();
  assert.equal(link.amount, 1770000);
  const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { ...link, status: "paid" } }, payment: { entity: { id: "pay_e2e", amount: link.amount, currency: "INR", status: "captured", created_at: Math.floor(Date.now() / 1000) } } } });
  const agencyId = (await db.query("select id from organizations where slug = 'coastal-automations'")).rows[0].id, clinic = (await db.query("select id from organizations where slug = 'lakeside-clinic'")).rows[0].id;
  const hook = await fetch(`${BASE}/api/v1/webhooks/razorpay/${agencyId}`, { method: "POST", body, headers: { "x-razorpay-signature": createHmac("sha256", "a-webhook-secret").update(body).digest("hex"), "x-razorpay-event-id": "ev_e2e" } }); assert.equal(hook.status, 200);
  await buyer.getByText("reference pay_e2e").waitFor({ timeout: 20_000 }); await shot(buyer, "customer-invoice");
  await db.query("select app.record_usage($1, 'reply:1', 'widget', null, null, 'groq', 'gpt-oss-20b', 1, 900, 150, 0, 0, 0)", [clinic]);
  await buyer.getByRole("link", { name: "Usage" }).click(); await heading(buyer, "Usage"); await buyer.getByText("gpt-oss-20b").waitFor(); await shot(buyer, "customer-usage");
  await agency.goto(BASE + "/agency/coastal-automations/usage"); await agency.getByRole("link", { name: "Lakeside Clinic" }).waitFor(); await shot(agency, "agency-usage");
  await agency.goto(BASE + "/agency/coastal-automations/invoices"); await agency.getByRole("cell", { name: "Lakeside Clinic" }).waitFor(); await shot(agency, "agency-invoices");
  await admin.goto(BASE + "/admin/usage"); await admin.getByRole("link", { name: "Coastal Automations" }).waitFor(); await shot(admin, "admin-usage");
  await agency.goto(BASE + "/agency/coastal-automations/branding"); await go(agency, "Add an address"); await agency.getByLabel("Address", { exact: true }).fill("portal.coastal.test"); await agency.locator("form").getByRole("button", { name: "Add address" }).click(); await agency.getByText("_verify.portal.coastal.test").waitFor(); await shot(agency, "agency-domain");
  await db.query("update custom_domains set status = 'verified', verified_at = now(), checked_at = now()");
  const OWN = `http://portal.coastal.test:${PORT}`, visitor = await open();
  await visitor.goto(OWN); await heading(visitor, "Sign in"); await visitor.getByText("Coastal Assist").waitFor(); await shot(visitor, "own-domain-login");
  await visitor.getByLabel("Email").fill("boss@lakeside.test"); await visitor.getByLabel("Password").fill(PW); await go(visitor, "Sign in"); await heading(visitor, "Lakeside Clinic");
  for (const path of ["/", "/login", "/portal/lakeside-clinic/subscription", "/account", "/reset", "/nowhere"]) { await visitor.goto(OWN + path); assert(!(await visitor.content()).includes("NexAgent"), `platform name leaks at ${path}`); assert.equal(await visitor.title(), "Coastal Assist"); }
  for (const path of ["/admin", "/a/rival-bots", "/signup"]) { await visitor.goto(OWN + path); await heading(visitor, "Page not found"); }
  await visitor.goto(`http://other.coastal.test:${PORT}/login`); await heading(visitor, "Nothing is set up at this address"); assert(!(await visitor.content()).includes("NexAgent"));

  for (const [p, url] of [[rival, new URL(agentUrl).pathname], [rival, new URL(kbUrl).pathname], [boss, customerUrl], [boss, "/admin"], [boss, "/agency/coastal-automations"], [rival, "/agency/coastal-automations"], [rival, customerUrl.replace("coastal-automations", "rival-bots")], [rival, "/portal/harbour-dental"], [agency, "/admin/agencies"]]) {
    await p.goto(new URL(url, BASE).href); await heading(p, "Page not found");
  }
  await agency.goto(customerUrl); await go(agency, "Suspend"); await agency.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click(); await agency.getByRole("button", { name: "Activate" }).waitFor();
  await boss.goto(BASE); await heading(boss, "No active account");

  for (const [p, path, n] of [[admin, "/admin", "m-admin"], [agency, customerUrl, "m-customer"], [agency, "/agency/coastal-automations/plans", "m-plans"], [admin, "/admin/audit", "m-audit"], [admin, "/admin/team", "m-team"], [buyer, "/portal/lakeside-clinic/usage", "m-usage"], [agency, "/agency/coastal-automations/payments", "m-payments"], [agency, "/agency/coastal-automations/branding", "m-branding"]]) { await p.setViewportSize({ width: 390, height: 800 }); await p.goto(new URL(path, BASE).href); await shot(p, n); }
  await admin.setViewportSize({ width: 1280, height: 850 }); await admin.goto(BASE + "/admin"); await shot(admin, "admin-dashboard"); await admin.goto(BASE + "/admin/audit"); await shot(admin, "admin-audit");
  await go(admin, "Sign out"); await heading(admin, "Sign in");
  await agency.goto(BASE + "/a/harbour-dental");
  const anon = await open(); await anon.goto(BASE + "/portal/harbour-dental"); await heading(anon, "Sign in"); await anon.getByText("Coastal Assist").waitFor(); await shot(anon, "branded-login");
  assert.deepEqual(problems, []);
  console.log("e2e passed");
} catch (e) {
  let i = 0; if (shots) for (const c of browser?.contexts() ?? []) for (const p of c.pages()) await p.screenshot({ path: `${shots}/failed-${i++}.png`, fullPage: true }).catch(() => {});
  throw e;
} finally { await browser?.close(); server.kill(); worker.kill(); model.close(); rzp.close(); await db.end(); }
