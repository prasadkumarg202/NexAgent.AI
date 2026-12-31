// CRM and workflows against the real database, as the API and the worker use them. AI models and other systems are stand-ins.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTls } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import pg from "pg";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asTenant, asUser, asVisitor, checkGraph, cleanPhone, closeDb, closeEvents, closeRedis, defaults, handle, WORKFLOW_TEMPLATES, type Graph, type NodeType } from "../src/index";
import { parseCsv } from "../src/csv";
import { callOut, isPublic, testing } from "../src/net";
import { hookSignature } from "../src/routes/workflows";
import { details, readChat } from "../src/services/crm-capture";
import { readJson } from "../src/services/ai-complete";
import { clearRuns, moveRuns, readChats, remindPeople, runSchedules, startRuns } from "../src/services/workflow-dispatch";
import { fill, passes } from "../src/services/workflow-engine";
import { fromLocal, nextRun, parseWhen } from "../src/time";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), worker = new pg.Pool({ connectionString: process.env.DATABASE_URL_WORKER }), redis = new Redis(process.env.REDIS_URL!);
const H = "http://localhost:3000", PW = "correct-horse-battery";
async function call(method: string, path: string, as?: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await handle(new Request(H + "/api/v1" + path, { method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), headers: { host: "localhost:3000", origin: H, ...(as ? { cookie: "aos=" + as } : {}), ...headers } }));
  const text = await r.text(); let j: any = null; try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); expect(r.status, `${a[0]} ${a[1]} ${JSON.stringify(r.body)}`).toBe(200); return r.body; };
const join = async (url: string, name = "Some Person") => (await call("POST", "/auth/accept-invite", undefined, { token: new URL(url).searchParams.get("token"), fullName: name, password: PW })).cookie!;
const one = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows[0];
const all = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows;

interface Side { agency: string; own: string; org: string; boss: string; bossId: string; staff: string; staffId: string; agent: string; slug: string }
let A: Side, B: Side, root: string, model: Server, other: Server, otherPort: number;
let answer: (p: { system: string; user: string }) => string | number = () => "ok"; const asked: { system: string; user: string }[] = [], got: { method: string; url: string; headers: any; body: string }[] = []; let status = 200, respond: unknown = { id: 7 };

async function side(n: string): Promise<Side> {
  const platform = await one("select id from organizations where type='platform'"), plan = await one("select id from pricing_plans where owner_org_id=$1 limit 1", [platform.id]);
  const ag = await ok("POST", "/agencies", root, { name: `Flow Agency ${n}`, slug: `flow-${n}`, contactEmail: `c@f${n}.test`, adminEmail: `own@f${n}.test`, planId: plan.id, interval: "month" }), own = await join(ag.inviteUrl);
  const p = await ok("POST", `/orgs/${ag.id}/plans`, own, { name: "Care", description: "", monthlyMinor: 100, annualMinor: null, setupFeeMinor: 0, trialDays: 14, limits: {} });
  const cu = await ok("POST", `/agencies/${ag.id}/customers`, own, { name: `Homes ${n}`, slug: `homes-${n}`, contactEmail: `s@f${n}.test`, adminEmail: `boss@f${n}.test`, planId: p.id, interval: "month" }), boss = await join(cu.inviteUrl, "Priya Nair");
  const staff = await join((await ok("POST", `/orgs/${cu.id}/invitations`, boss, { email: `staff@f${n}.test`, role: "customer_employee" })).inviteUrl, "Sam Das");
  const agent = (await one("insert into ai_agents (org_id, name, type, draft) values ($1,'Desk','support','{}') returning id", [cu.id])).id;
  const uid = async (e: string) => (await one("select id from users where email=$1", [e])).id;
  return { agency: ag.id, own, org: cu.id, boss, bossId: await uid(`boss@f${n}.test`), staff, staffId: await uid(`staff@f${n}.test`), agent, slug: `homes-${n}` };
}
let clientN = 0;
/** What a channel does when someone writes. */
async function says(s: Side, text: string, o: { conv?: string; visitor?: string; channel?: string; name?: string; phone?: string; email?: string } = {}) {
  // A WhatsApp chat belongs to a connected number. Without one, a reply is refused.
  const line = o.channel === "whatsapp" ? (await one("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted, status) values ($1,$2,'whatsapp','Line','+910000000000',gen_random_uuid(),'x','connected') returning id", [s.org, s.agent])).id : null;
  return asTenant(s.org, async (tx) => {
    const visitor = o.visitor ?? (o.conv ? (await tx.one("select visitor_id from conversations where id=$1", [o.conv]))!.visitor_id : (await tx.one("insert into visitors (org_id, agent_id, name, phone, email) values ($1,$2,$3,$4,$5) returning id", [s.org, s.agent, o.name ?? null, o.phone ?? null, o.email ?? null]))!.id);
    const conv = o.conv ?? (await tx.one("insert into conversations (org_id, agent_id, channel, visitor_id) values ($1,$2,$3,$4) returning id", [s.org, s.agent, o.channel ?? "widget", visitor]))!.id;
    if (line) await tx.q("insert into channel_contacts (visitor_id, org_id, connection_id, agent_id, address, last_inbound_at) values ($1,$2,$3,$4,$5,now())", [visitor, s.org, line, s.agent, o.phone ?? "+919800000001"]);
    const id = (await tx.one("insert into messages (org_id, conversation_id, role, content, client_id) values ($1,$2,'visitor',$3,gen_random_uuid()) returning id", [s.org, conv, text]))!.id; clientN++;
    return { conv: conv as string, visitor: visitor as string, id: id as string };
  });
}
type N = [string, NodeType, Record<string, unknown>?, number?];
const draw = (nodes: N[], edges: string[]): Graph => ({ nodes: nodes.map(([id, type, config, retries], i) => ({ id, type, x: 0, y: i * 150, config: { ...defaults(type), ...config } as any, ...(retries === undefined ? {} : { retries }) })), edges: edges.map((e) => { const [a, to] = e.split(">") as [string, string], [from, port = "next"] = a.split(".") as [string, string?]; return { from, port, to }; }) });
async function live(s: Side, graph: Graph, name = "Flow") { const { id } = await ok("POST", `/orgs/${s.org}/workflows`, s.boss, { name }); await ok("PATCH", `/workflows/${id}`, s.boss, { graph }); await ok("POST", `/workflows/${id}/publish`, s.boss); return id as string; }
/** What the worker does until nothing is due. */
async function work() { for (let i = 0; i < 60; i++) { const n = await startRuns(worker), busy = new Set<Promise<void>>(), m = await moveRuns(worker, busy); await Promise.all(busy); if (!n && !m) return; } throw new Error("never settled"); }
const lastRun = (wf: string) => one("select * from workflow_runs where workflow_id=$1 order by created_at desc, id limit 1", [wf]);
const steps = (run: string) => all("select node_id, status, output, error, attempts from workflow_steps where run_id=$1 order by position", [run]);
const due = (run: string) => owner.query("update workflow_runs set resume_at = now() - interval '1 second' where id=$1", [run]);
const setAnswer = (f: typeof answer) => { answer = f; };

beforeAll(async () => {
  model = createServer(async (q, r) => {
    if (q.method === "GET") return void r.setHeader("content-type", "application/json").end('{"data":[{"id":"fake"}]}');
    let raw = ""; for await (const c of q) raw += c;
    const m = JSON.parse(raw).messages, p = { system: m[0].content as string, user: m.at(-1).content as string }; asked.push(p);
    const a = answer(p);
    if (typeof a === "number") return void r.writeHead(a).end("{}");
    r.setHeader("content-type", "text/event-stream");
    for (const x of [{ choices: [{ delta: { content: a } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 90, completion_tokens: 10 } }]) r.write(`data: ${JSON.stringify(x)}\n\n`);
    r.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
  const d = mkdtempSync(tmpdir() + "/tls-");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${d}/k`, "-out", `${d}/c`, "-days", "1", "-subj", "/CN=api.partner.test", "-addext", "subjectAltName=DNS:api.partner.test"], { stdio: "ignore" });
  other = createTls({ key: readFileSync(`${d}/k`), cert: readFileSync(`${d}/c`) }, async (q, r) => { let b = ""; for await (const c of q) b += c; got.push({ method: q.method!, url: q.url!, headers: q.headers, body: b }); r.writeHead(status, { "content-type": "application/json", location: "https://elsewhere.test/" }).end(JSON.stringify(respond)); });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r)); otherPort = (other.address() as AddressInfo).port;
  testing.trust = { ca: readFileSync(`${d}/c`, "utf8"), lookup: "127.0.0.1" };
  root = (await call("POST", "/auth/login", undefined, { email: "root@example.com", password: PW })).cookie!;
  const platform = (await one("select id from organizations where type='platform'")).id;
  const ai = await ok("POST", `/orgs/${platform}/providers`, root, { kind: "custom", name: "Stand-in", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, shared: true });
  if (!(await one("select 1 from ai_models where provider_id=$1", [ai.id]))) await ok("POST", `/providers/${ai.id}/models`, root, { model: "fake" });
  A = await side("a"); B = await side("b");
});
beforeEach(async () => { await redis.flushall(); await owner.query("update workflows set status='paused', next_run_at=null where status='active'"); asked.length = 0; got.length = 0; status = 200; respond = { id: 7 }; answer = () => "ok"; });
afterAll(async () => { delete testing.trust; model.close(); other.close(); await closeEvents(); await closeDb(); await closeRedis(); await worker.end(); await owner.end(); redis.disconnect(); });

describe("small parts", () => {
  it("reads phone numbers, times, CSV and JSON the way people write them", () => {
    expect(["98000 00001", "+91 98000-00001", "0091 9800000001", "09800000001", "919800000001"].map(cleanPhone)).toEqual(Array(5).fill("+919800000001"));
    expect(cleanPhone("+1 (415) 555-0100")).toBe("+14155550100");
    expect(details(["my order is 2027011512345 and it cost 4,200", "mail Asha.R@Example.com or 98000 00001"])).toEqual({ email: "asha.r@example.com", phone: "+919800000001" });
    expect(details(["order 12345678 total 1500000000"]).phone).toBeUndefined();
    expect(fromLocal("2027-01-15T10:30", "Asia/Kolkata").toISOString()).toBe("2027-01-15T05:00:00.000Z");
    expect(parseWhen("2027-07-01 09:00", "America/New_York")!.toISOString()).toBe("2027-07-01T13:00:00.000Z");
    expect(parseWhen("next Tuesday", "Asia/Kolkata")).toBeNull();
    const at = (c: object, d: string) => nextRun({ time: "09:00", timezone: "Asia/Kolkata", ...c }, new Date(d)).toISOString();
    expect(at({ every: "day" }, "2027-01-15T03:30:00Z")).toBe("2027-01-16T03:30:00.000Z");
    expect(at({ every: "week", weekday: "Mon" }, "2027-01-15T00:00:00Z")).toBe("2027-01-18T03:30:00.000Z");
    expect(at({ every: "month", monthday: 31 }, "2027-02-01T00:00:00Z")).toBe("2027-02-28T03:30:00.000Z");
    expect(at({ every: "hour" }, "2027-01-15T03:30:00Z")).toBe("2027-01-15T04:00:00.000Z");
    expect(parseCsv('\uFEFFName;Note\r\n"Rao; Asha";"said ""hi""\nthere"\r\n\r\n')).toEqual([["Name", "Note"], ["Rao; Asha", 'said "hi"\nthere']]);
    expect(readJson('Sure! {"a": {"b": 1}} hope that helps')).toEqual({ a: { b: 1 } });
    expect(readJson("no")).toBeNull();
  });
  it("fills values once and compares numbers as numbers", () => {
    const v = { trigger: { text: "{{contact.phone}}", n: "1,200" }, contact: { phone: "+91" } };
    expect(fill("a {{trigger.text}} {{trigger.none}} {{constructor.name}}!", v)).toBe("a {{contact.phone}}  !");
    expect(passes("all", [{ left: "{{trigger.n}}", op: "more", right: "999" }], v)).toBe(true);
    expect(passes("any", [{ left: "", op: "more", right: "1" }, { left: "Refund", op: "contains", right: "refund" }], v)).toBe(true);
    expect(passes("all", [{ left: "x", op: "more", right: "1" }], v)).toBe(false);
  });
  it("never calls addresses inside our network", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.18.0.2", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::"]) expect(isPublic(ip), ip).toBe(false);
    expect(isPublic("8.8.8.8") && isPublic("2606:4700::1111")).toBe(true);
    const keep = testing.trust; delete testing.trust;
    try {
      for (const url of ["https://localhost/", "https://127.0.0.1/", "https://[::1]/", "https://2130706433/", "https://0x7f.1/"]) await expect(callOut({ method: "GET", url, headers: {} }), url).rejects.toThrow("public internet");
      await expect(callOut({ method: "GET", url: "http://example.com/", headers: {} })).rejects.toThrow("https");
    } finally { testing.trust = keep; }
  });
  it("finds mistakes in a drawing before it is published", () => {
    for (const [k, t] of Object.entries(WORKFLOW_TEMPLATES)) if (k !== "blank" && k !== "tell_team") expect(checkGraph(t.graph), k).toEqual([]);
    const msgs = (g: Graph) => checkGraph(g).map((p) => p.message).join(" ");
    expect(msgs(draw([["s", "start.message"], ["r", "reply", { text: "hi" }]], []))).toContain("nothing leads here");
    expect(msgs(draw([["s", "start.message"], ["r", "reply", { text: "{{ai9.text}}" }]], ["s>r"]))).toContain("doesn't come from an earlier step");
    expect(msgs(draw([["s", "start.message"], ["a", "reply", { text: "hi" }], ["b", "reply", { text: "hi" }]], ["s>a", "a>b", "b>a"]))).toContain("lead back to this step");
    expect(msgs(draw([["s", "start.lead"], ["r", "reply", { text: "hi" }]], ["s>r"]))).toContain("needs a start with a chat");
    for (const url of ["http://x.test/", "https://{{trigger.text}}/", "https://a@x.test/", "https://x.{{trigger.text}}.test/"]) expect(msgs(draw([["s", "start.message"], ["h", "http", { url }]], ["s>h"])), url).toContain("fixed site name");
  });
});

describe("CRM", () => {
  let contact: string, lead: string;
  it("keeps contacts, leads and history, and says what is wrong in plain words", async () => {
    contact = (await ok("POST", `/orgs/${A.org}/contacts`, A.staff, { name: "Asha Rao", phone: "98000 00001", tags: "VIP, vip, Pune" })).id;
    expect((await call("POST", `/orgs/${A.org}/contacts`, A.staff, { phone: "+919800000001" })).body.error.fields.phone).toContain("Another contact");
    expect((await call("POST", `/orgs/${A.org}/contacts`, A.staff, { company: "Only a company" })).status).toBe(422);
    lead = (await ok("POST", `/orgs/${A.org}/leads`, A.staff, { contactId: contact, title: "2-bedroom flat", valueMinor: 800000000 })).id;
    await ok("PATCH", `/leads/${lead}`, A.boss, { stage: "contacted", score: 40 });
    await ok("PATCH", `/contacts/${contact}`, A.boss, { company: "Rao Traders" });
    await ok("POST", `/contacts/${contact}/notes`, A.boss, { body: "Prefers evenings" });
    const c = await ok("GET", `/contacts/${contact}`, A.staff), h = await ok("GET", `/contacts/${contact}/activity`, A.staff);
    expect([c.phone, c.tags, c.leads[0].stage, c.company]).toEqual(["+919800000001", ["vip", "pune"], "contacted", "Rao Traders"]);
    expect(h.map((x: any) => x.kind)).toEqual(["note", "changed", "stage", "changed", "created", "created"]);
    expect(h[1]).toMatchObject({ who: "Priya Nair", changes: { company: [null, "Rao Traders"] } });
    const b = await ok("GET", `/orgs/${A.org}/leads`, A.staff);
    expect(b.find((s: any) => s.stage === "contacted")).toMatchObject({ count: 1, valueMinor: 800000000 });
    expect((await ok("GET", `/orgs/${A.org}/contacts?q=0000001&tag=VIP`, A.staff)).total).toBe(1);
  });
  it("keeps customers apart in the API and in the database itself", async () => {
    const appt = (await ok("POST", `/orgs/${A.org}/appointments`, A.boss, { contactId: contact, title: "Visit", startsAt: "2031-01-15T10:30", minutes: 30 })).id, rem = (await ok("POST", `/contacts/${contact}/reminders`, A.boss, { title: "Call", dueAt: "2031-01-15T10:30" })).id;
    for (const [m, p, b] of [["GET", `/contacts/${contact}`], ["PATCH", `/contacts/${contact}`, { name: "X" }], ["DELETE", `/contacts/${contact}`], ["GET", `/contacts/${contact}/activity`], ["POST", `/contacts/${contact}/notes`, { body: "x" }], ["PATCH", `/leads/${lead}`, { score: 1 }], ["DELETE", `/leads/${lead}`], ["PATCH", `/appointments/${appt}`, { status: "cancelled" }], ["PATCH", `/reminders/${rem}`, { done: true }], ["GET", `/orgs/${A.org}/contacts`], ["GET", `/orgs/${A.org}/contacts.csv`], ["GET", `/orgs/${A.org}/leads`], ["GET", `/orgs/${A.org}/workflow-runs`]] as const)
      for (const who of [B.boss, B.own]) expect((await call(m, p, who, b)).status, `${m} ${p}`).toBe(404);
    expect((await call("POST", `/orgs/${B.org}/leads`, B.boss, { contactId: contact, title: "Stolen" })).status).toBe(422);
    const tables = ["crm_contacts", "crm_leads", "crm_activities", "crm_appointments", "crm_reminders", "crm_settings", "crm_fields", "crm_contact_visitors"];
    for (const t of tables) {
      expect((await asUser(B.bossId, (tx) => tx.one(`select count(*) n from ${t} where org_id = $1`, [A.org])))!.n, t).toBe(0);
      expect((await asTenant(B.org, (tx) => tx.one(`select count(*) n from ${t} where org_id = $1`, [A.org])))!.n, t).toBe(0);
    }
    await expect(asTenant(B.org, (tx) => tx.q("insert into crm_contacts (org_id, name) values ($1,'x')", [A.org]))).rejects.toThrow(/row-level security/);
    await expect(asTenant(B.org, (tx) => tx.q("insert into crm_leads (org_id, contact_id, title) values ($1,$2,'x')", [B.org, contact]))).rejects.toThrow(/foreign key/);
    // A website visitor shares the runtime role, and still sees no CRM.
    const v = await says(A, "hello");
    for (const t of [...tables, "workflows", "workflow_runs", "workflow_approvals", "crm_chat_reads"]) expect(await asVisitor({ orgId: A.org, visitorId: v.visitor }, (tx) => tx.q(`select org_id from ${t}`)), t).toEqual([]);
    await expect(asVisitor({ orgId: A.org, visitorId: v.visitor }, (tx) => tx.q("select 1 from workflow_events"))).rejects.toThrow("permission denied");
    await expect(asVisitor({ orgId: A.org, visitorId: v.visitor }, (tx) => tx.q("select app.emit_event('webhook', 'x', '{}')"))).rejects.toThrow("no customer");
    // Agency people reach their own customers.
    expect((await ok("GET", `/contacts/${contact}`, A.own)).name).toBe("Asha Rao");
  });
  it("limits what employees may do, and nobody can rewrite history", async () => {
    for (const [m, p, b] of [["DELETE", `/contacts/${contact}`], ["GET", `/orgs/${A.org}/contacts.csv`], ["POST", `/orgs/${A.org}/contacts/import`, { csv: "Name\nX" }], ["PUT", `/orgs/${A.org}/crm-settings`, { captureContacts: false, aiNotes: false }]] as const) expect((await call(m, p, A.staff, b)).status, p).toBe(403);
    await expect(asUser(A.bossId, (tx) => tx.q("update crm_activities set body = 'x'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.bossId, (tx) => tx.q("insert into crm_activities (org_id, contact_id, kind, actor, body) values ($1,$2,'note','ai','x')", [A.org, contact]))).rejects.toThrow(/row-level security/);
    await expect(asTenant(A.org, (tx) => tx.q("insert into crm_activities (org_id, contact_id, kind, actor, body) values ($1,$2,'note','person','x')", [A.org, contact]))).rejects.toThrow(/row-level security/);
    expect((await call("PATCH", `/leads/${lead}`, A.boss, { ownerId: B.bossId })).status).toBe(422);
  });
  it("refuses two appointments for one person at one time", async () => {
    const book = (startsAt: string, assignedTo: string | null) => call("POST", `/orgs/${A.org}/appointments`, A.boss, { contactId: contact, title: "Visit", startsAt, minutes: 60, assignedTo });
    expect((await book("2031-02-01T10:00", A.staffId)).status).toBe(200);
    expect((await book("2031-02-01T10:30", A.staffId)).body.error).toMatchObject({ code: "busy" });
    expect((await book("2031-02-01T11:00", A.staffId)).status).toBe(200);
    expect((await book("2031-02-01T10:30", A.bossId)).status).toBe(200);
    expect((await one("select starts_at from crm_appointments where assigned_to=$1 order by starts_at limit 1", [A.staffId])).starts_at.toISOString()).toBe("2031-02-01T04:30:00.000Z");
  });
  it("imports without overwriting, and exports without formulas", async () => {
    await ok("POST", `/orgs/${A.org}/crm-fields`, A.boss, { label: "Budget", kind: "number" });
    const csv = `Name,Mobile,Email,Budget,Stage\nAsha R,9800000001,asha@x.test,80,\n"=HYPERLINK(""http://e.test"")",9800000002,,,Qualified\n,,,5,\nBad,,not-an-email,,\nBad2,9800000003,,lots,`;
    const wf = await live(A, draw([["s", "start.lead"], ["w", "wait"]], ["s>w"]));
    expect(await ok("POST", `/orgs/${A.org}/contacts/import`, A.boss, { csv, createLeads: true })).toMatchObject({ added: 1, updated: 1, skippedCount: 3, skipped: [{ row: 4 }, { row: 5 }, { row: 6 }] });
    const c = await ok("GET", `/contacts/${contact}`, A.boss);
    expect([c.name, c.email, c.custom]).toEqual(["Asha Rao", "asha@x.test", { budget: 80 }]);
    expect((await ok("GET", `/orgs/${A.org}/leads`, A.boss)).find((s: any) => s.stage === "qualified").count).toBe(1);
    await work(); expect(await lastRun(wf)).toBeUndefined(); // an import starts no workflows
    const out = await ok("GET", `/orgs/${A.org}/contacts.csv`, A.boss);
    expect(out).toContain(`"'=HYPERLINK(""http://e.test"")"`); expect(out).toContain("+919800000001");
    expect((await call("POST", `/orgs/${A.org}/contacts/import`, A.boss, { csv: "Colour\nred" })).body.error.code).toBe("bad_csv");
  });
  it("saves details that visitors typed themselves, once, and leaves people's edits alone", async () => {
    const quiet = (c: string) => owner.query("update conversations set last_message_at = now() - interval '11 minutes' where id=$1", [c]);
    const v = await says(A, "Hi, I'm looking for a flat"); await says(A, "call me on 98111 11111", { conv: v.conv });
    await readChats(worker); expect(await one("select 1 from crm_contacts where phone='+919811111111'")).toBeUndefined(); // still chatting
    await quiet(v.conv); await readChats(worker); await readChats(worker);
    const c = await one("select * from crm_contacts where phone='+919811111111'"), l = await all("select * from crm_leads where contact_id=$1", [c.id]);
    expect([c.source, l.length, l[0].title, l[0].conversation_id]).toEqual(["website", 1, "Enquiry from website chat", v.conv]);
    expect(await all("select kind, actor from crm_activities where contact_id=$1 order by id", [c.id])).toEqual([{ kind: "created", actor: "visitor" }, { kind: "chat", actor: "visitor" }, { kind: "created", actor: "visitor" }]);
    // With AI notes on, the next chat is read by the AI. A person's own score stays.
    await ok("PUT", `/orgs/${A.org}/crm-settings`, A.boss, { captureContacts: true, aiNotes: true });
    await ok("PATCH", `/leads/${l[0].id}`, A.boss, { score: 90 });
    setAnswer(() => '```json\n{"wants": "2-bedroom flat in Pune", "summary": "Wants to move in March.", "score": 20}\n```');
    await says(A, "I want to move in March", { conv: v.conv }); await quiet(v.conv); await readChats(worker);
    expect(await one("select title, summary, score from crm_leads where id=$1", [l[0].id])).toEqual({ title: "2-bedroom flat in Pune", summary: "Wants to move in March.", score: 90 });
    expect((await one("select count(*)::int n, sum(messages)::int m from usage_records where event_key like 'step:notes:%'"))).toEqual({ n: 1, m: 1 });
    // Another customer can't read it, whoever asks.
    expect(await readChat(B.org, v.conv)).toBe(false);
    await ok("PUT", `/orgs/${A.org}/crm-settings`, A.boss, { captureContacts: false, aiNotes: false });
    const w = await says(A, "mail me at off@x.test"); await quiet(w.conv); await readChats(worker);
    expect(await one("select 1 from crm_contacts where email='off@x.test'")).toBeUndefined();
    await ok("PUT", `/orgs/${A.org}/crm-settings`, A.boss, { captureContacts: true, aiNotes: false });
  });
  it("emails a follow-up once, under the agency's name", async () => {
    await ok("POST", `/contacts/${contact}/reminders`, A.boss, { title: "Send brochure", dueAt: "2026-01-01T10:00", assignedTo: A.staffId });
    expect([await remindPeople(worker, H), await remindPeople(worker, H)]).toEqual([1, 0]);
    expect(await one("select to_email, from_name, body_text from email_outbox where subject='Follow up: Send brochure'")).toMatchObject({ to_email: "staff@fa.test", from_name: "Flow Agency a", body_text: expect.stringContaining(`/portal/${A.slug}/contacts/${contact}`) });
  });
});

describe("workflows", () => {
  it("runs from a chat message, once, and replies in the same chat", async () => {
    const id = await live(A, draw([["s", "start.message", { channel: "whatsapp", which: "first" }], ["ai1", "ai", { prompt: "Sort: {{trigger.text}}", answer: "choice", choices: "sales, support" }], ["if1", "if", { rules: [{ left: "{{ai1.text}}", op: "is", right: "Sales" }] }], ["r", "reply", { text: "Hi {{contact.name}}, sales will write soon." }]], ["s>ai1", "ai1>if1", "if1.yes>r"]));
    setAnswer(() => "**Sales**.");
    const m = await says(A, "What does a flat cost?", { channel: "whatsapp", name: "Ravi", phone: "+919822222222" });
    await says(A, "Hello?", { conv: m.conv }); await says(A, "other channel");
    await work();
    const runs = await all("select * from workflow_runs where workflow_id=$1", [id]);
    expect(runs.map((r) => r.status)).toEqual(["completed"]);
    expect((await steps(runs[0].id)).map((s) => [s.node_id, s.status])).toEqual([["s", "completed"], ["ai1", "completed"], ["if1", "completed"], ["r", "completed"]]);
    expect((await all("select content from messages where conversation_id=$1 and role='agent'", [m.conv])).map((x) => x.content)).toEqual(["Hi Ravi, sales will write soon."]);
    expect((await one("select count(*)::int n from usage_records where customer_id=$1 and conversation_id=$2", [A.org, m.conv])).n).toBe(1);
    expect(asked[0]!.system).toContain("sales | support");
    // Nothing of it is visible to another customer.
    for (const [me, p] of [["GET", `/workflows/${id}`], ["PATCH", `/workflows/${id}`], ["POST", `/workflows/${id}/publish`], ["DELETE", `/workflows/${id}`], ["GET", `/workflow-runs/${runs[0].id}`], ["POST", `/workflow-runs/${runs[0].id}/replay`], ["POST", `/workflow-runs/${runs[0].id}/stop`]] as const) expect((await call(me, p, B.boss, me === "PATCH" ? { name: "Mine" } : undefined)).status, p).toBe(404);
    for (const t of ["workflows", "workflow_versions", "workflow_runs", "workflow_steps"]) expect(await asTenant(B.org, (tx) => tx.q(`select id from ${t} where org_id=$1`, [A.org])), t).toEqual([]);
    expect((await call("PATCH", `/workflows/${id}`, A.staff, { name: "Mine" })).status).toBe(403);
  });
  it("saves a lead from what the AI found, and never tells a website visitor what we know about someone else", async () => {
    const known = (await ok("POST", `/orgs/${A.org}/contacts`, A.boss, { name: "Secret Name", email: "known@x.test", phone: "9833333333" })).id;
    const id = await live(A, draw([["s", "start.message"], ["ai1", "ai", { prompt: "{{trigger.text}}", answer: "details", details: [{ name: "email", value: "their email" }, { name: "wants", value: "" }] }], ["save", "crm.save", { email: "{{ai1.email}}", title: "{{ai1.wants}}", score: "250", tags: "Chat" }], ["up", "crm.update", { stage: "qualified", note: "From chat" }], ["r", "reply", { text: "Thanks {{contact.name}}{{contact.phone}}{{lead.title}}." }]], ["s>ai1", "ai1>save", "save>up", "up>r"]));
    setAnswer(() => '{"email": "known@x.test", "wants": "a villa"}');
    const m = await says(A, "I am known@x.test"); await work();
    expect((await lastRun(id)).status).toBe("completed");
    expect(await one("select title, stage, score from crm_leads where contact_id=$1", [known])).toEqual({ title: "a villa", stage: "qualified", score: 100 });
    expect((await one("select name, tags from crm_contacts where id=$1", [known]))).toEqual({ name: "Secret Name", tags: ["chat"] });
    expect((await one("select content from messages where conversation_id=$1 and role='agent'", [m.conv])).content).toBe("Thanks .");
  });
  it("repeats for each item, inside another repeat, and goes on afterwards", async () => {
    const id = await live(A, draw([["s", "start.webhook"], ["o", "each", { list: "{{trigger.body.groups}}" }], ["i", "each", { list: "{{item.names}}" }], ["h", "http", { method: "POST", url: "https://api.partner.test:" + otherPort + "/add/{{item}}", fields: [{ name: "who", value: "{{item}}" }, { name: "n", value: "{{trigger.body.n}}" }] }], ["end", "http", { method: "GET", url: `https://api.partner.test:${otherPort}/end?n={{o.count}}` }]], ["s>o", "o.each>i", "i.each>h", "o.done>end"]));
    const { url } = await ok("POST", `/workflows/${id}/hook`, A.boss, { signed: false }), path = url.slice((H + "/api/v1").length);
    await ok("POST", path, undefined, { n: 5, groups: [{ names: ["a/../b", "c"] }, { names: [] }, { names: "d, e" }] }); await work();
    expect((await lastRun(id)).error).toBeNull();
    expect(got.map((g) => g.url)).toEqual(["/add/a%2F..%2Fb", "/add/c", "/add/d", "/add/e", "/end?n=3"]);
    expect(JSON.parse(got[0]!.body)).toEqual({ who: "a/../b", n: 5 });
  });
  it("tries again, takes the failed exit, and explains a failure", async () => {
    const url = `https://api.partner.test:${otherPort}/x`;
    const a = await live(A, draw([["s", "start.webhook"], ["h", "http", { url, header: "Authorization", secret: "Bearer top-secret" }, 1], ["n", "notify", { people: [A.staffId], subject: "Failed", text: "{{h.error}}" }]], ["s>h", "h.failed>n"]));
    const hook = (await ok("POST", `/workflows/${a}/hook`, A.boss, { signed: false })).url.slice((H + "/api/v1").length);
    status = 500; await ok("POST", hook, undefined, {}); await work();
    let r = await lastRun(a); expect([r.status, got.length]).toEqual(["waiting", 1]);
    await due(r.id); await work(); r = await lastRun(a);
    expect([r.status, got.length, got[0]!.headers.authorization, got[0]!.headers["idempotency-key"] === got[1]!.headers["idempotency-key"]]).toEqual(["completed", 2, "Bearer top-secret", true]);
    expect((await one("select body_text from email_outbox where subject='Failed'")).body_text).toBe("It answered with status 500.");
    // The key is encrypted, hidden from everyone, and can't be pointed at another site.
    const w = await ok("GET", `/workflows/${a}`, A.boss); expect(JSON.stringify(w)).not.toMatch(/top-secret|v1[.:]/); expect(w.graph.nodes[1].config.secret).toBe("kept"); expect(w.changed).toBe(false);
    expect(JSON.stringify(await all("select draft from workflows where id=$1", [a]))).not.toContain("top-secret");
    const moved = structuredClone(w.graph); moved.nodes[1].config.url = "https://evil.test/x";
    expect((await call("PATCH", `/workflows/${a}`, A.boss, { graph: moved })).body.error.code).toBe("key_moved");
    await ok("PATCH", `/workflows/${a}`, A.boss, { graph: w.graph }); expect((await ok("GET", `/workflows/${a}`, A.boss)).changed).toBe(false);
    // Without a failed exit the run stops and says where. A redirect is not followed.
    const b = await live(A, draw([["s", "start.webhook"], ["h", "http", { url }]], ["s>h"])); status = 302;
    await ok("POST", (await ok("POST", `/workflows/${b}/hook`, A.boss, { signed: false })).url.slice((H + "/api/v1").length), undefined, {}); await work();
    expect(await lastRun(b)).toMatchObject({ status: "failed", error: "Call another system: It answered with status 302." });
  });
  it("doesn't send a request twice when a worker dies in the middle", async () => {
    const url = `https://api.partner.test:${otherPort}/pay`, id = await live(A, draw([["s", "start.webhook"], ["h", "http", { url }, 3]], ["s>h"]));
    const hook = (await ok("POST", `/workflows/${id}/hook`, A.boss, { signed: false })).url.slice((H + "/api/v1").length); await ok("POST", hook, undefined, {}); await startRuns(worker);
    const r = await lastRun(id);
    // The state a killed worker leaves: the start is done and the request was marked as started.
    await owner.query("update workflow_runs set status='running', claim=1, steps_done=1, state = jsonb_set(state, '{next}', '\"h\"') where id=$1", [r.id]);
    await owner.query("insert into workflow_steps (org_id, run_id, position, node_id, node_type, status) values ($1,$2,2,'h','http','running')", [A.org, r.id]);
    await due(r.id); await work();
    expect(got).toEqual([]); expect(await lastRun(id)).toMatchObject({ status: "failed", error: expect.stringContaining("can't tell whether it arrived") });
    // Replaying starts again on purpose.
    const again = await ok("POST", `/workflow-runs/${r.id}/replay`, A.boss); await work();
    expect(got.length).toBe(1); expect(await one("select status, replay_of from workflow_runs where id=$1", [again.id])).toEqual({ status: "completed", replay_of: r.id });
  });
  it("waits for approval from someone who may give it", async () => {
    const id = await live(A, draw([["s", "start.message", { which: "every" }], ["ok", "approval", { title: "Refund for {{contact.name}}", details: "{{trigger.text}}", hours: 2 }], ["yes", "reply", { text: "Approved {{ok.note}}", always: true }], ["no", "handoff", { reason: "Refused" }]], ["s>ok", "ok.approved>yes", "ok.refused>no"]));
    const ask = async () => { const m = await says(A, "refund please", { name: "Ravi" }); await work(); return { m, a: await one("select a.* from workflow_approvals a join workflow_runs r on r.id=a.run_id where r.subject_id=$1", [m.conv]) }; };
    const one1 = await ask(); expect(one1.a).toMatchObject({ status: "pending", title: "Refund for Ravi" });
    expect((await all("select to_email, body_text from email_outbox where subject='Approval needed: Refund for Ravi'")).map((e) => [e.to_email, e.body_text.includes(`/portal/${A.slug}/workflows/approvals`)])).toEqual([["boss@fa.test", true]]);
    expect((await call("POST", `/approvals/${one1.a.id}`, A.staff, { approve: true })).status).toBe(403);
    expect((await call("POST", `/approvals/${one1.a.id}`, B.boss, { approve: true })).status).toBe(404);
    expect(await asUser(B.bossId, (tx) => tx.one("select app.decide_approval($1, true, '') o", [one1.a.id]))).toEqual({ o: null });
    await work(); expect((await one("select count(*)::int n from messages where conversation_id=$1 and role='agent'", [one1.m.conv])).n).toBe(0);
    await ok("POST", `/approvals/${one1.a.id}`, A.boss, { approve: true, note: "today" }); await work();
    expect((await one("select content from messages where conversation_id=$1 and role='agent'", [one1.m.conv])).content).toBe("Approved today");
    expect((await call("POST", `/approvals/${one1.a.id}`, A.boss, { approve: false })).body.error.code).toBe("decided");
    const two = await ask(); await ok("POST", `/approvals/${two.a.id}`, A.own, { approve: false }); await work();
    expect((await one("select status from conversations where id=$1", [two.m.conv])).status).toBe("waiting");
    const three = await ask(); await owner.query("update workflow_approvals set expires_at = now() - interval '1 minute' where id=$1", [three.a.id]); await due(three.a.run_id);
    expect((await call("POST", `/approvals/${three.a.id}`, A.boss, { approve: true })).status).toBe(409); await work();
    expect((await one("select a.status, c.status chat from workflow_approvals a, conversations c where a.id=$1 and c.id=$2", [three.a.id, three.m.conv]))).toEqual({ status: "expired", chat: "waiting" });
    expect((await lastRun(id)).status).toBe("completed");
  });
  it("reminds before an appointment, and not for one that moved or was cancelled", async () => {
    const id = await live(A, draw([["s", "start.appointment"], ["w", "wait", { mode: "before", amount: 2, unit: "hours" }], ["n", "notify", { people: [A.bossId], subject: "Visit soon", text: "{{contact.name}} {{trigger.place}}" }]], ["s>w", "w>n"]));
    const c = (await ok("POST", `/orgs/${A.org}/contacts`, A.boss, { name: "Meera" })).id, ap = (await ok("POST", `/orgs/${A.org}/appointments`, A.boss, { contactId: c, title: "Visit", startsAt: "2027-06-01T10:00", minutes: 30, place: "Baner" })).id; await work();
    const first = await lastRun(id); expect([first.status, first.resume_at.toISOString()]).toEqual(["waiting", "2027-06-01T02:30:00.000Z"]);
    await ok("PATCH", `/appointments/${ap}`, A.boss, { startsAt: "2027-06-02T10:00" }); await work();
    expect((await one("select status from workflow_runs where id=$1", [first.id])).status).toBe("cancelled");
    const second = await lastRun(id); expect(second.resume_at.toISOString()).toBe("2027-06-02T02:30:00.000Z");
    await due(second.id); await work(); expect((await one("select body_text from email_outbox where subject='Visit soon'")).body_text).toBe("Meera Baner");
    await ok("PATCH", `/appointments/${ap}`, A.boss, { startsAt: "2027-06-03T10:00" }); await work(); const third = await lastRun(id);
    await ok("PATCH", `/appointments/${ap}`, A.boss, { status: "cancelled" }); await due(third.id); await work();
    expect((await one("select status from workflow_runs where id=$1", [third.id])).status).toBe("cancelled");
    // Erasing the person erases what runs kept about them.
    await ok("DELETE", `/contacts/${c}`, A.boss); expect((await one("select count(*)::int n from workflow_runs where state::text like '%Meera%'")).n).toBe(0);
  });
  it("runs schedules once per time, also after a pause in service", async () => {
    const id = await live(A, draw([["s", "start.schedule", { every: "hour" }], ["n", "notify", { people: [A.bossId], subject: "Hourly", text: "{{trigger.at}}" }]], ["s>n"]));
    await runSchedules(worker); await work(); expect(await lastRun(id)).toBeUndefined();
    await owner.query("update workflows set next_run_at = '2026-01-01T00:00:00Z' where id=$1", [id]);
    await Promise.all([runSchedules(worker), runSchedules(worker)]); await work();
    expect((await all("select status from workflow_runs where workflow_id=$1", [id])).length).toBe(1);
    expect((await one("select next_run_at > now() ok from workflows where id=$1", [id])).ok).toBe(true);
    await ok("PATCH", `/workflows/${id}`, A.boss, { status: "paused" }); expect((await one("select next_run_at from workflows where id=$1", [id])).next_run_at).toBeNull();
  });
  it("accepts a webhook only at its address, and with its signature when it has one", async () => {
    const id = await live(A, draw([["s", "start.webhook"], ["save", "crm.save", { name: "{{trigger.body.name}}", phone: "{{trigger.body.phone}}", title: "Form" }]], ["s>save"]));
    const h = await ok("POST", `/workflows/${id}/hook`, A.boss, { signed: true }), path = h.url.slice((H + "/api/v1").length), body = JSON.stringify({ name: "Form Person", phone: "9844444444" });
    const t = String(Math.floor(Date.now() / 1000)), signed = { "x-timestamp": t, "x-signature": hookSignature(h.secret, t, body), origin: "https://elsewhere.test" };
    expect((await call("POST", path, undefined, body)).status).toBe(401);
    expect((await call("POST", path, undefined, body.replace("Form", "Evil"), signed)).status).toBe(401);
    const old = String(Number(t) - 600); expect((await call("POST", path, undefined, body, { ...signed, "x-timestamp": old, "x-signature": hookSignature(h.secret, old, body) })).status).toBe(401);
    expect((await call("POST", "/hooks/" + "a".repeat(43), undefined, body)).status).toBe(404);
    expect((await ok("POST", path, undefined, body, signed)).repeated).toBe(false); expect((await ok("POST", path, undefined, body, signed)).repeated).toBe(true); await work();
    expect((await all("select 1 from workflow_runs where workflow_id=$1", [id])).length).toBe(1);
    expect(await one("select name, source from crm_contacts where phone='+919844444444'")).toEqual({ name: "Form Person", source: "workflow" });
    const plain = (await ok("POST", `/workflows/${id}/hook`, A.boss, { signed: false })).url.slice((H + "/api/v1").length); expect((await call("POST", path, undefined, body, signed)).status).toBe(404);
    await ok("POST", plain, undefined, "name=Web+Form&phone=9855555555", { "content-type": "application/x-www-form-urlencoded", "idempotency-key": "one" });
    expect((await ok("POST", plain, undefined, "name=Web+Form", { "content-type": "application/x-www-form-urlencoded", "idempotency-key": "one" })).repeated).toBe(true); await work();
    expect(await one("select name from crm_contacts where phone='+919855555555'")).toEqual({ name: "Web Form" });
    await ok("PATCH", `/workflows/${id}`, A.boss, { status: "paused" }); expect((await call("POST", plain, undefined, "{}")).status).toBe(404);
  });
  it("tests a drawing without contacting anyone or changing anything", async () => {
    const g = draw([["s", "start.message"], ["ai1", "ai", { prompt: "{{trigger.text}}" }], ["save", "crm.save", { title: "{{ai1.text}}" }], ["ok", "approval", { title: "Sure?" }], ["w", "wait"], ["h", "http", { url: `https://api.partner.test:${otherPort}/x` }], ["r", "reply", { text: "Hi {{contact.name}}" }], ["n", "notify", { people: [A.bossId], subject: "TestOnly", text: "x" }]], ["s>ai1", "ai1>save", "save>ok", "ok.approved>w", "w>h", "h>r", "r>n"]);
    const { id } = await ok("POST", `/orgs/${A.org}/workflows`, A.boss, { name: "Try" }); await ok("PATCH", `/workflows/${id}`, A.boss, { graph: g });
    const real = await says(A, "real chat"), before = await one("select (select count(*) from crm_contacts) c, (select count(*) from messages) m, (select count(*) from email_outbox) e");
    const t = await ok("POST", `/workflows/${id}/test`, A.boss, { data: { text: "hello", conversationId: real.conv }, contact: { name: "Asha" } }); await work();
    const r = await ok("GET", `/workflow-runs/${t.id}`, A.staff); expect(r.status).toBe("completed"); expect(r.steps.length).toBe(8); expect(r.steps[6].output).toMatchObject({ test: true, would: { text: "Hi Asha" } });
    expect(await one("select (select count(*) from crm_contacts) c, (select count(*) from messages) m, (select count(*) from email_outbox) e")).toEqual(before); expect(got).toEqual([]);
  });
  it("stops workflows that set each other off, and runs nothing for a suspended or cancelled account", async () => {
    const id = await live(A, draw([["s", "start.lead_stage"], ["i", "if", { rules: [{ left: "{{trigger.stage}}", op: "is", right: "new" }] }], ["a", "crm.update", { stage: "contacted" }], ["b", "crm.update", { stage: "new" }]], ["s>i", "i.yes>a", "i.no>b"]));
    const c = (await ok("POST", `/orgs/${A.org}/contacts`, A.boss, { name: "Loop" })).id, l = (await ok("POST", `/orgs/${A.org}/leads`, A.boss, { contactId: c, title: "Loop" })).id;
    await ok("PATCH", `/leads/${l}`, A.boss, { stage: "contacted" }); await work();
    expect((await all("select 1 from workflow_runs where workflow_id=$1", [id])).length).toBe(5);
    const w = await live(B, draw([["s", "start.message"], ["r", "reply", { text: "hi" }]], ["s>r"])); const m = await says(B, "hello"); await startRuns(worker);
    await ok("PATCH", `/customers/${B.org}`, B.own, { status: "suspended" }); await work(); expect((await lastRun(w)).status).toBe("queued");
    await ok("PATCH", `/customers/${B.org}`, B.own, { status: "active" }); await owner.query("update subscriptions set status='cancelled' where subscriber_org_id=$1", [B.org]); await work(); expect((await lastRun(w)).status).toBe("queued");
    await owner.query("update subscriptions set status='trialing' where subscriber_org_id=$1", [B.org]); await work(); expect((await lastRun(w)).status).toBe("completed");
    expect((await one("select count(*)::int n from messages where conversation_id=$1 and role='agent'", [m.conv])).n).toBe(1);
  });
  it("keeps versions, can stop a run, and clears old runs", async () => {
    const g = draw([["s", "start.lead"], ["w", "wait"], ["u", "crm.update", { stage: "contacted" }]], ["s>w", "w>u"]), id = await live(A, g), c = (await ok("POST", `/orgs/${A.org}/contacts`, A.boss, { name: "Versions" })).id;
    await ok("POST", `/orgs/${A.org}/leads`, A.boss, { contactId: c, title: "L" }); await work(); const r = await lastRun(id); expect(r.status).toBe("waiting");
    // A new version doesn't change runs that have started.
    const g2 = structuredClone(g); g2.nodes[2]!.config.stage = "lost"; await ok("PATCH", `/workflows/${id}`, A.boss, { graph: g2 }); expect(await ok("POST", `/workflows/${id}/publish`, A.boss)).toEqual({ version: 2 });
    await due(r.id); await work(); expect((await one("select stage from crm_leads where contact_id=$1", [c])).stage).toBe("contacted");
    await ok("POST", `/workflows/${id}/versions/1/restore`, A.boss); expect((await ok("GET", `/workflows/${id}`, A.boss)).graph.nodes[2].config.stage).toBe("contacted");
    await ok("POST", `/orgs/${A.org}/leads`, A.boss, { contactId: c, title: "L2" }); await work(); const s = await lastRun(id);
    expect((await call("POST", `/workflow-runs/${s.id}/stop`, A.staff)).status).toBe(409); await ok("POST", `/workflow-runs/${s.id}/stop`, A.boss); await due(s.id); await work();
    expect((await one("select status from workflow_runs where id=$1", [s.id])).status).toBe("cancelled");
    await owner.query("update workflow_runs set finished_at = now() - interval '91 days' where id=$1", [s.id]); expect(await clearRuns(worker)).toBe(1);
    await ok("DELETE", `/workflows/${id}`, A.boss); expect((await call("GET", `/workflows/${id}`, A.boss)).status).toBe(404);
  });
});
