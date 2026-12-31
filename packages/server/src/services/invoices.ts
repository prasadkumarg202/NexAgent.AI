import { randomUUID } from "node:crypto";
import { z } from "zod";
import { asPublic, type Tx } from "../db";
import { ApiError, conflict, notFound } from "../errors";
import { razorpay, signatureOk } from "../gateway";
import { decryptSecret, encryptSecret } from "../secrets";
import type * as S from "../shared";
import { audit, need, siteUrl, type Ctx } from "./tenants";

const COLS = "i.id, i.number, i.kind, i.status, i.currency, i.total_minor, i.issued_at, i.due_at, i.paid_at, i.subscriber_org_id, i.buyer->>'name' buyer_name";
export async function invoices(tx: Tx, orgId: string, asSeller: boolean) {
  await need(tx, orgId, "billing.read");
  return tx.q(`select ${COLS} from invoices i where ${asSeller ? "seller_org_id" : "subscriber_org_id"} = $1 order by issued_at desc, number desc limit 200`, [orgId]);
}
export async function invoice(tx: Tx, id: string) {
  const i = await tx.one(`select i.*, app.can_pay_online(i.seller_org_id) can_pay_online, i.subscriber_org_id in (select app.org_ids('billing.pay')) can_pay,
    i.seller_org_id in (select app.org_ids('subscriptions.write')) is_seller from invoices i where id = $1`, [id]);
  if (!i) throw notFound("That invoice");
  const payments = await tx.q("select p.provider, p.provider_ref, p.amount_minor, p.paid_at, (select coalesce(sum(amount_minor), 0) from refunds r where r.payment_id = p.id)::bigint refunded_minor from payments p where invoice_id = $1 order by p.paid_at", [id]);
  return { ...i, payments };
}
export async function voidInvoice(c: Ctx, id: string, reason: string) {
  const i = await c.tx.one("select subscriber_org_id, number, kind from invoices where id = $1", [id]);
  if (!i) throw notFound("That invoice");
  if (i.kind === "subscription") throw conflict("plan_invoice", "This is a plan's bill. Change or cancel the plan instead.");
  await c.tx.q("select app.void_invoice($1,$2)", [id, reason]);
  await audit(c, i.subscriber_org_id, "invoice.voided", ["invoice", id], { number: i.number, reason });
}

/** Sends the buyer to the seller's own payment page. Nothing is marked paid here. Only a signed webhook or the gateway's own records do that. */
export async function payOnline(c: Ctx, id: string) {
  const i = await c.tx.one("select i.*, o.slug, o.type from invoices i join organizations o on o.id = i.subscriber_org_id where i.id = $1", [id]);
  if (!i) throw notFound("That invoice");
  if (i.status !== "open") throw conflict("invoice_closed", "This invoice is already paid or cancelled.");
  const g = await c.tx.one("select * from app.gateway_for_invoice($1)", [id]);
  if (!g) throw conflict("no_gateway", "Online payment isn't set up. Pay by bank transfer or UPI and ask your provider to record it.");
  // One payment page per invoice at a time, even if the button is pressed twice.
  await c.tx.q("select pg_advisory_xact_lock(hashtextextended($1, 1))", [id]);
  const old = await c.tx.one("select url from payment_attempts where invoice_id = $1 and status = 'created' and expires_at > now() + interval '10 minutes' order by created_at desc limit 1", [id]);
  if (old) return { url: old.url as string };
  const attemptId = randomUUID(), expiresAt = new Date(Date.now() + 24 * 3_600_000);
  const contact = await c.tx.one("select email from users where id = $1", [c.user.id]);
  let link: { ref: string; url: string };
  try {
    link = await razorpay.createLink({ keyId: g.key_id, keySecret: decryptSecret(g.org_id, g.key_secret_enc) }, {
      attemptId, invoiceId: id, number: i.number, amountMinor: i.total_minor, currency: i.currency, description: `Invoice ${i.number}`, name: i.buyer.name, email: contact!.email,
      returnUrl: `${await siteUrl(c.tx, i.subscriber_org_id)}/${i.type === "agency" ? "agency" : "portal"}/${i.slug}/invoices/${id}?returned=1`, expiresAt });
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "gateway", invoice: id, error: (e as Error).message }));
    throw new ApiError(502, "gateway", "The payment provider didn't respond as expected. Nothing was charged. Try again in a minute.");
  }
  await c.tx.q("insert into payment_attempts (id, invoice_id, subscriber_org_id, seller_org_id, provider, provider_ref, url, expires_at) values ($1,$2,$3,$4,'razorpay',$5,$6,$7)", [attemptId, id, i.subscriber_org_id, i.seller_org_id, link.ref, link.url, expiresAt]);
  return { url: link.url };
}

// ---- prepaid credit
export async function credit(tx: Tx, orgId: string) {
  await need(tx, orgId, "billing.read");
  const w = await tx.one("select balance_minor, low_balance_minor from credit_wallets where subscriber_org_id = $1", [orgId]);
  return { balanceMinor: (w?.balance_minor as number) ?? 0, lowBalanceMinor: (w?.low_balance_minor as number) ?? 50000, hasWallet: !!w,
    entries: await tx.q("select e.id, e.delta_minor, e.balance_after_minor, e.reason, e.created_at, i.number from credit_entries e left join invoices i on i.id = e.invoice_id where e.subscriber_org_id = $1 order by e.created_at desc limit 50", [orgId]) };
}
export async function buyCredit(c: Ctx, orgId: string, amountMinor: number) {
  const o = await need(c.tx, orgId, "billing.pay");
  if (o.type === "platform") throw new ApiError(422, "invalid", "The platform doesn't buy credit.");
  const id = (await c.tx.one("select app.request_credit($1,$2) id", [orgId, amountMinor]))!.id as string;
  await audit(c, orgId, "credit.requested", ["invoice", id], { amountMinor });
  return { id };
}
export async function creditSettings(c: Ctx, orgId: string, low: number) {
  await need(c.tx, orgId, "billing.pay");
  if (!(await c.tx.one("update credit_wallets set low_balance_minor = $2 where subscriber_org_id = $1 returning 1", [orgId, low]))) throw conflict("no_credit", "Buy credit first.");
}

// ---- usage
/** Months run on Indian time, like the invoices. */
export function monthRange(month: string | null) {
  const now = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7), m = month || now;
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(m)) throw new ApiError(422, "invalid", "Use a month like 2027-01.");
  const [y, n] = m.split("-").map(Number) as [number, number], next = n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, "0")}`;
  return { month: m, current: m === now, from: `${m}-01T00:00:00+05:30`, to: `${next}-01T00:00:00+05:30` };
}
const SUMS = "coalesce(sum(messages),0)::bigint messages, coalesce(sum(input_tokens),0)::bigint input_tokens, coalesce(sum(output_tokens),0)::bigint output_tokens, coalesce(sum(embedding_tokens),0)::bigint embedding_tokens, coalesce(sum(voice_seconds),0)::bigint voice_seconds";
export async function usage(tx: Tx, orgId: string, month: string | null) {
  const o = await need(tx, orgId, "billing.read"), r = monthRange(month);
  if (o.type === "platform") throw new ApiError(422, "invalid", "Choose an agency or a customer.");
  const where = `${o.type === "agency" ? "agency_id" : "customer_id"} = $1 and occurred_at >= $2 and occurred_at < $3`, p = [orgId, r.from, r.to];
  const s = await tx.one("select id, status, usage_from, currency, usage_billing from subscriptions where subscriber_org_id = $1 and status in ('trialing','active','past_due')", [orgId]);
  return { ...r, totals: (await tx.one(`select ${SUMS} from usage_records where ${where}`, p))!,
    days: await tx.q(`select to_char(occurred_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day, ${SUMS} from usage_records where ${where} group by 1 order by 1`, p),
    models: await tx.q(`select coalesce(provider, 'unknown') provider, coalesce(model, 'unknown') model, ${SUMS} from usage_records where ${where} group by 1, 2 order by 3 desc limit 20`, p),
    // Not yet billed, at today's prices. Only the running month has any.
    running: r.current && s ? { since: s.usage_from as Date, trial: s.status === "trialing", currency: s.currency as string, charges: await tx.q("select * from app.usage_charges($1,$2,'infinity')", [s.id, s.usage_from]) } : null,
    statements: await tx.q("select u.id, u.plan_name, u.from_at, u.to_at, u.messages, u.voice_seconds, u.charges, u.amount_minor, u.currency, u.invoice_id, i.number, i.status from usage_statements u left join invoices i on i.id = u.invoice_id where u.subscriber_org_id = $1 and u.from_at >= $2 and u.from_at < $3 order by u.from_at", p) };
}
export function usageCsv(u: Awaited<ReturnType<typeof usage>>) {
  const cols = ["day", "messages", "input_tokens", "output_tokens", "embedding_tokens", "voice_seconds"];
  return [cols.join(","), ...u.days.map((d) => cols.map((k) => d[k]).join(","))].join("\r\n") + "\r\n";
}
export async function usageByCustomer(tx: Tx, agencyId: string, month: string | null) {
  await need(tx, agencyId, "billing.read", "agency");
  const r = monthRange(month);
  const rows = await tx.q(`select o.id, o.name, coalesce(u.messages, 0) messages, coalesce(u.voice_seconds, 0) voice_seconds, coalesce(u.tokens, 0) tokens, coalesce(p.minor, 0)::bigint collected_minor,
      coalesce(b.minor, 0)::bigint billed_minor, coalesce((select sum(c.amount_minor) from subscriptions s, app.usage_charges(s.id, s.usage_from, 'infinity') c where $4 and s.subscriber_org_id = o.id and s.status in ('active','past_due')), 0)::bigint running_minor
    from organizations o
    left join (select customer_id, sum(messages)::bigint messages, sum(voice_seconds)::bigint voice_seconds, sum(input_tokens + output_tokens + embedding_tokens)::bigint tokens from usage_records where agency_id = $1 and occurred_at >= $2 and occurred_at < $3 group by 1) u on u.customer_id = o.id
    left join (select subscriber_org_id, sum(amount_minor) minor from payments where seller_org_id = $1 and paid_at >= $2 and paid_at < $3 group by 1) p on p.subscriber_org_id = o.id
    left join (select subscriber_org_id, sum(total_minor) minor from invoices where seller_org_id = $1 and status <> 'void' and kind <> 'credit' and issued_at >= $2 and issued_at < $3 group by 1) b on b.subscriber_org_id = o.id
    where o.parent_id = $1 and o.deleted_at is null order by messages desc, o.name limit 500`, [agencyId, r.from, r.to, r.current]);
  return { ...r, rows };
}
export async function platformUsage(tx: Tx, month: string | null) {
  const p = await tx.one("select id from organizations where type = 'platform'");
  if (!p) throw notFound();
  await need(tx, p.id, "platform.manage");
  const r = monthRange(month);
  return { ...r, rows: await tx.q("select * from app.platform_ai_cost($1,$2)", [r.from, r.to]) };
}

// ---- invoice details and gateway
export async function profile(tx: Tx, orgId: string) {
  const o = await need(tx, orgId, "billing.read");
  return (await tx.one("select * from billing_profiles where org_id = $1", [orgId])) ?? { org_id: orgId, legal_name: o.name, address: "", state_code: null, gstin: null, tax_bps: 0, sac_code: null, invoice_prefix: "INV" };
}
export async function saveProfile(c: Ctx, orgId: string, i: z.infer<typeof S.BillingProfile>) {
  await need(c.tx, orgId, "billing.pay");
  const old = await profile(c.tx, orgId), keep = (v: unknown, k: string) => (v === undefined ? (old as Record<string, unknown>)[k] : v);
  await c.tx.q(`insert into billing_profiles (org_id, legal_name, address, gstin, state_code, tax_bps, sac_code, invoice_prefix) values ($1,$2,$3,$4,$5,$6,$7,$8)
    on conflict (org_id) do update set legal_name = excluded.legal_name, address = excluded.address, gstin = excluded.gstin, state_code = excluded.state_code, tax_bps = excluded.tax_bps, sac_code = excluded.sac_code, invoice_prefix = excluded.invoice_prefix`,
    [orgId, i.legalName, i.address, i.gstin, i.gstin?.slice(0, 2) ?? i.stateCode, keep(i.taxBps, "tax_bps"), keep(i.sacCode, "sac_code"), keep(i.invoicePrefix, "invoice_prefix")]);
  await audit(c, orgId, "billing_profile.updated", ["organization", orgId], { gstin: i.gstin, taxBps: i.taxBps });
}
export async function gateway(tx: Tx, orgId: string) {
  await need(tx, orgId, "payments.setup");
  const g = await tx.one("select provider, key_id, is_active, updated_at from payment_gateways where org_id = $1", [orgId]);
  return { gateway: g ? { provider: g.provider as string, keyId: g.key_id as string, active: g.is_active as boolean, live: g.key_id.startsWith("rzp_live_") as boolean, updatedAt: g.updated_at as Date } : null, webhookUrl: `${await siteUrl(tx, orgId)}/api/v1/webhooks/razorpay/${orgId}` };
}
export async function saveGateway(c: Ctx, orgId: string, i: z.infer<typeof S.Gateway>) {
  const o = await need(c.tx, orgId, "payments.setup");
  if (o.type === "customer") throw new ApiError(422, "invalid", "Customers don't take payments here.");
  try { await razorpay.check({ keyId: i.keyId, keySecret: i.keySecret }); }
  catch (e) {
    if ((e as any).status === 401) throw new ApiError(422, "bad_keys", "Razorpay didn't accept these keys.", { keySecret: "Razorpay didn't accept this key ID and secret." });
    throw new ApiError(502, "gateway", "Razorpay couldn't be reached to check the keys. Try again in a minute.");
  }
  // A first save inserts and a later one updates. An upsert would need to read the stored secrets back.
  const v = [orgId, i.keyId, encryptSecret(orgId, i.keySecret), encryptSecret(orgId, i.webhookSecret)];
  if (!(await c.tx.one("update payment_gateways set key_id = $2, key_secret_enc = $3, webhook_secret_enc = $4, is_active = true where org_id = $1 and provider = 'razorpay' returning org_id", v)))
    await c.tx.q("insert into payment_gateways (org_id, provider, key_id, key_secret_enc, webhook_secret_enc) values ($1,'razorpay',$2,$3,$4)", v);
  await audit(c, orgId, "gateway.connected", ["organization", orgId], { provider: "razorpay", keyId: i.keyId });
}
export async function removeGateway(c: Ctx, orgId: string) {
  await need(c.tx, orgId, "payments.setup");
  // Kept but switched off, so a payment already on its way is still recognised.
  if (!(await c.tx.one("update payment_gateways set is_active = false where org_id = $1 and is_active returning org_id", [orgId]))) throw notFound("A connected gateway");
  await audit(c, orgId, "gateway.disconnected", ["organization", orgId]);
}

/** Checks the signature, stores the event and answers at once. The worker does the rest, so a slow moment never loses a payment. */
export async function receiveWebhook(orgId: string, headers: Headers, body: string) {
  if (!z.uuid().safeParse(orgId).success) throw notFound("That address");
  const signature = headers.get("x-razorpay-signature") ?? "", enc = (await asPublic((tx) => tx.one("select app.webhook_secret($1,'razorpay') s", [orgId])))?.s as string | null;
  if (!enc || !signatureOk(decryptSecret(orgId, enc), body, signature)) throw new ApiError(400, "bad_signature", "The signature doesn't match.");
  const eventId = headers.get("x-razorpay-event-id")?.slice(0, 200) || signature;
  await asPublic((tx) => tx.q("insert into webhook_events (seller_org_id, provider, event_id, signature, body) values ($1,'razorpay',$2,$3,$4) on conflict do nothing", [orgId, eventId, signature, body]));
}
