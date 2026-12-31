import type pg from "pg";
const GRACE_DAYS = 7, MAX_ATTEMPTS = 6;

/** Moves subscriptions along. Each statement checks the state it changes, so running it twice is harmless. */
export async function advanceSubscriptions(db: pg.Pool) {
  const log = (action: string) => `, l as (insert into audit_logs (org_id, action, target_type, target_id) select subscriber_org_id, '${action}', 'subscription', id::text from u) select count(*)::int n from u`;
  const run = async (sql: string) => (await db.query(sql)).rows[0].n as number;
  return {
    cancelled: await run(`with u as (update subscriptions set status = 'cancelled', ended_at = now() where cancel_at_period_end and status in ('trialing','active','past_due') and current_period_end <= now() returning id, subscriber_org_id)` + log("subscription.cancelled")),
    freeRenewed: await run(`with u as (update subscriptions set current_period_start = greatest(current_period_end, now() - interval '1 day'), current_period_end = app.plus_interval(greatest(current_period_end, now() - interval '1 day'), interval), status = 'active', grace_until = null
      where status in ('trialing','active','past_due') and app.renewal_minor(id) = 0 and current_period_end <= now() returning id, subscriber_org_id)` + log("subscription.renewed")),
    pastDue: await run(`with u as (update subscriptions set status = 'past_due', grace_until = now() + interval '${GRACE_DAYS} days' where status in ('trialing','active') and app.renewal_minor(id) > 0 and current_period_end <= now() returning id, subscriber_org_id)` + log("subscription.past_due")),
    expired: await run(`with u as (update subscriptions set status = 'expired', ended_at = now() where status = 'past_due' and grace_until <= now() returning id, subscriber_org_id)` + log("subscription.expired")),
  };
}

export interface Mail { to: string; fromName: string | null; replyTo: string | null; subject: string; text: string }
/** Sends queued mail. Each row is claimed first, so two workers never send the same one. */
export async function sendMail(db: pg.Pool, send: (m: Mail) => Promise<unknown>) {
  const { rows } = await db.query(`update email_outbox set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => (2 ^ attempts)::int * 2)
    where id in (select id from email_outbox where sent_at is null and failed_at is null and next_attempt_at <= now() order by next_attempt_at limit 20 for update skip locked) returning *`);
  let sent = 0;
  for (const m of rows) {
    try {
      await send({ to: m.to_email, fromName: m.from_name, replyTo: m.reply_to, subject: m.subject, text: m.body_text });
      await db.query("update email_outbox set sent_at = now(), body_text = '', last_error = null where id = $1", [m.id]);
      sent++;
    } catch (e) {
      const dead = m.attempts >= MAX_ATTEMPTS;
      await db.query("update email_outbox set last_error = $2, failed_at = case when $3 then now() end, body_text = case when $3 then '' else body_text end where id = $1", [m.id, String((e as Error).message).slice(0, 500), dead]);
    }
  }
  return { sent, failed: rows.length - sent };
}
/** Closes calls whose audio never arrived or whose server stopped. The longest allowed call is one hour. */
export const closeStaleCalls = async (db: pg.Pool) => (await db.query(`update voice_calls set status = 'failed', end_reason = 'lost', ended_at = now(), ticket_hash = null
  where (status in ('queued', 'ringing') and created_at < now() - interval '10 minutes') or (status = 'in_progress' and started_at < now() - interval '2 hours')`)).rowCount ?? 0;
export const cleanUp = async (db: pg.Pool) => { await db.query("delete from sessions where expires_at < now()"); await db.query("delete from password_resets where expires_at < now()"); };
