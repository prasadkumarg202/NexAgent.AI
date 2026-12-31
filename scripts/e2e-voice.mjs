// A spoken call in a real browser: microphone in, agent's voice out, through the voice service and a proxy, as in production.
// Run "pnpm build" first. SPEECH_URL points it at a real speech service. Without one, a stand-in hears fixed words and speaks a tone.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
const pg = createRequire(new URL("../packages/server/package.json", import.meta.url))("pg");

const PORT = Number(process.env.E2E_PORT ?? 3951), WEB = PORT + 1, VOICE = PORT + 2, BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS, tmp = mkdtempSync(join(tmpdir(), "voice-"));
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true }); cpSync("apps/web/public", `${out}/public`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const RATE = 24000, ASK = ["What time do you open on Saturday?", "Can I talk to a real person please?"], HOURS = "We open at nine on Saturday, and close at two.";
const wav = (pcm) => { const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length * 2, 40); return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2)]); };
const tone = (s) => Int16Array.from({ length: RATE * s }, (_, i) => 9000 * Math.sin((2 * Math.PI * 220 * i) / RATE)), quiet = (s) => new Int16Array(Math.round(RATE * s));
const body = async (q) => { const b = []; for await (const c of q) b.push(c); return Buffer.concat(b); };

let heard = 0;
const standIn = createServer(async (q, r) => { await body(q); if (q.url.endsWith("/speech")) return r.setHeader("content-type", "audio/wav").end(wav(tone(1.5))); r.setHeader("content-type", "application/json").end(JSON.stringify({ text: ASK[heard++] ?? "" })); }).listen(0, "127.0.0.1");
await new Promise((r) => standIn.once("listening", r));
const real = process.env.SPEECH_URL, SPEECH = real || `http://127.0.0.1:${standIn.address().port}/v1`;
// A stand-in for the AI model. It answers from what the speech service heard, so a wrong transcript gives a wrong answer.
const model = createServer(async (q, r) => {
  if (q.method === "GET") return r.setHeader("content-type", "application/json").end('{"data":[{"id":"fake"}]}');
  const asked = JSON.parse(await body(q)).messages.at(-1).content, text = /person/i.test(asked) ? "I'm passing you to the team now. [[HANDOFF: Wants a person]]" : /open/i.test(asked) && /saturday/i.test(asked) ? HOURS : "Sorry, I don't know that.";
  r.setHeader("content-type", "text/event-stream");
  for (const x of [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 300, completion_tokens: 20 } }]) r.write(`data: ${JSON.stringify(x)}\n\n`);
  r.end("data: [DONE]\n\n");
}).listen(0, "127.0.0.1");
// What Caddy or Traefik does: /voice/ goes to the voice service and the rest to the website.
const to = (q) => ({ host: "127.0.0.1", port: q.url.startsWith("/voice/") ? VOICE : WEB, path: q.url, method: q.method, headers: q.headers });
const proxy = createServer((q, r) => { q.pipe(request(to(q), (x) => { r.writeHead(x.statusCode, x.headers); x.pipe(r); }).on("error", () => r.writeHead(502).end())); })
  .on("upgrade", (q, s, head) => { request(to(q)).on("upgrade", (x, up) => { s.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(x.headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`); up.write(head); up.pipe(s).pipe(up); up.on("error", () => s.destroy()); s.on("error", () => up.destroy()); }).on("error", () => s.destroy()).end(); }).listen(PORT);

const env = { ...process.env, NODE_ENV: "production", APP_URL: BASE, SMTP_URL: "", SPEECH_URL: SPEECH }, io = { stdio: ["ignore", process.env.VERBOSE ? "inherit" : "ignore", "inherit"] };
const web = spawn(process.execPath, [`${out}/server.js`], { env: { ...env, PORT: String(WEB), HOSTNAME: "127.0.0.1" }, ...io });
const voice = spawn(process.execPath, ["apps/voice/dist/main.mjs"], { env: { ...env, PORT: String(VOICE), VOICE_MAX_CALLS: "2", DATABASE_URL_APP: "unused", DATABASE_URL_AUTH: "unused" }, ...io });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), row = async (q, p) => (await db.query(q, p)).rows[0], wait = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (const u of ["/api/v1/health", "/voice/health"]) for (let i = 0; ; i++) { try { if ((await fetch(BASE + u)).ok) break; } catch {} assert(i < 60, `${u} did not start`); await wait(250); }
  // The caller's voice: silence during the greeting, a question, silence during the answer, then a second question.
  const say = async (input) => { if (!real) return tone(1.2); const r = await fetch(`${SPEECH}/audio/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input, voice: "bm_george", response_format: "wav" }) }); assert(r.ok); const b = Buffer.from(await r.arrayBuffer()); assert.equal(b.readUInt32LE(24), RATE); return new Int16Array(b.buffer.slice(b.byteOffset + 44)); };
  const parts = [quiet(real ? 9 : 5), await say(ASK[0]), quiet(real ? 10 : 5), await say(ASK[1]), quiet(30)], all = new Int16Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
  writeFileSync(join(tmp, "caller.wav"), wav(all));

  const as = (cookie) => async (method, path, b) => { const r = await fetch(BASE + "/api/v1" + path, { method, headers: { origin: BASE, cookie }, body: b && JSON.stringify(b) }); assert(r.ok, `${method} ${path} ${r.status} ${await r.clone().text()}`); return { body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
  const enter = async (path, b) => (await as("")("POST", path, b)).cookie, accept = (url, fullName) => enter("/auth/accept-invite", { token: new URL(url).searchParams.get("token"), fullName, password: PW });
  const root = as(await enter("/auth/login", { email: "root@example.com", password: PW })), plan = await row("select p.id from pricing_plans p join organizations o on o.id = p.owner_org_id where o.type = 'platform' limit 1");
  await db.query("update pricing_plans set limits = limits || '{\"voiceMinutesPerMonth\": 1000}'"); // the platform's plans are the operator's to set
  const ag = (await root("POST", "/agencies", { name: "Coastal Automations", slug: "coastal-voice", contactEmail: "hi@coastal.test", adminEmail: "voice@coastal.test", planId: plan.id, interval: "month" })).body, ownCookie = await accept(ag.inviteUrl, "Coastal Owner"), own = as(ownCookie);
  await own("PUT", `/orgs/${ag.id}/branding`, { displayName: "Coastal Assist", primaryColor: "#0b6e5f", secondaryColor: "#0e7c66" });
  const p2 = (await own("POST", `/orgs/${ag.id}/plans`, { name: "Front desk", description: "", monthlyMinor: 1500000, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: { voiceMinutesPerMonth: 100 } })).body;
  const cu = (await own("POST", `/agencies/${ag.id}/customers`, { name: "Harbour Dental", slug: "harbour-voice", contactEmail: "desk@harbour.test", adminEmail: "voice@harbour.test", planId: p2.id, interval: "month" })).body, cookie = await accept(cu.inviteUrl, "Priya Nair"), me = as(cookie);
  const platform = (await root("GET", "/platform/dashboard")).body.platformId, ai = (await root("POST", `/orgs/${platform}/providers`, { kind: "custom", name: "Stand-in", baseUrl: `http://127.0.0.1:${model.address().port}/v1`, shared: true })).body;
  if (!(await me("GET", `/orgs/${cu.id}/models`)).body.some((m) => m.model === "fake")) await root("POST", `/providers/${ai.id}/models`, { model: "fake" });
  const agent = (await me("POST", `/orgs/${cu.id}/agents`, { name: "Front desk", type: "support" })).body.id;

  browser = await chromium.launch({ ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}), args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${join(tmp, "caller.wav")}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
  const problems = [], open = async (c) => { const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: "en-IN", deviceScaleFactor: shots ? 2 : 1, permissions: ["microphone"] }), page = await ctx.newPage(); await ctx.addCookies([{ name: c.split("=")[0], value: c.split("=")[1], url: BASE }]); page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); }); page.setDefaultTimeout(10_000); return page; };
  const flat = async (p, name) => { assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };

  const page = await open(cookie); await page.goto(`${BASE}/portal/harbour-voice`); await page.getByRole("link", { name: "Voice calls" }).click(); await page.getByRole("link", { name: "Front desk" }).click();
  await page.getByText("Publish the agent first").waitFor(); await me("POST", `/agents/${agent}/publish`); await page.reload(); await page.getByText("Turn voice on and save").waitFor();
  await page.getByLabel("Voice is on").check(); await page.getByLabel("What it says first").fill("Hello, this is the automated assistant at Harbour Dental. How can I help?");
  await page.getByLabel("Language", { exact: true }).selectOption("te"); await page.getByRole("button", { name: "Save voice settings" }).click(); await page.getByText("Choose a voice.").waitFor(); await page.getByLabel("Language", { exact: true }).selectOption("en");
  await page.getByRole("button", { name: "Save voice settings" }).click(); const begin = page.getByRole("button", { name: "Start test call" }); await begin.waitFor(); await flat(page, "voice-settings");

  await begin.click(); const said = page.getByLabel("What was said");
  await said.getByText("How can I help?").waitFor({ timeout: 20_000 }); await said.getByText(/open on saturday/i).waitFor({ timeout: 30_000 }); await said.getByText("We open at nine on Saturday").waitFor({ timeout: 15_000 }); await flat(page, "voice-call");
  await said.getByText(/real person/i).waitFor({ timeout: 30_000 }); await said.getByText("I'm passing you to the team now.").waitFor({ timeout: 15_000 }); await wait(1500);
  const end = page.getByRole("button", { name: "End call" }); if (await end.isVisible()) await end.click();
  await begin.waitFor();
  let call; for (let i = 0; ; i++) { call = await row("select * from voice_calls where org_id = $1", [cu.id]); if (call.status === "completed") break; assert(i < 40, `call stayed ${call.status}`); await wait(250); }
  assert.equal(call.turns, 2); assert.equal(call.outcome, "handoff"); console.log(`average time to the first sound of a reply: ${call.avg_reply_ms} ms (${real ? "real speech models" : "stand-in speech"}, stand-in AI model)`);
  const u = (await db.query("select source, voice_seconds::int s from usage_records where customer_id = $1", [cu.id])).rows; assert.equal(u.filter((x) => x.s > 0).length, 1); assert.equal(u.find((x) => x.s > 0).s, call.duration_seconds); assert.equal(u.length, 3, "two replies and one call");
  assert.equal((await row("select count(*)::int n from human_handoffs where org_id = $1", [cu.id])).n, 1);

  // Numbers, consent and the finished call.
  await me("POST", `/orgs/${cu.id}/voice/connections`, { kind: "twilio", name: "Clinic Twilio", accountId: "AC" + "a".repeat(32), secret: "b".repeat(32) });
  await page.getByRole("link", { name: "Voice calls" }).click(); await page.getByRole("button", { name: "Add number" }).click();
  await page.getByRole("textbox", { name: "Phone number" }).fill("+918012345678"); await page.getByRole("combobox", { name: "Phone company" }).selectOption("exotel"); await page.getByLabel("Twilio connection").selectOption(""); await page.getByRole("dialog").getByRole("button", { name: "Add number" }).click();
  assert.match(await page.getByLabel("Address for the phone company").inputValue(), /^ws:\/\/[0-9a-f-]{36}:[^@]+@localhost:\d+\/voice\/exotel$/); await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Record consent" }).click(); await page.getByLabel("Their name").fill("Arjun Rao"); await page.getByRole("textbox", { name: "Phone number" }).fill("+919876543210"); await page.getByLabel("What they agreed to be called about").fill("Appointment reminders"); await page.getByLabel("How they agreed").fill("Signed form in the patient file"); await page.getByLabel("Date they agreed").fill("2026-01-15");
  await page.getByRole("dialog").getByRole("button", { name: "Record consent" }).click(); await page.getByText("Arjun Rao").waitFor(); await page.getByText("Finished").waitFor(); await wait(300); await flat(page, "voice-overview");
  await page.locator("a[href*='/voice/calls/']").first().click(); await page.getByText("We open at nine on Saturday").waitFor(); await flat(page, "voice-transcript");
  await page.setViewportSize({ width: 390, height: 780 }); await flat(page, "m-voice-transcript"); for (const [p, n] of [["", "m-voice"], [`/${agent}`, "m-voice-settings"]]) { await page.goto(`${BASE}/portal/harbour-voice/voice${p}`); await flat(page, n); }
  assert(!(await page.content()).includes("NexAgent"), "platform name leaks");

  const agency = await open(ownCookie); await agency.goto(`${BASE}/agency/coastal-voice/voice`); await agency.getByRole("button", { name: "Add connection" }).click(); await agency.getByLabel("Name", { exact: true }).fill("Groq main"); await agency.getByLabel("API key").fill("gsk_" + "x".repeat(40)); await agency.getByRole("dialog").getByRole("button", { name: "Add connection" }).click();
  await agency.getByText("All customers").waitFor(); assert(!(await agency.content()).includes("xxxxx")); await flat(agency, "voice-agency");
  assert.equal((await me("GET", `/orgs/${cu.id}/voice`)).body.connections.length, 2, "the customer can use the shared connection");
  assert.deepEqual(problems, []); console.log("voice e2e passed");
} finally { await browser?.close(); voice.kill(); web.kill(); proxy.close(); model.close(); standIn.close(); await db.end(); rmSync(tmp, { recursive: true, force: true }); proxy.closeAllConnections(); }
