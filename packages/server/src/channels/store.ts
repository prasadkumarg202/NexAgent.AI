// Puts messages from other channels into the shared conversations. Runs for one customer, with no signed-in user.
import { asTenant, type Row, type Tx } from "../db";
import { ApiError } from "../errors";
import { orgChannel, publish } from "../events";
import { imageType } from "../services/tenants";

export interface Connection { id: string; org_id: string; agent_id: string; kind: "whatsapp" | "email" }
export interface Person { address: string | null; userId?: string | null; name?: string | null }
export const MAX_FILE = 5_242_880;

/** Finds or creates the person and their open chat, and locks the chat. Workflows use this to write to someone first. */
export async function openConversation(tx: Tx, i: { connectionId: string; address: string | null; userId?: string | null; name?: string | null }): Promise<Row & { id: string; org_id: string; agent_id: string; visitor_id: string; status: string }> {
  const c = await tx.one<Connection>("select id, org_id, agent_id, kind from channel_connections where id = $1 and deleted_at is null and enabled", [i.connectionId]);
  if (!c) throw new ApiError(409, "channel_off", "This channel is turned off or was removed.");
  const address = c.kind === "email" ? i.address?.toLowerCase() ?? null : i.address, userId = i.userId ?? null;
  if (!address && !userId) throw new ApiError(422, "invalid", "Give an address to write to.");
  // Two messages from a new person can arrive together.
  await tx.q("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`contact:${c.id}`]);
  // Someone who hid their phone number is recognised by Meta's id, and one we knew by number gains the id.
  let p = await tx.one("select visitor_id, address, user_id from channel_contacts where connection_id = $1 and agent_id = $2 and (user_id = $3 or address = $4) order by (user_id is not distinct from $3) desc limit 1", [c.id, c.agent_id, userId, address]);
  if (!p) {
    const v = (await tx.one("insert into visitors (org_id, agent_id, name, email, phone) values ($1,$2,$3,$4,$5) returning id", [c.org_id, c.agent_id, i.name ?? null, c.kind === "email" ? address : null, c.kind === "whatsapp" ? address : null]))!;
    p = (await tx.one("insert into channel_contacts (visitor_id, org_id, connection_id, agent_id, address, user_id) values ($1,$2,$3,$4,$5,$6) returning visitor_id, address, user_id", [v.id, c.org_id, c.id, c.agent_id, address, userId]))!;
  } else {
    if ((userId && !p.user_id) || (address && address !== p.address)) await tx.q(`update channel_contacts t set user_id = coalesce(t.user_id, $2), address = coalesce($3, t.address) where visitor_id = $1
      and not exists (select 1 from channel_contacts x where x.connection_id = t.connection_id and x.agent_id = t.agent_id and x.visitor_id <> t.visitor_id and (x.user_id = $2 or x.address = $3))`, [p.visitor_id, userId, address]);
    await tx.q("update visitors set last_seen_at = now(), name = coalesce(name, $2), phone = case when $4 then coalesce($3, phone) else phone end where id = $1", [p.visitor_id, i.name ?? null, address, c.kind === "whatsapp"]);
  }
  const find = () => tx.one("select * from conversations where visitor_id = $1 and status <> 'resolved' for update", [p!.visitor_id]);
  const open = await find();
  if (open) return open as any;
  await tx.q("insert into conversations (org_id, agent_id, channel, visitor_id) values ($1,$2,$3,$4) on conflict do nothing", [c.org_id, c.agent_id, c.kind, p.visitor_id]);
  return (await find()) as any;
}

export interface Incoming { externalId: string | null; from: Person; at: Date; text: string; subject?: string; files: { name: string; bytes: Buffer }[] }
const cleanName = (n: string) => n.replace(/[\u0000-\u001f\u007f"\\/<>|:*?\u202a-\u202e\u2066-\u2069]/g, "_").trim().slice(-150) || "file";
const STOP = /^\s*(stop|unsubscribe|stop promotions)\s*[.!]?\s*$/i, START = /^\s*start\s*[.!]?\s*$/i;
/** Stores one incoming message. False when it was already here, or the account isn't active. */
export async function receive(c: Connection, m: Incoming): Promise<boolean> {
  const stored = await asTenant(c.org_id, async (tx) => {
    if (!(await tx.one("select 1 from channel_connections where id = $1 and enabled and deleted_at is null", [c.id]))) return false;
    const conv = await openConversation(tx, { connectionId: c.id, ...m.from });
    if (m.externalId && await tx.one("select 1 from channel_messages where connection_id = $1 and external_id = $2", [c.id, m.externalId])) return false;
    // The words come last, because the AI answers the newest message.
    const files = m.files.flatMap((f) => { const mime = imageType(f.bytes) ?? (f.bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null); return mime && f.bytes.length <= MAX_FILE ? [{ ...f, mime }] : []; });
    const missing = m.files.length - files.length, words = [m.text.trim(), missing && `(${missing} attached file${missing === 1 ? "" : "s"} couldn't be shown. PNG, JPEG, WebP and PDF up to 5 MB work.)`].filter(Boolean).join("\n\n");
    const rows: { content: string; file?: (typeof files)[number] }[] = files.map((file) => ({ content: cleanName(file.name), file }));
    if (words || !rows.length) rows.push({ content: (words || (m.subject ? `(${m.subject})` : "(Empty message)")).slice(0, 8000) });
    for (const [i, r] of rows.entries()) {
      const last = i === rows.length - 1;
      const id = (await tx.one("insert into messages (org_id, conversation_id, role, content) values ($1,$2,'visitor',$3) returning id", [c.org_id, conv.id, r.content]))!.id;
      if (r.file) await tx.q("insert into message_files (org_id, message_id, name, mime, size, bytes) values ($1,$2,$3,$4,$5,$6)", [c.org_id, id, r.content, r.file.mime, r.file.bytes.length, r.file.bytes]);
      await tx.q("insert into channel_messages (message_id, org_id, conversation_id, connection_id, direction, status, external_id, subject) values ($1,$2,$3,$4,'in','received',$5,$6)", [id, c.org_id, conv.id, c.id, last ? m.externalId : null, m.subject ?? null]);
      if (last && c.kind === "whatsapp") {
        const who = (await tx.one("select address, user_id from channel_contacts where visitor_id = $1", [conv.visitor_id]))!, ids = [who.address, who.user_id].filter(Boolean);
        if (STOP.test(m.text)) {
          for (const a of ids) await tx.q("insert into channel_optouts (org_id, connection_id, address) values ($1,$2,$3) on conflict do nothing", [c.org_id, c.id, a]);
          await tx.q("insert into messages (org_id, conversation_id, role, content, reply_to_id) values ($1,$2,'system','opted_out',$3)", [c.org_id, conv.id, id]);
        } else if (START.test(m.text)) await tx.q("delete from channel_optouts where connection_id = $1 and address = any($2)", [c.id, ids]);
      }
    }
    await tx.q("update channel_contacts set last_inbound_at = greatest(last_inbound_at, least($2::timestamptz, now())) where visitor_id = $1", [conv.visitor_id, m.at]);
    // An unsent draft answered the message before this one.
    await tx.q("update reply_drafts set status = 'replaced', decided_at = now() where conversation_id = $1 and status = 'pending'", [conv.id]);
    return true;
  });
  if (stored) publish(orgChannel(c.org_id));
  return stored;
}

const RANK = "array_position(array['queued','sending','sent','delivered','read'], status)";
/** Statuses can arrive twice or out of order, so a message only ever moves forward. */
export async function updateStatus(c: Connection, s: { externalId: string; ref: string | null; status: "sent" | "delivered" | "read" | "failed"; at: Date; error: string | null; priceCategory: string | null; priceType: string | null }) {
  const n = await asTenant(c.org_id, async (tx) => (await tx.q(`update channel_messages set external_id = coalesce(external_id, $2),
      status = case when $4 = 'failed' then case when status in ('delivered', 'read') then status else 'failed' end when status = 'failed' or ${RANK} < array_position(array['queued','sending','sent','delivered','read'], $4) then $4 else status end,
      error = case when $4 = 'failed' and status not in ('delivered', 'read') then $5 when $4 <> 'failed' then null else error end,
      sent_at = coalesce(sent_at, case when $4 <> 'failed' then $6::timestamptz end), delivered_at = coalesce(delivered_at, case when $4 in ('delivered', 'read') then $6::timestamptz end), read_at = coalesce(read_at, case when $4 = 'read' then $6::timestamptz end),
      price_category = coalesce($7, price_category), price_type = coalesce($8, price_type)
    where connection_id = $1 and direction = 'out' and (external_id = $2 or (external_id is null and message_id::text = $3)) returning 1`, [c.id, s.externalId, s.ref, s.status, s.error, s.at, s.priceCategory, s.priceType])).length);
  if (n) publish(orgChannel(c.org_id));
  return n > 0;
}
