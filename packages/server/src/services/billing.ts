import type { z } from "zod";
import type { Tx } from "../db";
import { ApiError, conflict, notFound } from "../errors";
import type * as S from "../shared";
import { audit, need, type Ctx } from "./tenants";

export const GRACE_DAYS = 7;
const LIVE = "status in ('trialing','active','past_due')";

export async function plans(tx: Tx, ownerId: string) {
  await need(tx, ownerId, "plans.write");
  return tx.q(`select p.*, (select count(*) from subscriptions s where s.plan_id = p.id and s.${LIVE}) subscribers from pricing_plans p where owner_org_id = $1 order by is_active desc, coalesce(monthly_minor, annual_minor / 12)`, [ownerId]);
}
export async function createPlan(c: Ctx, ownerId: string, i: z.infer<typeof S.NewPlan>) {
  const o = await need(c.tx, ownerId, "plans.write");
  if (o.type === "customer") throw new ApiError(422, "invalid", "Customers can't sell plans.");
  const r = await c.tx.one("insert into pricing_plans (owner_org_id, name, description, monthly_minor, annual_minor, setup_fee_minor, trial_days, limits, rates, usage_billing) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id",
    [ownerId, i.name, i.description, i.monthlyMinor, i.annualMinor, i.setupFeeMinor, i.trialDays, i.limits, i.rates, i.usageBilling]);
  await audit(c, ownerId, "plan.created", ["plan", r!.id], { name: i.name });
  return { id: r!.id as string };
}
export async function editPlan(c: Ctx, id: string, i: z.infer<typeof S.EditPlan>) {
  const p = await c.tx.one("select * from pricing_plans where id = $1", [id]);
  if (!p) throw notFound("That plan");
  await need(c.tx, p.owner_org_id, "plans.write");
  const pick = (v: unknown, old: unknown) => (v === undefined ? old : v);
  const monthly = pick(i.monthlyMinor, p.monthly_minor), annual = pick(i.annualMinor, p.annual_minor);
  if (monthly === null && annual === null) throw new ApiError(422, "invalid", "Set a monthly or an annual price.", { monthlyMinor: "Set a monthly or an annual price." });
  await c.tx.q("update pricing_plans set name=$2, description=$3, monthly_minor=$4, annual_minor=$5, setup_fee_minor=$6, trial_days=$7, limits=$8, is_active=$9, rates=$10, usage_billing=$11 where id=$1",
    [id, pick(i.name, p.name), pick(i.description, p.description), monthly, annual, pick(i.setupFeeMinor, p.setup_fee_minor), pick(i.trialDays, p.trial_days), pick(i.limits, p.limits), pick(i.isActive, p.is_active), pick(i.rates, p.rates), pick(i.usageBilling, p.usage_billing)]);
  await audit(c, p.owner_org_id, "plan.updated", ["plan", id], i);
}

export const liveSubscription = (tx: Tx, orgId: string) =>
  tx.one("select * from subscriptions where subscriber_org_id = $1 order by (status in ('trialing','active','past_due')) desc, created_at desc limit 1", [orgId]);
export const paymentsFor = (tx: Tx, orgId: string) =>
  tx.q("select id, provider, provider_ref, amount_minor, currency, paid_at from payments where subscriber_org_id = $1 order by paid_at desc limit 50", [orgId]);

async function sellerOf(c: Ctx, subscriberId: string) {
  const o = await c.tx.one("select parent_id from organizations where id = $1 and deleted_at is null", [subscriberId]);
  if (!o?.parent_id) throw notFound("That account");
  await need(c.tx, o.parent_id, "subscriptions.write").catch((e) => { throw e.status === 404 ? new ApiError(403, "forbidden", "Only the seller can change this subscription.") : e; });
  return o.parent_id as string;
}

/** Starts a subscription, or moves the live one to another plan. Only the seller gets here, so only the seller can agree a custom price. */
export async function assignPlan(c: Ctx, subscriberId: string, i: z.infer<typeof S.AssignPlan>) {
  const seller = await sellerOf(c, subscriberId);
  const p = await c.tx.one("select * from pricing_plans where id = $1 and owner_org_id = $2 and is_active", [i.planId, seller]);
  if (!p) throw new ApiError(422, "invalid", "Choose one of your active plans.", { planId: "Choose one of your active plans." });
  const amount: number | null = i.customMinor ?? (i.interval === "month" ? p.monthly_minor : p.annual_minor);
  if (amount === null) throw new ApiError(422, "invalid", `${p.name} has no ${i.interval === "month" ? "monthly" : "annual"} price.`, { interval: "Not offered for this plan." });
  const cur = await c.tx.one(`select * from subscriptions where subscriber_org_id = $1 and ${LIVE} for update`, [subscriberId]);
  if (cur) {
    await checkFits(c.tx, subscriberId, p.limits, p.rates);
    // Usage so far is billed at the old prices before the new ones apply.
    await c.tx.q("select app.close_usage($1)", [cur.id]);
    await c.tx.q("select app.void_renewal($1, 'The plan changed')", [cur.id]);
    await c.tx.q("update subscriptions set plan_id=$2, plan_name=$3, currency=$4, interval=$5, amount_minor=$6, limits=$7, rates=$8, usage_billing=$9, setup_fee_minor=$10, cancel_at_period_end=false where id=$1",
      [cur.id, p.id, p.name, p.currency, i.interval, amount, p.limits, p.rates, p.usage_billing, p.setup_fee_minor]);
    await audit(c, subscriberId, "subscription.plan_changed", ["subscription", cur.id], { from: cur.plan_name, to: p.name, amountMinor: amount, interval: i.interval });
    if (cur.status === "past_due") await billOrStart(c.tx, cur.id);
    return { id: cur.id as string };
  }
  // One trial per account. Without a trial, a paid plan waits for its first payment.
  const hadOne = await c.tx.one("select 1 from subscriptions where subscriber_org_id = $1", [subscriberId]);
  const state = p.trial_days > 0 && !hadOne && amount > 0 ? "trialing" : "past_due";
  const r = await c.tx.one(
    `insert into subscriptions (subscriber_org_id, seller_org_id, plan_id, plan_name, currency, interval, amount_minor, limits, rates, usage_billing, setup_fee_minor, status, current_period_end, grace_until)
     values ($1,$2,$3,$4,$5,$6::billing_interval,$7,$8,$9,$10,$11,$12::subscription_status,
       now() + case $12::text when 'trialing' then make_interval(days => $13) else interval '0' end,
       case when $12::text = 'past_due' then now() + make_interval(days => $14) end) returning id`,
    [subscriberId, seller, p.id, p.name, p.currency, i.interval, amount, p.limits, p.rates, p.usage_billing, p.setup_fee_minor, state, p.trial_days, GRACE_DAYS]);
  if (state === "past_due") await billOrStart(c.tx, r!.id);
  await audit(c, subscriberId, "subscription.started", ["subscription", r!.id], { plan: p.name, amountMinor: amount, interval: i.interval });
  return { id: r!.id as string };
}
/** Something to pay gets an invoice. Nothing to pay starts at once. */
async function billOrStart(tx: Tx, id: string) {
  if ((await tx.one("select app.renewal_minor($1) n", [id]))!.n > 0) await tx.q("select app.issue_renewal($1)", [id]);
  else await tx.q("update subscriptions set status = 'active', grace_until = null, current_period_start = now(), current_period_end = app.plus_interval(now(), interval), usage_from = clock_timestamp() where id = $1", [id]);
}
async function checkFits(tx: Tx, orgId: string, limits: { customers?: number | null; seats?: number | null; agents?: number | null }, rates: { perExtraSeat?: number | null; perExtraAgent?: number | null }) {
  const n = await tx.one("select (select count(*) from organizations where parent_id = $1 and deleted_at is null) customers, (select count(*) from memberships where org_id = $1) seats, (select count(*) from ai_agents where org_id = $1 and deleted_at is null) agents", [orgId]);
  const sold = { customers: false, seats: rates.perExtraSeat != null, agents: rates.perExtraAgent != null };
  for (const k of ["customers", "seats", "agents"] as const)
    if (limits[k] != null && !sold[k] && n![k] > limits[k]!) throw conflict("over_limit", `This account uses ${n![k]} ${k}, and that plan allows ${limits[k]}.`);
}

export async function cancelSubscription(c: Ctx, id: string, atPeriodEnd: boolean) {
  const s = await c.tx.one(`select * from subscriptions where id = $1 and ${LIVE} for update`, [id]);
  if (!s) throw notFound("That subscription");
  await sellerOf(c, s.subscriber_org_id);
  // Usage is billed up to this moment, and the next period's bill is withdrawn.
  if (!atPeriodEnd) await c.tx.q("select app.close_usage($1)", [id]);
  await c.tx.q("select app.void_renewal($1, 'The subscription was cancelled')", [id]);
  if (atPeriodEnd) await c.tx.q("update subscriptions set cancel_at_period_end = true where id = $1", [id]);
  else await c.tx.q("update subscriptions set status = 'cancelled', ended_at = now(), grace_until = null where id = $1", [id]);
  await audit(c, s.subscriber_org_id, atPeriodEnd ? "subscription.cancel_scheduled" : "subscription.cancelled", ["subscription", id]);
}

/** Records money already received by bank transfer or UPI, and pays for one period. */
export async function recordPayment(c: Ctx, id: string, i: z.infer<typeof S.OfflinePayment>) {
  const s = await c.tx.one(`select * from subscriptions where id = $1 and ${LIVE} for update`, [id]);
  if (!s) throw notFound("That subscription");
  await sellerOf(c, s.subscriber_org_id);
  const inv = (await c.tx.one("select app.issue_renewal($1) id", [id]))!.id as string | null;
  if (!inv) throw conflict("nothing_due", "Nothing is due on this plan.");
  return payInvoiceOffline(c, inv, i);
}

export async function payInvoiceOffline(c: Ctx, invoiceId: string, i: z.infer<typeof S.OfflinePayment>) {
  if (Date.parse(i.paidAt) > Date.now() + 86_400_000) throw new ApiError(422, "invalid", "The payment date is in the future.", { paidAt: "This date is in the future." });
  const inv = await c.tx.one("select subscriber_org_id, status, paid_with from invoices where id = $1", [invoiceId]);
  if (!inv) throw notFound("That invoice");
  if (inv.paid_with === "credits") throw conflict("paid_with_credit", "Prepaid credit has just paid this. Record the payment as credit instead.");
  const p = await c.tx.one("select app.record_offline_payment($1,$2,$3,$4) id", [invoiceId, i.reference, i.amountMinor, i.paidAt]);
  await audit(c, inv.subscriber_org_id, "payment.recorded", ["payment", p!.id], { amountMinor: i.amountMinor, reference: i.reference });
  return { id: p!.id as string };
}

// ---- dashboards. Only figures the system really has.
const REVENUE = `select
  coalesce(sum(case interval when 'year' then round(amount_minor / 12.0) else amount_minor end) filter (where status = 'active'), 0)::bigint mrr_minor,
  count(*) filter (where status = 'active') active, count(*) filter (where status = 'trialing') trialing, count(*) filter (where status = 'past_due') past_due,
  count(*) filter (where status in ('cancelled','expired') and ended_at > now() - interval '30 days') churned_30d
  from subscriptions where seller_org_id = $1`;
const COLLECTED = `select ((select coalesce(sum(amount_minor), 0) from payments where seller_org_id = $1 and paid_at >= app.month_start(now()))
  - (select coalesce(sum(amount_minor), 0) from refunds where seller_org_id = $1 and created_at >= app.month_start(now())))::bigint minor`;
const RENEWALS = `select s.id, o.name, o.id org_id, s.plan_name, s.amount_minor, s.currency, s.interval, s.status, s.current_period_end, s.cancel_at_period_end
  from subscriptions s join organizations o on o.id = s.subscriber_org_id where s.seller_org_id = $1 and s.${LIVE} and s.current_period_end < now() + interval '30 days' order by s.current_period_end limit 10`;

async function sellerNumbers(tx: Tx, id: string) {
  const r = (await tx.one(REVENUE, [id]))!;
  return { mrrMinor: r.mrr_minor as number, arrMinor: (r.mrr_minor as number) * 12, active: r.active as number, trialing: r.trialing as number, pastDue: r.past_due as number, churned30d: r.churned_30d as number,
    collectedThisMonthMinor: (await tx.one(COLLECTED, [id]))!.minor as number, renewals: await tx.q(RENEWALS, [id]) };
}
export async function platformDashboard(tx: Tx) {
  const p = await tx.one("select id from organizations where type = 'platform'");
  if (!p) throw notFound();
  await need(tx, p.id, "platform.manage");
  const n = (await tx.one(`select count(*) filter (where type='agency') agencies, count(*) filter (where type='agency' and status='suspended') suspended_agencies,
    count(*) filter (where type='customer') customers, count(*) filter (where type='customer' and status='active') active_customers from organizations where deleted_at is null`))!;
  const users = (await tx.one("select count(distinct user_id) n from memberships"))!.n as number;
  return { platformId: p.id as string, users, agencies: n.agencies as number, suspendedAgencies: n.suspended_agencies as number, customers: n.customers as number, activeCustomers: n.active_customers as number, ...(await sellerNumbers(tx, p.id)) };
}
export async function agencyDashboard(tx: Tx, id: string) {
  await need(tx, id, "customers.read", "agency");
  const n = (await tx.one("select count(*) total, count(*) filter (where status='active') active from organizations where parent_id = $1 and deleted_at is null", [id]))!;
  const base = { customers: n.total as number, activeCustomers: n.active as number };
  if (!(await tx.one("select 1 where $1::uuid in (select app.org_ids('billing.read'))", [id]))) return { ...base, billing: null };
  const own = await liveSubscription(tx, id);
  const cost = own?.status === "active" ? (own.interval === "year" ? Math.round(own.amount_minor / 12) : (own.amount_minor as number)) : 0;
  const s = await sellerNumbers(tx, id);
  return { ...base, billing: { ...s, platformCostMinor: cost, spreadMinor: s.mrrMinor - cost, own } };
}
