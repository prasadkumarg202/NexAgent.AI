// Drives the website chat in a real browser: a page on another site, the visitor, and the inbox.
// Run "pnpm build" first. Screenshots land in $SHOTS when it is set.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const pg = createRequire(new URL("../packages/server/package.json", import.meta.url))("pg");

const PORT = process.env.E2E_PORT ?? "3941", BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS;
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true }); cpSync("apps/web/public", `${out}/public`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn(process.execPath, [`${out}/server.js`], { env: { ...process.env, NODE_ENV: "production", PORT, HOSTNAME: "127.0.0.1", APP_URL: BASE, SMTP_URL: "" }, stdio: ["ignore", "ignore", "inherit"] });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), row = async (q, p) => (await db.query(q, p)).rows[0];
let browser, site, agent;
try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + "/api/v1/health")).ok) break; } catch {} assert(i < 60, "server did not start"); await new Promise((r) => setTimeout(r, 250)); }
  const as = (cookie) => async (method, path, body) => { const r = await fetch(BASE + "/api/v1" + path, { method, headers: { origin: BASE, cookie }, body: body && JSON.stringify(body) }); assert(r.ok, `${method} ${path} ${r.status} ${await r.clone().text()}`); return { body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
  const enter = async (path, body) => (await as("")("POST", path, body)).cookie, accept = (url, fullName) => enter("/auth/accept-invite", { token: new URL(url).searchParams.get("token"), fullName, password: PW });
  const root = as(await enter("/auth/login", { email: "root@example.com", password: PW }));
  const plan = await row("select p.id from pricing_plans p join organizations o on o.id = p.owner_org_id where o.type = 'platform' limit 1");
  const ag = (await root("POST", "/agencies", { name: "Coastal Automations", slug: "coastal-chat", contactEmail: "hi@coastal.test", adminEmail: "owner@coastal.test", planId: plan.id, interval: "month" })).body;
  const own = as(await accept(ag.inviteUrl, "Coastal Owner"));
  await own("PUT", `/orgs/${ag.id}/branding`, { displayName: "Coastal Assist", primaryColor: "#0b6e5f", secondaryColor: "#0e7c66" });
  const p2 = (await own("POST", `/orgs/${ag.id}/plans`, { name: "Front desk", description: "", monthlyMinor: 1500000, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} })).body;
  const cu = (await own("POST", `/agencies/${ag.id}/customers`, { name: "Harbour Dental", slug: "harbour-chat", contactEmail: "desk@harbour.test", adminEmail: "boss@harbour.test", planId: p2.id, interval: "month" })).body;
  const cookie = await accept(cu.inviteUrl, "Priya Nair");
  agent = (await row("insert into ai_agents (org_id, name, type, draft) values ($1,'Front desk','website_chatbot','{}') returning id", [cu.id])).id;
  await db.query("update ai_agents set status = 'published', published_version_id = $2 where id = $1", [agent, (await row("insert into agent_versions (agent_id, org_id, number, config) values ($1,$2,1,'{}') returning id", [agent, cu.id])).id]);

  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const problems = [];
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: "en-IN", deviceScaleFactor: shots ? 2 : 1, ...opts }), page = await ctx.newPage();
    page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
    page.setDefaultTimeout(10_000); return page;
  };
  const shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png` }); };
  const flat = async (p, name) => { assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); await shot(p, name); };

  // Set it up as the customer would.
  const staff = await open(); await staff.context().addCookies([{ name: cookie.split("=")[0], value: cookie.split("=")[1], url: BASE }]);
  await staff.goto(BASE + "/portal/harbour-chat"); await staff.getByRole("link", { name: "Website chat" }).click();
  await staff.getByRole("link", { name: "Front desk" }).click(); await staff.getByText("Not live yet. Turn the chat on below.").waitFor();
  await staff.getByLabel("Chat is on").check(); await staff.getByRole("button", { name: "Save website chat" }).click(); await staff.getByText("Add the website that will show the chat").waitFor();
  await staff.getByLabel("Websites").fill("http://localhost:9999/shop"); await staff.getByLabel("Title").fill("Harbour Dental"); await staff.getByLabel("Name", { exact: true }).selectOption("required"); await staff.getByLabel("Visitors can send files").check();
  await staff.getByRole("button", { name: "Save website chat" }).click(); await staff.getByText("This agent is live on your website.").waitFor(); await flat(staff, "chat-settings");
  const snippet = await staff.locator("pre code").innerText(); assert(snippet.includes(agent));

  // A page on the customer's site, and the same page on a site that isn't on the list.
  site = createServer((_q, r) => r.setHeader("content-type", "text/html").end(`<!doctype html><title>Harbour Dental</title><meta name=viewport content="width=device-width"><body style="font:17px system-ui;margin:0;padding:48px;max-width:640px"><h1>Harbour Dental</h1><p>Family dentistry by the water. Open Monday to Saturday.</p>${snippet}</body>`)).listen(0);
  const at = (h) => `http://${h}:${site.address().port}/?secret=1`;
  const bad = await open(); const refused = bad.waitForEvent("console", { predicate: (m) => /isn't available on this website/.test(m.text()) }); await bad.goto(at("127.0.0.1")); await refused; assert.equal(await bad.getByRole("button").count(), 0);
  await bad.setContent(`<iframe src="${BASE}/widget/${agent}"></iframe>`); await bad.waitForTimeout(800); assert.equal(await bad.frames()[1].locator("textarea").count(), 0, "framed by an unlisted site"); problems.length = 0;

  const visitor = await open(); await visitor.goto(at("localhost")); await visitor.getByRole("button", { name: "Harbour Dental" }).click();
  const chat = visitor.frameLocator("iframe");
  await chat.getByText("Hi! How can I help you today?").waitFor(); await chat.getByRole("button", { name: "Start chat" }).click(); await chat.getByText("Fill this in to start.").waitFor(); await shot(visitor, "widget-form");
  await chat.getByLabel("Name").fill("Arjun Rao"); await chat.getByRole("button", { name: "Start chat" }).click();
  await chat.getByLabel("Write a message").fill("Do you have a slot this Saturday?"); await chat.getByLabel("Write a message").press("Enter");
  await chat.getByText("A person has been asked to join.").waitFor(); await shot(visitor, "widget-waiting");
  assert.equal((await row("select page_url from visitors where name = 'Arjun Rao'")).page_url, `http://localhost:${site.address().port}/`, "page address carries its query");

  // A person takes over, and both sides see each other's messages without reloading.
  await staff.getByRole("link", { name: "Inbox" }).click(); await staff.getByText("1 visitor is waiting for a person").waitFor();
  await staff.getByRole("button", { name: /Arjun Rao/ }).click(); await staff.getByRole("button", { name: "Take over" }).click();
  await chat.getByText("Priya joined the chat").waitFor();
  await staff.getByLabel("Your reply").fill("Yes, 11:30 is free. Shall I book it?"); await staff.getByLabel("Your reply").press("Enter");
  await chat.getByText("Yes, 11:30 is free.").waitFor();
  await visitor.getByRole("button", { name: "Harbour Dental" }).click();
  await staff.getByLabel("Your reply").fill("I'll hold it for you."); await staff.getByRole("button", { name: "Send" }).click();
  await visitor.waitForFunction(() => document.querySelector("body > div:last-child").shadowRoot.querySelector("b").textContent === "1"); await shot(visitor, "widget-badge");
  await visitor.getByRole("button", { name: "Harbour Dental" }).click();
  await chat.locator("input[type=file]").setInputFiles({ name: "xray.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await staff.getByRole("img", { name: "xray.png" }).waitFor(); await chat.getByRole("img", { name: "xray.png" }).waitFor();
  await staff.getByRole("button", { name: "Details" }).click(); await staff.getByLabel("New note").fill("Prefers mornings"); await staff.getByRole("button", { name: "Add note" }).click(); await staff.getByText("Prefers mornings").waitFor();
  await flat(staff, "inbox"); await shot(visitor, "widget-chat");
  await visitor.reload(); await visitor.getByRole("button", { name: "Harbour Dental" }).click(); await chat.getByText("I'll hold it for you.").waitFor();
  await staff.getByRole("button", { name: "Close chat" }).click(); await chat.getByText("This chat was closed.").waitFor();

  // Phones, and a Hindi browser.
  const phone = await open({ viewport: { width: 390, height: 780 }, locale: "hi-IN" }); await phone.goto(at("localhost")); await phone.getByRole("button", { name: "Harbour Dental" }).click();
  await phone.frameLocator("iframe").getByRole("button", { name: "चैट शुरू करें" }).waitFor(); await flat(phone, "m-widget-hindi");
  await phone.frameLocator("iframe").getByRole("button", { name: "चैट बंद करें" }).click(); await phone.getByRole("button", { name: "Harbour Dental" }).waitFor();
  await staff.setViewportSize({ width: 390, height: 780 }); await staff.goto(BASE + "/portal/harbour-chat/inbox?view=resolved"); await staff.getByRole("button", { name: /Arjun Rao/ }).waitFor(); await flat(staff, "m-inbox");
  await staff.getByRole("button", { name: /Arjun Rao/ }).click(); await staff.getByText("Yes, 11:30 is free.").waitFor(); await flat(staff, "m-inbox-chat");
  await staff.goto(`${BASE}/portal/harbour-chat/website/${agent}`); await staff.getByLabel("Websites").waitFor(); await flat(staff, "m-chat-settings");
  for (const p of [visitor, phone]) assert(!(await p.frameLocator("iframe").locator("html").innerHTML().catch(() => "")).includes("NexAgent"), "platform name leaks into the chat");
  assert.deepEqual(problems, []);
  console.log("chat e2e passed");
} finally { await browser?.close(); site?.close(); await db.end(); server.kill(); }
