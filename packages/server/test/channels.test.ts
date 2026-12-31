import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import pg from "pg";
import { Redis } from "ioredis";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRequest, AgentResult } from "../src/services/agent-runner";
const runner = vi.hoisted(() => ({ run: null as unknown as (r: AgentRequest) => Promise<Partial<AgentResult>>, calls: [] as AgentRequest[] }));
vi.mock("../src/services/agent-runner", async (original) => ({
  ...(await original<object>()),
  runAgent: async (r: AgentRequest) => { runner.calls.push(r); return { status: "answered", sources: [], handoff: null, usage: null, latencyMs: 1, ...(await runner.run(r)) }; },
}));
import { asPublic, asTenant, asUser, chat, closeDb, closeEvents, closeRedis, handle, openConversation } from "../src/index";
import * as mail from "../src/channels/mail";
import * as meta from "../src/channels/meta";
import { receive } from "../src/channels/store";
import { readAnswer, verified } from "../src/services/triage";
import { moveRuns, startRuns } from "../src/services/workflow-dispatch";
import { defaults, type NodeType } from "../src/index";
import * as jobs from "../../../apps/worker/src/channels";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), work = new pg.Pool({ connectionString: process.env.DATABASE_URL_WORKER });
const redis = new Redis(process.env.REDIS_URL!);
const H = "http://localhost:3000", PW = "correct-horse-battery", SECRET = "a".repeat(32), TOKEN = "EAAtoken-for-tests-1234567890";
async function call(method: string, path: string, o: { as?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
  const r = await handle(new Request(H + "/api/v1" + path, { method, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)), headers: { host: "localhost:3000", ...(method === "GET" || o.raw ? {} : { origin: H }), ...(o.as ? { cookie: "aos=" + o.as } : {}), ...o.headers } }));
  const t = await r.text();
  return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(t) : t, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); expect(r.status, `${a[0]} ${a[1]} ${JSON.stringify(r.body)}`).toBe(200); return r.body; };
const join = async (url: string, fullName: string) => (await call("POST", "/auth/accept-invite", { body: { token: new URL(url).searchParams.get("token"), fullName, password: PW } })).cookie!;
const rows = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows, one = async (sql: string, p: unknown[] = []) => (await rows(sql, p))[0];

// ---- a stand-in for Meta. It checks what we send the way Meta does, and can be told to fail.
const graph = { calls: [] as { method: string; path: string; body: any }[], fail: null as null | ((path: string, body: any) => { status: number; body?: object; drop?: boolean } | null), n: 0, templates: [] as object[], media: Buffer.alloc(0) as Buffer };
let http: Server, smtp: SMTPServer; const letters: { to: string[]; raw: string }[] = []; let smtpSays: null | { code: number; text: string } = null;
interface Side { org: string; agency: string; boss: string; staff: string; agent: string; wa: string; phone: string; mailbox: string }
let A: Side, B: Side, root: string;

async function side(n: string, phone: string): Promise<Side> {
  const platform = await one("select id from organizations where type='platform'"), plan = await one("select id from pricing_plans where owner_org_id=$1 limit 1", [platform.id]);
  const ag = await ok("POST", "/agencies", { as: root, body: { name: `Agency ${n}`, slug: `ch-${n}`, contactEmail: `c@${n}.test`, adminEmail: `own@ch${n}.test`, planId: plan.id, interval: "month" } }), own = await join(ag.inviteUrl, "Olga Owner");
  const p = await ok("POST", `/orgs/${ag.id}/plans`, { as: own, body: { name: "Care", description: "", monthlyMinor: 100, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} } });
  const cu = await ok("POST", `/agencies/${ag.id}/customers`, { as: own, body: { name: `Shop ${n}`, slug: `chshop-${n}`, contactEmail: `s@${n}.test`, adminEmail: `boss@ch${n}.test`, planId: p.id, interval: "month" } }), boss = await join(cu.inviteUrl, "Bina Boss");
  const staff = await join((await ok("POST", `/orgs/${cu.id}/invitations`, { as: boss, body: { email: `staff@ch${n}.test`, role: "customer_employee" } })).inviteUrl, "Sam Staff");
  const agent = (await one("insert into ai_agents (org_id, name, type, draft) values ($1,'Bot','website_chatbot','{}') returning id", [cu.id])).id;
  const v = await one("insert into agent_versions (agent_id, org_id, number, config) values ($1,$2,1,$3) returning id", [agent, cu.id, { instructions: "You answer questions for our shop." }]);
  await owner.query("update ai_agents set status='published', published_version_id=$2 where id=$1", [agent, v.id]);
  const wa = (await ok("POST", `/orgs/${cu.id}/channels/whatsapp`, { as: boss, body: { name: "Front desk", agentId: agent, phoneNumberId: phone, wabaId: "10000" + phone, accessToken: TOKEN, appSecret: SECRET } })).id;
  const mailbox = (await one("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted, status) values ($1,$2,'email','Help desk',$3,$3,$4,'connected') returning id", [cu.id, agent, `help@${n}.test`, (await import("../src/crypto")).encryptSecret(cu.id, '{"password":"pw"}')])).id;
  await owner.query("insert into email_accounts (connection_id, org_id, username, imap_host, imap_port, smtp_host, smtp_port, sort_messages, uid_validity, last_uid) values ($1,$2,'help','imap.x.test',993,'smtp.x.test',465,false,1,0)", [mailbox, cu.id]);
  return { org: cu.id, agency: ag.id, boss, staff, agent, wa, phone, mailbox };
}
let serial = 0;
const text = (from: string, body: string, x: object = {}) => ({ from, id: `wamid.in${++serial}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body }, ...x });
const payload = (s: Side, v: object) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: s.phone }, ...v } }] }] });
const sign = (raw: string, secret = SECRET) => ({ "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(raw).digest("hex") });
const hook = (s: Side, v: object, secret = SECRET) => { const raw = JSON.stringify(payload(s, v)); return call("POST", `/webhooks/whatsapp/${s.wa}`, { raw, headers: sign(raw, secret) }); };
/** Everything the worker would do in the next seconds. */
const settle = async () => { await jobs.processEvents(work); await jobs.answerWaiting(work); await jobs.answersIdle(); await jobs.sendQueued(work); };
async function says(s: Side, from: string, body: string, x: object = {}) { const m = text(from, body, x); expect((await hook(s, { contacts: [{ profile: { name: "Asha" }, wa_id: from }], messages: [m] })).status).toBe(200); await settle(); return m; }
const chatOf = async (phone: string) => (await one("select c.* from conversations c join channel_contacts t on t.visitor_id=c.visitor_id where t.address=$1 order by c.created_at desc limit 1", [phone]));
const said = async (id: string) => (await rows("select role, content from messages where conversation_id=$1 order by seq", [id])).map((m) => `${m.role}:${m.content}`);
const sent = () => graph.calls.filter((c) => c.path.endsWith("/messages") && c.body?.type).map((c) => c.body);
const from = (() => { let n = 919800000000; return () => String(++n); })();
const code = (p: Promise<unknown>) => p.then((r) => (r as unknown[]).length, (e) => e.message.length < 25 ? e.message : e.code);

beforeAll(async () => {
  http = createServer(async (q, r) => {
    let raw = ""; for await (const c of q) raw += c;
    const u = new URL(q.url!, "http://x"), path = u.pathname.replace("/v26.0/", ""), body = raw ? JSON.parse(raw) : undefined, port = (http.address() as any).port;
    const json = (s: number, b: object) => { r.statusCode = s; r.setHeader("content-type", "application/json"); r.end(JSON.stringify(b)); };
    if (path === "/file") return q.headers.authorization === `Bearer ${TOKEN}` ? r.end(graph.media) : json(401, {});
    graph.calls.push({ method: q.method!, path, body });
    if (u.searchParams.get("appsecret_proof") !== createHmac("sha256", SECRET).update(q.headers.authorization!.slice(7)).digest("hex")) return json(400, { error: { code: 100, message: "Invalid appsecret_proof provided in the API argument" } });
    if (q.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: { code: 190, message: "expired" } });
    const f = graph.fail?.(path, body); if (f) { if (f.drop) return void q.socket.destroy(); return json(f.status, f.body ?? {}); }
    if (path.endsWith("/phone_numbers")) return json(200, { data: [{ id: path.slice(5, -14) }] });
    if (path.endsWith("/message_templates")) return q.method === "POST" ? json(200, { id: "9", status: "PENDING" }) : json(200, { data: graph.templates });
    if (path.endsWith("/messages")) return json(200, body.status ? { success: true } : { messages: [{ id: `wamid.out${++graph.n}` }] });
    if (path.startsWith("media")) return json(200, { url: `http://127.0.0.1:${port}/file`, mime_type: "image/png", file_size: graph.media.length });
    if (q.method === "POST" && body?.webhook_configuration?.override_callback_uri) {
      // Meta checks the address before it answers.
      const id = body.webhook_configuration.override_callback_uri.split("/").at(-1), t = await call("GET", `/webhooks/whatsapp/${id}?hub.mode=subscribe&hub.verify_token=${body.webhook_configuration.verify_token}&hub.challenge=42`);
      return t.body === "42" ? json(200, { success: true }) : json(400, { error: { code: 100, message: "callback failed" } });
    }
    return json(200, { success: true, display_phone_number: `+91 98765 ${path.slice(-5)}`, verified_name: "Shop", quality_rating: "GREEN", status: "CONNECTED" });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r)); process.env.META_GRAPH_URL = `http://127.0.0.1:${(http.address() as any).port}/v26.0`;
  smtp = new SMTPServer({ secure: true, onAuth: (a, _s, cb) => (a.password === "pw" ? cb(null, { user: "u" }) : cb(Object.assign(new Error("no"), { responseCode: 535 }))),
    onData(s, session, cb) { let raw = ""; s.on("data", (c) => (raw += c)); s.on("end", () => { if (smtpSays) return cb(Object.assign(new Error(smtpSays.text), { responseCode: smtpSays.code })); letters.push({ to: session.envelope.rcptTo.map((x) => x.address), raw }); cb(); }); } });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  Object.assign(mail.net, { resolve: async () => ["127.0.0.1"], allowed: () => true, tls: { rejectUnauthorized: false }, smtpPort: (smtp.server.address() as any).port });
  root = (await call("POST", "/auth/login", { body: { email: "root@example.com", password: PW } })).cookie!;
  A = await side("a", "555000001"); B = await side("b", "555000002");
});
beforeEach(async () => { await redis.flushall(); runner.calls.length = 0; graph.calls.length = 0; graph.fail = null; letters.length = 0; smtpSays = null; runner.run = async (r) => ({ text: "Echo: " + r.history.at(-1)!.content }); });
afterAll(async () => { await jobs.answersIdle(); await chat.agentsIdle(); await closeEvents(); await closeDb(); await closeRedis(); await owner.end(); await work.end(); redis.disconnect(); http.closeAllConnections(); http.close(); smtp.close(); });

describe("WhatsApp set-up", () => {
  it("connects a number after Meta has checked everything, and never shows the secrets", async () => {
    const c = await ok("GET", `/channels/${A.wa}`, { as: A.boss });
    expect(c).toMatchObject({ status: "connected", address: "+919876500001", whatsapp: { verified_name: "Shop", callbackUrl: `http://localhost:3000/api/v1/webhooks/whatsapp/${A.wa}` } });
    expect(JSON.stringify([c, await ok("GET", `/orgs/${A.org}/channels`, { as: A.boss })])).not.toMatch(new RegExp(`${TOKEN}|${SECRET}|v1:|secret_encrypted`));
    expect((await one("select secret_encrypted s from channel_connections where id=$1", [A.wa])).s).toMatch(/^v1:/);
    expect((await ok("GET", `/channels/${A.wa}`, { as: A.staff })).whatsapp.verify_token).toBeNull();
  });
  it("says which detail is wrong", async () => {
    const good = { name: "Second", agentId: A.agent, phoneNumberId: "555000009", wabaId: "10000555000009", accessToken: TOKEN, appSecret: SECRET }, go = (x: object, as = A.boss) => call("POST", `/orgs/${A.org}/channels/whatsapp`, { as, body: { ...good, ...x } });
    expect((await go({ appSecret: "b".repeat(32) })).body.error.fields).toHaveProperty("appSecret");
    expect((await go({ wabaId: "10000555000008" })).body.error.fields).toHaveProperty("wabaId");
    expect((await go({ agentId: B.agent })).body.error.fields).toHaveProperty("agentId");
    expect((await go({}, A.staff)).status).toBe(403);
    expect((await go({ phoneNumberId: A.phone, wabaId: "10000" + A.phone })).body.error.code).toBe("already_connected");
  });
  it("answers Meta's check only with the right token", async () => {
    const t = (await one("select verify_token v from whatsapp_accounts where connection_id=$1", [A.wa])).v, get = (v: string, id = A.wa) => call("GET", `/webhooks/whatsapp/${id}?hub.mode=subscribe&hub.verify_token=${v}&hub.challenge=77`);
    expect((await get(t)).body).toBe("77"); expect((await get("x")).status).toBe(403); expect((await get(t, B.wa)).status).toBe(403); expect((await get(t, "nope")).status).toBe(403);
  });
});

describe("WhatsApp messages", () => {
  it("answers a message, with the chat in the inbox and delivery ticks in order", async () => {
    const n = from(), m = await says(A, n, "Are you **open**?"), c = await chatOf("+" + n);
    expect(await said(c.id)).toEqual(["visitor:Are you **open**?", "agent:Echo: Are you **open**?"]);
    expect(runner.calls[0]).toMatchObject({ orgId: A.org, channel: "whatsapp", conversationId: c.id });
    expect(sent()).toMatchObject([{ to: n, type: "text", text: { body: "Echo: Are you *open*?" } }]);
    expect(graph.calls.some((x) => x.body?.typing_indicator && x.body.message_id === m.id)).toBe(true);
    expect((await ok("GET", `/orgs/${A.org}/conversations?q=${n}`, { as: A.staff })).items[0]).toMatchObject({ id: c.id, channel: "whatsapp", visitor: "Asha" });
    const out = `wamid.out${graph.n}`, st = async (status: string, x: object = {}) => { await hook(A, { statuses: [{ id: out, status, timestamp: "1767000000", ...x }] }); await jobs.processEvents(work); return (await one("select status, error, price_category from channel_messages where external_id=$1", [out])); };
    expect((await st("read", { pricing: { category: "service", type: "regular" } })).status).toBe("read"); expect(await st("delivered")).toMatchObject({ status: "read", price_category: "service" }); expect((await st("failed", { errors: [{ code: 131026 }] })).status).toBe("read");
    expect((await ok("GET", `/conversations/${c.id}`, { as: A.staff })).deliveries).toMatchObject([{ status: "read" }]);
  });
  it("refuses a wrong signature, and keeps nothing", async () => {
    const m = text(from(), "forged"), before = (await one("select count(*)::int n from channel_events")).n;
    expect((await hook(A, { messages: [m] }, "b".repeat(32))).status).toBe(401);
    const raw = JSON.stringify(payload(A, { messages: [m] })); expect((await call("POST", `/webhooks/whatsapp/${A.wa}`, { raw })).status).toBe(401);
    expect((await one("select count(*)::int n from channel_events")).n).toBe(before);
  });
  it("stores, answers and sends a repeated webhook once", async () => {
    const n = from(), m = text(n, "Once");
    await Promise.all([1, 2, 3].map(() => hook(A, { messages: [m] }))); await settle(); await hook(A, { messages: [m] }); await owner.query("delete from channel_events"); await hook(A, { messages: [m] }); await settle();
    expect(await said((await chatOf("+" + n)).id)).toEqual(["visitor:Once", "agent:Echo: Once"]); expect(sent()).toHaveLength(1); expect(runner.calls).toHaveLength(1);
  });
  it("ignores messages for another number, groups and reactions", async () => {
    const n = from(), raw = JSON.stringify(payload(B, { messages: [text(n, "wrong number")] }));
    expect((await call("POST", `/webhooks/whatsapp/${A.wa}`, { raw, headers: sign(raw) })).status).toBe(200);
    await hook(A, { messages: [text(n, "group", { group_id: "g" }), { ...text(n, ""), type: "reaction", reaction: { emoji: "x" } }] }); await settle();
    expect(await chatOf("+" + n)).toBeUndefined();
  });
  it("knows the same person by number, by Meta's id, and by both", async () => {
    const n = from(), id = `IN.${n}`;
    await says(A, n, "with both", { from_user_id: id }); await says(A, "", "hidden number", { from: undefined, from_user_id: id });
    const c = await chatOf("+" + n); expect(await said(c.id)).toContain("visitor:hidden number");
    const hid = "IN.999"; await says(A, "", "never seen", { from: undefined, from_user_id: hid });
    expect(sent().at(-1)).toMatchObject({ recipient: hid }); expect(sent().at(-1)).not.toHaveProperty("to");
  });
  it("keeps pictures, and says so when a file can't be shown", async () => {
    const n = from(); graph.media = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
    await says(A, n, "", { type: "image", text: undefined, image: { id: "media1", caption: "Is this in stock?" } });
    const c = await chatOf("+" + n); expect(await said(c.id)).toEqual(["visitor:photo", "visitor:Is this in stock?", "agent:Echo: Is this in stock?"]);
    expect((await one("select mime from message_files f join messages m on m.id=f.message_id where m.conversation_id=$1", [c.id])).mime).toBe("image/png");
    graph.media = Buffer.from("MZ not a picture"); await says(A, n, "", { type: "document", text: undefined, document: { id: "media2", filename: "run.exe" } });
    expect((await said(c.id)).at(-2)).toMatch(/couldn't be shown/);
  });
  it("tries a busy Meta again, but never repeats a message whose outcome is unknown", async () => {
    const n = from(); graph.fail = (p, b) => (b?.type ? { status: 429, body: { error: { code: 130429 } } } : null); await says(A, n, "hello");
    const c = await chatOf("+" + n), row = () => one("select message_id, status, error from channel_messages where conversation_id=$1 and direction='out' order by seq desc limit 1", [c.id]);
    expect((await row()).status).toBe("queued"); graph.fail = null; await owner.query("update channel_messages set next_attempt_at=now() where status='queued'"); await jobs.sendQueued(work); expect((await row()).status).toBe("sent");
    graph.fail = (p, b) => (b?.type ? { status: 0, drop: true } : null); await says(A, n, "again"); expect(await row()).toMatchObject({ status: "failed", error: expect.stringContaining("may or may not") });
    graph.fail = null; graph.calls.length = 0; await jobs.sendQueued(work); expect(sent()).toHaveLength(0);
    // Meta did get it: its status says so, matched by our own reference.
    await hook(A, { statuses: [{ id: "wamid.late", status: "delivered", timestamp: "1767000000", biz_opaque_callback_data: (await row()).message_id }] }); await jobs.processEvents(work); expect(await row()).toMatchObject({ status: "delivered", error: null });
  });
  it("shows a refused token on the connection, and works again with a new one", async () => {
    const n = from(); graph.fail = (p, b) => (b?.type ? { status: 401, body: { error: { code: 190 } } } : null); await says(A, n, "hi");
    expect(await ok("GET", `/channels/${A.wa}`, { as: A.boss })).toMatchObject({ status: "error", last_error: expect.stringContaining("access token") });
    graph.fail = null; expect((await call("PUT", `/channels/${A.wa}/secret`, { as: A.boss, body: { secret: "EAAwrong-token-000000000000" } })).status).toBe(422);
    await ok("PUT", `/channels/${A.wa}/secret`, { as: A.boss, body: { secret: TOKEN } }); expect((await ok("GET", `/channels/${A.wa}`, { as: A.boss })).status).toBe("connected");
    const c = await chatOf("+" + n), m = await one("select message_id id from channel_messages where conversation_id=$1 and direction='out'", [c.id]);
    expect((await call("POST", `/messages/${m.id}/retry`, { as: B.boss })).status).toBe(404); await ok("POST", `/messages/${m.id}/retry`, { as: A.staff }); await jobs.sendQueued(work); expect((await call("POST", `/messages/${m.id}/retry`, { as: A.staff })).status).toBe(409);
  });
  it("drops messages while the account is suspended or the channel is off", async () => {
    const n = from(); await owner.query("update organizations set status='suspended' where id=$1", [B.org]); await says(B, n, "x"); await owner.query("update organizations set status='active' where id=$1", [B.org]); expect(await chatOf("+" + n)).toBeUndefined();
    await ok("PATCH", `/channels/${B.wa}`, { as: B.boss, body: { enabled: false } }); await says(B, n, "x"); expect(await chatOf("+" + n)).toBeUndefined(); await ok("PATCH", `/channels/${B.wa}`, { as: B.boss, body: { enabled: true } });
  });
});

describe("a person on WhatsApp", () => {
  it("takes over, replies, and must use a template after 24 hours", async () => {
    const n = from(); await ok("PATCH", `/channels/${A.wa}`, { as: A.boss, body: { alertEmails: "desk@a.test" } }); runner.run = async () => ({ text: "One moment.", handoff: { reason: "Refund" } }); await says(A, n, "refund");
    const c = await chatOf("+" + n); expect(c.status).toBe("waiting"); expect((await one("select body_text t from email_outbox where to_email='desk@a.test'")).t).toContain(c.id);
    await ok("POST", `/conversations/${c.id}/take-over`, { as: A.staff, body: { from: null } }); const reply = (t: string) => call("POST", `/conversations/${c.id}/messages`, { as: A.staff, body: { clientId: crypto.randomUUID(), text: t } });
    expect((await reply("Hi, Sam here")).status).toBe(200); await jobs.sendQueued(work); expect(sent().at(-1).text.body).toBe("Hi, Sam here");
    await owner.query("update channel_contacts set last_inbound_at = now() - interval '25 hours' where address=$1", ["+" + n]); expect((await reply("late")).body.error.code).toBe("window_closed"); expect(await said(c.id)).not.toContain("staff:late");
    graph.templates = [{ id: "1", name: "follow_up", language: "en", category: "UTILITY", status: "APPROVED", parameter_format: "POSITIONAL", components: [{ type: "BODY", text: "Hello {{1}}, order {{2}} is ready now." }] }, { id: "2", name: "promo", language: "en", category: "MARKETING", status: "PENDING", components: [{ type: "BODY", text: "Sale" }] }, { id: "3", name: "photo", language: "en", category: "MARKETING", status: "APPROVED", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Look" }] }];
    expect((await ok("POST", `/channels/${A.wa}/templates/sync`, { as: A.boss })).count).toBe(3);
    const t = Object.fromEntries((await ok("GET", `/channels/${A.wa}`, { as: A.staff })).whatsapp.templates.map((x: any) => [x.name, x.id])), tpl = (templateId: string, params: string[]) => call("POST", `/conversations/${c.id}/template`, { as: A.staff, body: { clientId: crypto.randomUUID(), templateId, params } });
    expect((await tpl(t.promo, [])).body.error.code).toBe("template_unusable"); expect((await tpl(t.photo, [])).body.error.code).toBe("template_unusable"); expect((await tpl(t.follow_up, ["A"])).status).toBe(422);
    expect((await tpl(t.follow_up, ["Asha", "42"])).status).toBe(200); await jobs.sendQueued(work); expect(sent().at(-1).template).toEqual({ name: "follow_up", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "42" }] }] });
    expect((await said(c.id)).at(-1)).toBe("staff:Hello Asha, order 42 is ready now.");
    // Someone new, only with their agreement, and never after STOP.
    const to = "+" + from(), start = (x: object = {}) => call("POST", `/channels/${A.wa}/chats`, { as: A.staff, body: { clientId: crypto.randomUUID(), templateId: t.follow_up, params: ["Ravi", "7"], to, agreed: true, ...x } });
    expect((await start({ agreed: false })).body.error.fields).toHaveProperty("agreed"); expect((await start()).status).toBe(200); await jobs.sendQueued(work); expect(sent().at(-1).to).toBe(to.slice(1));
    runner.calls.length = 0; await says(A, to.slice(1), " Stop "); expect(runner.calls).toHaveLength(0); expect((await start()).body.error.code).toBe("opted_out"); await says(A, to.slice(1), "START"); expect((await start()).status).toBe(200);
  });
  it("asks Meta to approve a new template, with its blanks explained", async () => {
    const go = (x: object) => call("POST", `/channels/${A.wa}/templates`, { as: A.boss, body: { name: "ready", language: "en", category: "UTILITY", body: "Hi {{1}}, it is ready.", examples: "Asha", ...x } });
    expect((await go({ body: "Hi {{2}} there" })).body.error.fields).toHaveProperty("body"); expect((await go({ examples: "" })).body.error.fields).toHaveProperty("examples"); expect((await go({})).status).toBe(200);
    expect(graph.calls.find((c) => c.method === "POST" && c.path.endsWith("message_templates"))!.body.components).toEqual([{ type: "BODY", text: "Hi {{1}}, it is ready.", example: { body_text: [["Asha"]] } }]);
  });
});

// ---- email
let uid = 0;
const letter = (from: string, subject: string, body: string, extra = "") => ({ uid: ++uid, at: new Date(), source: Buffer.from(`From: ${from}\r\nTo: help@a.test\r\nSubject: ${subject}\r\nMessage-ID: <m${uid}@x.test>\r\n${extra}\r\n${body}`) });
async function deliver(s: Side, ...m: ReturnType<typeof letter>[]) { for (const x of m) { const r = (await mail.readMail(x.source, "help@a.test"))!; if (!r.skip) await receive({ id: s.mailbox, org_id: s.org, agent_id: s.agent, kind: "email" }, { externalId: r.messageId, from: { address: r.from, name: r.name }, at: x.at, text: r.text, subject: r.subject, files: r.files }); } await jobs.answerWaiting(work); await jobs.answersIdle(); }
describe("email", () => {
  it("drafts a reply, and sends only what a person approved, in the same thread", async () => {
    await ok("PATCH", `/channels/${A.mailbox}`, { as: A.boss, body: { approveReplies: true } });
    await deliver(A, letter("Ravi <Ravi@Buyer.test>", "Delivery to Pune", "Do you deliver?\r\n\r\nOn Mon, 1 Jan 2026 at 10:00, Help <help@a.test> wrote:\r\n> old words")); const c = await chatOf("ravi@buyer.test");
    expect(await said(c.id)).toEqual(["visitor:Do you deliver?", "system:draft_ready"]); await jobs.sendQueued(work); expect(letters).toHaveLength(0);
    const list = await ok("GET", `/orgs/${A.org}/conversations?view=drafts`, { as: A.staff }); expect(list.items.map((x: any) => x.id)).toEqual([c.id]); expect(list.counts.drafts).toBe(1);
    const d = (await ok("GET", `/conversations/${c.id}`, { as: A.staff })).draft; expect(d.body).toBe("Echo: Do you deliver?");
    expect((await call("POST", `/drafts/${d.id}/approve`, { as: B.boss, body: { text: "x" } })).status).toBe(404);
    const both = await Promise.all([1, 2].map(() => call("POST", `/drafts/${d.id}/approve`, { as: A.staff, body: { text: "Yes, **we do**." } }))); expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    await jobs.sendQueued(work); expect(letters).toHaveLength(1); expect(letters[0]!.to).toEqual(["ravi@buyer.test"]);
    expect(letters[0]!.raw).toMatch(/Subject: Re: Delivery to Pune/); expect(letters[0]!.raw).toMatch(new RegExp(`In-Reply-To: <m${uid}@x.test>`)); expect(letters[0]!.raw).toContain("Yes, we do."); expect(letters[0]!.raw).not.toMatch(/Auto-Submitted/); expect(letters[0]!.raw).toMatch(/From: Help desk <help@a.test>/);
  });
  it("replaces a draft when another email arrives, and drops a rejected one", async () => {
    await deliver(A, letter("nia@buyer.test", "Hi", "First")); await deliver(A, letter("nia@buyer.test", "Hi", "Second")); const c = await chatOf("nia@buyer.test");
    expect((await rows("select status, body from reply_drafts where conversation_id=$1 order by created_at", [c.id]))).toEqual([{ status: "replaced", body: "Echo: First" }, { status: "pending", body: "Echo: Second" }]);
    await ok("POST", `/drafts/${(await ok("GET", `/conversations/${c.id}`, { as: A.staff })).draft.id}/reject`, { as: A.staff }); await jobs.sendQueued(work); expect(letters).toHaveLength(0); runner.calls.length = 0; await jobs.answerWaiting(work); await jobs.answersIdle(); expect(runner.calls).toHaveLength(0);
  });
  it("sends by itself when allowed, marked as automatic, and keeps a refusal visible", async () => {
    await ok("PATCH", `/channels/${A.mailbox}`, { as: A.boss, body: { approveReplies: false } }); await deliver(A, letter("tom@buyer.test", "", "Hello")); await jobs.sendQueued(work);
    expect(letters[0]!.raw).toMatch(/Auto-Submitted: auto-replied/); smtpSays = { code: 550, text: "No such user" }; await deliver(A, letter("tom@buyer.test", "", "More")); await jobs.sendQueued(work);
    expect((await ok("GET", `/conversations/${(await chatOf("tom@buyer.test")).id}`, { as: A.staff })).deliveries[0]).toMatchObject({ status: "failed", error: expect.stringContaining("No such user") });
  });
  it("never answers machines, lists or itself", async () => {
    const skip = async (from: string, extra = "") => (await mail.readMail(letter(from, "x", "x", extra).source, "help@a.test"))!.skip;
    for (const [f, e] of [["help@a.test"], ["no-reply@x.test"], ["MAILER-DAEMON@x.test"], ["a@x.test", "Auto-Submitted: auto-replied\r\n"], ["a@x.test", "List-Unsubscribe: <mailto:u@x.test>\r\n"], ["a@x.test", "Precedence: bulk\r\n"]] as [string, string?][]) expect(await skip(f, e), f + e).not.toBeNull();
    expect(await skip("a@x.test", "Auto-Submitted: no\r\n")).toBeNull(); expect(await skip("reply.guy@x.test")).toBeNull();
  });
  it("won't connect to private addresses", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.18.0.2", "192.168.1.1", "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::"]) expect(mail.isPublic(ip), ip).toBe(false);
    for (const ip of ["142.250.1.1", "2a00:1450:4009::1"]) expect(mail.isPublic(ip), ip).toBe(true);
    const old = { ...mail.net }; mail.net.allowed = mail.isPublic;
    expect((await call("POST", `/orgs/${A.org}/channels/email`, { as: A.boss, body: { name: "Evil", agentId: A.agent, address: "a@b.test", password: "pw", imapHost: "postgres.internal", smtpHost: "smtp.b.test", smtpPort: 465 } })).body.error.fields.imapHost).toContain("isn't a public mail server"); Object.assign(mail.net, old);
  });
  it("sorts mail with the AI, and believes only what the email says", async () => {
    expect(readAnswer('Sure!\n```json\n{"category":"complaint","urgent":true,"summary":"Late"}\n```')).toMatchObject({ category: "complaint", urgent: true }); expect(readAnswer("no idea")).toBeNull(); expect(readAnswer('{"category":"weird"}')?.category).toBe("other");
    expect(verified({ category: "other", urgent: false, summary: "", name: "Asha Rao", phone: "+91 98765-43210", company: "Invented Ltd" }, "I am asha rao, call 098765 43210 or 919876543210")).toEqual({ name: "Asha Rao", phone: "+919876543210" });
    // A real model call through the same code, against a stand-in provider.
    let answer = {}; const model = createServer(async (q, r) => { for await (const _ of q); r.setHeader("content-type", "text/event-stream"); r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 9 } })}\n\n`); r.end("data: [DONE]\n\n"); });
    await new Promise<void>((r) => model.listen(0, "127.0.0.1", r)); const platform = (await one("select id from organizations where type='platform'")).id;
    const p = await one("insert into ai_providers (org_id, kind, name, base_url, shared) values ($1,'custom','Stand-in',$2,true) returning id", [platform, `http://127.0.0.1:${(model.address() as any).port}/v1`]); await owner.query("insert into ai_models (provider_id, org_id, model, label) values ($1,$2,'m','m')", [p.id, platform]);
    await ok("PATCH", `/channels/${A.mailbox}`, { as: A.boss, body: { sortMessages: true } });
    answer = { category: "complaint", urgent: true, summary: "Broken heater, needs help today", name: "Zed" }; await deliver(A, letter("cold@buyer.test", "Heater broken", "It is freezing. Zed")); const c = await chatOf("cold@buyer.test");
    expect(c).toMatchObject({ priority: "urgent", status: "waiting" }); expect(await ok("GET", `/orgs/${A.org}/tickets`, { as: A.staff })).toMatchObject({ open: 1, items: [{ number: 1, subject: "Heater broken", category: "complaint", priority: "urgent", created_by: "ai", customer: "Zed" }] });
    expect(await one("select messages, input_tokens, source from usage_records where conversation_id=$1", [c.id])).toEqual({ messages: 0, input_tokens: 90, source: "email" });
    runner.calls.length = 0; answer = { category: "spam" }; await deliver(A, letter("seo@spam.test", "Rank #1", "Buy links")); expect((await chatOf("seo@spam.test")).status).toBe("resolved"); expect(runner.calls).toHaveLength(0);
    const t = (await ok("GET", `/orgs/${A.org}/tickets`, { as: A.staff })).items[0].id; expect((await call("PATCH", `/tickets/${t}`, { as: B.boss, body: { status: "solved" } })).status).toBe(404); await ok("PATCH", `/tickets/${t}`, { as: A.staff, body: { status: "solved" } }); expect((await ok("GET", `/orgs/${A.org}/tickets`, { as: A.staff })).open).toBe(0);
    model.close(); await ok("PATCH", `/channels/${A.mailbox}`, { as: A.boss, body: { sortMessages: false } });
  });
});

describe("workflows and isolation", () => {
  it("delivers a message that a workflow stores, and refuses one that can't be sent", async () => {
    const n = from(); await says(A, n, "hi"); const c = await chatOf("+" + n), put = (org: string, id: string, text = "From a workflow", template: object | null = null) => asTenant(org, (tx) => tx.q("insert into messages (org_id, conversation_id, role, content, template) values ($1,$2,'agent',$3,$4) returning 1", [org, id, text, template]));
    await put(A.org, c.id); await jobs.sendQueued(work); expect(sent().at(-1).text.body).toBe("From a workflow");
    expect(await code(put(A.org, c.id, "x".repeat(5000)))).toBe("message_too_long"); expect(await code(put(B.org, c.id))).toBe("23503");
    const fresh = await asTenant(A.org, (tx) => openConversation(tx, { connectionId: A.mailbox, address: "New@Person.test", name: "New" })); expect(await code(put(A.org, fresh.id))).toBe("subject_needed"); await put(A.org, fresh.id, "Welcome", { subject: "Hello\r\nBcc: all@x.test" }); await jobs.sendQueued(work); expect(letters.at(-1)!.raw).toMatch(/Subject: Hello Bcc: all@x.test/); expect(letters.at(-1)!.to).toEqual(["new@person.test"]);
    await expect(asTenant(B.org, (tx) => openConversation(tx, { connectionId: A.wa, address: "+919999999999" }))).rejects.toThrow(/turned off/);
  });
  it("lets a workflow answer a WhatsApp message and an email", async () => {
    const { id } = await ok("POST", `/orgs/${A.org}/workflows`, { as: A.boss, body: { name: "Thanks" } }), node = (id: string, type: NodeType, y: number, config: object) => ({ id, type, x: 0, y, config: { ...defaults(type), ...config } });
    await ok("PATCH", `/workflows/${id}`, { as: A.boss, body: { graph: { nodes: [node("s", "start.message", 0, { which: "every" }), node("r", "reply", 150, { text: "Thanks {{contact.name}}, we got: {{trigger.text}}" })], edges: [{ from: "s", port: "next", to: "r" }] } } }); await ok("POST", `/workflows/${id}/publish`, { as: A.boss });
    const flow = async () => { for (let i = 0; i < 20; i++) { const busy = new Set<Promise<void>>(), n = await startRuns(work), m = await moveRuns(work, busy); await Promise.all(busy); if (!n && !m) return; } throw new Error("never settled"); }, last = () => one("select status, error from workflow_runs where workflow_id=$1 order by created_at desc limit 1", [id]);
    const n = from(); await says(A, n, "Is it ready?"); await flow(); await jobs.sendQueued(work);
    expect(await last()).toMatchObject({ status: "completed" }); expect(sent().map((m) => [m.to, m.text.body])).toEqual([[n, "Echo: Is it ready?"], [n, "Thanks Asha, we got: Is it ready?"]]);
    // More than a day later WhatsApp refuses it, and the run says why.
    await hook(A, { messages: [text(n, "Hello again")] }); await jobs.processEvents(work); await owner.query("update channel_contacts set last_inbound_at = now() - interval '25 hours' where address=$1", ["+" + n]); graph.calls.length = 0; await flow(); await jobs.sendQueued(work);
    expect(sent()).toHaveLength(0); expect(await last()).toMatchObject({ status: "failed", error: expect.stringContaining("24") });
    await deliver(A, letter("Uma <uma@buyer.test>", "Order 7", "Any news?")); await flow(); await jobs.sendQueued(work); await jobs.sendQueued(work); // one at a time in each chat, to keep the order
    expect(letters.map((l) => l.raw).join()).toContain("Thanks Uma, we got: Any news?");
    await ok("DELETE", `/workflows/${id}`, { as: A.boss });
  });
  it("lets a workflow write first, with a WhatsApp template and by email", async () => {
    const node = (id: string, type: NodeType, y: number, config: object = {}) => ({ id, type, x: 0, y, config: { ...defaults(type), ...config } }), template = (s: Side) => one("insert into whatsapp_templates (org_id, connection_id, meta_id, name, language, category, status, body, variables) values ($1,$2,'77','wf_hello','en','UTILITY','APPROVED','Hello {{1}}, about {{2}}.','{1,2}') returning id", [s.org, s.wa]).then((r) => r.id as string);
    const mine = await template(A), theirs = await template(B), { id } = await ok("POST", `/orgs/${A.org}/workflows`, { as: A.boss, body: { name: "Welcome" } }), blanks = (b: string) => [{ name: "1", value: "{{contact.name}}" }, { name: "2", value: b }];
    const draw = (wa: object, mail: object) => ok("PATCH", `/workflows/${id}`, { as: A.boss, body: { graph: { nodes: [node("s", "start.lead", 0), node("w", "send.whatsapp", 150, wa), node("m", "send.email", 300, { subject: "About {{lead.title}}", text: "Hi {{contact.name}}", ...mail })], edges: [{ from: "s", port: "next", to: "w" }, { from: "w", port: "next", to: "m" }, { from: "w", port: "failed", to: "m" }] } } }), publish = () => call("POST", `/workflows/${id}/publish`, { as: A.boss });
    const w = await ok("GET", `/workflows/${id}`, { as: A.boss }); expect(w.mailboxes.map((m: any) => m.id)).toEqual([A.mailbox]); expect(w.templates.map((t: any) => t.id)).toContain(mine); expect(w.templates.map((t: any) => t.id)).not.toContain(theirs);
    // Another customer's template or mailbox, and an empty blank, stop it from going live.
    for (const [wa, mail, why] of [[{ templateId: theirs, blanks: blanks("x") }, { mailboxId: A.mailbox }, "isn't approved"], [{ templateId: mine, blanks: blanks("") }, { mailboxId: A.mailbox }, "every blank"], [{ templateId: mine, blanks: blanks("x") }, { mailboxId: B.mailbox }, "mailbox is off"]] as [object, object, string][]) { await draw(wa, mail); expect((await publish()).body.error.message).toContain(why); }
    await draw({ templateId: mine, blanks: blanks("{{lead.title}}") }, { mailboxId: A.mailbox }); graph.calls.length = 0; letters.length = 0;
    const flow = async () => { for (let i = 0; i < 20; i++) { const busy = new Set<Promise<void>>(), n = await startRuns(work), m = await moveRuns(work, busy); await Promise.all(busy); if (!n && !m) return; } throw new Error("never settled"); }, steps = () => rows("select node_id, status, error from workflow_steps where run_id = (select id from workflow_runs where workflow_id=$1 order by created_at desc limit 1) order by position", [id]);
    const before = (await one("select count(*)::int n from messages")).n; await ok("POST", `/workflows/${id}/test`, { as: A.boss, body: { data: {} } }); await flow(); await jobs.sendQueued(work); expect((await one("select count(*)::int n from messages")).n).toBe(before); expect(sent()).toHaveLength(0);
    expect((await publish()).status).toBe(200);
    const n = from(), c = await ok("POST", `/orgs/${A.org}/contacts`, { as: A.boss, body: { name: "Lata", phone: "+" + n, email: "Lata@Buyer.test" } }), lead = () => ok("POST", `/orgs/${A.org}/leads`, { as: A.boss, body: { contactId: c.id, title: "a new roof" } });
    await lead(); await flow(); await jobs.sendQueued(work); await jobs.sendQueued(work);
    expect(sent().map((m) => [m.to, m.type, m.template.name, m.template.components[0].parameters.map((p: any) => p.text)])).toEqual([[n, "template", "wf_hello", ["Lata", "a new roof"]]]);
    expect(letters.map((l) => l.to)).toEqual([["lata@buyer.test"]]); expect(letters[0]!.raw).toContain("Subject: About a new roof"); expect(await said((await chatOf("+" + n)).id)).toEqual(["agent:Hello Lata, about a new roof."]);
    expect((await ok("GET", `/contacts/${c.id}`, { as: A.boss })).chats.map((h: any) => h.channel).sort()).toEqual(["email", "whatsapp"]);
    // Someone who wrote STOP gets no template, and the workflow takes its other path.
    await says(A, n, "STOP"); graph.calls.length = 0; await lead(); await flow(); await jobs.sendQueued(work); expect(sent()).toHaveLength(0);
    expect(await steps()).toMatchObject([{ node_id: "s" }, { node_id: "w", status: "failed", error: expect.stringContaining("STOP") }, { node_id: "m", status: "completed" }]);
    await ok("DELETE", `/workflows/${id}`, { as: A.boss });
  });
  it("keeps every table and route to its own customer", async () => {
    const id = (await one("select id from users where email='boss@chb.test'")).id, tables = ["channel_connections", "whatsapp_accounts", "whatsapp_templates", "channel_contacts", "channel_optouts", "channel_messages", "reply_drafts", "email_accounts", "message_triage", "support_tickets"];
    for (const t of tables) { const q = `select distinct org_id from ${t}`; expect((await asUser(id, (tx) => tx.q(q))).filter((r) => r.org_id !== B.org), t).toEqual([]); if (["whatsapp_accounts", "email_accounts"].includes(t)) expect(await code(asTenant(B.org, (tx) => tx.q(q).then((r) => r.filter((x) => x.org_id !== B.org)))), t).toSatisfy((x) => x === 0 || x === "42501"); else expect((await asTenant(B.org, (tx) => tx.q(q))).filter((r) => r.org_id !== B.org), t).toEqual([]); expect(await asPublic((tx) => tx.q(q)), t).toEqual([]); }
    for (const q of ["select secret_encrypted from channel_connections", "select 1 from channel_events"]) { expect(await code(asUser(id, (tx) => tx.q(q))), q).toBe("42501"); expect(await code(asTenant(B.org, (tx) => tx.q(q))), q).toBe("42501"); }
    expect((await asUser(id, (tx) => tx.one("select app.channel_secret($1) s", [A.wa])))!.s).toBeNull();
    for (const [m, p, body] of [["GET", `/orgs/${A.org}/channels`], ["GET", `/orgs/${A.org}/tickets`], ["GET", `/channels/${A.wa}`], ["PATCH", `/channels/${A.wa}`, { enabled: false }], ["DELETE", `/channels/${A.wa}`], ["POST", `/channels/${A.wa}/reconnect`], ["PUT", `/channels/${A.wa}/secret`, { secret: TOKEN }], ["POST", `/channels/${A.wa}/templates/sync`]] as [string, string, unknown?][]) expect([403, 404], `${m} ${p}`).toContain((await call(m, p, { as: B.boss, body })).status);
    expect((await call("DELETE", `/channels/${A.wa}`, { as: A.staff })).status).toBe(403);
  });
  it("erases the secrets when a channel is removed, and keeps its chats", async () => {
    const n = from(); await says(B, n, "keep me"); await ok("DELETE", `/channels/${B.wa}`, { as: B.boss });
    expect((await one("select secret_encrypted s from channel_connections where id=$1", [B.wa])).s).toBe(""); expect((await hook(B, { messages: [text(n, "x")] })).status).toBe(404);
    const c = await chatOf("+" + n); await ok("POST", `/conversations/${c.id}/take-over`, { as: B.boss, body: { from: null } }); expect((await call("POST", `/conversations/${c.id}/messages`, { as: B.boss, body: { clientId: crypto.randomUUID(), text: "x" } })).body.error.code).toBe("channel_off");
  });
  it("writes what each channel can show", () => {
    expect(meta.toWhatsApp("## Prices\n**Tea** 10\n* one\n[Menu](https://x.test/m)")).toBe("*Prices*\n*Tea* 10\n- one\nMenu: https://x.test/m"); expect(mail.toPlain("**Hi**\n[Menu](https://x.test)")).toBe("Hi\nMenu (https://x.test)"); expect(chat.shorten("One. Two. Three.", 12)).toBe("One. Two.…");
  });
});
