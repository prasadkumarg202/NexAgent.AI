import { domainToASCII } from "node:url";
import pg from "pg";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRequest, AgentResult } from "../src/services/agent-runner";
const runner = vi.hoisted(() => ({ run: null as unknown as (r: AgentRequest) => Promise<Partial<AgentResult>>, calls: [] as AgentRequest[] }));
vi.mock("../src/services/agent-runner", async (original) => ({
  ...(await original<object>()),
  runAgent: async (r: AgentRequest) => { runner.calls.push(r); return { status: "answered", sources: [], handoff: null, usage: null, latencyMs: 1, ...(await runner.run(r)) }; },
}));
import { asPublic, asTenant, asUser, asVisitor, chat, closeDb, closeEvents, closeRedis, handle, toHost, widget } from "../src/index";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER });
const redis = new Redis(process.env.REDIS_URL!);
const H = "http://localhost:3000", PW = "correct-horse-battery";
type Opts = { as?: string; visitor?: string; body?: unknown; raw?: Uint8Array<ArrayBuffer>; headers?: Record<string, string>; signal?: AbortSignal };
const send = (method: string, path: string, o: Opts = {}) => handle(new Request(H + "/api/v1" + path, { method, signal: o.signal, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
  headers: { host: "localhost:3000", ...(method === "GET" ? {} : { origin: H }), ...(o.as ? { cookie: "aos=" + o.as } : {}), ...(o.visitor ? { authorization: "Bearer " + o.visitor } : {}), ...o.headers } }));
async function call(method: string, path: string, o: Opts = {}) {
  const r = await send(method, path, o), t = await r.text();
  return { status: r.status, headers: r.headers, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(t) : t, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); expect(r.status, `${a[0]} ${a[1]} ${JSON.stringify(r.body)}`).toBe(200); return r.body; };
const join = async (url: string, fullName: string) => (await call("POST", "/auth/accept-invite", { body: { token: new URL(url).searchParams.get("token"), fullName, password: PW } })).cookie!;
const one = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows[0];

interface Side { agency: string; owner: string; org: string; slug: string; boss: string; staff: string; staffId: string; agent: string }
let root: string, A: Side, B: Side;
async function newAgent(org: string, name: string) {
  const id = (await one("insert into ai_agents (org_id, name, type, draft) values ($1,$2,'website_chatbot','{}') returning id", [org, name])).id;

  const v = await one("select id from agent_versions where agent_id = $1", [id]) ?? await one("insert into agent_versions (agent_id, org_id, number, config) values ($1,$2,1,'{}') returning id", [id, org]);
  await owner.query("update ai_agents set status='published', published_version_id=$2 where id=$1", [id, v.id]);
  return id as string;
}
const base = { enabled: true, allowedDomains: ["shop.example"], title: "Help desk", welcomeMessage: "Hello!", color: "", position: "right", language: "auto", askName: "off", askEmail: "off", askPhone: "off", privacyUrl: "", handoffEnabled: true, filesEnabled: true, alertEmails: ["alerts@shop.example"] };
async function side(n: string): Promise<Side> {
  const platform = await one("select id from organizations where type='platform'"), plan = await one("select id from pricing_plans where owner_org_id=$1 limit 1", [platform.id]);
  const ag = await ok("POST", "/agencies", { as: root, body: { name: `Chat Agency ${n}`, slug: `chat-${n}`, contactEmail: `c@${n}.test`, adminEmail: `own@chat${n}.test`, planId: plan.id, interval: "month" } });
  const own = await join(ag.inviteUrl, "Olga Owner");
  const p = await ok("POST", `/orgs/${ag.id}/plans`, { as: own, body: { name: "Care", description: "", monthlyMinor: 100, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} } });
  const cu = await ok("POST", `/agencies/${ag.id}/customers`, { as: own, body: { name: `Shop ${n}`, slug: `shop-${n}`, contactEmail: `s@${n}.test`, adminEmail: `boss@chat${n}.test`, planId: p.id, interval: "month" } });
  const boss = await join(cu.inviteUrl, "Bina Boss");
  const staff = await join((await ok("POST", `/orgs/${cu.id}/invitations`, { as: boss, body: { email: `staff@chat${n}.test`, role: "customer_employee" } })).inviteUrl, "Sam Staff");
  const agent = await newAgent(cu.id, `Bot ${n}`);
  await ok("PUT", `/agents/${agent}/widget`, { as: boss, body: base });
  return { agency: ag.id, owner: own, org: cu.id, slug: cu.slug, boss, staff, staffId: (await one("select id from users where email=$1", [`staff@chat${n}.test`])).id, agent };
}
const visitor = async (s: Side, body: object = {}) => (await ok("POST", `/widget/${s.agent}/visitors`, { body })).token as string;
const say = (s: Side, v: string, text: string, clientId: string = crypto.randomUUID()) => call("POST", `/widget/${s.agent}/messages`, { visitor: v, body: { clientId, text } });
const seen = async (s: Side, v: string, q = "") => ok("GET", `/widget/${s.agent}/messages${q}`, { visitor: v });
const roles = (m: { messages: any[] }) => m.messages.map((x) => `${x.role}:${x.content}`);
/** A visitor who has said something and been answered. */
async function started(s: Side, text = "Hi there") { const v = await visitor(s); await say(s, v, text); await chat.agentsIdle(); return { v, id: (await one("select id from conversations where org_id=$1 order by created_at desc limit 1", [s.org])).id as string }; }

beforeAll(async () => { root = (await call("POST", "/auth/login", { body: { email: "root@example.com", password: PW } })).cookie!; A = await side("x"); B = await side("y"); });
beforeEach(async () => { await redis.flushall(); runner.calls.length = 0; runner.run = async (r) => ({ text: "Echo: " + r.history.at(-1)!.content }); });
afterAll(async () => { await chat.agentsIdle(); await closeEvents(); await closeDb(); await closeRedis(); await owner.end(); redis.disconnect(); });

describe("a visitor's chat", () => {
  it("answers, keeps the history, and gives the agent the conversation so far", async () => {
    const { v, id } = await started(A, "What are your hours?");
    await say(A, v, "And on Sunday?"); await chat.agentsIdle();
    const m = await seen(A, v);
    expect(roles(m)).toEqual(["visitor:What are your hours?", "agent:Echo: What are your hours?", "visitor:And on Sunday?", "agent:Echo: And on Sunday?"]);
    expect(m).toMatchObject({ status: "ai", typing: false });
    expect(runner.calls.at(-1)).toMatchObject({ orgId: A.org, agentId: A.agent, conversationId: id, channel: "widget", history: [{ role: "user" }, { role: "assistant" }, { role: "user", content: "And on Sunday?" }] });
    expect((await seen(A, v, `?after=${m.messages[1].seq}`)).messages).toHaveLength(2);
  });
  it("stores and answers a repeated send once", async () => {
    const v = await visitor(A), c = crypto.randomUUID();
    const r = await Promise.all([1, 2, 3].map(() => say(A, v, "Once", c)));
    expect(new Set(r.map((x) => x.body.id)).size).toBe(1);
    await chat.agentsIdle(); await say(A, v, "Once", c); await chat.agentsIdle();
    expect(roles(await seen(A, v))).toEqual(["visitor:Once", "agent:Echo: Once"]); expect(runner.calls).toHaveLength(1);
  });
  it("answers the newest message when several arrive while the AI is writing", async () => {
    let free!: () => void; const gate = new Promise<void>((r) => (free = r));
    runner.run = async (r) => { await gate; return { text: "Re " + r.history.at(-1)!.content }; };
    const v = await visitor(A); await say(A, v, "one"); await vi.waitFor(() => expect(runner.calls).toHaveLength(1));
    expect((await seen(A, v)).typing).toBe(true);
    await say(A, v, "two"); await say(A, v, "three"); free(); await chat.agentsIdle();
    expect(runner.calls.map((c) => c.history.at(-1)!.content)).toEqual(["one", "three"]);
    expect(roles(await seen(A, v)).slice(-2)).toEqual(["agent:Re one", "agent:Re three"]);
  });
  it("picks up a reply that was lost in a restart", async () => {
    const { v, id } = await started(A);
    await owner.query("insert into messages (org_id, conversation_id, role, content, client_id, created_at) values ($1,$2,'visitor','Lost?',gen_random_uuid(), now() - interval '1 minute')", [A.org, id]);
    expect((await seen(A, v)).typing).toBe(true); await chat.agentsIdle();
    expect(roles(await seen(A, v)).at(-1)).toBe("agent:Echo: Lost?");
  });
  it("asks for the details the settings require, and keeps none it didn't ask for", async () => {
    await ok("PUT", `/agents/${B.agent}/widget`, { as: B.boss, body: { ...base, askEmail: "required" } });
    const r = await call("POST", `/widget/${B.agent}/visitors`, { body: { name: "Nia" } });
    expect(r.status).toBe(422); expect(Object.keys(r.body.error.fields)).toEqual(["email"]);
    await ok("POST", `/widget/${B.agent}/visitors`, { body: { name: "Nia", email: "Nia@x.test", phone: "123" } });
    expect(await one("select name, email, phone from visitors where email='nia@x.test'")).toEqual({ name: null, email: "nia@x.test", phone: null });
    await ok("PUT", `/agents/${B.agent}/widget`, { as: B.boss, body: base });
  });
  it("limits how fast one visitor can send", async () => {
    const v = await visitor(A); let last = 0;
    for (let i = 0; i < 21; i++) last = (await say(A, v, "x" + i)).status;
    expect(last).toBe(429); await chat.agentsIdle();
  });
  it("takes real images and PDFs only, whatever they are called", async () => {
    const v = await visitor(A), up = (name: string, bytes: string, enc: BufferEncoding = "latin1") => call("POST", `/widget/${A.agent}/files?name=${encodeURIComponent(name)}&clientId=${crypto.randomUUID()}`, { visitor: v, raw: new Uint8Array(Buffer.from(bytes, enc)) });
    expect((await up("photo.png", "<svg onload=alert(1)>")).status).toBe(422);
    expect((await up("../../bill.pdf", "%PDF-1.4 hello")).status).toBe(200); await chat.agentsIdle();
    const f = (await seen(A, v)).messages[0].file;
    expect(f).toMatchObject({ mime: "application/pdf", name: ".._.._bill.pdf" });
    expect(runner.calls[0]!.history[0]!.content).toContain("can't open it");
    const got = await call("GET", `/widget/${A.agent}/files/${f.id}`, { visitor: v });
    expect(got.headers.get("content-disposition")).toMatch(/^attachment/); expect(got.headers.get("content-security-policy")).toContain("sandbox");
    expect((await call("GET", `/widget/${A.agent}/files/${f.id}`, { visitor: await visitor(A) })).status).toBe(404);
    const id = (await one("select conversation_id c from messages m join message_files f on f.message_id=m.id where f.id=$1", [f.id])).c;
    expect((await call("GET", `/conversations/${id}/files/${f.id}`, { as: A.staff })).status).toBe(200);
    expect((await call("GET", `/conversations/${id}/files/${f.id}`, { as: B.boss })).status).toBe(404);
  });
});

describe("a person takes over", () => {
  it("uses the agency's own addresses in the alert, the install code and the chat link", async () => {
    const own = (kind: string) => owner.query("insert into custom_domains (org_id, hostname, kind, token, status, verified_at) values ($1,$2,$3,'t','verified',now())", [B.agency, `${kind}.bots.test`, kind]);
    const code = async () => { const s = await ok("GET", `/agents/${B.agent}/widget`, { as: B.boss }); return [s.snippet.match(/src="([^"]*)"/)[1], s.link]; };
    await own("portal"); expect(await code()).toEqual(["http://portal.bots.test:3000/widget.js", `http://portal.bots.test:3000/widget/${B.agent}`]);
    await own("chat"); expect((await code())[0]).toBe("http://chat.bots.test:3000/widget.js");
    const { v, id } = await started(B); await ok("POST", `/widget/${B.agent}/person`, { visitor: v });
    expect((await one("select body_text from email_outbox where body_text like '%' || $1", [id])).body_text).toContain("http://portal.bots.test:3000/portal/");
    await owner.query("delete from custom_domains where org_id = $1", [B.agency]);
  });
  it("runs the whole hand-over: ask, alert, take, reply, hand back, close", async () => {
    const { v, id } = await started(A);
    await ok("POST", `/widget/${A.agent}/person`, { visitor: v }); await ok("POST", `/widget/${A.agent}/person`, { visitor: v });
    expect((await seen(A, v)).status).toBe("waiting");
    const mail = (await owner.query("select from_name, subject, body_text from email_outbox where to_email='alerts@shop.example' and body_text like '%' || $1", [id])).rows;
    expect(mail).toHaveLength(1); expect(mail[0].from_name).toBe("Chat Agency x"); expect(mail[0].body_text).toContain("/portal/shop-x/inbox?c=");
    const list = await ok("GET", `/orgs/${A.org}/conversations?view=waiting`, { as: A.staff });
    expect(list.items[0].id).toBe(id); expect(list.counts.waiting).toBe(1);

    expect((await call("POST", `/conversations/${id}/messages`, { as: A.staff, body: { clientId: crypto.randomUUID(), text: "Hi" } })).body.error.code).toBe("not_taken");
    await ok("POST", `/conversations/${id}/take-over`, { as: A.staff, body: { from: null } });
    runner.calls.length = 0;
    await say(A, v, "Are you real?"); await chat.agentsIdle(); expect(runner.calls).toEqual([]);
    const cid = crypto.randomUUID();
    for (let i = 0; i < 2; i++) await ok("POST", `/conversations/${id}/messages`, { as: A.staff, body: { clientId: cid, text: "Yes, I'm Sam." } });
    const m = await seen(A, v);
    expect(m.status).toBe("human"); expect(m.messages.filter((x: any) => x.role === "staff")).toMatchObject([{ content: "Yes, I'm Sam.", author: "Sam" }]);

    await ok("POST", `/conversations/${id}/notes`, { as: A.staff, body: { body: "Secret note" } });
    expect(JSON.stringify(await seen(A, v))).not.toContain("Secret note");
    await ok("POST", `/conversations/${id}/hand-back`, { as: A.staff }); await chat.agentsIdle(); expect(runner.calls).toEqual([]);
    await say(A, v, "Thanks"); await chat.agentsIdle(); expect(roles(await seen(A, v)).at(-1)).toBe("agent:Echo: Thanks");
    await ok("POST", `/conversations/${id}/resolve`, { as: A.staff });
    await say(A, v, "One more thing"); await chat.agentsIdle();
    expect((await one("select count(*)::int n from conversations where visitor_id=(select visitor_id from conversations where id=$1)", [id])).n).toBe(2);
    expect(roles(await seen(A, v))).toContain("visitor:Are you real?");
    expect((await call("POST", `/conversations/${id}/take-over`, { as: A.staff, body: { from: null } })).body.error.code).toBe("newer_chat");
    expect((await owner.query("select action from audit_logs where target_id=$1 order by created_at", [id])).rows.map((r) => r.action)).toEqual(["conversation.taken_over", "conversation.handed_back", "conversation.resolved"]);
  });
  it("drops an AI reply that finishes after a person has taken over", async () => {
    let free!: () => void; const gate = new Promise<void>((r) => (free = r));
    runner.run = async () => { await gate; return { text: "Too late" }; };
    const v = await visitor(A); await say(A, v, "Help"); await vi.waitFor(() => expect(runner.calls).toHaveLength(1));
    const id = runner.calls[0]!.conversationId!;
    await ok("POST", `/conversations/${id}/take-over`, { as: A.staff, body: { from: null } }); free(); await chat.agentsIdle();
    expect(JSON.stringify(await seen(A, v))).not.toContain("Too late");
    runner.run = async () => ({ text: "Back on it" });
    await ok("POST", `/conversations/${id}/hand-back`, { as: A.staff }); await chat.agentsIdle();
    expect(roles(await seen(A, v)).at(-1)).toBe("agent:Back on it");
  });
  it("lets only one of two people take a chat at the same moment", async () => {
    const { id } = await started(A);
    const r = await Promise.all([A.staff, A.boss].map((as) => call("POST", `/conversations/${id}/take-over`, { as, body: { from: null } })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });
  it("queues for a person when the agent asks, and when the AI fails", async () => {
    runner.run = async () => ({ text: "I'll get someone.", handoff: { reason: "Wants a refund" } });
    const a = await started(A, "Refund me");
    expect(await ok("GET", `/conversations/${a.id}`, { as: A.staff })).toMatchObject({ status: "waiting", handoff: { requested_by: "agent", reason: "Wants a refund" } });
    for (const run of [async () => { throw new Error("provider down"); }, async () => ({ status: "failed" as const, text: "" })]) {
      runner.run = run; const b = await started(A, "Hello?");
      expect(roles(await seen(A, b.v))).toEqual(["visitor:Hello?", "system:ai_failed", "system:handoff_requested"]);
      expect(runner.calls.filter((c) => c.conversationId === b.id)).toHaveLength(1);
    }
    runner.run = async () => ({ status: "fallback", text: "Sorry, please hold on." }); const c = await started(A, "Hey");
    expect(roles(await seen(A, c.v))).toEqual(["visitor:Hey", "agent:Sorry, please hold on.", "system:handoff_requested"]);
  });
  it("assigns only to people who can reply here, including the agency", async () => {
    const { id } = await started(A), ownerId = (await one("select id from users where email='own@chatx.test'")).id;
    expect((await call("PATCH", `/conversations/${id}`, { as: A.boss, body: { assignedTo: B.staffId } })).status).toBe(422);
    await ok("PATCH", `/conversations/${id}`, { as: A.boss, body: { assignedTo: A.staffId, priority: "urgent" } });
    expect((await ok("GET", `/orgs/${A.org}/conversations?view=mine`, { as: A.staff })).items.find((c: any) => c.id === id)).toMatchObject({ priority: "urgent", status: "human" });
    await ok("PATCH", `/conversations/${id}`, { as: A.owner, body: { assignedTo: ownerId } });
  });
  it("deletes a chat and the visitor's details for good, for admins only", async () => {
    const { v, id } = await started(A);
    expect((await call("DELETE", `/conversations/${id}`, { as: A.staff })).status).toBe(403);
    await ok("DELETE", `/conversations/${id}`, { as: A.boss });
    expect(await one("select (select count(*)::int from messages where conversation_id=$1) m, (select count(*)::int from conversations where id=$1) c", [id])).toEqual({ m: 0, c: 0 });
    expect((await call("GET", `/widget/${A.agent}/messages`, { visitor: v })).status).toBe(401);
  });
});

describe("isolation", () => {
  it("keeps chats away from other customers, other agencies and strangers", async () => {
    const { id } = await started(A, "private words");
    const tries: [string, string, unknown?][] = [["GET", `/orgs/${A.org}/conversations`], ["GET", `/orgs/${A.org}/conversations/events`], ["GET", `/orgs/${A.org}/widgets`], ["GET", `/conversations/${id}`], ["GET", `/conversations/${id}/messages`], ["PATCH", `/conversations/${id}`, { priority: "low" }], ["DELETE", `/conversations/${id}`],
      ["POST", `/conversations/${id}/messages`, { clientId: crypto.randomUUID(), text: "evil" }], ["POST", `/conversations/${id}/take-over`, { from: null }], ["POST", `/conversations/${id}/hand-back`], ["POST", `/conversations/${id}/resolve`], ["POST", `/conversations/${id}/notes`, { body: "evil" }],
      ["GET", `/agents/${A.agent}/widget`], ["PUT", `/agents/${A.agent}/widget`, { ...base, allowedDomains: ["evil.test"] }], ["PUT", `/agents/${A.agent}/widget/avatar`]];
    for (const as of [B.boss, B.owner, undefined]) for (const [m, p, body] of tries) expect(as ? [404, 403] : [401], `${m} ${p}`).toContain((await call(m, p, { as, body })).status);
    expect((await call("PUT", `/agents/${A.agent}/widget`, { as: A.staff, body: base })).status).toBe(403);
    expect((await call("GET", `/conversations/${id}`, { as: A.owner })).status).toBe(200);
  });
  it("ties a visitor's token to one agent and one visitor", async () => {
    const { v } = await started(A, "mine"), other = await visitor(A);
    expect((await seen(A, other)).messages).toEqual([]);
    expect((await call("GET", `/widget/${B.agent}/messages`, { visitor: v })).status).toBe(401);
    for (const bad of [undefined, "x".repeat(43)]) expect((await call("GET", `/widget/${A.agent}/messages`, { visitor: bad })).status).toBe(401);
  });
  it("holds in the database with no application code in front", async () => {
    const { id } = await started(A), c = await one("select visitor_id, agent_id from conversations where id=$1", [id]), b = await started(B), tables = ["visitors", "conversations", "messages", "message_files", "human_handoffs"];
    const code = (p: Promise<unknown>) => p.then((r) => (r as unknown[]).length, (e) => e.code);
    for (const t of [...tables, "conversation_notes", "widget_settings"]) expect(await asPublic((tx) => tx.q(`select 1 from ${t} x`)), t).toEqual([]);
    for (const t of tables.slice(0, 3)) expect((await asTenant(B.org, (tx) => tx.q(`select distinct org_id from ${t}`))), t).toEqual([{ org_id: B.org }]);
    const me = { orgId: A.org, visitorId: c.visitor_id };
    expect(await asVisitor(me, (tx) => tx.q("select distinct conversation_id from messages"))).toEqual([{ conversation_id: id }]);
    expect(await asVisitor(me, (tx) => tx.q("select id from visitors"))).toEqual([{ id: c.visitor_id }]);
    expect(await asVisitor({ orgId: B.org, visitorId: c.visitor_id }, (tx) => tx.q("select 1 from conversations"))).toEqual([]);
    const put = (role: string, org: string, conv: string) => code(asVisitor(me, (tx) => tx.q("insert into messages (org_id, conversation_id, role, content, client_id) values ($1,$2,$3,'x',gen_random_uuid()) returning 1", [org, conv, role])));
    expect(await put("staff", A.org, id)).toBe("42501"); expect(await put("visitor", B.org, b.id)).toBe("42501"); expect(await put("visitor", A.org, b.id)).toBe("42501");
    for (const s of ["select 1 from conversation_notes", "select token_hash from visitors", "update messages set content='x'", "delete from messages", "select avatar from widget_settings"]) expect(await code(asTenant(A.org, (tx) => tx.q(s))), s).toBe("42501");
    expect(await code(asUser(A.staffId, (tx) => tx.q("insert into messages (org_id, conversation_id, role, content, author_user_id, client_id) values ($1,$2,'visitor','forged',$3,gen_random_uuid()) returning 1", [A.org, id, A.staffId])))).toBe("42501");
    expect(await code(asUser(A.staffId, (tx) => tx.q("update messages set content='x' returning 1")))).toBe("42501");
  });
});

describe("where the chat may appear", () => {
  it("answers approved sites only, and hides private settings", async () => {
    const get = (origin?: string) => call("GET", `/widget/${A.agent}/config`, { headers: origin ? { origin } : {} });
    const good = await get("https://www.shop.example"); expect(good.status).toBe(200); expect(good.headers.get("access-control-allow-origin")).toBe("https://www.shop.example");
    expect(good.body).toMatchObject({ title: "Help desk", color: "#1f5fd6" }); expect(JSON.stringify(good.body)).not.toMatch(/alerts@|shop\.example|org/);
    for (const o of ["https://evil.test", "https://notshop.example", "https://shop.example.evil.test", "null"]) expect((await get(o)).status, o).toBe(404);
    expect(widget.frameAncestors(["shop.example"])).toBe("'self' https://shop.example https://*.shop.example http://shop.example http://*.shop.example");
  });
  it("cleans up website addresses and refuses anything that isn't one", () => {
    expect(["https://www.Shop.example/a?b", "shop.example:8080", "localhost", "नमस्ते.भारत"].map(toHost)).toEqual(["shop.example", "shop.example", "localhost", domainToASCII("नमस्ते.भारत")]);
    for (const bad of ["", "shop", "*.example.com", "a.test; script-src *", "javascript:alert(1)", "10.0.0.1", "ftp://a.test", "a.test 'self'"]) expect(toHost(bad), bad).toBeNull();
  });
  it("goes dark when it is turned off, unpublished, suspended or unpaid, and comes back", async () => {
    const { v } = await started(B), up = async () => (await call("GET", `/widget/${B.agent}/messages`, { visitor: v })).status;
    expect(await up()).toBe(200);
    const flips: [string, unknown[], string, unknown[]][] = [
      ["update ai_agents set status='paused' where id=$1", [B.agent], "update ai_agents set status='published' where id=$1", [B.agent]],
      ["update widget_settings set enabled=false where agent_id=$1", [B.agent], "update widget_settings set enabled=true where agent_id=$1", [B.agent]],
      ["update organizations set status='suspended' where id=$1", [B.org], "update organizations set status='active' where id=$1", [B.org]],
      ["update organizations set status='suspended' where id=$1", [B.agency], "update organizations set status='active' where id=$1", [B.agency]],
      ["update subscriptions set status='cancelled' where subscriber_org_id=$1", [B.org], "update subscriptions set status='active' where subscriber_org_id=$1", [B.org]],
    ];
    for (const [off, p, on, q] of flips) { await owner.query(off, p); expect(await up(), off).toBe(404); expect((await say(B, v, "x")).status).toBe(404); await owner.query(on, q); expect(await up(), on).toBe(200); }
  });
  it("needs a website before it can be turned on", async () => {
    const r = await call("PUT", `/agents/${A.agent}/widget`, { as: A.boss, body: { ...base, allowedDomains: [] } });
    expect(r.status).toBe(422); expect(r.body.error.fields.allowedDomains).toContain("Add the website");
  });
});

describe("live updates", () => {
  it("tells the visitor and the inbox, and carries no content", async () => {
    const { v, id } = await started(A), stop = new AbortController();
    const read = async (r: Response) => { const rd = r.body!.getReader(), d = new TextDecoder(); let all = ""; return { until: async (n: number) => { while (all.split("changed").length - 1 < n) { const x = await rd.read(); if (x.done) break; all += d.decode(x.value); } return all; } }; };
    const a = await read(await send("GET", `/widget/${A.agent}/events`, { visitor: v, signal: stop.signal })), b = await read(await send("GET", `/orgs/${A.org}/conversations/events`, { as: A.staff, signal: stop.signal }));
    await vi.waitFor(async () => expect((await redis.pubsub("NUMSUB", `chat:org:${A.org}`))[1]).toBe(1));
    await ok("POST", `/conversations/${id}/take-over`, { as: A.staff, body: { from: null } });
    for (const s of [await a.until(1), await b.until(1)]) expect(s).toMatch(/^data: ready\n\ndata: changed\n\n$/);
    stop.abort();
    await vi.waitFor(async () => expect((await redis.pubsub("NUMSUB", `chat:org:${A.org}`))[1]).toBe(0));
  });
});
