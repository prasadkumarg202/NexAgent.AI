// Conversations for every channel, and the switch between the AI and a person.
import type { z } from "zod";
import { asVisitor, type Tx } from "../db";
import { conflict, notFound } from "../errors";
import { orgChannel, publish, visitorChannel } from "../events";
import type * as S from "../shared";
import { runAgent, type AgentResult, type Channel } from "./agent-runner";
import { audit, need, siteUrl, type Ctx } from "./tenants";

// A model on a small server can need over a minute for its first word. The lock is short and renewed, so a restart frees it soon.
const AI_TIMEOUT = 240_000, LOCK_SECONDS = 45, HISTORY = 30;
interface Conv { id: string; org_id: string; agent_id: string; visitor_id: string | null; status: S.ConversationStatus; assigned_to: string | null; channel: Channel }

const MESSAGE = `m.id, m.seq, m.role, m.content, m.author_name, m.sources, m.client_id, m.created_at, f.id file_id, f.name file_name, f.mime file_mime, f.size file_size
  from messages m left join message_files f on f.message_id = m.id`;
const item = (r: any): S.ChatItem => ({ id: r.id, seq: r.seq, role: r.role, content: r.content, author: r.author_name, sources: r.sources, clientId: r.client_id,
  file: r.file_id ? { id: r.file_id, name: r.file_name, mime: r.file_mime, size: r.file_size } : null, createdAt: new Date(r.created_at).toISOString() });
export interface Range { after?: number; before?: number }
/** Newest 50 by default, everything after a point, or the 50 before a point. Always oldest first. */
export async function readMessages(tx: Tx, where: "m.conversation_id = $1" | "m.conversation_id in (select id from conversations where visitor_id = $1)", id: string, r: Range) {
  const rows = r.after !== undefined
    ? await tx.q(`select ${MESSAGE} where ${where} and m.seq > $2 order by m.seq limit 200`, [id, r.after])
    : (await tx.q(`select ${MESSAGE} where ${where} and ($2::bigint is null or m.seq < $2) order by m.seq desc limit 50`, [id, r.before ?? null])).reverse();
  return rows.map(item);
}
export const readFile = (tx: Tx, id: string) => tx.one<{ name: string; mime: string; bytes: Buffer }>("select name, mime, bytes from message_files where id = $1", [id]);
export const announce = (c: { org_id: string; visitor_id: string | null }) => publish(orgChannel(c.org_id), ...(c.visitor_id ? [visitorChannel(c.visitor_id)] : []));

const event = (tx: Tx, c: Conv, name: string, by?: Ctx, replyTo?: string) =>
  tx.q("insert into messages (org_id, conversation_id, role, content, author_user_id, author_name, reply_to_id) values ($1,$2,'system',$3,$4,$5,$6) on conflict do nothing",
    [c.org_id, c.id, name, by?.user.id ?? null, by ? firstName(by.user.full_name) : null, replyTo ?? null]);
const firstName = (n: string) => n.trim().split(/\s+/)[0]!.slice(0, 60);

/** Puts a chat in the queue for a person. Asking again while it is queued changes nothing. */
export async function askForPerson(tx: Tx, c: Conv, by: "visitor" | "agent" | "failure", reason = "") {
  if (c.status !== "ai") return;
  await tx.q("insert into human_handoffs (org_id, conversation_id, requested_by, reason) values ($1,$2,$3,$4) on conflict do nothing", [c.org_id, c.id, by, reason.slice(0, 500)]);
  await tx.q("update conversations set status = 'waiting' where id = $1", [c.id]);
  await event(tx, c, "handoff_requested");
  if (c.channel === "widget") await tx.q("select app.queue_handoff_alert($1,$2)", [c.id, await siteUrl(tx, c.org_id)]);
  else if (c.channel === "whatsapp" || c.channel === "email") await tx.q("select app.queue_channel_alert($1,$2)", [c.id, await siteUrl(tx, c.org_id)]);
}

// ---- the AI's turn
export interface Who { orgId: string; visitorId: string }
const running = new Set<Promise<void>>();
/** Starts the AI's reply without holding up the visitor's request. */
export function wakeAgent(who: Who, conversationId: string) {
  const p = respond(who, conversationId).catch((e) => console.error(JSON.stringify({ level: "error", msg: "agent reply", conversationId, error: (e as Error).stack })));
  running.add(p); void p.finally(() => running.delete(p));
}
export const agentsIdle = async () => { while (running.size) await Promise.all(running); };

/** The newest visitor message, when neither the AI nor a person has dealt with it yet. */
const UNANSWERED = `select v.id, v.created_at from (select * from messages where conversation_id = $1 and role = 'visitor' order by seq desc limit 1) v
  where not exists (select 1 from messages x where x.conversation_id = $1 and (x.reply_to_id = v.id or (x.role = 'staff' and x.seq > v.seq)))`;

/** Answers what is unanswered in a chat. The worker calls this for WhatsApp and email. onStart runs once there is something to answer. */
export async function respond(who: Who, id: string, onStart?: () => void) {
  // Visitors often send several short messages. Each pass answers the newest one.
  for (let pass = 0; pass < 10; pass++) {
    const job = await asVisitor(who, async (tx) => {
      const c = await tx.one<Conv>(`update conversations set ai_lock_until = now() + make_interval(secs => $2)
        where id = $1 and status in ('ai','waiting') and (ai_lock_until is null or ai_lock_until < now()) returning *`, [id, LOCK_SECONDS]);
      if (!c) return null;
      const ask = await tx.one(UNANSWERED, [id]);
      if (!ask) { await tx.q("update conversations set ai_lock_until = null where id = $1", [id]); return null; }
      const rows = (await tx.q("select m.id, m.role, m.content, f.name file from messages m left join message_files f on f.message_id = m.id where m.conversation_id = $1 and m.role <> 'system' order by m.seq desc limit $2", [id, HISTORY])).reverse();
      const say = (m: any) => ({ role: m.role === "visitor" ? "user" as const : "assistant" as const, content: m.file ? `(The visitor sent a file named "${m.file}". You can't open it.)` : m.content as string });
      return { c, messageId: ask.id as string, history: [...rows.filter((m) => m.id !== ask.id), ...rows.filter((m) => m.id === ask.id)].map(say) };
    });
    if (!job) return;
    const { c, messageId } = job;
    announce(c); // shows the typing dots
    onStart?.();
    let reply: Pick<AgentResult, "status" | "text" | "sources" | "handoff">, timer: NodeJS.Timeout | undefined;
    const renew = setInterval(() => void asVisitor(who, (tx) => tx.q("update conversations set ai_lock_until = now() + make_interval(secs => $2) where id = $1 and ai_lock_until is not null", [id, LOCK_SECONDS])).catch(() => {}), LOCK_SECONDS * 400);
    try {
      const stop = new AbortController();
      reply = await Promise.race([
        runAgent({ orgId: c.org_id, agentId: c.agent_id, conversationId: id, messageId, channel: c.channel, history: job.history, signal: stop.signal }),
        new Promise<never>((_, no) => { timer = setTimeout(() => { stop.abort(); no(new Error("The agent took too long.")); }, AI_TIMEOUT); }),
      ]);
    } catch (e) {
      console.error(JSON.stringify({ level: "error", msg: "agent failed", conversationId: id, error: (e as Error).message }));
      reply = { status: "failed", text: "", sources: [], handoff: null };
    } finally { clearTimeout(timer); clearInterval(renew); }
    await asVisitor(who, async (tx) => {
      const now = await tx.one<Conv>("select * from conversations where id = $1 for update", [id]);
      if (!now) return;
      await tx.q("update conversations set ai_lock_until = null where id = $1", [id]);
      // A person took over, or the chat was closed, while the AI was writing. Its reply is dropped.
      if (now.status !== "ai" && now.status !== "waiting") return;
      const rules = await tx.one("select * from app.chat_rules($1)", [id]), handoffOn = rules?.handoff_enabled ?? false;
      const text = shorten(reply.text.trim(), now.channel === "whatsapp" ? 4000 : 8000);
      if (reply.status === "failed" || !text) {
        await event(tx, now, "ai_failed", undefined, messageId);
        if (handoffOn) await askForPerson(tx, now, "failure", "The AI couldn't reply.");
        return;
      }
      const sources = JSON.stringify(reply.sources.slice(0, 10));
      if (rules?.approve_replies) {
        // The event marks the message as dealt with. The draft itself is sent only when a person says so.
        // If something newer arrived meanwhile, the next pass writes a better draft.
        if ((await tx.one(UNANSWERED, [id]))?.id === messageId) await tx.q("insert into reply_drafts (org_id, conversation_id, reply_to_id, body, sources) values ($1,$2,$3,$4,$5) on conflict do nothing", [now.org_id, id, messageId, text, sources]);
        await event(tx, now, "draft_ready", undefined, messageId);
      } else await tx.q("insert into messages (org_id, conversation_id, role, content, sources, reply_to_id) values ($1,$2,'agent',$3,$4,$5) on conflict do nothing", [now.org_id, id, text, sources, messageId]);
      if (!handoffOn) return;
      if (reply.status === "fallback") await askForPerson(tx, now, "failure", "The AI couldn't answer and sent its fallback message.");
      else if (reply.handoff) await askForPerson(tx, now, "agent", reply.handoff.reason);
    });
    announce(c);
  }
}
/** Cuts at the end of a sentence where it can. */
export function shorten(t: string, max: number) {
  if (t.length <= max) return t;
  const s = t.slice(0, max - 1), i = Math.max(s.lastIndexOf("\n"), s.lastIndexOf(". ") + 1, s.lastIndexOf("। ") + 1);
  return s.slice(0, i > max / 2 ? i : max - 1).trimEnd() + "…";
}
/** Picks up a message whose reply was lost, for example in a restart. */
export async function rescue(tx: Tx, c: { id: string; status: string; ai_lock_until: Date | null } | undefined) {
  if (!c || (c.status !== "ai" && c.status !== "waiting") || (c.ai_lock_until && c.ai_lock_until > new Date())) return false;
  const u = await tx.one(UNANSWERED, [c.id]);
  return !!u && Date.now() - new Date(u.created_at).getTime() > 10_000;
}

// ---- the inbox
const VIEWS = { open: "c.status <> 'resolved'", waiting: "c.status = 'waiting'", mine: "c.assigned_to = $2 and c.status = 'human'", ai: "c.status = 'ai'", resolved: "c.status = 'resolved'", drafts: "c.status <> 'resolved' and exists (select 1 from reply_drafts d where d.conversation_id = c.id and d.status = 'pending')" } as const;
export type View = keyof typeof VIEWS;
export const isView = (v: string): v is View => Object.hasOwn(VIEWS, v);
export async function inbox(c: Ctx, orgId: string, view: View, q: string, page: number) {
  await need(c.tx, orgId, "agents.read", "customer");
  const like = q.trim().slice(0, 100).replace(/[\\%_]/g, "\\$&");
  const rows = await c.tx.q(`select c.id, c.status, c.priority, c.channel, c.assigned_to, u.full_name assignee, c.last_message_at, c.last_message_preview, c.last_message_role, c.created_at,
      a.name agent, v.name visitor, v.email, v.phone, h.requested_at waiting_since, exists (select 1 from reply_drafts d where d.conversation_id = c.id and d.status = 'pending') draft
    from conversations c join ai_agents a on a.id = c.agent_id left join visitors v on v.id = c.visitor_id left join users u on u.id = c.assigned_to
    left join human_handoffs h on h.conversation_id = c.id and h.closed_at is null and h.accepted_at is null
    where c.org_id = $1 and c.channel <> 'playground' and $2::uuid is not null and ${VIEWS[view]} and ($3 = '' or v.name ilike '%' || $3 || '%' or v.email ilike '%' || $3 || '%' or v.phone ilike '%' || $3 || '%' or c.last_message_preview ilike '%' || $3 || '%')
    order by (c.status = 'waiting') desc, case when c.status in ('waiting','human') then array_position(array['urgent','high','normal','low'], c.priority) end, c.last_message_at desc, c.id limit 51 offset $4`,
    [orgId, c.user.id, like, (page - 1) * 50]);
  const counts = await c.tx.one<Record<"open" | "waiting" | "mine" | "ai" | "drafts", number>>(`select count(*) filter (where ${VIEWS.open}) open, count(*) filter (where ${VIEWS.waiting}) waiting, count(*) filter (where ${VIEWS.mine}) mine, count(*) filter (where ${VIEWS.ai}) ai, count(*) filter (where ${VIEWS.drafts}) drafts
    from conversations c where c.org_id = $1 and c.status <> 'resolved' and c.channel <> 'playground'`, [orgId, c.user.id]);
  return { items: rows.slice(0, 50), more: rows.length > 50, counts: counts! };
}
async function reach(c: Ctx, id: string, perm: "agents.read" | "conversations.reply" | "conversations.delete", lock = false): Promise<Conv> {
  const r = await c.tx.one<Conv>("select * from conversations where id = $1", [id]);
  if (!r) throw notFound("That chat");
  await need(c.tx, r.org_id, perm);
  return lock ? (await c.tx.one<Conv>("select * from conversations where id = $1 for update", [id])) ?? (() => { throw notFound("That chat"); })() : r;
}
export async function conversation(c: Ctx, id: string) {
  const r = await reach(c, id, "agents.read");
  const d = await c.tx.one(`select c.id, c.org_id, c.status, c.priority, c.channel, c.assigned_to, u.full_name assignee, c.created_at, c.resolved_at, a.name agent,
      v.name visitor, v.email, v.phone, v.language, v.page_url, coalesce(c.ai_lock_until > now(), false) typing
    from conversations c join ai_agents a on a.id = c.agent_id left join visitors v on v.id = c.visitor_id left join users u on u.id = c.assigned_to where c.id = $1`, [id]);
  const notes = await c.tx.q("select n.id, n.body, n.created_at, u.full_name author from conversation_notes n left join users u on u.id = n.author_user_id where n.conversation_id = $1 order by n.created_at", [id]);
  const handoff = await c.tx.one("select requested_by, reason, requested_at, accepted_at from human_handoffs where conversation_id = $1 order by requested_at desc limit 1", [id]);
  const others = r.visitor_id ? await c.tx.q("select id, status, created_at, last_message_preview from conversations where visitor_id = $1 and id <> $2 order by created_at desc limit 10", [r.visitor_id, id]) : [];
  const people = await c.tx.q(`select distinct u.id, u.full_name name from memberships m join users u on u.id = m.user_id join role_permissions rp on rp.role_key = m.role_key and rp.permission_key = 'conversations.reply'
    join organizations o on o.id = $1 where m.org_id in (o.id, o.parent_id) order by 2`, [r.org_id]);
  const outside = r.channel === "whatsapp" || r.channel === "email" ? await channelDetail(c.tx, id) : null;
  const ticket = await c.tx.one("select id, number, status from support_tickets where conversation_id = $1 order by created_at desc limit 1", [id]);
  return { ...d!, ...outside, ticket: ticket ?? null, notes, handoff: handoff ?? null, others, people };
}
/** What the inbox shows only for WhatsApp and email. */
async function channelDetail(tx: Tx, id: string) {
  const link = await tx.one(`select k.id connection_id, k.name connection, k.enabled and k.deleted_at is null connection_on, t.last_inbound_at + interval '24 hours' window_ends,
      exists (select 1 from channel_optouts o where o.connection_id = k.id and o.address in (t.address, t.user_id)) opted_out
    from conversations c join channel_contacts t on t.visitor_id = c.visitor_id join channel_connections k on k.id = t.connection_id where c.id = $1`, [id]);
  const draft = await tx.one("select id, body, sources, created_at from reply_drafts where conversation_id = $1 and status = 'pending'", [id]);
  const deliveries = await tx.q("select message_id, status, error from channel_messages where conversation_id = $1 and direction = 'out' order by seq desc limit 100", [id]);
  const subject = (await tx.one("select subject from channel_messages where conversation_id = $1 and subject is not null order by seq desc limit 1", [id]))?.subject ?? null;
  const triage = await tx.one("select category, urgent, summary, details from message_triage where conversation_id = $1 order by created_at desc limit 1", [id]);
  return { link: link ?? null, draft: draft ?? null, deliveries, subject, triage: triage ?? null };
}
export async function messages(c: Ctx, id: string, r: Range) { await reach(c, id, "agents.read"); return readMessages(c.tx, "m.conversation_id = $1", id, r); }

const tell = (c: Ctx, conv: Conv) => c.after(() => announce(conv));
async function giveTo(c: Ctx, conv: Conv, userId: string) {
  if (conv.status === "resolved" && conv.visitor_id && await c.tx.one("select 1 from conversations where visitor_id = $1 and status <> 'resolved'", [conv.visitor_id]))
    throw conflict("newer_chat", "This visitor has a newer open chat. Reply there instead.");
  await c.tx.q("update conversations set status = 'human', assigned_to = $2, resolved_at = null, resolved_by = null where id = $1", [conv.id, userId]);
  const open = await c.tx.q("update human_handoffs set accepted_by = $2, accepted_at = coalesce(accepted_at, now()) where conversation_id = $1 and closed_at is null returning 1", [conv.id, userId]);
  if (!open.length) await c.tx.q("insert into human_handoffs (org_id, conversation_id, requested_by, accepted_by, accepted_at) values ($1,$2,'staff',$3,now())", [conv.org_id, conv.id, userId]);
}
export async function takeOver(c: Ctx, id: string, from: string | null) {
  const conv = await reach(c, id, "conversations.reply", true);
  if (conv.status === "human" && conv.assigned_to === c.user.id) return;
  if (conv.assigned_to !== from) throw conflict("taken", "Someone else has just taken this chat.");
  await giveTo(c, conv, c.user.id);
  await event(c.tx, conv, "staff_joined", c);
  await audit(c, conv.org_id, "conversation.taken_over", ["conversation", id]);
  tell(c, conv);
}
export async function sendReply(c: Ctx, id: string, i: z.infer<typeof S.ChatMessage>) {
  const conv = await reach(c, id, "conversations.reply", true);
  const old = await c.tx.one("select id from messages where conversation_id = $1 and client_id = $2", [id, i.clientId]);
  if (old) return { id: old.id as string };
  if (conv.status !== "human") throw conflict("not_taken", "Take over this chat before you reply.");
  const m = await c.tx.one("insert into messages (org_id, conversation_id, role, content, author_user_id, author_name, client_id) values ($1,$2,'staff',$3,$4,$5,$6) returning id",
    [conv.org_id, id, i.text, c.user.id, firstName(c.user.full_name), i.clientId]);
  tell(c, conv);
  return { id: m!.id as string };
}
const closeHandoff = (tx: Tx, id: string) => tx.q("update human_handoffs set closed_at = now() where conversation_id = $1 and closed_at is null", [id]);
export async function handBack(c: Ctx, id: string) {
  const conv = await reach(c, id, "conversations.reply", true);
  if (conv.status !== "human" && conv.status !== "waiting") throw conflict("not_taken", "The AI already has this chat.");
  await c.tx.q("update conversations set status = 'ai', assigned_to = null where id = $1", [id]);
  await closeHandoff(c.tx, id);
  await event(c.tx, conv, "staff_left", c);
  await audit(c, conv.org_id, "conversation.handed_back", ["conversation", id]);
  tell(c, conv);
  if (conv.visitor_id) c.after(() => wakeAgent({ orgId: conv.org_id, visitorId: conv.visitor_id! }, id));
}
export async function resolve(c: Ctx, id: string) {
  const conv = await reach(c, id, "conversations.reply", true);
  if (conv.status === "resolved") return;
  await c.tx.q("update conversations set status = 'resolved', resolved_at = now(), resolved_by = $2, ai_lock_until = null where id = $1", [id, c.user.id]);
  await closeHandoff(c.tx, id);
  await event(c.tx, conv, "resolved", c);
  await audit(c, conv.org_id, "conversation.resolved", ["conversation", id]);
  tell(c, conv);
}
export async function editConversation(c: Ctx, id: string, i: z.infer<typeof S.EditConversation>) {
  const conv = await reach(c, id, "conversations.reply", true);
  if (i.priority) await c.tx.q("update conversations set priority = $2 where id = $1", [id, i.priority]);
  if (i.assignedTo && !(conv.status === "human" && conv.assigned_to === i.assignedTo)) {
    await giveTo(c, conv, i.assignedTo);
    if (conv.status !== "human") await event(c.tx, conv, "staff_joined", c);
    await audit(c, conv.org_id, "conversation.assigned", ["conversation", id], { to: i.assignedTo });
  }
  tell(c, conv);
}
export async function addNote(c: Ctx, id: string, body: string) {
  const conv = await reach(c, id, "conversations.reply");
  await c.tx.q("insert into conversation_notes (org_id, conversation_id, author_user_id, body) values ($1,$2,$3,$4)", [conv.org_id, id, c.user.id, body]);
  c.after(() => publish(orgChannel(conv.org_id)));
}
/** Erases the chat, and the visitor's details once no other chat needs them. */
export async function removeConversation(c: Ctx, id: string) {
  const conv = await reach(c, id, "conversations.delete");
  await c.tx.q("delete from conversations where id = $1", [id]);
  if (conv.visitor_id) await c.tx.q("delete from visitors v where id = $1 and not exists (select 1 from conversations where visitor_id = v.id)", [conv.visitor_id]);
  await audit(c, conv.org_id, "conversation.deleted", ["conversation", id]);
  tell(c, conv);
}
