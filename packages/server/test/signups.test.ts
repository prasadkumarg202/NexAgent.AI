import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Redis } from "ioredis";
import { asPublic, asUser, closeDb, closeRedis, config, handle } from "../src/index";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), redis = new Redis(process.env.REDIS_URL!), PW = "correct-horse-battery";
async function call(method: string, path: string, o: { as?: string; body?: unknown; ip?: string; host?: string } = {}) {
  const host = o.host ?? "localhost:3000", url = `http://${host}`;
  const r = await handle(new Request(`${url}/api/v1${path}`, { method, headers: { host, origin: url, "x-forwarded-for": o.ip ?? "203.0.113.1", ...(o.as ? { cookie: "aos=" + o.as } : {}) }, body: o.body === undefined ? undefined : JSON.stringify(o.body) }));
  return { status: r.status, body: await r.json() as any, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ask = (email: string, more: object = {}, o: object = {}) => call("POST", "/signup-requests", { body: { businessName: "Bright Bots", contactName: "Asha Rao", email, ...more }, ...o });
const row = async (email: string) => (await owner.query("select * from signup_requests where email = $1 order by created_at desc", [email])).rows[0];
const count = async (t: string) => (await owner.query(`select count(*)::int n from ${t}`)).rows[0].n as number;
let root: string, agency: string, agencyId: string, planId: string;
const approval = (slug: string, email: string) => ({ name: "Bright Bots", slug, contactEmail: email, adminEmail: email, planId, interval: "month" });

beforeAll(async () => {
  root = (await call("POST", "/auth/login", { body: { email: "root@example.com", password: PW } })).cookie!;
  planId = (await owner.query("select id from pricing_plans limit 1")).rows[0].id;
  const a = await call("POST", "/agencies", { as: root, body: approval("first-agency", "boss@first.test") });
  agencyId = a.body.id;
  agency = (await call("POST", "/auth/accept-invite", { body: { token: new URL(a.body.inviteUrl).searchParams.get("token"), fullName: "First Boss", password: PW } })).cookie!;
});
beforeEach(async () => { await redis.flushall(); config().SMTP_URL = undefined; });
afterAll(async () => { await closeDb(); await closeRedis(); await owner.end(); redis.disconnect(); });

it("takes a request without giving any access, and a repeat changes nothing", async () => {
  const users = await count("users"), orgs = await count("organizations");
  const one = await ask(" New@Bright.test ", { phone: "+91 90000 00000", message: "Clinics" }), two = await ask("new@bright.test", { businessName: "Somebody Else" });
  expect([one.status, two.status]).toEqual([200, 200]); expect(two.body).toEqual(one.body);
  expect(await row("new@bright.test")).toMatchObject({ business_name: "Bright Bots", phone: "+91 90000 00000", message: "Clinics", status: "pending" });
  expect([await count("users"), await count("organizations"), await count("signup_requests")]).toEqual([users, orgs, 1]);
  expect((await ask("not-an-email")).body.error.fields).toHaveProperty("email");
});
it("is open on the platform's address only", async () => {
  await owner.query("insert into custom_domains (org_id, hostname, kind, token, status, verified_at) values ($1, 'portal.first.test', 'portal', 'tok-123456789012345678901', 'verified', now())", [agencyId]);
  for (const host of ["portal.first.test", "unknown.test"]) expect((await ask("x@host.test", {}, { host })).status).toBe(404);
  expect(await row("x@host.test")).toBeUndefined();
});
it("limits requests from one address, and how many can wait", async () => {
  for (let i = 0; i < 5; i++) expect((await ask(`n${i}@limit.test`, {}, { ip: "198.51.100.7" })).status).toBe(200);
  expect((await ask("n6@limit.test", {}, { ip: "198.51.100.7" })).status).toBe(429);
  expect((await ask("n6@limit.test", {}, { ip: "198.51.100.8" })).status).toBe(200);
  await owner.query("insert into signup_requests (org_id, business_name, contact_name, email) select id, 'Filler', 'Filler', 'f' || g || '@fill.test' from organizations, generate_series(1, 500) g where type = 'platform'");
  expect((await ask("late@limit.test", {}, { ip: "198.51.100.9" })).status).toBe(503);
  await owner.query("delete from signup_requests where email like '%@fill.test'");
});
it("shows requests to a Super Admin only, in the API and in the database", async () => {
  const id = (await row("new@bright.test")).id, boss = (await owner.query("select user_id from memberships where org_id = $1", [agencyId])).rows[0].user_id;
  expect((await call("GET", "/signup-requests")).status).toBe(401);
  expect((await call("GET", "/signup-requests", { as: agency })).body).toEqual([]);
  expect((await call("GET", "/signup-requests", { as: root })).body.map((r: any) => r.id)).toContain(id);
  for (const [m, p, body] of [["POST", "/approve", approval("sneaky", "s@s.test")], ["PATCH", "", { status: "declined" }], ["DELETE", "", undefined]] as const) expect((await call(m, `/signup-requests/${id}${p}`, { as: agency, body })).status).toBe(404);
  for (const as of [asPublic, <T,>(f: any) => asUser<T>(boss, f)]) {
    expect(await as((tx: any) => tx.q("select 1 from signup_requests"))).toEqual([]);
    expect(await as((tx: any) => tx.q("update signup_requests set status = 'declined', decided_at = now() returning 1"))).toEqual([]);
    expect(await as((tx: any) => tx.q("delete from signup_requests returning 1"))).toEqual([]);
    await expect(as((tx: any) => tx.q("insert into signup_requests (org_id, business_name, contact_name, email) values ($1, 'Evil', 'Evil', 'e@e.test')", [agencyId]))).rejects.toMatchObject({ code: "42501" });
  }
  expect((await row("new@bright.test")).status).toBe("pending");
});
it("approves once, even when two people press it together, and the invitation works", async () => {
  const id = (await row("new@bright.test")).id;
  // A taken web address leaves the request waiting.
  expect((await call("POST", `/signup-requests/${id}/approve`, { as: root, body: approval("first-agency", "new@bright.test") })).body.error.code).toBe("slug_taken");
  expect((await row("new@bright.test")).status).toBe("pending");
  const both = await Promise.all(["bright-a", "bright-b"].map((s) => call("POST", `/signup-requests/${id}/approve`, { as: root, body: approval(s, "new@bright.test") })));
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  const ok = both.find((r) => r.status === 200)!.body;
  expect(await row("new@bright.test")).toMatchObject({ status: "approved", agency_id: ok.id });
  const join = await call("POST", "/auth/accept-invite", { body: { token: new URL(ok.inviteUrl).searchParams.get("token"), fullName: "Asha Rao", password: PW } });
  expect((await call("GET", "/auth/me", { as: join.cookie })).body.accounts).toMatchObject([{ id: ok.id, role_key: "agency_admin" }]);
  expect((await call("PATCH", `/signup-requests/${id}`, { as: root, body: { status: "declined" } })).status).toBe(409);
});
it("declines, reopens and deletes", async () => {
  const id = (await row("n0@limit.test")).id, set = (status: string) => call("PATCH", `/signup-requests/${id}`, { as: root, body: { status } });
  expect((await call("DELETE", `/signup-requests/${id}`, { as: root })).status).toBe(409);
  expect((await set("declined")).status).toBe(200); expect((await row("n0@limit.test")).decided_at).not.toBeNull();
  expect((await set("pending")).status).toBe(200); expect((await row("n0@limit.test")).decided_at).toBeNull();
  await set("declined"); expect((await call("DELETE", `/signup-requests/${id}`, { as: root })).status).toBe(200);
  expect(await row("n0@limit.test")).toBeUndefined();
});
it("emails the Super Admins only when a mail server is set", async () => {
  const mail = async () => (await owner.query("select to_email, body_text from email_outbox where subject = 'New sign-up request'")).rows;
  await ask("quiet@mail.test"); expect(await mail()).toEqual([]);
  config().SMTP_URL = "smtp://127.0.0.1:1"; await ask("loud@mail.test"); await ask("loud@mail.test");
  const m = await mail(); expect(m.map((r) => r.to_email)).toEqual(["root@example.com"]); expect(m[0].body_text).toContain("/admin/signups");
});
