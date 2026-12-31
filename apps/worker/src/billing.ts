import type pg from "pg";
import { money } from "../../../packages/server/src/format";
import { razorpay, signatureOk } from "../../../packages/server/src/gateway";
import { checkDomain } from "../../../packages/server/src/dns";
import { decryptSecret } from "../../../packages/server/src/secrets";

export interface Site { appUrl: string; platformName: string }
type Q = Pick<pg.PoolClient, "query">;
async function inTx<T>(db: pg.Pool, fn: (c: Q) => Promise<T>) {
  const c = await db.connect();
  try { await c.query("begin"); const r = await fn(c); await c.query("commit"); return r; }
  catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}
/** One bad row must not stop the rest. */
async function each<T extends { id: string }>(name: string, rows: T[], fn: (r: T) => Promise<unknown>) {
  let n = 0;
  for (const r of rows) try { await fn(r); n++; } catch (e) { console.error(JSON.stringify({ level: "error", msg: name, id: r.id, error: (e as Error).message })); }
  return n;
}

/** Bills finished months and ended plans, then issues renewals. Each step moves a marker in the same transaction, so a repeat finds nothing to do. */
export async function runBilling(db: pg.Pool) {
  let usage = 0;
  for (let round = 0; round < 24; round++) {
    const { rows } = await db.query(`select id, app.next_month(usage_from) as to_at from subscriptions where usage_from < coalesce(ended_at, 'infinity')
      and (ended_at is not null or app.next_month(usage_from) + interval '5 minutes' <= now()) order by id limit 500`);
    if (!rows.length) break;
    const n = await each("close usage", rows, (r) => db.query("select app.close_usage($1,$2)", [r.id, r.to_at]));
    usage += n;
    if (!n) break;
  }
  await db.query(`select app.void_renewal(s.id, 'The subscription ended') from subscriptions s join invoices i on i.subscription_id = s.id and i.kind = 'subscription' and i.status = 'open' where s.ended_at is not null`);
  const due = await db.query(`select s.id from subscriptions s where not cancel_at_period_end and app.renewal_minor(s.id) > 0
      and (status = 'past_due' or (status = 'active' and current_period_end < now() + interval '7 days') or (status = 'trialing' and current_period_end < now() + interval '3 days'))
      and not exists (select 1 from invoices i where i.subscription_id = s.id and i.kind = 'subscription' and i.status = 'open') order by current_period_end limit 500`);
  return { usage, renewals: await each("issue renewal", due.rows, (r) => db.query("select app.issue_renewal($1)", [r.id])) };
}

const day = (d: Date) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(d);
/** Who to write to, and under whose name. A customer sees only its agency. */
const PARTY = `o.type, o.slug, coalesce(c.contact_email, a.contact_email) as to_email, coalesce(b.email_sender_name, b.display_name, s.name) as brand, b.support_email, app.agency_host(o.id) as host`;
const PARTY_FROM = (org: string) => `join organizations o on o.id = ${org} join organizations s on s.id = o.parent_id left join customers c on c.org_id = o.id left join agencies a on a.org_id = o.id left join white_label_settings b on b.org_id = s.id and s.type = 'agency'`;
function party(r: any, site: Site) {
  const u = new URL(site.appUrl), agency = r.type === "agency";
  return { to: r.to_email, brand: agency ? site.platformName : r.brand, reply: agency ? null : r.support_email, link: `${agency || !r.host ? u.origin : `${u.protocol}//${r.host}${u.port ? ":" + u.port : ""}`}/${agency ? "agency" : "portal"}/${r.slug}` };
}
const queue = (c: Q, org: string, p: ReturnType<typeof party>, subject: string, text: string) =>
  c.query("insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text) values ($1,$2,$3,$4,$5,$6)", [org, p.to, p.brand.replace(/[\r\n"<>]/g, " "), p.reply, subject.replace(/[\r\n]/g, " "), text]);

export async function sendNotices(db: pg.Pool, site: Site) {
  const invoices = await inTx(db, async (c) => {
    const { rows } = await c.query(`select i.*, ${PARTY} from invoices i ${PARTY_FROM("i.subscriber_org_id")} where i.notified_at is null order by i.issued_at limit 100 for update of i skip locked`);
    for (const i of rows) {
      await c.query("update invoices set notified_at = now() where id = $1", [i.id]);
      if (i.status === "void") continue;
      const p = party(i, site), paid = i.status === "paid", total = money(i.total_minor, i.currency);
      await queue(c, i.subscriber_org_id, p, paid ? `Receipt for ${total}, invoice ${i.number}` : `Invoice ${i.number} for ${total}, due ${day(i.due_at)}`,
        `${paid ? (i.paid_with === "credits" ? "Your prepaid credit paid this invoice." : "This invoice is paid. Thank you.") : `Please pay by ${day(i.due_at)}.`}\n\n${i.lines.map((l: any) => `${l.description}: ${money(l.amountMinor, i.currency)}`).join("\n")}\n${i.taxes.map((t: any) => `${t.name}: ${money(t.amountMinor, i.currency)}\n`).join("")}Total: ${total}\n\nSee the invoice:\n${p.link}/invoices/${i.id}\n`);
    }
    return rows.length;
  });
  const reports = await inTx(db, async (c) => {
    const { rows } = await c.query(`select u.*, i.number, ${PARTY} from usage_statements u left join invoices i on i.id = u.invoice_id ${PARTY_FROM("u.subscriber_org_id")} where u.mailed_at is null order by u.to_at limit 100 for update of u skip locked`);
    for (const u of rows) {
      await c.query("update usage_statements set mailed_at = now() where id = $1", [u.id]);
      const p = party(u, site), last = new Date(u.to_at.getTime() - 1), month = u.from_at.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7), n = (v: unknown) => Number(v).toLocaleString("en-IN");
      await queue(c, u.subscriber_org_id, p, `Your usage report, ${day(u.from_at)} to ${day(last)}`,
        `Plan: ${u.plan_name}\nAI messages: ${n(u.messages)}\nVoice minutes: ${n(Math.ceil(Number(u.voice_seconds) / 60))}\nAI tokens: ${n(Number(u.input_tokens) + Number(u.output_tokens) + Number(u.embedding_tokens))}\nCharges above your plan: ${money(Number(u.amount_minor), u.currency)}${u.number ? ` (invoice ${u.number})` : ""}\n\nSee the details:\n${p.link}/usage?month=${month}\n`);
    }
    return rows.length;
  });
  // Warn once each time credit falls below the chosen level, after counting charges not yet billed.
  const low = await inTx(db, async (c) => {
    const left = `w.balance_minor - coalesce((select sum(x.amount_minor) from subscriptions s, app.usage_charges(s.id, s.usage_from, 'infinity') x where s.subscriber_org_id = w.subscriber_org_id and s.status in ('active','past_due')), 0)`;
    await c.query(`update credit_wallets w set low_notified_at = null where low_notified_at is not null and ${left} >= low_balance_minor`);
    const { rows } = await c.query(`select w.subscriber_org_id id, greatest(${left}, 0)::bigint left_minor, ${PARTY}
      from credit_wallets w ${PARTY_FROM("w.subscriber_org_id")} where w.low_notified_at is null
      and exists (select 1 from credit_entries e where e.subscriber_org_id = w.subscriber_org_id and e.reason = 'top_up') and ${left} < w.low_balance_minor limit 100 for update of w skip locked`);
    for (const w of rows) {
      await c.query("update credit_wallets set low_notified_at = now() where subscriber_org_id = $1", [w.id]);
      const p = party(w, site);
      await queue(c, w.id, p, `Your prepaid credit is low: ${money(Number(w.left_minor))} left`, `You have ${money(Number(w.left_minor))} of prepaid credit left. Add more so your plan renews and your agents keep answering.\n\n${p.link}/subscription\n`);
    }
    return rows.length;
  });
  return { invoices, reports, low };
}

const duplicate = (e: any) => e?.code === "23505" && String(e.constraint).startsWith("payments_");
/** Turns stored webhooks into payments. The signature is checked here again, so a row written by anything else counts for nothing. */
export async function processWebhooks(db: pg.Pool) {
  const { rows } = await db.query(`update webhook_events set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => (2 ^ attempts)::int)
    where id in (select id from webhook_events where processed_at is null and next_attempt_at <= now() order by received_at limit 50 for update skip locked) returning *`);
  let paid = 0;
  for (const ev of rows) {
    // The body holds the payer's contact details, so it is blanked once dealt with.
    const done = (outcome: string) => db.query("update webhook_events set processed_at = now(), outcome = $2, body = '' where id = $1", [ev.id, outcome.slice(0, 300)]);
    try {
      const g = (await db.query("select webhook_secret_enc from payment_gateways where org_id = $1 and provider = $2", [ev.seller_org_id, ev.provider])).rows[0];
      if (!g || !signatureOk(decryptSecret(ev.seller_org_id, g.webhook_secret_enc), ev.body, ev.signature)) { await done("bad signature"); continue; }
      const e = razorpay.parse(ev.body);
      if (e.type === "ignored") { await done(`ignored: ${e.name}`); continue; }
      if (e.type === "refund") {
        const p = (await db.query("select * from payments where seller_org_id = $1 and provider = $2 and provider_ref = $3", [ev.seller_org_id, ev.provider, e.paymentRef])).rows[0];
        if (!p) { if (ev.attempts >= 8) await done("refund of an unknown payment"); continue; } // it may arrive before the payment does
        await db.query("insert into refunds (payment_id, subscriber_org_id, seller_org_id, provider_ref, amount_minor) values ($1,$2,$3,$4,$5) on conflict do nothing", [p.id, p.subscriber_org_id, p.seller_org_id, e.ref, e.amountMinor]);
        await done("refund recorded"); continue;
      }
      const inv = (await db.query(`select i.id from invoices i where i.seller_org_id = $1 and (i.id = (select invoice_id from payment_attempts where provider = $2 and provider_ref = $3) or i.id::text = $4) limit 1`, [ev.seller_org_id, ev.provider, e.linkRef, e.invoiceId ?? ""])).rows[0];
      if (!inv) { await done("not one of our invoices"); continue; }
      const fresh = await takePayment(db, inv.id, ev.provider, e.linkRef, e.payment);
      if (fresh) paid++;
      await done(fresh ? "paid" : "already counted");
    } catch (err) {
      const last = ev.attempts >= 8, msg = (err as Error).message;
      console.error(JSON.stringify({ level: "error", msg: "webhook", id: ev.id, attempts: ev.attempts, gaveUp: last, error: msg }));
      if (last) await db.query("update webhook_events set processed_at = now(), outcome = $2 where id = $1", [ev.id, `failed: ${msg}`.slice(0, 300)]);
    }
  }
  return { events: rows.length, paid };
}
async function takePayment(db: pg.Pool, invoiceId: string, provider: string, linkRef: string, p: { ref: string; amountMinor: number; currency: string; paidAt: Date }) {
  let fresh = true;
  try { await db.query("select app.settle($1,$2,$3,$4,$5,$6,null)", [invoiceId, provider, p.ref, p.amountMinor, p.currency, p.paidAt]); }
  catch (e) { if (!duplicate(e)) throw e; fresh = false; }
  await db.query("update payment_attempts set status = 'paid' where provider = $1 and provider_ref = $2", [provider, linkRef]);
  return fresh;
}

/** Asks the gateway about payment pages with no webhook yet, so a missed one still counts. */
export async function reconcile(db: pg.Pool) {
  const { rows } = await db.query(`update payment_attempts a set checks = checks + 1, next_check_at = now() + make_interval(mins => least(10 * 2 ^ checks, 360)::int)
    from payment_gateways g, invoices i where g.org_id = a.seller_org_id and g.provider = a.provider and i.id = a.invoice_id
    and a.id in (select id from payment_attempts where status = 'created' and next_check_at <= now() order by next_check_at limit 20 for update skip locked) returning a.*, g.key_id, g.key_secret_enc, i.currency`);
  let paid = 0;
  await each("reconcile", rows, async (a) => {
    const s = await razorpay.linkState({ keyId: a.key_id, keySecret: decryptSecret(a.seller_org_id, a.key_secret_enc) }, a.provider_ref, a.currency);
    if (s.status === "paid") { if (await takePayment(db, a.invoice_id, a.provider, a.provider_ref, s.payment)) paid++; }
    else if (s.status === "expired") await db.query("update payment_attempts set status = 'expired' where id = $1", [a.id]);
  });
  return { paid };
}

/** Finishes new domains by itself, and stops serving one whose owner has taken the records away for three days. */
export async function checkDomains(db: pg.Pool, site: Site) {
  const app = new URL(site.appUrl).hostname;
  const { rows } = await db.query(`select * from custom_domains where (status = 'pending' and created_at > now() - interval '7 days' and (checked_at is null or checked_at < now() - interval '5 minutes'))
    or (status = 'verified' and (checked_at is null or checked_at < now() - interval '1 hour')) order by checked_at nulls first limit 50`);
  const n = { verified: 0, failed: 0 };
  await each("check domain", rows, async (d) => {
    const r = await checkDomain(d.hostname, d.token, app);
    if (r.ok) {
      await db.query("update custom_domains set status = 'verified', verified_at = coalesce(verified_at, now()), checked_at = now(), failing_since = null, problem = null where id = $1", [d.id]).catch((e) => {
        if (e.code !== "23505") throw e;
        return db.query("update custom_domains set checked_at = now(), problem = $2 where id = $1", [d.id, e.constraint === "custom_domains_one_holder" ? "Another account already uses this address." : "You already have a working address of this kind. Remove it first."]);
      });
      if (d.status !== "verified") n.verified++;
    } else if (d.status === "pending" || r.temporary) await db.query("update custom_domains set checked_at = now(), problem = $2 where id = $1", [d.id, r.problem]);
    else {
      const off = d.failing_since && Date.now() - d.failing_since.getTime() > 3 * 86_400_000;
      await db.query("update custom_domains set checked_at = now(), failing_since = coalesce(failing_since, now()), problem = $2, status = case when $3 then 'failed' else status end where id = $1", [d.id, r.problem, !!off]);
      if (off) { n.failed++; await db.query("insert into audit_logs (org_id, action, target_type, target_id, details) values ($1,'domain.failed','domain',$2,$3)", [d.org_id, d.id, { hostname: d.hostname }]); }
    }
  });
  return n;
}
