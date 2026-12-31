import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import pg from "pg";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asPublic, asTenant, asUser, closeDb, closeRedis, handle } from "../src/index";
import { lookup } from "../src/dns";
import { validGstin } from "../src/shared";
import { advanceSubscriptions } from "../../../apps/worker/src/jobs";
import { checkDomains, processWebhooks, reconcile, runBilling, sendNotices } from "../../../apps/worker/src/billing";

pg.types.setTypeParser(20, Number);
const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL_OWNER }), worker = new pg.Pool({ connectionString: process.env.DATABASE_URL_WORKER });
const redis = new Redis(process.env.REDIS_URL!), PW = "correct-horse-battery", H = "http://localhost:3000", site = { appUrl: H, platformName: "NexAgent AI" };
const row = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows[0];

async function call(method: string, path: string, o: { as?: string; body?: unknown; headers?: Record<string, string>; raw?: string } = {}) {
  const r = await handle(new Request(H + "/api/v1" + path, { method, headers: { host: "localhost:3000", origin: H, ...(o.as ? { cookie: "aos=" + o.as } : {}), ...o.headers }, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) }));
  const t = await r.text();
  return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(t) : (t as any), cookie: r.headers.get("set-cookie")?.match(/aos=([^;]*)/)?.[1] };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); expect(r.status, `${a[0]} ${a[1]} ${JSON.stringify(r.body)}`).toBe(200); return r.body; };
const join = async (url: string) => (await call("POST", "/auth/accept-invite", { body: { token: new URL(url).searchParams.get("token"), fullName: "Some Person", password: PW } })).cookie!;

let root: string, platformPlan: string, n = 0;
type Agency = { id: string; slug: string; admin: string };
async function makeAgency(): Promise<Agency> {
  const slug = `ag-${++n}`, r = await ok("POST", "/agencies", { as: root, body: { name: `Agency ${n}`, slug, contactEmail: `${slug}@x.test`, adminEmail: `admin@${slug}.test`, planId: platformPlan, interval: "month" } });
  return { id: r.id, slug, admin: await join(r.inviteUrl) };
}
const makePlan = async (a: Agency, over: object = {}) => (await ok("POST", `/orgs/${a.id}/plans`, { as: a.admin, body: { name: "Bot care", description: "", monthlyMinor: 1500000, annualMinor: 15000000, setupFeeMinor: 0, trialDays: 0, limits: { messagesPerMonth: 100, seats: 3 }, rates: {}, ...over } })).id as string;
async function makeCustomer(a: Agency, planId: string, interval = "month") {
  const slug = `cu-${++n}`, r = await ok("POST", `/agencies/${a.id}/customers`, { as: a.admin, body: { name: `Customer ${n}`, slug, contactEmail: `${slug}@x.test`, adminEmail: `boss@${slug}.test`, planId, interval } });
  return { id: r.id as string, slug, admin: await join(r.inviteUrl) };
}
const sub = (org: string) => row("select * from subscriptions where subscriber_org_id = $1 order by created_at desc limit 1", [org]);
const open = (org: string, kind = "subscription") => row("select * from invoices where subscriber_org_id = $1 and kind = $2 and status = 'open'", [org, kind]);
const pay = async (a: Agency, org: string, ref: string) => { const i = await open(org); return ok("POST", `/invoices/${i.id}/payments`, { as: a.admin, body: { amountMinor: i.total_minor, reference: ref, paidAt: "2026-12-01" } }); };
const use = (org: string, key: string, messages = 1, voice = 0) => asTenant(org, (tx) => tx.one("select app.record_usage($1,$2,'widget',null,null,'groq','llama',$3,100,50,0,$4,7000) ok", [org, key, messages, voice]));
const allowed = (org: string, voice = false) => asTenant(org, (tx) => tx.one("select * from app.check_allowance($1,$2)", [org, voice]));

// A stand-in for Razorpay's API, with its documented shapes.
let rzp: Server; const links = new Map<string, any>(); let down = false;
beforeAll(async () => {
  rzp = createServer(async (q, s) => {
    let b = ""; for await (const c of q) b += c;
    const send = (code: number, j: unknown) => { s.writeHead(code, { "content-type": "application/json" }); s.end(JSON.stringify(j)); };
    if (down) return send(500, {});
    if (!Buffer.from(q.headers.authorization!.slice(6), "base64").toString().endsWith(":good-secret")) return send(401, { error: { description: "Authentication failed" } });
    if (q.method === "POST") { const r = JSON.parse(b), id = "plink_" + (links.size + 1), l = { ...r, id, short_url: "https://rzp.test/" + id, status: "created", payments: null }; links.set(id, l); return send(200, l); }
    const id = q.url!.split("/").pop()!; return send(200, links.get(id) ?? { items: [] });
  }).listen(0);
  process.env.RAZORPAY_API_URL = `http://127.0.0.1:${(rzp.address() as any).port}`;
  root = (await call("POST", "/auth/login", { body: { email: "root@example.com", password: PW } })).cookie!;
  const platform = (await ok("GET", "/platform/dashboard", { as: root })).platformId;
  platformPlan = (await ok("POST", `/orgs/${platform}/plans`, { as: root, body: { name: "Wholesale", description: "", monthlyMinor: 500000, annualMinor: null, setupFeeMinor: 0, trialDays: 0, limits: { customers: 20, seats: 20, messagesPerMonth: 1000 }, rates: { per100Messages: 1000 } } })).id;
});
beforeEach(async () => { await redis.flushall(); down = false; });
afterAll(async () => { rzp.close(); await closeDb(); await closeRedis(); await owner.end(); await worker.end(); redis.disconnect(); });

/** An agency that has paid for its own plan. */
async function liveAgency() { const a = await makeAgency(), i = await open(a.id); await ok("POST", `/invoices/${i.id}/payments`, { as: root, body: { amountMinor: i.total_minor, reference: `PLAT-${a.slug}`, paidAt: "2026-12-01" } }); return a; }
const hook = (secret: string, body: string, id: string) => ({ raw: body, headers: { origin: "", "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex"), "x-razorpay-event-id": id } });
const paidEvent = (link: any, payId: string, amount = link.amount) => JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { ...link, status: "paid" } }, payment: { entity: { id: payId, amount, currency: "INR", status: "captured", created_at: 1798700000 } } } });
const HOOK = "hook-secret-123";
const connect = (a: Agency) => ok("PUT", `/orgs/${a.id}/gateway`, { as: a.admin, body: { keyId: "rzp_test_abcdef123", keySecret: "good-secret", webhookSecret: HOOK } });

describe("usage", () => {
  it("counts an event once, and never for another customer or a suspended one", async () => {
    const a = await liveAgency(), p = await makePlan(a), c1 = await makeCustomer(a, p), c2 = await makeCustomer(a, p);
    const r = await Promise.all([1, 2, 3].map(() => use(c1.id, "same")));
    expect(r.filter((x) => x!.ok)).toHaveLength(1);
    await expect(asTenant(c1.id, (tx) => tx.one("select app.record_usage($1,'x','widget',null,null,null,null,1,0,0,0,0,0)", [c2.id]))).rejects.toMatchObject({ code: "42501" });
    await expect(asPublic((tx) => tx.one("select app.record_usage($1,'x','widget',null,null,null,null,1,0,0,0,0,0)", [c1.id]))).rejects.toMatchObject({ code: "42501" });
    await owner.query("update organizations set status = 'suspended' where id = $1", [c1.id]);
    await expect(allowed(c1.id)).rejects.toMatchObject({ code: "42501" });
    await expect(owner.query("update usage_records set messages = 0")).rejects.toThrow("append-only");
  });
  it("needs a paid plan, stops at a hard limit, and stops everyone when the agency runs out", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a, { limits: { messagesPerMonth: 2 } }));
    expect(await allowed(c.id)).toEqual({ allowed: false, reason: "payment_required" });
    await pay(a, c.id, "U-1");
    expect(await allowed(c.id)).toEqual({ allowed: true, reason: null });
    expect(await allowed(c.id, true)).toEqual({ allowed: false, reason: "voice_limit" });
    await use(c.id, "a", 2);
    expect(await allowed(c.id)).toEqual({ allowed: false, reason: "message_limit" });
    const c2 = await makeCustomer(a, await makePlan(a, { limits: { messagesPerMonth: null } })); await pay(a, c2.id, "U-2");
    await ok("PATCH", `/customers/${c2.id}`, { as: a.admin, body: { usageLimits: { messagesPerMonth: 5 } } });
    await use(c2.id, "b", 5); expect((await allowed(c2.id))!.reason).toBe("message_limit");
    await ok("PATCH", `/customers/${c2.id}`, { as: a.admin, body: { usageLimits: { messagesPerMonth: 100000 } } });
    expect((await allowed(c2.id))!.allowed).toBe(true);
    await owner.query("update subscriptions set limits = '{\"messagesPerMonth\":7}', rates = '{}' where subscriber_org_id = $1", [a.id]);
    expect((await allowed(c2.id))!.reason).toBe("agency_message_limit");
  });
  it("never shows an agency or a customer what usage cost the platform", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a)); await use(c.id, "k");
    const uid = (await row("select user_id from memberships where org_id = $1", [a.id])).user_id;
    await expect(asUser(uid, (tx) => tx.q("select cost_usd_micros from usage_records"))).rejects.toMatchObject({ code: "42501" });
    expect(await asUser(uid, (tx) => tx.q("select * from app.platform_ai_cost('2000-01-01','2100-01-01')"))).toEqual([]);
    expect((await call("GET", "/platform/usage", { as: a.admin })).status).toBe(404);
    expect((await ok("GET", "/platform/usage", { as: root })).rows.find((r: any) => r.agency_id === a.id).cost_usd_micros).toBe(7000);
  });
});

describe("charges", () => {
  it("bills a month once, at the right price, and reports it", async () => {
    const a = await liveAgency(), p = await makePlan(a, { limits: { messagesPerMonth: 100, voiceMinutesPerMonth: 1 }, rates: { per100Messages: 5000, perVoiceMinute: 300 } }), c = await makeCustomer(a, p); await pay(a, c.id, "C-1");
    // Move the clock back rather than wait for a month to end.
    await owner.query("update subscriptions set usage_from = app.month_start(app.month_start(now()) - interval '1 hour') where subscriber_org_id = $1", [c.id]);
    await owner.query(`insert into usage_records (customer_id, agency_id, event_key, source, messages, voice_seconds, occurred_at) values ($1,$2,'old','widget',250,0,app.month_start(now()) - interval '1 second'), ($1,$2,'old-v','voice',0,61,app.month_start(now()) - interval '2 days'), ($1,$2,'new','widget',9000,0,app.month_start(now()))`, [c.id, a.id]);
    await Promise.all([runBilling(worker), runBilling(worker)]); await runBilling(worker);
    const inv = (await owner.query("select * from invoices where subscriber_org_id = $1 and kind = 'usage'", [c.id])).rows;
    expect(inv).toHaveLength(1);
    // 150 extra messages at ₹50 per 100, and one extra voice minute at ₹3.
    expect(inv[0]).toMatchObject({ subtotal_minor: 7800, total_minor: 7800, status: "open" });
    const st = (await owner.query("select * from usage_statements where subscriber_org_id = $1", [c.id])).rows;
    expect(st).toHaveLength(1); expect(st[0]).toMatchObject({ messages: 250, voice_seconds: 61, amount_minor: 7800, invoice_id: inv[0].id });
    await sendNotices(worker, site); await sendNotices(worker, site);
    const mail = (await owner.query("select subject, from_name, body_text from email_outbox where org_id = $1 and subject like 'Your usage report%'", [c.id])).rows;
    expect(mail).toHaveLength(1); expect(mail[0].body_text).toContain("₹78"); expect(JSON.stringify(mail)).not.toContain("NexAgent");
  });
  it("bills the old price up to a plan change, and nothing for a trial", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a, { limits: { messagesPerMonth: 0 }, rates: { per100Messages: 1000 } })); await pay(a, c.id, "P-1");
    await use(c.id, "1", 200);
    await ok("PUT", `/orgs/${c.id}/subscription`, { as: a.admin, body: { planId: await makePlan(a, { limits: { messagesPerMonth: 0 }, rates: { per100Messages: 9000 } }), interval: "month" } });
    expect((await open(c.id, "usage")).total_minor).toBe(2000);
    await use(c.id, "2", 100);
    const u = await ok("GET", `/orgs/${c.id}/usage`, { as: c.admin });
    expect(u.running.charges.find((x: any) => x.metric === "messages")).toMatchObject({ used: 100, amount_minor: 9000 }); expect(u.totals.messages).toBe(300);
    const t = await makeCustomer(a, await makePlan(a, { trialDays: 14, limits: { messagesPerMonth: 5 }, rates: { per100Messages: 1000 } }));
    await use(t.id, "t", 5); expect((await allowed(t.id))!.reason).toBe("message_limit");
    const i = (await ok("PUT", `/orgs/${t.id}/subscription`, { as: a.admin, body: { planId: await makePlan(a), interval: "month" } })) && (await open(t.id, "usage"));
    expect(i).toBeUndefined();
  });
  it("stops billing when a plan is cancelled", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a, { limits: { messagesPerMonth: 0 }, rates: { per100Messages: 1000 } })); await pay(a, c.id, "X-1");
    await use(c.id, "1", 100); await ok("POST", `/subscriptions/${(await sub(c.id)).id}/cancel`, { as: a.admin, body: { atPeriodEnd: false } });
    expect((await open(c.id, "usage")).total_minor).toBe(1000); expect((await allowed(c.id))!.reason).toBe("no_subscription");
    await use(c.id, "2", 500); await owner.query("update invoices set status='void', voided_at=now() where subscriber_org_id=$1 and status='open'", [c.id]);
    await runBilling(worker); await advanceSubscriptions(worker);
    expect(await row("select 1 from invoices where subscriber_org_id = $1 and status = 'open'", [c.id])).toBeUndefined();
  });
  it("charges the agency for all its customers, plus its revenue share before tax", async () => {
    const a = await liveAgency(); await ok("PATCH", `/agencies/${a.id}`, { as: root, body: { commissionBps: 1000 } });
    await ok("PUT", `/orgs/${a.id}/billing-profile`, { as: a.admin, body: { legalName: "Agency Pvt Ltd", address: "Pune", gstin: "27AAPFU0939F1ZV", stateCode: "27", taxBps: 1800, sacCode: "998314", invoicePrefix: "ag" } });
    const p = await makePlan(a, { limits: { messagesPerMonth: null } }), c1 = await makeCustomer(a, p), c2 = await makeCustomer(a, p); await pay(a, c1.id, "R-1");
    await use(c1.id, "1", 700); await use(c2.id, "1", 800);
    await ok("PUT", `/orgs/${a.id}/subscription`, { as: root, body: { planId: platformPlan, interval: "month" } });
    // 500 above the 1,000 included at ₹10 per 100, and 10% of ₹15,000.
    expect((await open(a.id, "usage")).lines.map((l: any) => l.amountMinor)).toEqual([5000, 150000]);
  });
  it("sells extra seats and agents, and charges a setup fee once", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a, { setupFeeMinor: 100000, limits: { seats: 1, agents: 0 }, rates: { perExtraSeat: 20000, perExtraAgent: 30000 } }));
    expect((await open(c.id)).total_minor).toBe(1600000); await pay(a, c.id, "S-1");
    const inv = await ok("POST", `/orgs/${c.id}/invitations`, { as: c.admin, body: { email: `two@${c.slug}.test`, role: "customer_employee" } }); expect(await join(inv.inviteUrl)).toBeTruthy();
    await owner.query("insert into ai_agents (org_id, name, type, draft) values ($1,'Front desk','support','{}')", [c.id]);
    await owner.query("update subscriptions set current_period_end = now() + interval '1 day' where subscriber_org_id = $1", [c.id]); await runBilling(worker);
    expect((await open(c.id)).total_minor).toBe(1550000);
  });
  it("honours a price agreed with one customer", async () => {
    const a = await liveAgency(), p = await makePlan(a), c = await makeCustomer(a, p);
    await ok("PUT", `/orgs/${c.id}/subscription`, { as: a.admin, body: { planId: p, interval: "month", customMinor: 990000 } });
    expect((await open(c.id)).total_minor).toBe(990000);
  });
});

describe("invoices", () => {
  it("numbers without gaps under load, splits GST by state, and can't be changed", async () => {
    const a = await liveAgency(), p = await makePlan(a);
    await ok("PUT", `/orgs/${a.id}/billing-profile`, { as: a.admin, body: { legalName: "Agency Pvt Ltd", address: "Pune", gstin: "27AAPFU0939F1ZV", stateCode: "", taxBps: 1800, sacCode: "998314", invoicePrefix: "ABC" } });
    const cs: { id: string; admin: string }[] = []; for (let i = 0; i < 4; i++) cs.push(await makeCustomer(a, p));
    await ok("PUT", `/orgs/${cs[0]!.id}/billing-profile`, { as: cs[0]!.admin, body: { legalName: "Far Away Ltd", address: "Bengaluru", gstin: "", stateCode: "29", taxBps: 0, sacCode: "", invoicePrefix: "INV" } });
    const ids = await Promise.all(cs.map(async (c) => (await sub(c.id)).id));
    await Promise.all(ids.map((id, i) => call("PUT", `/orgs/${cs[i]!.id}/subscription`, { as: a.admin, body: { planId: p, interval: "month" } })));
    const all = (await owner.query("select number, total_minor from invoices where seller_org_id = $1 order by number", [a.id])).rows, fy = all[0].number.slice(4, 9);
    expect(all.map((i) => i.number)).toEqual(Array.from({ length: 8 }, (_, i) => `ABC/${fy}/${String(i + 1).padStart(5, "0")}`)); expect(all[0].number.length).toBeLessThanOrEqual(16);
    expect((await open(cs[0]!.id)).taxes).toEqual([{ name: "IGST", bps: 1800, amountMinor: 270000 }]);
    expect((await open(cs[1]!.id)).taxes.map((t: any) => [t.name, t.amountMinor])).toEqual([["CGST", 135000], ["SGST", 135000]]);
    await expect(owner.query("update invoices set total_minor = 1, subtotal_minor = 1 where subscriber_org_id = $1", [cs[0]!.id])).rejects.toThrow("cannot be changed");
    await expect(owner.query("delete from invoices")).rejects.toThrow("cannot be deleted");
    expect(validGstin("27AAPFU0939F1ZX")).toBe(false);
  });
  it("renews a plan from an unpaid bill, then from prepaid credit by itself", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a)); await pay(a, c.id, "N-1");
    const { id } = await ok("POST", `/orgs/${c.id}/credit`, { as: c.admin, body: { amountMinor: 2000000 } });
    expect((await ok("GET", `/orgs/${c.id}/credit`, { as: c.admin })).balanceMinor).toBe(0);
    await ok("POST", `/invoices/${id}/payments`, { as: a.admin, body: { amountMinor: 2000000, reference: "N-2", paidAt: "2026-12-01" } });
    const before = (await sub(c.id)).current_period_end; await owner.query("update subscriptions set current_period_end = now() + interval '2 days' where subscriber_org_id = $1", [c.id]);
    await runBilling(worker); await runBilling(worker);
    const s = await sub(c.id); expect(s.status).toBe("active"); expect(s.current_period_end > before).toBe(true);
    const w = await ok("GET", `/orgs/${c.id}/credit`, { as: c.admin }); expect(w.balanceMinor).toBe(500000); expect(w.entries.map((e: any) => e.delta_minor)).toEqual([-1500000, 2000000]);
    await ok("PUT", `/orgs/${c.id}/credit`, { as: c.admin, body: { lowBalanceMinor: 600000 } }); expect((await sendNotices(worker, site)).low).toBe(1); expect((await sendNotices(worker, site)).low).toBe(0);
  });
  it("stops prepaid usage when the credit is used up", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a, { usageBilling: "credits", limits: { messagesPerMonth: 0 }, rates: { per100Messages: 10000 } })); await pay(a, c.id, "Z-1");
    expect((await allowed(c.id))!.reason).toBe("no_credit");
    const { id } = await ok("POST", `/orgs/${c.id}/credit`, { as: c.admin, body: { amountMinor: 10000 } }); await ok("POST", `/invoices/${id}/payments`, { as: a.admin, body: { amountMinor: 10000, reference: "Z-2", paidAt: "2026-12-01" } });
    await use(c.id, "1", 99); expect((await allowed(c.id))!.allowed).toBe(true); await use(c.id, "2", 1); expect((await allowed(c.id))!.reason).toBe("no_credit");
  });
});

describe("Razorpay", () => {
  it("counts a signed webhook once, even when it repeats, and refuses a forged one", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a)), i = await open(c.id);
    expect((await call("POST", `/invoices/${i.id}/pay`, { as: c.admin })).body.error.code).toBe("no_gateway");
    expect((await call("PUT", `/orgs/${a.id}/gateway`, { as: a.admin, body: { keyId: "rzp_test_abcdef123", keySecret: "wrong-secret", webhookSecret: HOOK } })).body.error.code).toBe("bad_keys");
    await connect(a);
    const urls = await Promise.all([1, 2].map(() => ok("POST", `/invoices/${i.id}/pay`, { as: c.admin }))); expect(urls[0].url).toBe(urls[1].url);
    const link = [...links.values()].at(-1); expect(link).toMatchObject({ amount: 1500000, currency: "INR", accept_partial: false });
    expect((await sub(c.id)).status).toBe("past_due"); // opening the page pays nothing
    const body = paidEvent(link, "pay_1"), url = `/webhooks/razorpay/${a.id}`;
    expect((await call("POST", url, hook("wrong-secret-xx", body, "e0"))).status).toBe(400);
    for (const id of ["e1", "e1", "e2"]) expect((await call("POST", url, hook(HOOK, body, id))).status).toBe(200);
    expect(await processWebhooks(worker)).toEqual({ events: 2, paid: 1 });
    const end = (await sub(c.id)).current_period_end; expect((await sub(c.id)).status).toBe("active");
    await call("POST", url, hook(HOOK, body, "e3")); await processWebhooks(worker);
    expect((await sub(c.id)).current_period_end).toEqual(end); expect((await row("select count(*) n from payments where invoice_id = $1", [i.id])).n).toBe(1);
    expect((await row("select count(*) n from webhook_events where body <> ''")).n).toBe(0);
    const refund = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1", amount: 500 } } } });
    for (const id of ["r1", "r2"]) await call("POST", url, hook(HOOK, refund, id)); await processWebhooks(worker);
    expect((await ok("GET", `/invoices/${i.id}`, { as: c.admin })).payments[0]).toMatchObject({ amount_minor: 1500000, refunded_minor: 500 });
  });
  it("ignores a row planted in the queue, and one seller's event about another's invoice", async () => {
    const a = await liveAgency(), b = await liveAgency(), c = await makeCustomer(a, await makePlan(a)), i = await open(c.id); await connect(a); await connect(b);
    const body = paidEvent({ id: "plink_x", amount: i.total_minor, notes: { invoice_id: i.id } }, "pay_evil");
    await asPublic((tx) => tx.q("insert into webhook_events (seller_org_id, provider, event_id, signature, body) values ($1,'razorpay','forged','00',$2)", [a.id, body]));
    await call("POST", `/webhooks/razorpay/${b.id}`, hook(HOOK, body, "cross")); await processWebhooks(worker);
    expect((await open(c.id)).status).toBe("open"); expect((await row("select outcome from webhook_events where event_id = 'forged'")).outcome).toBe("bad signature"); expect((await row("select outcome from webhook_events where event_id = 'cross'")).outcome).toBe("not one of our invoices");
  });
  it("finds a payment whose webhook never came, and keeps money paid on a withdrawn bill as credit", async () => {
    const a = await liveAgency(), p = await makePlan(a), c = await makeCustomer(a, p); await connect(a);
    const i = await open(c.id); await ok("POST", `/invoices/${i.id}/pay`, { as: c.admin }); const link = [...links.values()].at(-1);
    link.status = "paid"; link.payments = [{ payment_id: "pay_lost", amount: String(link.amount), status: "captured", created_at: 1798700000 }];
    await owner.query("update payment_attempts set next_check_at = now()"); expect(await reconcile(worker)).toEqual({ paid: 1 }); expect((await sub(c.id)).status).toBe("active");
    await owner.query("update subscriptions set current_period_end = now() + interval '1 day' where subscriber_org_id = $1", [c.id]); await runBilling(worker);
    const j = await open(c.id); await ok("POST", `/invoices/${j.id}/pay`, { as: c.admin }); const l2 = [...links.values()].at(-1);
    await ok("POST", `/subscriptions/${(await sub(c.id)).id}/cancel`, { as: a.admin, body: { atPeriodEnd: false } });
    await call("POST", `/webhooks/razorpay/${a.id}`, hook(HOOK, paidEvent(l2, "pay_late"), "late")); await processWebhooks(worker);
    expect((await sub(c.id)).status).toBe("cancelled"); expect((await ok("GET", `/orgs/${c.id}/credit`, { as: c.admin })).balanceMinor).toBe(1500000);
  });
  it("says so when Razorpay is down, and charges nothing", async () => {
    const a = await liveAgency(), c = await makeCustomer(a, await makePlan(a)); await connect(a); down = true;
    expect((await call("POST", `/invoices/${(await open(c.id)).id}/pay`, { as: c.admin })).status).toBe(502);
  });
});

describe("isolation", () => {
  it("keeps every billing and domain route to its own agency", async () => {
    const a = await liveAgency(), b = await liveAgency(), p = await makePlan(a), c = await makeCustomer(a, p), other = await makeCustomer(a, p), bc = await makeCustomer(b, await makePlan(b)); await connect(a); await use(c.id, "k");
    const i = await open(c.id), d = await ok("POST", `/orgs/${a.id}/domains`, { as: a.admin, body: { hostname: "portal.iso.test", kind: "portal" } });
    const profile = { legalName: "Evil", address: "", gstin: "", stateCode: "", taxBps: 0, sacCode: "", invoicePrefix: "INV" }, keys = { keyId: "rzp_test_evil1234", keySecret: "good-secret", webhookSecret: HOOK }, paid = { amountMinor: 1500000, reference: "EVIL", paidAt: "2026-12-01" };
    const tries: [string, string, unknown?][] = [["GET", `/invoices/${i.id}`], ["POST", `/invoices/${i.id}/pay`], ["POST", `/invoices/${i.id}/payments`, paid], ["POST", `/invoices/${i.id}/void`, { reason: "evil" }],
      ...[a.id, c.id].flatMap((o) => [["GET", `/orgs/${o}/invoices`], ["GET", `/orgs/${o}/credit`], ["POST", `/orgs/${o}/credit`, { amountMinor: 20000 }], ["GET", `/orgs/${o}/usage`], ["GET", `/orgs/${o}/usage.csv`], ["GET", `/orgs/${o}/billing-profile`], ["PUT", `/orgs/${o}/billing-profile`, profile], ["GET", `/orgs/${o}/gateway`], ["PUT", `/orgs/${o}/gateway`, keys]] as [string, string, unknown?][]),
      ["GET", `/agencies/${a.id}/usage-by-customer`], ["DELETE", `/orgs/${a.id}/gateway`], ["GET", `/orgs/${a.id}/domains`], ["POST", `/orgs/${a.id}/domains`, { hostname: "evil.iso.test", kind: "chat" }], ["POST", `/domains/${d.id}/check`], ["DELETE", `/domains/${d.id}`]];
    for (const who of [b.admin, bc.admin, other.admin]) for (const [m, path, body] of tries) expect([403, 404], `${m} ${path}`).toContain((await call(m, path, { as: who, body })).status);
    // A buyer sees its own bill, and can't mark it paid.
    expect((await call("GET", `/invoices/${i.id}`, { as: c.admin })).status).toBe(200); expect((await call("POST", `/invoices/${i.id}/payments`, { as: c.admin, body: paid })).status).toBe(403);
    // The platform can't redirect an agency's money.
    expect((await call("PUT", `/orgs/${a.id}/gateway`, { as: root, body: keys })).status).toBe(403);
    expect((await open(c.id)).id).toBe(i.id);
  });
  it("gives the app role no direct way to write money, and hides secrets", async () => {
    const a = await liveAgency(); await connect(a); const uid = (await row("select user_id from memberships where org_id = $1", [a.id])).user_id;
    for (const s of ["insert into payments (subscriber_org_id) values (null)", "insert into invoices (kind) values ('credit')", "insert into credit_wallets (subscriber_org_id) values (null)", "update credit_wallets set balance_minor = 1", "insert into usage_records (messages) values (1)", "insert into credit_entries (delta_minor) values (1)", "update invoices set status = 'paid'",
      "select key_secret_enc from payment_gateways", "select * from webhook_events", "select app.settle(null,null,null,1,'INR',now(),null)", "select app.complete_invoice(null,'credits',now())", "select app.move_credit(null,null,1,'top_up',null,null)", "select app.create_invoice(null,null,null,'credit','INR','[]',null,null,now())"])
      await expect(asUser(uid, (tx) => tx.q(s)), s).rejects.toMatchObject({ code: "42501" });
    const g = await ok("GET", `/orgs/${a.id}/gateway`, { as: a.admin }); expect(JSON.stringify(g)).not.toMatch(/good-secret|hook-secret|v1:/);
    expect((await row("select key_secret_enc from payment_gateways where org_id = $1", [a.id])).key_secret_enc).toMatch(/^v1:/);
  });
});

describe("custom domains", () => {
  const dns: { txt: Record<string, string[]>; ip: Record<string, string[]> } = { txt: {}, ip: { localhost: ["203.0.113.5"] } };
  const gone = () => { throw Object.assign(new Error("no"), { code: "ENOTFOUND" }); };
  beforeAll(() => { lookup.txt = async (h) => dns.txt[h] ?? gone(); lookup.addresses = async (h) => dns.ip[h] ?? gone(); });
  it("needs proof of ownership, uses the domain in links, and lets one account hold it", async () => {
    const a = await liveAgency(), b = await liveAgency(), h = "portal.coastal.test";
    const { id } = await ok("POST", `/orgs/${a.id}/domains`, { as: a.admin, body: { hostname: "https://Portal.Coastal.test/", kind: "portal" } }), bid = (await ok("POST", `/orgs/${b.id}/domains`, { as: b.admin, body: { hostname: h, kind: "portal" } })).id;
    expect((await ok("POST", `/domains/${id}/check`, { as: a.admin })).status).toBe("pending"); expect((await call("GET", `/proxy/allowed?domain=${h}`)).status).toBe(404);
    const rec = (await ok("GET", `/orgs/${a.id}/domains`, { as: a.admin }))[0].records; expect(rec[1]).toEqual({ type: "A", name: h, value: "203.0.113.5" });
    dns.txt[rec[0].name] = [rec[0].value]; dns.ip[h] = ["198.51.100.1"]; expect((await ok("POST", `/domains/${id}/check`, { as: a.admin })).problem).toContain("points to");
    dns.ip[h] = ["203.0.113.5"]; expect((await ok("POST", `/domains/${id}/check`, { as: a.admin })).status).toBe("verified"); expect((await call("GET", `/proxy/allowed?domain=${h}`)).status).toBe(200);
    expect((await ok("POST", `/domains/${bid}/check`, { as: b.admin })).status).toBe("pending");
    dns.txt[rec[0].name]!.push((await ok("GET", `/orgs/${b.id}/domains`, { as: b.admin }))[0].records[0].value); expect((await call("POST", `/domains/${bid}/check`, { as: b.admin })).body.error.code).toBe("domain_held");
    const inv = await ok("POST", `/orgs/${a.id}/invitations`, { as: a.admin, body: { email: "z@coastal.test", role: "agency_employee" } }); expect(inv.inviteUrl).toMatch(/^http:\/\/portal\.coastal\.test:3000\/invite/);
    for (const bad of ["localhost", "10.0.0.1", "a b.com", "x.localhost"]) expect((await call("POST", `/orgs/${a.id}/domains`, { as: a.admin, body: { hostname: bad, kind: "chat" } })).status, bad).toBe(422);
    // Traefik's list needs the shared token.
    expect((await call("GET", "/proxy/traefik")).status).toBe(404);
    const t = await ok("GET", "/proxy/traefik", { headers: { "x-config-token": process.env.DOMAIN_CONFIG_TOKEN! } }); expect(Object.values(t.http.routers).map((r: any) => r.rule)).toEqual([`Host(\`${h}\`)`, `Host(\`${h}\`) && PathPrefix(\`/voice/\`)`]);
    // Records removed: kept for three days in case it's a mistake, then dropped.
    delete dns.txt[rec[0].name]; const stale = () => owner.query("update custom_domains set checked_at = now() - interval '2 hours', failing_since = failing_since - interval '4 days'");
    await stale(); expect(await checkDomains(worker, site)).toMatchObject({ failed: 0 }); expect((await call("GET", `/proxy/allowed?domain=${h}`)).status).toBe(200);
    await stale(); expect(await checkDomains(worker, site)).toMatchObject({ failed: 1 }); expect((await call("GET", `/proxy/allowed?domain=${h}`)).status).toBe(404);
  });
});
