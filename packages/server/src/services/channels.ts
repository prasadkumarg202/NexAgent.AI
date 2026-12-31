// WhatsApp and email set-up, templates, drafts and tickets, for signed-in people.
import type { z } from "zod";
import * as mail from "../channels/mail";
import * as meta from "../channels/meta";
import { openConversation } from "../channels/store";
import { decryptSecret, encryptSecret, newToken } from "../crypto";
import { asPublic, asTenant, asUser, type Row, type Tx } from "../db";
import { ApiError, conflict, notFound } from "../errors";
import { orgChannel, publish } from "../events";
import type * as S from "../shared";
import type { User } from "./auth";
import { audit, inTx, need, siteUrl, type Ctx } from "./tenants";

const ROW = "k.id, k.org_id, k.agent_id, k.kind, k.name, k.address, k.status, k.last_error, k.enabled, k.approve_replies, k.handoff_enabled, k.alert_emails, k.last_event_at, k.created_at, a.name agent, a.status agent_status";
async function reach(tx: Tx, id: string, perm: string): Promise<Row> {
  const k = await tx.one(`select ${ROW} from channel_connections k join ai_agents a on a.id = k.agent_id where k.id = $1 and k.deleted_at is null`, [id]);
  if (!k) throw notFound("That channel");
  await need(tx, k.org_id, perm);
  return k;
}
async function agentOf(tx: Tx, orgId: string, agentId: string) {
  if (!(await tx.one("select 1 from ai_agents where id = $1 and org_id = $2 and deleted_at is null", [agentId, orgId]))) throw new ApiError(422, "invalid", "Choose one of this account's agents.", { agentId: "Choose an agent." });
}
const open = (orgId: string, stored: string) => JSON.parse(decryptSecret(orgId, stored));
/** A provider's refusal, in words that say what to correct. */
function outside(e: unknown): never {
  if (e instanceof mail.MailError) throw new ApiError(e.kind === "retry" ? 502 : 422, "mail_check", e.message, e.field ? { [e.field]: e.message } : undefined);
  if (e instanceof meta.MetaError) throw new ApiError(e.kind === "retry" ? 502 : 422, "whatsapp_check", e.message, e.kind === "auth" ? { [/app secret/.test(e.message) ? "appSecret" : "accessToken"]: e.message } : undefined);
  throw e;
}

export async function list(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  const items = await tx.q(`select ${ROW} from channel_connections k join ai_agents a on a.id = k.agent_id where k.org_id = $1 and k.deleted_at is null order by k.created_at`, [orgId]);
  return { items, agents: await tx.q<{ id: string; name: string; status: string }>("select id, name, status from ai_agents where org_id = $1 and deleted_at is null order by name", [orgId]) };
}
const callback = async (tx: Tx, orgId: string, id: string) => `${await siteUrl(tx, orgId)}/api/v1/webhooks/whatsapp/${id}`;
export async function get(tx: Tx, id: string) {
  const k = await reach(tx, id, "agents.read"), editor = !!(await tx.one("select 1 where $1::uuid in (select app.org_ids('channels.write'))", [k.org_id]));
  const stats = await tx.one(`select count(*) filter (where direction = 'in' and external_id is not null)::int received, count(*) filter (where status in ('sent', 'delivered', 'read'))::int sent, count(*) filter (where status in ('delivered', 'read'))::int delivered, count(*) filter (where status = 'read')::int read, count(*) filter (where status = 'failed')::int failed
    from channel_messages where connection_id = $1 and created_at > now() - interval '30 days'`, [id]);
  const agents = await tx.q<{ id: string; name: string }>("select id, name from ai_agents where org_id = $1 and deleted_at is null order by name", [k.org_id]);
  if (k.kind === "email") return { ...k, stats: stats!, agents, email: (await tx.one("select username, imap_host, smtp_host, smtp_port, sort_messages from email_accounts where connection_id = $1", [id]))!, whatsapp: null } as Row;
  const w = (await tx.one("select waba_id, phone_number_id, verified_name, quality_rating, verify_token, templates_synced_at from whatsapp_accounts where connection_id = $1", [id]))!;
  return { ...k, stats: stats!, agents, email: null,
    whatsapp: { ...w, verify_token: editor ? w.verify_token : null, callbackUrl: editor ? await callback(tx, k.org_id, id) : null, templates: await tx.q("select id, name, language, category, status, body, variables, unsupported from whatsapp_templates where connection_id = $1 order by name, language", [id]),
      charges: await tx.q("select price_category category, count(*)::int n from channel_messages where connection_id = $1 and price_category is not null and created_at > now() - interval '30 days' group by 1 order by 2 desc", [id]) } } as Row;
}

// ---- WhatsApp
export async function connectWhatsApp(u: User, ip: string, orgId: string, i: z.infer<typeof S.NewWhatsApp>) {
  await asUser(u.id, async (tx) => { await need(tx, orgId, "channels.write", "customer"); await agentOf(tx, orgId, i.agentId); });
  const s = { accessToken: i.accessToken, appSecret: i.appSecret.toLowerCase() }, verify = newToken();
  let info: Awaited<ReturnType<typeof meta.phoneInfo>>;
  try {
    info = await meta.phoneInfo(s, i.phoneNumberId);
    if (!(await meta.ownsPhone(s, i.wabaId, i.phoneNumberId))) throw new ApiError(422, "whatsapp_check", "This phone number isn't in that WhatsApp Business account.", { wabaId: "The phone number isn't in this account." });
    if (i.pin) await meta.register(s, i.phoneNumberId, i.pin);
  } catch (e) { outside(e); }
  const address = "+" + info.display_phone_number.replace(/\D/g, "");
  const { id, url } = await inTx(u, ip, async (c) => {
    const k = (await c.tx.one("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted) values ($1,$2,'whatsapp',$3,$4,$5,$6) returning id", [orgId, i.agentId, i.name, address, i.phoneNumberId, encryptSecret(orgId, JSON.stringify(s))]))!;
    await c.tx.q("insert into whatsapp_accounts (connection_id, org_id, waba_id, phone_number_id, verified_name, quality_rating, verify_token) values ($1,$2,$3,$4,$5,$6,$7)", [k.id, orgId, i.wabaId, i.phoneNumberId, info.verified_name ?? null, info.quality_rating ?? null, verify]);
    await audit(c, orgId, "channel.connected", ["channel", k.id], { name: i.name, kind: "whatsapp", address });
    return { id: k.id as string, url: await callback(c.tx, orgId, k.id) };
  });
  await link(u, ip, id, s, i.wabaId, i.phoneNumberId, url, verify);
  await syncTemplates(u, ip, id).catch((e) => console.warn(JSON.stringify({ level: "warn", msg: "templates not read", connection: id, error: e.message })));
  return { id };
}
/** Asks Meta to send this number's messages to us. A failure is kept on the connection, because the person can fix it and try again. */
async function link(u: User, ip: string, id: string, s: meta.WaSecret, waba: string, phone: string, url: string, verify: string) {
  let error: string | null = null;
  try { await meta.subscribe(s, waba, phone, url, verify); } catch (e) { if (!(e instanceof meta.MetaError)) throw e; error = e.message; }
  await inTx(u, ip, (c) => c.tx.q("update channel_connections set status = $2, last_error = $3 where id = $1", [id, error ? "error" : "connected", error]));
}
async function secrets(u: User, id: string, perm = "channels.write") {
  return asUser(u.id, async (tx) => {
    const k = await reach(tx, id, perm), stored = (await tx.one("select app.channel_secret($1) s", [id]))?.s;
    const w = k.kind === "whatsapp" ? await tx.one("select * from whatsapp_accounts where connection_id = $1", [id]) : null, e = k.kind === "email" ? await tx.one("select * from email_accounts where connection_id = $1", [id]) : null;
    return { k, s: stored ? open(k.org_id, stored) : null, w, e, url: w ? await callback(tx, k.org_id, id) : "" };
  });
}
/** Checks the saved details again and points the provider at our current address. */
export async function reconnect(u: User, ip: string, id: string, secret?: string) {
  const { k, s, w, e, url } = await secrets(u, id);
  const next = secret ? (w ? { ...s, accessToken: secret } : { password: secret }) : s;
  try {
    if (w) {
      const info = await meta.phoneInfo(next, w.phone_number_id);
      await inTx(u, ip, (c) => c.tx.q("update whatsapp_accounts set verified_name = $2, quality_rating = $3 where connection_id = $1", [id, info.verified_name ?? null, info.quality_rating ?? null]));
    } else await mail.checkMailbox(mailbox(k.address, e!, next.password));
  } catch (x) {
    if (x instanceof meta.MetaError || x instanceof mail.MailError) { if (!secret) await inTx(u, ip, (c) => c.tx.q("update channel_connections set status = 'error', last_error = $2 where id = $1", [id, x.message])); throw new ApiError(422, "check_failed", x.message, secret ? { secret: x.message } : undefined); }
    throw x;
  }
  await inTx(u, ip, async (c) => {
    if (secret) await c.tx.q("update channel_connections set secret_encrypted = $2 where id = $1", [id, encryptSecret(k.org_id, JSON.stringify(next))]);
    if (e) { await c.tx.q("update email_accounts set failures = 0, next_poll_at = now() where connection_id = $1", [id]); await c.tx.q("update channel_connections set status = 'connected', last_error = null where id = $1", [id]); }
    await audit(c, k.org_id, secret ? "channel.secret_replaced" : "channel.reconnected", ["channel", id], { name: k.name });
  });
  if (w) await link(u, ip, id, next, w.waba_id, w.phone_number_id, url, w.verify_token);
}

export async function syncTemplates(u: User, ip: string, id: string) {
  const { k, s, w } = await secrets(u, id);
  if (!w) throw notFound("That WhatsApp number");
  let all: meta.Template[];
  try { all = await meta.templates(s, w.waba_id); } catch (e) { outside(e); }
  await inTx(u, ip, async (c) => {
    for (const t of all) await c.tx.q(`insert into whatsapp_templates (org_id, connection_id, meta_id, name, language, category, status, body, variables, named, unsupported) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      on conflict (connection_id, name, language) do update set meta_id = excluded.meta_id, category = excluded.category, status = excluded.status, body = excluded.body, variables = excluded.variables, named = excluded.named, unsupported = excluded.unsupported, updated_at = now()`,
      [k.org_id, id, t.meta_id, t.name, t.language, t.category, t.status, t.body, t.variables, t.named, t.unsupported]);
    await c.tx.q("delete from whatsapp_templates where connection_id = $1 and not (name || ' ' || language = any($2))", [id, all.map((t) => `${t.name} ${t.language}`)]);
    await c.tx.q("update whatsapp_accounts set templates_synced_at = now() where connection_id = $1", [id]);
  });
  return { count: all.length };
}
export async function newTemplate(u: User, ip: string, id: string, i: z.infer<typeof S.NewTemplate>) {
  const { k, s, w } = await secrets(u, id);
  if (!w) throw notFound("That WhatsApp number");
  try { await meta.createTemplate(s, w.waba_id, i); } catch (e) { outside(e); }
  await inTx(u, ip, (c) => audit(c, k.org_id, "channel.template_submitted", ["channel", id], { name: i.name }));
  await syncTemplates(u, ip, id);
}

// ---- email
const mailbox = (address: string, e: Row, password: string): mail.Mailbox => ({ address, username: e.username, password, imapHost: e.imap_host, imapPort: e.imap_port, smtpHost: e.smtp_host, smtpPort: e.smtp_port });
export async function connectMailbox(u: User, ip: string, orgId: string, i: z.infer<typeof S.NewMailbox>) {
  await asUser(u.id, async (tx) => { await need(tx, orgId, "channels.write", "customer"); await agentOf(tx, orgId, i.agentId); });
  const e = { username: i.username ?? i.address, imap_host: i.imapHost, imap_port: 993, smtp_host: i.smtpHost, smtp_port: i.smtpPort };
  let start: { uidValidity: number; lastUid: number };
  try { start = await mail.checkMailbox(mailbox(i.address, e, i.password)); } catch (x) { outside(x); }
  return inTx(u, ip, async (c) => {
    // Replies to email start as drafts. The person can let the AI send by itself later.
    const k = (await c.tx.one("insert into channel_connections (org_id, agent_id, kind, name, address, external_id, secret_encrypted, status, approve_replies) values ($1,$2,'email',$3,$4,$4,$5,'connected',true) returning id", [orgId, i.agentId, i.name, i.address, encryptSecret(orgId, JSON.stringify({ password: i.password }))]))!;
    await c.tx.q("insert into email_accounts (connection_id, org_id, username, imap_host, imap_port, smtp_host, smtp_port, uid_validity, last_uid) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [k.id, orgId, e.username, e.imap_host, e.imap_port, e.smtp_host, e.smtp_port, start.uidValidity, start.lastUid]);
    await audit(c, orgId, "channel.connected", ["channel", k.id], { name: i.name, kind: "email", address: i.address });
    return { id: k.id as string };
  });
}

// ---- both
export async function edit(c: Ctx, id: string, i: z.infer<typeof S.EditConnection>) {
  const k = await reach(c.tx, id, "channels.write");
  if (i.agentId) await agentOf(c.tx, k.org_id, i.agentId);
  if (i.alertEmails?.includes(k.address)) throw new ApiError(422, "invalid", "Alerts can't go to the mailbox they are about.", { alertEmails: "Use another address." });
  await c.tx.q("update channel_connections set name = coalesce($2, name), agent_id = coalesce($3, agent_id), enabled = coalesce($4, enabled), approve_replies = coalesce($5, approve_replies), handoff_enabled = coalesce($6, handoff_enabled), alert_emails = coalesce($7, alert_emails) where id = $1",
    [id, i.name ?? null, i.agentId ?? null, i.enabled ?? null, i.approveReplies ?? null, i.handoffEnabled ?? null, i.alertEmails ?? null]);
  if (k.kind === "email" && i.sortMessages !== undefined) await c.tx.q("update email_accounts set sort_messages = $2 where connection_id = $1", [id, i.sortMessages]);
  await audit(c, k.org_id, "channel.updated", ["channel", id], { name: i.name ?? k.name, enabled: i.enabled, approveReplies: i.approveReplies });
}
/** Stops the channel and erases its passwords. Its chats stay in the inbox. */
export async function remove(u: User, ip: string, id: string) {
  const { k, s, w } = await secrets(u, id);
  await inTx(u, ip, async (c) => {
    await c.tx.q("update channel_connections set deleted_at = now(), enabled = false, secret_encrypted = '' where id = $1", [id]);
    await audit(c, k.org_id, "channel.removed", ["channel", id], { name: k.name, kind: k.kind });
  });
  if (w && s) await meta.unsubscribe(s, w.phone_number_id).catch((e) => console.warn(JSON.stringify({ level: "warn", msg: "WhatsApp was not told to stop", connection: id, error: e.message })));
}

// ---- Meta calls these
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hook = (id: string) => (UUID.test(id) ? asPublic((tx) => tx.one("select * from app.channel_webhook($1)", [id])) : Promise.resolve(undefined));
export async function verifyWebhook(id: string, q: URLSearchParams) {
  const k = await hook(id);
  if (!k || q.get("hub.mode") !== "subscribe" || q.get("hub.verify_token") !== k.verify_token) throw new ApiError(403, "forbidden", "That isn't the right token.");
  return new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
}
/** Checks the signature, stores the events and answers at once. The worker does the rest. */
export async function receiveWebhook(id: string, signature: string | null, body: Buffer) {
  const k = await hook(id);
  if (!k) throw notFound("That channel");
  if (!meta.validSignature(open(k.org_id, k.secret_encrypted).appSecret, body, signature)) throw new ApiError(401, "bad_signature", "The signature is wrong.");
  let j: unknown; try { j = JSON.parse(body.toString("utf8")); } catch { throw new ApiError(400, "bad_json", "The request isn't valid JSON."); }
  const events = meta.readWebhook(j, k.external_id);
  // PostgreSQL can't store a zero character or half of an emoji.
  const clean = (_: string, v: unknown) => (typeof v === "string" ? v.replaceAll("\0", "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "") : v);
  if (events.length) await asPublic(async (tx) => { for (const e of events) await tx.q("select app.store_channel_event($1,$2,$3)", [id, e.key.slice(0, 600), JSON.stringify(e.event, clean)]); });
}

// ---- writing with a template
export async function templateText(tx: Tx, connectionId: string, templateId: string, params: string[]) {
  const t = await tx.one("select body, variables from whatsapp_templates where id = $1 and connection_id = $2", [templateId, connectionId]);
  if (!t) throw notFound("That template");
  if (t.variables.length !== params.length) throw new ApiError(422, "invalid", "Fill in every blank in the template.");
  return meta.fill(t.body, t.variables, params);
}
async function sayTemplate(c: Ctx, conv: Row, connectionId: string, i: { clientId: string; templateId: string; params: string[] }) {
  const old = await c.tx.one("select id from messages where conversation_id = $1 and client_id = $2", [conv.id, i.clientId]);
  if (old) return { id: old.id as string, conversationId: conv.id as string };
  const text = await templateText(c.tx, connectionId, i.templateId, i.params);
  const m = await c.tx.one("insert into messages (org_id, conversation_id, role, content, author_user_id, author_name, client_id, template) values ($1,$2,'staff',$3,$4,$5,$6,$7) returning id",
    [conv.org_id, conv.id, text, c.user.id, c.user.full_name.trim().split(/\s+/)[0]!.slice(0, 60), i.clientId, { id: i.templateId, params: i.params }]);
  c.after(() => publish(orgChannel(conv.org_id)));
  return { id: m!.id as string, conversationId: conv.id as string };
}
export async function sendTemplate(c: Ctx, conversationId: string, i: z.infer<typeof S.SendTemplate>) {
  const conv = await c.tx.one("select c.id, c.org_id, c.status, t.connection_id from conversations c join channel_contacts t on t.visitor_id = c.visitor_id where c.id = $1 and c.channel = 'whatsapp'", [conversationId]);
  if (!conv) throw notFound("That chat");
  await need(c.tx, conv.org_id, "conversations.reply");
  if (conv.status === "resolved") throw conflict("closed", "This chat is closed. Take it over first.");
  await c.tx.q("select 1 from conversations where id = $1 for update", [conversationId]);
  return sayTemplate(c, conv, conv.connection_id, i);
}
/** Writes to someone who may not have written before. */
export async function startChat(u: User, ip: string, connectionId: string, i: z.infer<typeof S.StartChat>) {
  const k = await asUser(u.id, async (tx) => {
    const k = await reach(tx, connectionId, "conversations.reply");
    if (k.kind !== "whatsapp") throw notFound("That WhatsApp number");
    // Check everything first, so a refusal leaves no empty chat behind.
    await templateText(tx, connectionId, i.templateId, i.params);
    if (await tx.one("select 1 from channel_optouts where connection_id = $1 and address = $2", [connectionId, i.to])) throw conflict("opted_out", "This person wrote STOP, so you can't start a message to them.");
    if (!(await tx.one("select 1 from whatsapp_templates where id = $1 and status = 'APPROVED' and unsupported is null", [i.templateId]))) throw conflict("template_unusable", "Meta hasn't approved that template.");
    return k;
  });
  const conv = await asTenant(k.org_id, (tx) => openConversation(tx, { connectionId, address: i.to, name: i.name }));
  return inTx(u, ip, async (c) => {
    const r = await sayTemplate(c, conv, connectionId, i);
    await audit(c, k.org_id, "channel.chat_started", ["conversation", conv.id], { name: k.name, to: i.to, agreed: true });
    return r;
  });
}

// ---- drafts and failed messages
async function draft(c: Ctx, id: string) {
  const d = await c.tx.one("select * from reply_drafts where id = $1", [id]);
  if (!d) throw notFound("That draft");
  await need(c.tx, d.org_id, "conversations.reply");
  await c.tx.q("select 1 from conversations where id = $1 for update", [d.conversation_id]);
  return d;
}
async function decide(c: Ctx, id: string, status: "approved" | "rejected") {
  if (!(await c.tx.q("update reply_drafts set status = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'pending' returning 1", [id, status, c.user.id])).length) throw conflict("decided", "This draft was already dealt with, or a newer message replaced it.");
}
/** The text sent is the text the person approved, with any changes they made, under their name. */
export async function approveDraft(c: Ctx, id: string, text: string) {
  const d = await draft(c, id);
  await decide(c, id, "approved");
  const m = await c.tx.one("insert into messages (org_id, conversation_id, role, content, author_user_id, author_name, client_id) values ($1,$2,'staff',$3,$4,$5,$6) returning id", [d.org_id, d.conversation_id, text, c.user.id, c.user.full_name.trim().split(/\s+/)[0]!.slice(0, 60), id]);
  await audit(c, d.org_id, "draft.approved", ["conversation", d.conversation_id], { changed: text !== d.body });
  c.after(() => publish(orgChannel(d.org_id)));
  return { id: m!.id as string };
}
export async function rejectDraft(c: Ctx, id: string) {
  const d = await draft(c, id);
  await decide(c, id, "rejected");
  await audit(c, d.org_id, "draft.rejected", ["conversation", d.conversation_id]);
  c.after(() => publish(orgChannel(d.org_id)));
}
export async function retry(c: Ctx, messageId: string) {
  const m = await c.tx.one("select org_id from channel_messages where message_id = $1 and direction = 'out'", [messageId]);
  if (!m) throw notFound("That message");
  await need(c.tx, m.org_id, "conversations.reply");
  if (!(await c.tx.q("update channel_messages set status = 'queued', error = null, attempts = 0, next_attempt_at = now() where message_id = $1 and status = 'failed' returning 1", [messageId])).length) throw conflict("not_failed", "This message isn't waiting to be sent again.");
  c.after(() => publish(orgChannel(m.org_id)));
}

// ---- tickets
export async function tickets(tx: Tx, orgId: string, status: string) {
  await need(tx, orgId, "agents.read", "customer");
  const items = await tx.q(`select t.id, t.number, t.subject, t.summary, t.category, t.priority, t.status, t.created_by, t.created_at, t.conversation_id, c.channel, coalesce(v.name, v.email, v.phone) customer
    from support_tickets t left join conversations c on c.id = t.conversation_id left join visitors v on v.id = c.visitor_id
    where t.org_id = $1 and case $2 when 'solved' then t.status = 'solved' else t.status <> 'solved' end order by array_position(array['urgent','high','normal','low'], t.priority), t.created_at desc limit 200`, [orgId, status]);
  return { items, open: (await tx.one("select count(*)::int n from support_tickets where org_id = $1 and status <> 'solved'", [orgId]))!.n as number };
}
export async function newTicket(c: Ctx, conversationId: string, i: z.infer<typeof S.NewTicket>) {
  const conv = await c.tx.one("select org_id from conversations where id = $1", [conversationId]);
  if (!conv) throw notFound("That chat");
  await need(c.tx, conv.org_id, "conversations.reply");
  const id = (await c.tx.one("select app.open_ticket($1,$2,'',$3,$4) id", [conversationId, i.subject, i.category, i.priority]))!.id as string;
  await audit(c, conv.org_id, "ticket.opened", ["ticket", id], { name: i.subject });
  c.after(() => publish(orgChannel(conv.org_id)));
  return { id };
}
export async function editTicket(c: Ctx, id: string, i: z.infer<typeof S.EditTicket>) {
  const t = await c.tx.one("select org_id, number from support_tickets where id = $1", [id]);
  if (!t) throw notFound("That ticket");
  await need(c.tx, t.org_id, "conversations.reply");
  await c.tx.q("update support_tickets set status = coalesce($2, status), priority = coalesce($3, priority), solved_at = case when $2 = 'solved' then now() when $2 is not null then null else solved_at end where id = $1", [id, i.status ?? null, i.priority ?? null]);
  await audit(c, t.org_id, "ticket.updated", ["ticket", id], { name: `#${t.number}`, ...i });
}
