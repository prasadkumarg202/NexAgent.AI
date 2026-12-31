import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { asPublic, asUser, closeDb, closeRedis, handle, openapi, textOn } from "../src/index";
import { advanceSubscriptions, sendMail } from "../../../apps/worker/src/jobs";

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER });
const worker = new pg.Pool({ connectionString: process.env.DATABASE_URL_WORKER });
const redis = new Redis(process.env.REDIS_URL!);
const PW = "correct-horse-battery";
const H = "http://localhost:3000";

type Res = { status: number; body: any; cookie?: string };
async function call(method: string, path: string, opts: { as?: string; body?: unknown; headers?: Record<string, string>; raw?: Uint8Array<ArrayBuffer> } = {}): Promise<Res> {
  const r = await handle(new Request(H + "/api/v1" + path, { method, headers: { host: "localhost:3000", origin: H, ...(opts.as ? { cookie: "aos=" + opts.as } : {}), ...opts.headers },
    body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) }));
  const t = await r.text();
  return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(t) : t, cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const login = async (email: string, password = PW) => call("POST", "/auth/login", { body: { email, password } });
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;
async function join(url: string, fullName = "Some Person") {
  const r = await call("POST", "/auth/accept-invite", { body: { token: tokenOf(url), fullName, password: PW } });
  expect(r.status).toBe(200);
  return r.cookie!;
}

let root: string, plan: any, platform: string;
let A: { id: string; admin: string; plan: string; c1: string; c1admin: string; c2: string; c2admin: string }, B: typeof A;

async function makeAgency(n: string): Promise<typeof A> {
  const r = await call("POST", "/agencies", { as: root, body: { name: `Agency ${n}`, slug: `agency-${n}`, contactEmail: `hi@${n}.test`, adminEmail: `admin@${n}.test`, planId: plan.id, interval: "month" } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const admin = await join(r.body.inviteUrl);
  const p = await call("POST", `/orgs/${r.body.id}/plans`, { as: admin, body: { name: "Bot care", description: "", monthlyMinor: 1500000, annualMinor: 15000000, setupFeeMinor: 0, trialDays: 0, limits: { seats: 3 } } });
  const mk = async (c: string) => {
    const x = await call("POST", `/agencies/${r.body.id}/customers`, { as: admin, body: { name: `Customer ${n}${c}`, slug: `cust-${n}${c}`, contactEmail: `${c}@${n}.test`, adminEmail: `boss@${n}${c}.test`, planId: p.body.id, interval: "month" } });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    return { id: x.body.id as string, admin: await join(x.body.inviteUrl) };
  };
  const c1 = await mk("1"), c2 = await mk("2");
  return { id: r.body.id, admin, plan: p.body.id, c1: c1.id, c1admin: c1.admin, c2: c2.id, c2admin: c2.admin };
}

beforeAll(async () => {
  root = (await login("root@example.com")).cookie!;
  platform = (await call("GET", "/platform/dashboard", { as: root })).body.platformId;
  plan = (await call("GET", `/orgs/${platform}/plans`, { as: root })).body[0];
  A = await makeAgency("a"); B = await makeAgency("b");
});
beforeEach(async () => { await redis.flushall(); });
afterAll(async () => { await closeDb(); await closeRedis(); await owner.end(); await worker.end(); redis.disconnect(); });

describe("tenant isolation through the API", () => {
  it("gives agency B nothing of agency A's, on every route that takes an id", async () => {
    const sub = (await owner.query("select id from subscriptions where subscriber_org_id = $1", [A.c1])).rows[0].id;
    const mem = (await owner.query("select id from memberships where org_id = $1", [A.c1])).rows[0].id;
    const tries: [string, string, unknown?][] = [
      ["GET", `/agencies/${A.id}`], ["GET", `/agencies/${A.id}/dashboard`], ["GET", `/agencies/${A.id}/customers`], ["GET", `/customers/${A.c1}`], ["GET", `/orgs/${A.id}/team`], ["GET", `/orgs/${A.c1}/team`],
      ["GET", `/orgs/${A.id}/plans`], ["GET", `/orgs/${A.id}/branding`], ["GET", `/orgs/${A.id}/audit`], ["GET", `/orgs/${A.c1}/audit`],
      ["PATCH", `/agencies/${A.id}`, { name: "Stolen" }], ["PATCH", `/customers/${A.c1}`, { status: "suspended" }], ["POST", `/orgs/${A.c1}/invitations`, { email: "x@evil.test", role: "customer_admin" }],
      ["PATCH", `/memberships/${mem}`, { role: "customer_employee" }], ["DELETE", `/memberships/${mem}`], ["PATCH", `/plans/${A.plan}`, { name: "Stolen" }],
      ["PUT", `/orgs/${A.c1}/subscription`, { planId: B.plan, interval: "month" }], ["POST", `/subscriptions/${sub}/cancel`, { atPeriodEnd: false }], ["POST", `/subscriptions/${sub}/payments`, { amountMinor: 1500000, reference: "UTR-EVIL", paidAt: "2026-01-01" }],
      ["PUT", `/orgs/${A.id}/branding`, { displayName: "Stolen", primaryColor: "#000000", secondaryColor: "#000000" }],
      ["POST", `/agencies/${A.id}/customers`, { name: "Planted", slug: "planted", contactEmail: "p@evil.test", interval: "month" }],
    ];
    for (const who of [B.admin, B.c1admin, A.c2admin]) for (const [m, p, b] of tries) {
      if (who === A.c2admin && !p.includes(A.c1) && !p.includes(sub) && !p.includes(mem)) continue;
      const r = await call(m, p, { as: who, body: b });
      expect([403, 404], `${m} ${p}: ${r.status}`).toContain(r.status);
    }
    expect((await owner.query("select count(*)::int n from organizations where name in ('Stolen','Planted')")).rows[0].n).toBe(0);
  });
  it("covers every id route with an anonymous 401", async () => {
    for (const [p, ms] of Object.entries(openapi().paths)) for (const [m, d] of Object.entries(ms as Record<string, any>)) {
      if (d.security) continue;
      expect((await call(m.toUpperCase(), p.replace(/\{\w+\}/g, A.id), m === "get" ? {} : { body: {} })).status, `${m} ${p}`).toBe(401);
    }
  });
  it("lets a customer see its own account and not its agency's prices or other customers", async () => {
    const id = (await owner.query("select user_id from memberships where org_id = $1", [A.c1])).rows[0].user_id;
    const seen = await asUser(id, async (tx) => ({
      orgs: await tx.q("select id from organizations"), plans: await tx.q("select id from pricing_plans"), subs: await tx.q("select subscriber_org_id from subscriptions"),
      users: await tx.q("select email from users"), customers: await tx.q("select 1 from customers"), agencies: await tx.q("select 1 from agencies"),
    }));
    expect(seen.orgs).toEqual([{ id: A.c1 }]); expect(seen.plans).toEqual([]); expect(seen.subs).toEqual([{ subscriber_org_id: A.c1 }]);
    expect(seen.users).toEqual([{ email: "boss@a1.test" }]); expect(seen.customers).toEqual([]); expect(seen.agencies).toEqual([]);
  });
});

describe("row level security, with no application code in front", () => {
  const uid = async (org: string) => (await owner.query("select user_id from memberships where org_id = $1", [org])).rows[0].user_id as string;
  it("shows no tenant rows without a user", async () => {
    await asPublic(async (tx) => { for (const t of ["organizations", "customers", "memberships", "subscriptions", "payments", "pricing_plans", "audit_logs", "white_label_settings", "invitations"]) expect(await tx.q(`select 1 from ${t.replace("invitations", "(select id from invitations) x")}`), t).toEqual([]); });
  });
  it("has RLS on for every table", async () => {
    const r = await owner.query("select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where nspname='public' and relkind='r' and not relrowsecurity and relname <> 'schema_migrations'");
    expect(r.rows).toEqual([]);
  });
  it("gives the login roles no way round it", async () => {
    const r = await owner.query("select rolname from pg_roles where rolname like 'agentops_%' and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)");
    expect(r.rows).toEqual([]);
  });
  it("stops an agency writing into another agency, or promoting itself", async () => {
    const b = await uid(B.id);
    const attempt = (sql: string, p: unknown[]) => asUser(b, (tx) => tx.q(sql + " returning 1", p)).then((r) => r.length, (e) => e.code as string);
    expect(await attempt("insert into organizations (type,parent_id,name,slug) values ('customer',$1,'Evil','evil-co')", [A.id])).toBe("42501");
    expect(await attempt("insert into organizations (type,parent_id,name,slug) values ('agency',$1,'Evil','evil-ag')", [platform])).toBe("42501");
    expect(await attempt("insert into memberships (org_id,user_id,role_key) values ($1,$2,'super_admin')", [platform, b])).toBe("42501");
    expect(await attempt("update organizations set name='x' where id = $1", [A.c1])).toBe(0);
    expect(await attempt("update memberships set role_key='super_admin' where user_id = $1", [b])).toBe("23514");
    expect(await attempt("insert into payments (subscription_id,subscriber_org_id,seller_org_id,provider,provider_ref,amount_minor,currency,paid_at) select id,subscriber_org_id,seller_org_id,'razorpay','pay_fake',1,'INR',now() from subscriptions where seller_org_id=$1", [B.id])).toBe("42501");
  });
  it("never lets the app read password hashes, tokens or queued mail", async () => {
    const id = await uid(platform);
    for (const s of ["select password_hash from users", "select token_hash from invitations", "select * from sessions", "select * from email_outbox", "select * from password_resets"])
      await expect(asUser(id, (tx) => tx.q(s)), s).rejects.toMatchObject({ code: "42501" });
  });
  it("keeps the audit log and payments append-only, even for the owner", async () => {
    await expect(owner.query("update audit_logs set action='x'")).rejects.toThrow("append-only");
    await expect(owner.query("delete from audit_logs")).rejects.toThrow("append-only");
  });
  it("does not carry an identity across pooled connections", async () => {
    await asUser(await uid(A.id), (tx) => tx.q("select 1"));
    for (let i = 0; i < 20; i++) expect(await asPublic((tx) => tx.q("select 1 from organizations"))).toEqual([]);
  });
});

describe("sign-in", () => {
  it("refuses a wrong password and an unknown email the same way", async () => {
    const a = await login("admin@a.test", "wrong"), b = await login("nobody@a.test", "wrong");
    expect([a.status, b.status]).toEqual([401, 401]); expect(a.body.error.message).toBe(b.body.error.message);
  });
  it("limits attempts per account from the first attempt", async () => {
    for (let i = 0; i < 10; i++) expect((await login("admin@a.test", "wrong")).status).toBe(401);
    expect((await login("admin@a.test")).status).toBe(429);
    const ttl = await redis.pttl((await redis.keys("rl:login-email:*"))[0]!);
    expect(ttl).toBeGreaterThan(890_000);
  });
  it("trusts only the address our own proxy added", async () => {
    for (let i = 0; i < 30; i++) await call("POST", "/auth/login", { body: { email: `u${i}@x.test`, password: "x" }, headers: { "x-forwarded-for": `10.0.0.${i}, 9.9.9.9` } });
    expect((await call("POST", "/auth/login", { body: { email: "new@x.test", password: "x" }, headers: { "x-forwarded-for": "1.2.3.4, 9.9.9.9" } })).status).toBe(429);
  });
  it("rejects a change that comes from another site", async () => {
    for (const origin of ["https://evil.test", "null", ""]) expect((await call("PATCH", `/customers/${A.c1}`, { as: A.admin, body: { name: "CSRF" }, headers: { origin } })).status).toBe(403);
  });
  it("ends the session on sign-out", async () => {
    const s = (await login("admin@a.test")).cookie!;
    expect((await call("GET", "/auth/me", { as: s })).status).toBe(200);
    await call("POST", "/auth/logout", { as: s });
    expect((await call("GET", "/auth/me", { as: s })).status).toBe(401);
  });
  it("resets a password once, and signs out every session", async () => {
    const inv = await call("POST", `/orgs/${A.id}/invitations`, { as: A.admin, body: { email: "reset@a.test", role: "agency_employee" } });
    const s = await join(inv.body.inviteUrl);
    expect((await call("POST", "/auth/forgot", { body: { email: "reset@a.test" } })).status).toBe(200);
    expect((await call("POST", "/auth/forgot", { body: { email: "nobody@a.test" } })).status).toBe(200);
    const mail = (await owner.query("select body_text from email_outbox where to_email='reset@a.test' and subject like 'Reset%'")).rows;
    expect(mail).toHaveLength(1);
    const token = mail[0].body_text.match(/token=(\S+)/)[1];
    expect((await call("POST", "/auth/reset", { body: { token, password: "another-long-password" } })).status).toBe(200);
    expect((await call("POST", "/auth/reset", { body: { token, password: "another-long-password" } })).status).toBe(400);
    expect((await call("GET", "/auth/me", { as: s })).status).toBe(401);
    expect((await login("reset@a.test", "another-long-password")).status).toBe(200);
  });
});

describe("roles and team", () => {
  // Starter allows two seats, so make room first.
  beforeAll(() => owner.query("update subscriptions set limits = '{\"seats\":20,\"customers\":5}' where subscriber_org_id = $1", [A.id]));
  it("keeps employees out of admin work", async () => {
    const inv = await call("POST", `/orgs/${A.id}/invitations`, { as: A.admin, body: { email: "emp@a.test", role: "agency_employee" } });
    const emp = await join(inv.body.inviteUrl);
    expect((await call("GET", `/agencies/${A.id}/customers`, { as: emp })).body.total).toBe(2);
    expect((await call("GET", `/agencies/${A.id}/dashboard`, { as: emp })).body.billing).toBeNull();
    for (const [m, p, b] of [["PATCH", `/customers/${A.c1}`, { name: "Nope" }], ["POST", `/orgs/${A.id}/invitations`, { email: "z@a.test", role: "agency_admin" }], ["GET", `/orgs/${A.id}/plans`], ["GET", `/orgs/${A.id}/audit`], ["PUT", `/orgs/${A.id}/branding`, { displayName: "Nope", primaryColor: "#000000", secondaryColor: "#000000" }]] as const)
      expect((await call(m, p, { as: emp, body: b })).status, p).toBe(403);
  });
  it("refuses a role from another level", async () => {
    for (const role of ["super_admin", "agency_admin"]) expect((await call("POST", `/orgs/${A.c1}/invitations`, { as: A.c1admin, body: { email: "up@a.test", role } })).status).toBe(422);
  });
  it("uses an invitation once, and needs the password of an existing account", async () => {
    const inv = await call("POST", `/orgs/${B.id}/invitations`, { as: B.admin, body: { email: "boss@a1.test", role: "agency_employee" } });
    const token = tokenOf(inv.body.inviteUrl);
    expect((await call("POST", "/auth/accept-invite", { body: { token, password: "guessed-password" } })).status).toBe(422);
    const tries = await Promise.all([1, 2].map(() => call("POST", "/auth/accept-invite", { body: { token, password: PW } })));
    expect(tries.map((t) => t.status).sort()).toEqual([200, 400]);
    const m = (await owner.query("select m.id from memberships m join users u on u.id=m.user_id where m.org_id=$1 and u.email='boss@a1.test'", [B.id])).rows[0].id;
    expect((await call("DELETE", `/memberships/${m}`, { as: B.admin })).status).toBe(200);
  });
  it("keeps at least one admin, even when two leave at once", async () => {
    const inv = await call("POST", `/orgs/${A.id}/invitations`, { as: A.admin, body: { email: "second@a.test", role: "agency_admin" } });
    const second = await join(inv.body.inviteUrl);
    const ids = (await owner.query("select m.id from memberships m where org_id=$1 and role_key='agency_admin'", [A.id])).rows.map((r) => r.id);
    const r = await Promise.all([call("DELETE", `/memberships/${ids[0]}`, { as: second }), call("DELETE", `/memberships/${ids[1]}`, { as: A.admin })]);
    expect((await owner.query("select count(*)::int n from memberships where org_id=$1 and role_key='agency_admin'", [A.id])).rows[0].n, JSON.stringify(r)).toBe(1);
    A.admin = (await call("GET", `/orgs/${A.id}/team`, { as: A.admin })).status === 200 ? A.admin : second;
  });
  it("enforces the seat limit", async () => {
    await owner.query("update subscriptions set limits = '{\"seats\":1}' where subscriber_org_id = $1", [A.c2]);
    const inv = await call("POST", `/orgs/${A.c2}/invitations`, { as: A.c2admin, body: { email: "extra@a2.test", role: "customer_employee" } });
    const r = await call("POST", "/auth/accept-invite", { body: { token: tokenOf(inv.body.inviteUrl), fullName: "Extra", password: PW } });
    expect(r.body.error.code).toBe("seat_limit");
    expect((await owner.query("select 1 from users where email='extra@a2.test'")).rows).toEqual([]);
  });
});

describe("suspension", () => {
  it("locks out a suspended customer, and the agency can bring it back", async () => {
    await call("PATCH", `/customers/${A.c1}`, { as: A.admin, body: { status: "suspended" } });
    expect((await call("GET", "/auth/me", { as: A.c1admin })).body.accounts).toEqual([]);
    expect((await call("GET", `/orgs/${A.c1}/team`, { as: A.c1admin })).status).toBe(404);
    expect((await call("PATCH", `/customers/${A.c1}`, { as: A.admin, body: { status: "active" } })).status).toBe(200);
    expect((await call("GET", `/orgs/${A.c1}/team`, { as: A.c1admin })).status).toBe(200);
  });
  it("locks out a suspended agency and all its customers", async () => {
    await call("PATCH", `/agencies/${B.id}`, { as: root, body: { status: "suspended" } });
    for (const s of [B.admin, B.c1admin]) expect((await call("GET", "/auth/me", { as: s })).body.accounts).toEqual([]);
    expect((await call("GET", `/agencies/${B.id}/customers`, { as: B.admin })).status).toBe(404);
    await call("PATCH", `/agencies/${B.id}`, { as: root, body: { status: "active" } });
    expect((await call("GET", `/agencies/${B.id}/customers`, { as: B.admin })).body.total).toBe(2);
  });
});

describe("plans, subscriptions and payments", () => {
  const sub = async (org: string) => (await owner.query("select * from subscriptions where subscriber_org_id=$1 order by created_at desc limit 1", [org])).rows[0];
  it("starts an agency on a trial, and a plan with no trial waits for payment", async () => {
    expect((await sub(A.id)).status).toBe("trialing"); expect((await sub(A.c1)).status).toBe("past_due");
  });
  it("counts a payment once, even when sent twice at the same moment", async () => {
    const s = await sub(A.c1), body = { amountMinor: 1500000, reference: "UTR-001", paidAt: "2026-01-01" };
    const r = await Promise.all([1, 2].map(() => call("POST", `/subscriptions/${s.id}/payments`, { as: A.admin, body })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    const after = await sub(A.c1);
    expect(after.status).toBe("active");
    const days = (after.current_period_end - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(27); expect(days).toBeLessThan(32);
    await expect(owner.query("update payments set amount_minor = 1")).rejects.toThrow("append-only");
  });
  it("refuses an underpayment, and a buyer paying its own bill", async () => {
    const s = await sub(A.c2);
    expect((await call("POST", `/subscriptions/${s.id}/payments`, { as: A.admin, body: { amountMinor: 1, reference: "UTR-002", paidAt: "2026-01-01" } })).status).toBe(422);
    const own = await sub(A.id);
    expect((await call("POST", `/subscriptions/${own.id}/payments`, { as: A.admin, body: { amountMinor: 999999, reference: "UTR-003", paidAt: "2026-01-01" } })).status).toBe(404);
    expect((await call("PUT", `/orgs/${A.id}/subscription`, { as: A.admin, body: { planId: A.plan, interval: "month" } })).status).toBe(403);
  });
  it("keeps a subscriber's price when the plan changes", async () => {
    await call("PATCH", `/plans/${A.plan}`, { as: A.admin, body: { monthlyMinor: 9900000 } });
    expect(Number((await sub(A.c1)).amount_minor)).toBe(1500000);
  });
  it("counts revenue from active subscriptions only", async () => {
    const d = (await call("GET", `/agencies/${A.id}/dashboard`, { as: A.admin })).body;
    expect(d.billing).toMatchObject({ mrrMinor: 1500000, arrMinor: 18000000, active: 1, pastDue: 1, platformCostMinor: 0 });
    expect((await call("GET", "/platform/dashboard", { as: root })).body).toMatchObject(
      (await owner.query(`select 0 "mrrMinor", (select count(*)::int from subscriptions where seller_org_id = $1 and status = 'trialing') trialing, (select count(*)::int from organizations where type = 'agency') agencies, (select count(*)::int from organizations where type = 'customer') customers`, [platform])).rows[0]);
  });
  it("enforces the customer limit under parallel requests", async () => {
    await owner.query("update subscriptions set limits = '{\"customers\":3,\"seats\":20}' where subscriber_org_id = $1", [A.id]);
    const r = await Promise.all([1, 2, 3].map((i) => call("POST", `/agencies/${A.id}/customers`, { as: A.admin, body: { name: `Race ${i}`, slug: `race-${i}`, contactEmail: "r@a.test", interval: "month" } })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409, 409]);
  });
  it("moves lapsed subscriptions to past due, then expired, and cancels on schedule", async () => {
    const c1 = await sub(A.c1);
    await owner.query("update subscriptions set current_period_end = now() - interval '1 minute' where id=$1", [c1.id]);
    expect(await advanceSubscriptions(worker)).toMatchObject({ pastDue: 1, expired: 0 });
    expect(await advanceSubscriptions(worker)).toMatchObject({ pastDue: 0, expired: 0 });
    await owner.query("update subscriptions set grace_until = now() - interval '1 minute' where id=$1", [c1.id]);
    expect(await advanceSubscriptions(worker)).toMatchObject({ expired: 1 });
    const c2 = await sub(A.c2);
    await call("POST", `/subscriptions/${c2.id}/cancel`, { as: A.admin, body: { atPeriodEnd: true } });
    expect(await advanceSubscriptions(worker)).toMatchObject({ cancelled: 1 });
    expect((await sub(A.c2)).status).toBe("cancelled");
  });
  it("gives one trial per account", async () => {
    const s = await sub(B.id);
    await call("POST", `/subscriptions/${s.id}/cancel`, { as: root, body: { atPeriodEnd: false } });
    expect((await call("POST", `/agencies/${B.id}/customers`, { as: B.admin, body: { name: "No sub", slug: "no-sub", contactEmail: "r@b.test", interval: "month" } })).body.error.code).toBe("no_subscription");
    await call("PUT", `/orgs/${B.id}/subscription`, { as: root, body: { planId: plan.id, interval: "month" } });
    expect((await sub(B.id)).status).toBe("past_due");
  });
});

describe("branding and mail", () => {
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  it("keeps each agency's branding to itself, and customers inherit it", async () => {
    expect((await call("PUT", `/orgs/${A.id}/branding`, { as: A.admin, body: { displayName: "Alpha Bots", primaryColor: "#AA3300", secondaryColor: "#003366", supportEmail: "help@a.test" } })).status).toBe(200);
    const b = await asPublic((tx) => tx.q("select slug, display_name, primary_color from app.public_branding('cust-a1') union all select slug, display_name, primary_color from app.public_branding('agency-b')"));
    expect(b).toEqual([{ slug: "agency-a", display_name: "Alpha Bots", primary_color: "#aa3300" }, { slug: "agency-b", display_name: "Agency b", primary_color: "#1f5fd6" }]);
  });
  it("accepts a real image and refuses a script dressed as one", async () => {
    expect((await call("PUT", `/orgs/${A.id}/branding/logo`, { as: A.admin, raw: png })).status).toBe(200);
    expect((await call("GET", `/brand/${A.id}/logo`)).status).toBe(200);
    expect((await call("PUT", `/orgs/${A.id}/branding/logo`, { as: A.admin, raw: new TextEncoder().encode("<svg onload=alert(1)>") })).status).toBe(422);
    expect((await call("PUT", `/orgs/${A.id}/branding/logo`, { as: A.admin, raw: new Uint8Array(600000) })).status).toBe(413);
    expect((await call("PUT", `/orgs/${A.id}/branding/logo`, { as: B.admin, raw: png })).status).toBe(404);
  });
  it("sends customer mail under the agency's name, once, then forgets the link", async () => {
    await call("POST", `/orgs/${A.c1}/invitations`, { as: A.c1admin, body: { email: "mail@a1.test", role: "customer_employee" } });
    const got: any[] = [];
    await Promise.all([1, 2].map(() => sendMail(worker, async (m) => { got.push(m); })));
    while ((await sendMail(worker, async (m) => { got.push(m); })).sent);
    const mine = got.filter((m) => m.to === "mail@a1.test");
    expect(mine).toHaveLength(1); expect(mine[0]).toMatchObject({ fromName: "Alpha Bots", replyTo: "help@a.test" });
    expect(JSON.stringify(mine[0])).not.toContain("NexAgent");
    expect((await owner.query("select count(*)::int n from email_outbox where body_text <> ''")).rows[0].n).toBe(0);
  });
  it("retries failed mail later", async () => {
    await call("POST", "/auth/forgot", { body: { email: "admin@b.test" } });
    expect(await sendMail(worker, async () => { throw new Error("smtp down"); })).toEqual({ sent: 0, failed: 1 });
    const r = (await owner.query("select last_error, sent_at, next_attempt_at > now() later from email_outbox order by created_at desc limit 1")).rows[0];
    expect(r).toMatchObject({ last_error: "smtp down", sent_at: null, later: true });
  });
  it("picks readable text for any brand colour", () => { expect(textOn("#ffee00")).toBe("#000000"); expect(textOn("#1f5fd6")).toBe("#ffffff"); });
});
