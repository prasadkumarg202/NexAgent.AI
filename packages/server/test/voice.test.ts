// Voice against the real database, HTTP and WebSockets. The agent, speech providers and Twilio's API are stand-ins.
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeStaleCalls } from "../../../apps/worker/src/jobs";
import type { AgentEvent, AgentRequest, AgentResult } from "../src/services/agent-runner";
const runner = vi.hoisted(() => ({ reply: {} as Partial<AgentResult>, calls: [] as AgentRequest[] }));
vi.mock("../src/services/agent-runner", () => ({
  runAgent: () => { throw new Error("unused"); },
  async *streamAgent(r: AgentRequest): AsyncGenerator<AgentEvent, AgentResult> { runner.calls.push(r); yield { type: "text", text: "We open at nine." }; return { status: "answered", text: "We open at nine.", sources: [], handoff: null, usage: null, latencyMs: 1, ...runner.reply }; },
}));
import { asTenant, asUser, closeDb, closeEvents, closeRedis, config, handle } from "../src/index";
import { wav } from "../src/voice/audio";
import { voiceServer, type VoiceServer } from "../src/voice/server";
import { placeCall, twilioSignature } from "../src/voice/twilio";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), redis = new Redis(process.env.REDIS_URL!);
const H = "http://localhost:3000", PW = "correct-horse-battery", SID = "AC" + "a".repeat(32), TOKEN = "f".repeat(32);
async function call(method: string, path: string, as?: string, body?: unknown) {
  const r = await handle(new Request(H + "/api/v1" + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { host: "localhost:3000", origin: H, ...(as ? { cookie: "aos=" + as } : {}) } }));
  return { status: r.status, body: await r.json().catch(() => null) as any, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); expect(r.status, `${a[0]} ${a[1]} ${JSON.stringify(r.body)}`).toBe(200); return r.body; };
const join = async (url: string) => (await call("POST", "/auth/accept-invite", undefined, { token: new URL(url).searchParams.get("token"), fullName: "Some Person", password: PW })).cookie!;
const one = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows[0];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => Promise<T | undefined | false>): Promise<T> { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await wait(30); } throw new Error("timed out"); }

const base = { enabled: true, language: "en", greeting: "Hello, clinic.", sttConnectionId: "", sttModel: "", ttsConnectionId: "", ttsModel: "", voice: "af_heart", speed: 1, endSilenceMs: 300, maxCallSeconds: 60, transferNumber: "+919800000001", callFrom: "00:00", callUntil: "23:59", timezone: "Asia/Kolkata" };
interface Side { agency: string; own: string; org: string; boss: string; staff: string; agent: string; conn: string; number: string; e164: string }
let A: Side, B: Side, root: string, speech: Server, voice: VoiceServer, port: number; const heard: string[] = [];
let speechDown = false;
async function side(n: string, e164: string): Promise<Side> {
  const platform = await one("select id from organizations where type='platform'"), plan = await one("select id from pricing_plans where owner_org_id=$1 limit 1", [platform.id]);
  const ag = await ok("POST", "/agencies", root, { name: `Voice Agency ${n}`, slug: `voice-${n}`, contactEmail: `c@v${n}.test`, adminEmail: `own@v${n}.test`, planId: plan.id, interval: "month" }), own = await join(ag.inviteUrl);
  const p = await ok("POST", `/orgs/${ag.id}/plans`, own, { name: "Care", description: "", monthlyMinor: 100, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} });
  const cu = await ok("POST", `/agencies/${ag.id}/customers`, own, { name: `Clinic ${n}`, slug: `clinic-${n}`, contactEmail: `s@v${n}.test`, adminEmail: `boss@v${n}.test`, planId: p.id, interval: "month" }), boss = await join(cu.inviteUrl);
  const staff = await join((await ok("POST", `/orgs/${cu.id}/invitations`, boss, { email: `staff@v${n}.test`, role: "customer_employee" })).inviteUrl);
  // Plans that don't mention voice include none, so give both levels some minutes.
  await owner.query("update subscriptions set limits = limits || '{\"voiceMinutesPerMonth\": 100}' where subscriber_org_id in ($1,$2)", [ag.id, cu.id]);
  const agent = (await one("insert into ai_agents (org_id, name, type, draft) values ($1,$2,'voice_receptionist','{}') returning id", [cu.id, `Desk ${n}`])).id;
  const v = (await one("insert into agent_versions (agent_id, org_id, number, config) values ($1,$2,1,'{}') returning id", [agent, cu.id])).id;
  await owner.query("update ai_agents set status='published', published_version_id=$2 where id=$1", [agent, v]);
  await ok("PUT", `/agents/${agent}/voice`, boss, base);
  const conn = (await ok("POST", `/orgs/${cu.id}/voice/connections`, boss, { kind: "twilio", name: "Our Twilio", accountId: SID, secret: TOKEN })).id;
  const num = await ok("POST", `/orgs/${cu.id}/voice/numbers`, boss, { agentId: agent, e164, carrier: "twilio", connectionId: conn });
  expect(num.setupUrl).toBe(`${H}/voice/twilio/${num.id}/incoming`);
  return { agency: ag.id, own, org: cu.id, boss, staff, agent, conn, number: num.id, e164 };
}

beforeAll(async () => {
  speech = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const c of req) parts.push(c as Buffer);
    if (speechDown) { res.writeHead(503); return res.end(); }
    if (req.url === "/v1/audio/speech") { heard.push(JSON.parse(Buffer.concat(parts).toString()).input); res.writeHead(200); return res.end(wav(new Int16Array(24000 * 0.1).fill(3000), 24000)); }
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: "When do you open?" }));
  });
  await new Promise<void>((r) => speech.listen(0, "127.0.0.1", r));
  process.env.SPEECH_URL = `http://127.0.0.1:${(speech.address() as AddressInfo).port}/v1`; expect(config().SPEECH_URL).toBe(process.env.SPEECH_URL);
  voice = voiceServer({ maxCalls: 3 }); await new Promise<void>((r) => voice.http.listen(0, "127.0.0.1", r)); port = (voice.http.address() as AddressInfo).port;
  root = (await call("POST", "/auth/login", undefined, { email: "root@example.com", password: PW })).cookie!;
  A = await side("a", "+912212345678"); B = await side("b", "+912287654321");
});
beforeEach(async () => { await redis.flushall(); runner.reply = {}; runner.calls.length = 0; heard.length = 0; speechDown = false; });
afterAll(async () => { await voice.close(); speech.close(); await closeEvents(); await closeDb(); await closeRedis(); await owner.end(); redis.disconnect(); });

const loud = (ms: number, rate: number) => Int16Array.from({ length: (rate * ms) / 1000 }, (_, i) => 8000 * Math.sin(i / 4));
interface Peer { ws: WebSocket; text: any[]; audio: number; closed: Promise<number> }
function peer(path: string, headers: Record<string, string> = {}): Promise<Peer> {
  return new Promise((yes, no) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers }), p: Peer = { ws, text: [], audio: 0, closed: new Promise((r) => ws.on("close", r)) };
    ws.on("message", (d, bin) => { if (bin) p.audio += (d as Buffer).length; else { const j = JSON.parse(d.toString()); p.text.push(j); if (j.event === "media") p.audio += Buffer.from(j.media.payload, "base64").length; } });
    ws.on("open", () => yes(p)); ws.on("unexpected-response", (_q, r) => no(new Error(String(r.statusCode)))); ws.on("error", no);
  });
}
const pcm = (p: Int16Array) => Buffer.from(p.buffer, p.byteOffset, p.byteLength);
const talk = (p: Peer) => { for (const x of [loud(300, 16000), new Int16Array(16000 * 0.4)]) for (let i = 0; i < x.length; i += 1600) p.ws.send(pcm(x.slice(i, i + 1600))); };
async function browser(s: Side) { const t = await ok("POST", `/agents/${s.agent}/voice/browser-call`, s.boss); const p = await peer("/voice/browser"); p.ws.send(JSON.stringify({ type: "start", ticket: t.ticket })); return { id: t.id as string, ticket: t.ticket as string, p }; }
const row = (id: string) => one("select * from voice_calls where id = $1", [id]);
const ended = (id: string) => until(async () => { const r = await row(id); return r.ended_at && r; });

let calls = 0; const newSid = () => "CA" + (++calls).toString(16).padStart(32, "0");
async function hook(s: Side, action: string, form: Record<string, string>, o: { query?: string; token?: string; signature?: string } = {}) {
  const path = `/voice/twilio/${s.number}/${action}${o.query ?? ""}`, f = { AccountSid: SID, From: "+919876543210", To: s.e164, ...form };
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: new URLSearchParams(f), headers: { "x-twilio-signature": o.signature ?? twilioSignature(o.token ?? TOKEN, H + path, f) } });
  return { status: r.status, body: await r.text() };
}
const ticketIn = (xml: string) => /name="ticket" value="([^"]+)"/.exec(xml)?.[1];

describe("tenant isolation", () => {
  it("gives another customer or agency nothing, on every voice route", async () => {
    const consent = (await ok("POST", `/orgs/${A.org}/voice/consents`, A.boss, { phone: "+919811111111", person: "Asha", purpose: "Appointment reminders", evidence: "Signed form 12", givenAt: "2026-01-02" })).id, c = await browser(A); c.p.ws.close(); await ended(c.id);
    const tries: [string, string, unknown?][] = [["GET", `/orgs/${A.org}/voice`], ["GET", `/orgs/${A.org}/voice/calls`], ["GET", `/voice-calls/${c.id}`], ["GET", `/agents/${A.agent}/voice`], ["PUT", `/agents/${A.agent}/voice`, base], ["POST", `/agents/${A.agent}/voice/browser-call`],
      ["GET", `/orgs/${A.org}/voice/connections`], ["POST", `/orgs/${A.org}/voice/connections`, { kind: "groq", name: "Planted", secret: "x".repeat(20) }], ["DELETE", `/voice-connections/${A.conn}`], ["POST", `/orgs/${A.org}/voice/numbers`, { agentId: A.agent, e164: "+912200000000", carrier: "exotel" }],
      ["DELETE", `/voice-numbers/${A.number}`], ["POST", `/orgs/${A.org}/voice/consents`, { phone: "+919822222222", person: "Evil", purpose: "Anything", evidence: "None at all", givenAt: "2026-01-02" }], ["DELETE", `/voice-consents/${consent}`], ["POST", `/orgs/${A.org}/voice/calls`, { numberId: A.number, consentId: consent }]];
    for (const who of [B.boss, B.own]) for (const [m, p, b] of tries) expect([403, 404], `${m} ${p}`).toContain((await call(m, p, who, b)).status);
    // Their own account, with someone else's parts in it.
    for (const [p, b] of [[`/orgs/${B.org}/voice/numbers`, { agentId: A.agent, e164: "+912200000001", carrier: "exotel" }], [`/orgs/${B.org}/voice/numbers`, { agentId: B.agent, e164: "+912200000001", carrier: "twilio", connectionId: A.conn }], [`/orgs/${B.org}/voice/calls`, { numberId: A.number, consentId: consent }], [`/orgs/${B.org}/voice/calls`, { numberId: B.number, consentId: consent }]] as const) expect([404, 422]).toContain((await call("POST", p, B.boss, b)).status);
  });
  it("holds in the database with no application code in front", async () => {
    const b = (await one("select user_id from memberships where org_id=$1 limit 1", [B.org])).user_id;
    for (const t of ["voice_settings", "voice_numbers", "voice_consents", "voice_calls"]) {
      const cols = t === "voice_settings" || t === "voice_consents" ? "org_id" : "id, org_id";
      expect((await asUser(b, (tx) => tx.q(`select ${cols} from ${t}`))).every((r) => r.org_id === B.org), t).toBe(true);
      if (t !== "voice_consents") expect((await asTenant(B.org, (tx) => tx.q(`select org_id from ${t}`))).every((r) => r.org_id === B.org), t).toBe(true);
    }
    expect(await asTenant(B.org, (tx) => tx.q("select * from app.tenant_voice_connection($1)", [A.conn]))).toEqual([]);
    await expect(asUser(b, (tx) => tx.q("select secret_encrypted from voice_connections"))).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(b, (tx) => tx.q("select ticket_hash from voice_calls"))).rejects.toMatchObject({ code: "42501" });
    await expect(asTenant(B.org, (tx) => tx.q("insert into voice_calls (org_id, agent_id, channel, direction) values ($1,$2,'browser','inbound')", [A.org, A.agent]))).rejects.toMatchObject({ code: "42501" });
  });
  it("lets an agency share a connection with its own customers only", async () => {
    const id = (await ok("POST", `/orgs/${A.agency}/voice/connections`, A.own, { kind: "sarvam", name: "Shared Sarvam", secret: "sarvam-key-1234567890", shared: true })).id, set = { ...base, language: "te", ttsConnectionId: id, sttConnectionId: id, voice: "priya" };
    await ok("PUT", `/agents/${A.agent}/voice`, A.boss, set); expect((await call("PUT", `/agents/${B.agent}/voice`, B.boss, set)).status).toBe(422);
    expect((await ok("GET", `/orgs/${B.org}/voice`, B.boss)).connections.map((c: any) => c.name)).toEqual(["Our Twilio"]);
    await ok("PUT", `/agents/${A.agent}/voice`, A.boss, base);
  });
  it("lets staff look but not change, and never shows a key again", async () => {
    await ok("GET", `/orgs/${A.org}/voice`, A.staff); expect((await call("PUT", `/agents/${A.agent}/voice`, A.staff, base)).status).toBe(403); expect((await call("GET", `/orgs/${A.org}/voice/connections`, A.staff)).status).toBe(403);
    const t = JSON.stringify([await ok("GET", `/orgs/${A.org}/voice/connections`, A.boss), await ok("GET", `/orgs/${A.org}/voice`, A.boss)]); expect(t).not.toContain(TOKEN); expect(t).not.toContain("v1:");
  });
});

describe("browser calls", () => {
  it("greets, listens, answers, stores the transcript and bills the seconds once", async () => {
    const c = await browser(A); await until(async () => c.p.audio > 0); await wait(150); talk(c.p);
    await until(async () => c.p.text.some((t) => t.type === "transcript" && t.role === "agent" && t.text.includes("nine"))); await wait(50); c.p.ws.close();
    const r = await ended(c.id); expect(r).toMatchObject({ status: "completed", outcome: "answered", end_reason: "caller_hung_up", turns: 1, org_id: A.org });
    const d = await ok("GET", `/voice-calls/${c.id}`, A.boss); expect(d.transcript.map((m: any) => `${m.role}:${m.content}`)).toEqual(["agent:Hello, clinic.", "visitor:When do you open?", "agent:We open at nine."]);
    expect(runner.calls[0]).toMatchObject({ orgId: A.org, agentId: A.agent, channel: "voice", history: [{ role: "user", content: "When do you open?" }] });
    const u = (await owner.query("select * from usage_records where event_key = $1", [`voice:${c.id}`])).rows; expect(u).toHaveLength(1); expect(u[0]).toMatchObject({ customer_id: A.org, source: "voice", voice_seconds: r.duration_seconds });
    expect((await one("select status, channel from conversations where id=$1", [r.conversation_id]))).toEqual({ status: "resolved", channel: "voice" });
  });
  it("accepts a ticket once, and not after it expires", async () => {
    const c = await browser(A); await until(async () => c.p.audio > 0);
    const again = await peer("/voice/browser"); again.ws.send(JSON.stringify({ type: "start", ticket: c.ticket })); expect(await again.closed).toBe(1008); c.p.ws.close(); await ended(c.id);
    const t = await ok("POST", `/agents/${A.agent}/voice/browser-call`, A.boss); await owner.query("update voice_calls set ticket_expires_at = now() - interval '1 second' where id = $1", [t.id]);
    const late = await peer("/voice/browser"); late.ws.send(JSON.stringify({ type: "start", ticket: t.ticket })); expect(await late.closed).toBe(1008);
  });
  it("doesn't bill a call where the agent never answered", async () => {
    runner.reply = { status: "failed" }; const c = await browser(A); await until(async () => c.p.audio > 0); await wait(150); talk(c.p); await c.p.closed;
    expect(await ended(c.id)).toMatchObject({ status: "failed", end_reason: "agent_unavailable" }); expect(await one("select 1 from usage_records where event_key=$1", [`voice:${c.id}`])).toBeUndefined();
  });
  it("refuses a call when the plan's minutes are used up, the account is suspended or voice is off", async () => {
    const refused = async () => { const c = await browser(A); expect(await c.p.closed).toBe(1011); return (await ended(c.id)).end_reason; };
    await owner.query("update subscriptions set limits = limits || '{\"voiceMinutesPerMonth\": 0}' where subscriber_org_id = $1", [A.org]); expect(await refused()).toBe("voice_limit"); await owner.query("update subscriptions set limits = limits || '{\"voiceMinutesPerMonth\": 100}' where subscriber_org_id = $1", [A.org]);
    const t = await ok("POST", `/agents/${A.agent}/voice/browser-call`, A.boss); await owner.query("update organizations set status='suspended' where id=$1", [A.org]);
    const p = await peer("/voice/browser"); p.ws.send(JSON.stringify({ type: "start", ticket: t.ticket })); expect(await p.closed).toBeGreaterThan(1000); expect(p.audio).toBe(0); await owner.query("update organizations set status='active' where id=$1", [A.org]);
    await ok("PUT", `/agents/${A.agent}/voice`, A.boss, { ...base, enabled: false }); expect((await call("POST", `/agents/${A.agent}/voice/browser-call`, A.boss)).body.error.code).toBe("voice_off"); await ok("PUT", `/agents/${A.agent}/voice`, A.boss, base);
  });
  it("ends honestly when speech is down, turns away calls past the limit, and drops audio floods", async () => {
    speechDown = true; const d = await browser(A); await d.p.closed; expect((await ended(d.id)).end_reason).toBe("speech_error"); speechDown = false;
    const three = await Promise.all([browser(A), browser(A), browser(B)]); await until(async () => voice.active() === 3); await expect(peer("/voice/browser")).rejects.toThrow("503");
    expect((await hook(A, "incoming", { CallSid: newSid() })).body).toContain("<Reject");
    for (let i = 0; i < 14; i++) three[0]!.p.ws.send(Buffer.alloc(32000)); expect(await three[0]!.p.closed).toBe(1008); three[1]!.p.ws.close(); three[2]!.p.ws.close(); await until(async () => voice.active() === 0);
  });
});

describe("Twilio", () => {
  it("refuses a missing, wrong or borrowed signature", async () => {
    for (const o of [{ signature: "" }, { signature: "nonsense" }, { token: "e".repeat(32) }]) expect((await hook(A, "incoming", { CallSid: newSid() }, o)).status).toBe(403);
    const f = { AccountSid: SID, CallSid: newSid() }, path = `/voice/twilio/${B.number}/incoming`, r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: new URLSearchParams(f), headers: { "x-twilio-signature": twilioSignature(TOKEN, `${H}/voice/twilio/${A.number}/incoming`, f) } });
    expect(r.status).toBe(403); expect((await one("select count(*)::int n from voice_calls where channel='twilio'")).n).toBe(0);
  });
  it("runs an inbound call over a stream, then puts the caller through", async () => {
    runner.reply = { handoff: { reason: "Asked for a person" } }; const CallSid = newSid(), first = await hook(A, "incoming", { CallSid }), second = await hook(A, "incoming", { CallSid });
    expect(second.body).toContain(`<Stream url="ws://localhost:3000/voice/twilio/stream">`); expect((await owner.query("select 1 from voice_calls where provider_call_id=$1", [CallSid])).rowCount).toBe(1);
    const old = await peer("/voice/twilio/stream"); old.ws.send(JSON.stringify({ event: "start", streamSid: "MZ0", start: { customParameters: { ticket: ticketIn(first.body) } } })); expect(await old.closed).toBe(1008);
    const p = await peer("/voice/twilio/stream"); p.ws.send(JSON.stringify({ event: "connected" })); p.ws.send(JSON.stringify({ event: "start", streamSid: "MZ1", start: { customParameters: { ticket: ticketIn(second.body) } } }));
    await until(async () => p.audio > 0); await wait(150);
    const say = (b: Buffer) => { for (let i = 0; i < b.length; i += 160) p.ws.send(JSON.stringify({ event: "media", streamSid: "MZ1", media: { payload: b.subarray(i, i + 160).toString("base64") } })); };
    say(Buffer.from(Array.from({ length: 2400 }, (_, i) => (i % 16 < 8 ? 0x90 : 0x10)))); say(Buffer.alloc(3200, 0xff)); expect(await p.closed).toBe(1000);
    expect(p.text.every((t) => t.streamSid === "MZ1" && ["media", "clear"].includes(t.event))).toBe(true);
    const r = await one("select * from voice_calls where provider_call_id=$1", [CallSid]); expect(r).toMatchObject({ status: "completed", outcome: "transferred", from_number: "+919876543210" });
    expect((await one("select status from conversations where id=$1", [r.conversation_id])).status).toBe("waiting"); expect((await hook(A, "after", { CallSid })).body).toContain("<Dial>+919800000001</Dial>");
    expect((await hook(A, "incoming", { CallSid })).body).toContain("<Reject");
  });
  it("needs live consent for that number, inside calling hours, before it calls anyone", async () => {
    const consent = (await ok("POST", `/orgs/${A.org}/voice/consents`, A.boss, { phone: "+91 98333 33333", person: "Ravi", purpose: "Appointment reminders", evidence: "Website form 88", givenAt: "2026-01-02" })).id, ask = () => call("POST", `/orgs/${A.org}/voice/calls`, A.boss, { numberId: A.number, consentId: consent });
    const real = globalThis.fetch, sent: { url: string; body: URLSearchParams }[] = []; let sid = "";
    vi.stubGlobal("fetch", async (u: any, i: any) => { if (!String(u).startsWith("https://api.twilio.com")) return real(u, i); sent.push({ url: String(u), body: i.body }); return sid ? Response.json({ sid }) : Response.json({ code: 21215 }, { status: 400 }); });
    try {
      await ok("PUT", `/agents/${A.agent}/voice`, A.boss, { ...base, callFrom: "03:00", callUntil: "03:01" }); expect((await ask()).body.error.code).toBe("outside_hours"); await ok("PUT", `/agents/${A.agent}/voice`, A.boss, base);
      const bad = await ask(); expect((await ended(bad.body.id)).end_reason).toBe("carrier_error_21215");
      sid = newSid(); const good = (await ask()).body.id; await until(async () => (await row(good)).provider_call_id); expect(sent).toHaveLength(2);
      expect(Object.fromEntries(sent[1]!.body)).toMatchObject({ To: "+919833333333", From: A.e164, Url: `${H}/voice/twilio/${A.number}/incoming?call=${good}` });
      await placeCall(A.org, good); expect(sent).toHaveLength(2); // a repeat doesn't ring twice
      expect(ticketIn((await hook(A, "incoming", { CallSid: sid }, { query: `?call=${good}` })).body)).toBeTruthy();
      for (let i = 0; i < 2; i++) expect((await hook(A, "status", { CallSid: sid, CallStatus: "no-answer" }, { query: `?call=${good}` })).status).toBe(204); expect((await row(good)).status).toBe("no_answer");
      await ok("DELETE", `/voice-consents/${consent}`, A.boss); expect((await ask()).status).toBe(404);
      const u = (await one("select user_id from memberships where org_id=$1 limit 1", [A.org])).user_id;
      await expect(asUser(u, (tx) => tx.q("insert into voice_calls (org_id, agent_id, number_id, consent_id, channel, direction, to_number, created_by) values ($1,$2,$3,$4,'twilio','outbound','+919833333333',$5)", [A.org, A.agent, A.number, consent, u]))).rejects.toThrow("no_consent");
      expect(sent).toHaveLength(2);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("Exotel", () => {
  it("lets in only the number's own password, and counts a call once", async () => {
    const n = await ok("POST", `/orgs/${A.org}/voice/numbers`, A.boss, { agentId: A.agent, e164: "+918012345678", carrier: "exotel" }), u = new URL(n.setupUrl), auth = (id: string, s: string) => ({ authorization: "Basic " + Buffer.from(`${id}:${s}`).toString("base64") });
    for (const h of [{}, auth(n.id, "wrong"), auth(A.number, u.password)]) await expect(peer("/voice/exotel", h as any)).rejects.toThrow("401");
    const start = { event: "start", stream_sid: "s1", start: { stream_sid: "s1", call_sid: "exo-1", from: "09876543210", to: "08012345678" } }, p = await peer("/voice/exotel", auth(n.id, u.password)); p.ws.send(JSON.stringify(start)); await until(async () => p.audio > 0);
    const m = p.text.find((t) => t.event === "media"); expect(m.stream_sid).toBe("s1"); expect(Buffer.from(m.media.payload, "base64").length % 320).toBe(0);
    const twice = await peer("/voice/exotel", auth(n.id, u.password)); twice.ws.send(JSON.stringify(start)); expect(await twice.closed).toBe(1008);
    p.ws.send(JSON.stringify({ event: "stop", stream_sid: "s1", stop: { call_sid: "exo-1" } })); await p.closed; const r = await one("select * from voice_calls where provider_call_id='exo-1'"); expect(r).toMatchObject({ status: "completed", outcome: "no_reply", turns: 0 });
    await ok("DELETE", `/voice-numbers/${n.id}`, A.boss); await expect(peer("/voice/exotel", auth(n.id, u.password))).rejects.toThrow("401");
  });
});

describe("an agency's own domain", () => {
  it("shows its phone address on that domain, and accepts Twilio there", async () => {
    await owner.query("insert into custom_domains (org_id, hostname, kind, token, status, verified_at) select parent_id, 'calls.coastal.test', 'portal', 'x', 'verified', now() from organizations where id = $1", [A.org]);
    const n = (await ok("GET", `/orgs/${A.org}/voice`, A.boss)).numbers.find((x: any) => x.id === A.number), host = "calls.coastal.test" + H.replace(/^https?:\/\/[^:/]*/, ""), at = H.split("//")[0] + "//" + host, path = `/voice/twilio/${A.number}/incoming`; expect(n.webhookUrl).toBe(at + path);
    const send = (signed: string) => new Promise<{ status: number; body: string }>((done) => { const f = { AccountSid: SID, CallSid: newSid(), From: "+919876543210" }, r = request({ port, path, method: "POST", headers: { host, "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, signed + path, f) } }, async (x) => { let body = ""; for await (const c of x) body += c; done({ status: x.statusCode!, body }); }); r.end(new URLSearchParams(f).toString()); });
    const good = await send(at); expect(good.body).toContain(host + "/voice/twilio/stream"); expect((await send("https://other.test")).status).toBe(403);
  });
});

describe("clean-up", () => {
  it("closes calls that were lost and leaves the rest", async () => {
    const add = async (status: string, age: string) => (await owner.query(`insert into voice_calls (org_id, agent_id, channel, direction, status, created_at, started_at) values ($1,$2,'browser','inbound',$3, now() - $4::interval, case when $3 = 'in_progress' then now() - $4::interval end) returning id`, [A.org, A.agent, status, age])).rows[0].id as string;
    const old = [await add("ringing", "11 minutes"), await add("in_progress", "3 hours")], live = [await add("ringing", "5 minutes"), await add("in_progress", "50 minutes")], w = new pg.Pool({ connectionString: process.env.DATABASE_URL_WORKER });
    await closeStaleCalls(w); await w.end();
    for (const id of old) expect(await row(id)).toMatchObject({ status: "failed", end_reason: "lost" }); for (const id of live) expect((await row(id)).ended_at).toBeNull();
  });
});
