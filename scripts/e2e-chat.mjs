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
let browser, site, agent, worker;
// A stand-in for the AI provider. It answers only with what the first source in its instructions says, so a right answer proves the document was found.
const model = createServer(async (q, r) => {
  if (q.method === "GET") return r.setHeader("content-type", "application/json").end('{"data":[{"id":"fake"}]}');
  let raw = ""; for await (const c of q) raw += c;
  const m = JSON.parse(raw).messages, asked = m.at(-1).content, source = m[0].content.match(/<source number="1"[^>]*>\n([\s\S]*?)\n<\/source>/)?.[1];
  const text = /refund/i.test(asked) ? "I'm passing you to the team. [[HANDOFF: Wants a refund]]" : source ? `**From our price list:** ${source} [1]` : "I don't have that information.";
  r.setHeader("content-type", "text/event-stream");
  for (const x of [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } }]) r.write(`data: ${JSON.stringify(x)}\n\n`);
  r.end("data: [DONE]\n\n");
}).listen(0, "127.0.0.1");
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
  // The AI model, the document and the agent, set up through the same API the screens use.
  const me = as(cookie), platform = (await root("GET", "/platform/dashboard")).body.platformId;
  const ai = (await root("POST", `/orgs/${platform}/providers`, { kind: "custom", name: "Stand-in", baseUrl: `http://127.0.0.1:${model.address().port}/v1`, shared: true })).body;
  if (!(await me("GET", `/orgs/${cu.id}/models`)).body.some((m) => m.model === "fake")) await root("POST", `/providers/${ai.id}/models`, { model: "fake" });
  const kb = (await me("POST", `/orgs/${cu.id}/knowledge`, { name: "Clinic facts" })).body;
  await me("POST", `/knowledge/${kb.id}/text`, { title: "Price list", text: "Teeth whitening costs 4,200 rupees at Harbour Dental and takes one hour." });
  worker = spawn(process.execPath, ["apps/worker/dist/main.mjs"], { env: { ...process.env, APP_URL: BASE, SMTP_URL: "" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; (await row("select status from knowledge_documents where kb_id = $1", [kb.id])).status !== "ready"; i++) { assert(i < 60, "document was not read"); await new Promise((r) => setTimeout(r, 500)); }
  agent = (await me("POST", `/orgs/${cu.id}/agents`, { name: "Front desk", type: "support" })).body.id;
  const draft = (await me("GET", `/agents/${agent}`)).body.draft;
  await me("PATCH", `/agents/${agent}`, { config: { ...draft, knowledge: { ...draft.knowledge, baseIds: [kb.id] } } }); await me("POST", `/agents/${agent}/publish`);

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
  await chat.getByLabel("Write a message").fill("How much is teeth whitening?"); await chat.getByLabel("Write a message").press("Enter");
  await chat.getByText("Teeth whitening costs 4,200 rupees").waitFor(); assert(!(await chat.locator("main").innerText()).includes("[1]")); await shot(visitor, "widget-answer");
  assert.deepEqual(await row("select count(*)::int n, sum(input_tokens)::int i from usage_records where customer_id = $1", [cu.id]), { n: 1, i: 900 });
  await chat.getByLabel("Write a message").fill("I want a refund"); await chat.getByRole("button", { name: "Send", exact: true }).click();
  await chat.getByText("A person has been asked to join.").waitFor(); assert(!(await chat.locator("main").innerText()).includes("HANDOFF")); await shot(visitor, "widget-waiting");
  assert.equal((await row("select page_url from visitors where name = 'Arjun Rao'")).page_url, `http://localhost:${site.address().port}/`, "page address carries its query");

  // A person takes over, and both sides see each other's messages without reloading.
  await staff.getByRole("link", { name: "Inbox" }).click(); await staff.getByText("1 person is waiting for an answer from your team").waitFor();
  await staff.getByRole("button", { name: /Arjun Rao/ }).click(); await staff.getByText("The AI asked for a person: Wants a refund").waitFor(); await staff.getByRole("button", { name: "Take over" }).click();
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
  await staff.getByRole("button", { name: "Give back to AI" }).click(); await chat.getByText("The assistant is answering again").waitFor();
  await chat.getByLabel("Write a message").fill("Remind me what whitening costs"); await chat.getByLabel("Write a message").press("Enter"); await chat.getByText("Teeth whitening costs 4,200 rupees").nth(1).waitFor();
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
} finally { await browser?.close(); site?.close(); model.close(); worker?.kill(); await db.end(); server.kill(); }
