import type { Tx } from "../db";
/** Queued in the same transaction as the change it announces, then sent by the worker. */
export const queueEmail = (tx: Tx, m: { orgId: string | null; to: string; fromName: string; replyTo?: string | null; subject: string; text: string }) =>
  tx.q("insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text) values ($1,$2,$3,$4,$5,$6)",
    [m.orgId, m.to, m.fromName.replace(/[\r\n"<>]/g, " "), m.replyTo ?? null, m.subject.replace(/[\r\n]/g, " "), m.text]);
