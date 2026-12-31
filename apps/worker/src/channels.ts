// Moves WhatsApp messages and email in and out. Each job can stop at any point and be repeated safely.
import type pg from "pg";
import * as mail from "../../../packages/server/src/channels/mail";
import * as meta from "../../../packages/server/src/channels/meta";
import { MAX_FILE, receive, updateStatus } from "../../../packages/server/src/channels/store";
import { orgChannel, publish } from "../../../packages/server/src/events";
import { decryptSecret } from "../../../packages/server/src/secrets";
import { respond } from "../../../packages/server/src/services/conversations";
import { triage } from "../../../packages/server/src/services/triage";

const log = (level: string, msg: string, x: object) => console.log(JSON.stringify({ level, msg, ...x }));
const secret = (k: { org_id: string; secret_encrypted: string }) => JSON.parse(decryptSecret(k.org_id, k.secret_encrypted));
const ACTIVE = "exists (select 1 from organizations c join organizations p on p.id = c.parent_id where c.id = k.org_id and c.status = 'active' and p.status = 'active' and c.deleted_at is null and p.deleted_at is null)";
const LIVE = `k.deleted_at is null and k.enabled and ${ACTIVE}`;
/** Marks a connection as needing attention. Its screen shows the reason. */
const broken = (db: pg.Pool, id: string, why: string) => db.query("update channel_connections set status = 'error', last_error = $2 where id = $1", [id, why.slice(0, 500)]);

// ---- WhatsApp: what Meta sent us
const EVENT_TRIES = 6;
/** Handles stored webhooks, in order within each number. */
export async function processEvents(db: pg.Pool) {
  // next_attempt_at doubles as a lease, so a worker that dies gives its events back.
  const { rows } = await db.query(`update channel_events e set attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes' where id in (
      select distinct on (connection_id) id from channel_events where processed_at is null order by connection_id, id) and next_attempt_at <= now() and processed_at is null returning e.*`);
  let done = 0;
  await Promise.all(rows.map(async (first) => {
    // Work through this number's queue, one after another.
    for (let e = first; e; ) {
      const { rows: [k] } = await db.query(`select k.*, w.phone_number_id, ${ACTIVE} active from channel_connections k join whatsapp_accounts w on w.connection_id = k.id where k.id = $1`, [e.connection_id]);
      try {
        const v = e.payload as meta.WaEvent;
        // Messages to a suspended or removed account are dropped, the same as on the website.
        if (k && !k.deleted_at && k.active) {
          if (v.type === "status") await updateStatus(k, { externalId: v.id, ref: v.ref, status: v.status, at: new Date(v.at * 1000), error: v.error, priceCategory: v.priceCategory, priceType: v.priceType });
          else {
            let files: { name: string; bytes: Buffer }[] = [];
            if (v.media) {
              // After several tries the message is stored without its file, and says so.
              try { files = [{ name: v.media.name, bytes: (await meta.media(secret(k), k.phone_number_id, v.media.id, MAX_FILE)) ?? Buffer.alloc(0) }]; }
              catch (x) { if (x instanceof meta.MetaError && x.kind === "retry" && e.attempts < 4) throw x; if (x instanceof meta.MetaError && x.kind === "auth") await broken(db, k.id, x.message); files = [{ name: v.media.name, bytes: Buffer.alloc(0) }]; }
            }
            if (k.enabled) await receive(k, { externalId: v.id, from: { address: v.phone, userId: v.userId, name: v.name }, at: new Date(v.at * 1000), text: v.text, files });
          }
          await db.query("update channel_connections set last_event_at = now(), status = case when status = 'pending' then 'connected' else status end where id = $1", [k.id]);
        }
        await db.query("update channel_events set processed_at = now(), payload = null, last_error = null where id = $1", [e.id]);
        done++;
      } catch (x) {
        const dead = e.attempts >= EVENT_TRIES;
        log("error", dead ? "channel event given up" : "channel event failed", { event: e.id, connection: e.connection_id, attempt: e.attempts, error: (x as Error).message });
        await db.query("update channel_events set last_error = $2, next_attempt_at = now() + make_interval(secs => 5 * 2 ^ $3::int), processed_at = case when $4 then now() end where id = $1", [e.id, (x as Error).message.slice(0, 500), e.attempts, dead]);
        if (!dead) return;
      }
      e = (await db.query("update channel_events set attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes' where id = (select id from channel_events where connection_id = $1 and processed_at is null order by id limit 1) and next_attempt_at <= now() returning *", [e.connection_id])).rows[0];
    }
  }));
  return { events: done };
}

// ---- the AI's turn
const answering = new Set<string>(), MAX_ANSWERS = 8;
/** Starts an answer for every WhatsApp or email chat that waits for one. Returns at once, so a slow model holds up nobody else. */
export async function answerWaiting(db: pg.Pool) {
  if (answering.size >= MAX_ANSWERS) return {};
  const { rows } = await db.query(`select c.id, c.org_id, c.agent_id, c.visitor_id, c.channel, k.id connection_id, m.id message_id, coalesce(e.sort_messages, false) and not exists (select 1 from message_triage t where t.message_id = m.id) unsorted
    from conversations c join channel_contacts t on t.visitor_id = c.visitor_id join channel_connections k on k.id = t.connection_id left join email_accounts e on e.connection_id = k.id
    join lateral (select id, seq from messages where conversation_id = c.id and role = 'visitor' order by seq desc limit 1) m on true
    where c.channel in ('whatsapp', 'email') and c.status in ('ai', 'waiting') and c.last_message_role = 'visitor' and c.last_message_at > now() - interval '23 hours' and (c.ai_lock_until is null or c.ai_lock_until < now())
      and ${LIVE} and not exists (select 1 from messages x where x.conversation_id = c.id and (x.reply_to_id = m.id or (x.role = 'staff' and x.seq > m.seq))) and not (c.id = any($1))
    order by c.last_message_at limit $2`, [[...answering], MAX_ANSWERS - answering.size]);
  for (const c of rows) {
    answering.add(c.id);
    void (async () => {
      if (c.unsorted && !(await triage({ orgId: c.org_id, agentId: c.agent_id, conversationId: c.id, messageId: c.message_id }))) return;
      await respond({ orgId: c.org_id, visitorId: c.visitor_id }, c.id, c.channel === "whatsapp" ? () => void showTyping(db, c.connection_id, c.id).catch(() => {}) : undefined);
    })().catch((e) => log("error", "agent reply", { conversation: c.id, error: (e as Error).stack })).finally(() => answering.delete(c.id));
  }
  return { answering: rows.length };
}
export const answersIdle = async () => { while (answering.size) await new Promise((r) => setTimeout(r, 20)); };
async function showTyping(db: pg.Pool, connection: string, conversation: string) {
  const { rows: [k] } = await db.query("select k.org_id, k.secret_encrypted, w.phone_number_id, (select external_id from channel_messages where conversation_id = $2 and direction = 'in' and external_id is not null order by seq desc limit 1) last from channel_connections k join whatsapp_accounts w on w.connection_id = k.id where k.id = $1", [connection, conversation]);
  if (k?.last) await meta.typing(secret(k), k.phone_number_id, k.last);
}

// ---- sending
const SEND_TRIES = 5;
/** Sends what is queued, oldest first within each chat. A message whose outcome is unknown is never sent again by itself. */
export async function sendQueued(db: pg.Pool) {
  await db.query("update channel_messages set status = 'failed', error = 'Sending was interrupted, so it may or may not have arrived. Check before you send it again.' where status = 'sending' and claimed_at < now() - interval '3 minutes'");
  const { rows } = await db.query(`update channel_messages m set status = 'sending', attempts = attempts + 1, claimed_at = now() from (
      select m.message_id from channel_messages m join channel_connections k on k.id = m.connection_id
      where m.status = 'queued' and m.next_attempt_at <= now() and ${LIVE}
        and not exists (select 1 from channel_messages e where e.conversation_id = m.conversation_id and e.status in ('queued', 'sending') and e.seq < m.seq)
      order by m.seq limit 20 for update of m skip locked) x where x.message_id = m.message_id returning m.*`);
  let sent = 0;
  await Promise.all(rows.map(async (m) => {
    const { rows: [k] } = await db.query(`select k.id, k.org_id, k.kind, k.name, k.address, k.secret_encrypted, t.address "to", t.user_id, w.phone_number_id, e.username, e.imap_host, e.imap_port, e.smtp_host, e.smtp_port, x.content, x.role, x.template
      from channel_messages m join channel_connections k on k.id = m.connection_id join messages x on x.id = m.message_id join conversations c on c.id = m.conversation_id join channel_contacts t on t.visitor_id = c.visitor_id
      left join whatsapp_accounts w on w.connection_id = k.id left join email_accounts e on e.connection_id = k.id where m.message_id = $1`, [m.message_id]);
    try {
      let id: string;
      if (k.kind === "whatsapp") {
        let out: meta.Outgoing = { text: k.content };
        if (k.template) {
          const { rows: [t] } = await db.query("select name, language, named, variables from whatsapp_templates where id = $1 and connection_id = $2", [k.template.id, k.id]);
          if (!t) throw new meta.MetaError("refused", "This template no longer exists.");
          out = { template: { ...t, params: k.template.params ?? [] } };
        }
        id = await meta.send(secret(k), k.phone_number_id, { address: k.to, userId: k.user_id }, out, m.message_id);
      } else {
        id = mail.messageIdFor(m.message_id, k.address);
        await mail.sendMail({ address: k.address, username: k.username, password: secret(k).password, imapHost: k.imap_host, imapPort: k.imap_port, smtpHost: k.smtp_host, smtpPort: k.smtp_port },
          { id: m.message_id, fromName: k.name, to: k.to, subject: m.subject ?? "", text: k.content, inReplyTo: m.in_reply_to, automatic: k.role === "agent" });
      }
      // A status webhook can be faster than this line.
      await db.query("update channel_messages set external_id = coalesce(external_id, $2), sent_at = coalesce(sent_at, now()), error = null, status = case when status = 'sending' then 'sent' else status end where message_id = $1", [m.message_id, id]);
      sent++;
    } catch (x) {
      const known = x instanceof meta.MetaError || x instanceof mail.MailError ? x : null, again = known?.kind === "retry" && m.attempts < SEND_TRIES;
      log(again ? "warn" : "error", again ? "message will be tried again" : "message not sent", { message: m.message_id, connection: k.id, attempt: m.attempts, error: (x as Error).message });
      await db.query("update channel_messages set status = case when status <> 'sending' then status when $2 then 'queued' else 'failed' end, error = case when status = 'sending' then $3 else error end, next_attempt_at = now() + make_interval(secs => 10 * 3 ^ $4::int) where message_id = $1",
        [m.message_id, again, (known?.message ?? "Something went wrong on our side.").slice(0, 500), m.attempts - 1]);
      if (known?.kind === "auth") await broken(db, k.id, known.message);
    }
    publish(orgChannel(m.org_id));
  }));
  return { sent, failed: rows.length - sent };
}

// ---- email: reading mailboxes
const EVERY_SECONDS = 30;
export async function readMailboxes(db: pg.Pool) {
  const { rows } = await db.query(`update email_accounts set next_poll_at = now() + interval '5 minutes' where connection_id in (
    select e.connection_id from email_accounts e join channel_connections k on k.id = e.connection_id where e.next_poll_at <= now() and ${LIVE} order by e.next_poll_at limit 10 for update of e skip locked) returning *`);
  let stored = 0;
  await Promise.all(rows.map(async (e) => {
    const { rows: [k] } = await db.query("select * from channel_connections where id = $1", [e.connection_id]);
    try {
      const box = await mail.fetchNew({ address: k.address, username: e.username, password: secret(k).password, imapHost: e.imap_host, imapPort: e.imap_port, smtpHost: e.smtp_host, smtpPort: e.smtp_port }, { uidValidity: Number(e.uid_validity), lastUid: Number(e.last_uid), since: k.created_at });
      for (const raw of box.mails) {
        if (!box.restart || raw.at > k.created_at) {
          let m: mail.Mail | null = null;
          // One email that can't be read must not stop the ones after it.
          try { m = await mail.readMail(raw.source, k.address); } catch (x) { log("warn", "email could not be read", { connection: k.id, uid: raw.uid, error: (x as Error).message }); }
          if (m?.skip) log("info", "email left alone", { connection: k.id, uid: raw.uid, reason: m.skip });
          else if (m && await receive(k, { externalId: m.messageId || `uid:${box.uidValidity}:${raw.uid}`, from: { address: m.from, name: m.name }, at: raw.at, text: m.text, subject: m.subject, files: m.files })) stored++;
        }
        if (!box.restart) await db.query("update email_accounts set last_uid = $2 where connection_id = $1", [k.id, raw.uid]);
      }
      await db.query("update email_accounts set failures = 0, uid_validity = $2, last_uid = case when $3 then $4 else last_uid end, next_poll_at = now() + make_interval(secs => $5) where connection_id = $1", [k.id, box.uidValidity, box.restart, box.uidNext - 1, box.more ? 0 : EVERY_SECONDS]);
      await db.query("update channel_connections set status = 'connected', last_error = null, last_event_at = case when $2 then now() else last_event_at end where id = $1", [k.id, box.mails.length > 0]);
    } catch (x) {
      const n = e.failures + 1, known = x instanceof mail.MailError ? x : null;
      log("warn", "mailbox not read", { connection: k.id, failures: n, error: (x as Error).message });
      await db.query("update email_accounts set failures = $2, next_poll_at = now() + make_interval(mins => $3) where connection_id = $1", [k.id, n, Math.min(60, 2 ** Math.min(n - 1, 6))]);
      // One missed read is normal. A refused password is not.
      if (known?.kind === "auth" || n >= 3) await broken(db, k.id, known?.message ?? "The mailbox can't be read right now.");
    }
  }));
  return { emails: stored };
}
export const forgetEvents = (db: pg.Pool) => db.query("delete from channel_events where processed_at < now() - interval '14 days'");
