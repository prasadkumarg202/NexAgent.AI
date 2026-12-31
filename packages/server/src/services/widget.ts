// The website chat: what an anonymous visitor can do, and the settings behind it.
import type { z } from "zod";
import { asPublic, asVisitor, type Tx } from "../db";
import { config } from "../config";
import { newToken, tokenHash } from "../crypto";
import { ApiError, notFound } from "../errors";
import { limit } from "../ratelimit";
import type * as S from "../shared";
import { announce, askForPerson, readMessages, rescue, wakeAgent, type Range } from "./conversations";
import { audit, chatUrl, imageType, need, type Ctx } from "./tenants";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
interface Live { agent_id: string; org_id: string; title: string; welcome_message: string; color: string; position: "left" | "right"; language: string; ask_name: Ask; ask_email: Ask; ask_phone: Ask;
  privacy_url: string | null; handoff_enabled: boolean; files_enabled: boolean; allowed_domains: string[]; avatar_version: Date | null }
type Ask = "off" | "optional" | "required";
const off = () => new ApiError(404, "chat_off", "This chat isn't available right now.");

export async function liveWidget(agentId: string): Promise<Live | null> {
  return UUID.test(agentId) ? (await asPublic((tx) => tx.one<Live>("select * from app.public_widget($1)", [agentId]))) ?? null : null;
}
export const hostAllowed = (domains: string[], host: string) => domains.some((d) => host === d || host.endsWith("." + d));
/** Browsers enforce this, so another site can't show a customer's chat as its own. */
export const frameAncestors = (domains: string[]) => ["'self'", ...domains.flatMap((d) => d === "localhost" ? ["http://localhost:*"] : [`https://${d}`, `https://*.${d}`, `http://${d}`, `http://*.${d}`])].join(" ");

export const publicConfig = (w: Live) => ({ agentId: w.agent_id, title: w.title, welcomeMessage: w.welcome_message, color: w.color, position: w.position, language: w.language,
  askName: w.ask_name, askEmail: w.ask_email, askPhone: w.ask_phone, privacyUrl: w.privacy_url, handoffEnabled: w.handoff_enabled, filesEnabled: w.files_enabled,
  avatarUrl: w.avatar_version ? `/api/v1/widget/${w.agent_id}/avatar?v=${new Date(w.avatar_version).getTime()}` : null });
export type PublicConfig = ReturnType<typeof publicConfig>;
/** Refused for a page on a site that isn't on the list, so the button never appears there. */
export async function configFor(agentId: string, origin: string | null) {
  const w = await liveWidget(agentId);
  if (!w) throw off();
  let host = ""; try { host = origin ? new URL(origin).hostname : ""; } catch {}
  if (origin && origin !== new URL(config().APP_URL).origin && !hostAllowed(w.allowed_domains, host)) throw off();
  return publicConfig(w);
}

export async function startVisitor(agentId: string, i: z.infer<typeof S.NewVisitor>, ip: string) {
  await limit("chat-start", ip, 60, 3600);
  const w = await liveWidget(agentId);
  if (!w) throw off();
  const fields: Record<string, string> = {};
  for (const [k, rule] of [["name", w.ask_name], ["email", w.ask_email], ["phone", w.ask_phone]] as const) if (rule === "required" && !i[k]) fields[k] = "This is needed to start the chat.";
  if (Object.keys(fields).length) throw new ApiError(422, "invalid", "Fill in the details to start the chat.", fields);
  const id = crypto.randomUUID(), token = newToken();
  // Details that weren't asked for are not kept.
  const keep = <T>(rule: Ask, v: T) => (rule === "off" ? null : v);
  await asVisitor({ orgId: w.org_id, visitorId: id }, (tx) => tx.q("insert into visitors (id, org_id, agent_id, token_hash, name, email, phone, language, page_url) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id, w.org_id, w.agent_id, tokenHash(token), keep(w.ask_name, i.name), keep(w.ask_email, i.email), keep(w.ask_phone, i.phone), i.language, i.pageUrl]));
  return { token };
}
export interface Visit { w: Live; id: string }
export const who = (v: Visit) => ({ orgId: v.w.org_id, visitorId: v.id });
/** Turns the visitor's secret token into their identity, for this agent only. */
export async function visit(agentId: string, header: string | null): Promise<Visit> {
  const token = header?.match(/^Bearer ([\w-]{20,100})$/)?.[1];
  const w = await liveWidget(agentId);
  if (!w) throw off();
  const id = token ? (await asPublic((tx) => tx.one("select app.visitor_by_token($1,$2) id", [agentId, tokenHash(token)])))?.id : null;
  if (!id) throw new ApiError(401, "no_visitor", "Start the chat again.");
  return { w, id };
}

const openChat = (tx: Tx, v: Visit, lock = false) => tx.one("select * from conversations where visitor_id = $1 and status <> 'resolved'" + (lock ? " for update" : ""), [v.id]);
async function openOrStart(tx: Tx, v: Visit) {
  const c = await openChat(tx, v, true);
  if (c) return c;
  await tx.q("insert into conversations (org_id, agent_id, channel, visitor_id, page_url) select org_id, agent_id, 'widget', id, page_url from visitors where id = $1 on conflict do nothing", [v.id]);
  return (await openChat(tx, v, true))!;
}
export async function visitorMessages(v: Visit, r: Range) {
  const out = await asVisitor(who(v), async (tx) => {
    const c = await openChat(tx, v);
    const messages = await readMessages(tx, "m.conversation_id in (select id from conversations where visitor_id = $1)", v.id, r);
    await tx.q("update visitors set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '1 minute'", [v.id]);
    return { c, messages, stuck: await rescue(tx, c as any) };
  });
  if (out.stuck) wakeAgent(who(v), out.c!.id);
  const typing = !!out.c && (out.stuck || (out.c.ai_lock_until && new Date(out.c.ai_lock_until) > new Date() && out.c.status !== "human"));
  return { messages: out.messages, status: (out.c?.status ?? "ai") as S.ConversationStatus, typing: !!typing };
}
interface Upload { name: string; mime: string; bytes: Buffer }
export async function visitorSays(v: Visit, i: { clientId: string; text: string }, ip: string, file?: Upload) {
  await limit("chat-visitor", v.id, 20, 60); await limit("chat-visitor-day", v.id, 300, 86400); await limit("chat-ip", ip, 120, 60);
  const r = await asVisitor(who(v), async (tx) => {
    const c = await openOrStart(tx, v);
    const seen = await tx.one("select m.id, m.seq from messages m join conversations c on c.id = m.conversation_id where c.visitor_id = $1 and m.client_id = $2", [v.id, i.clientId]);
    if (seen) return { c, m: seen, repeat: true };
    const m = (await tx.one("insert into messages (org_id, conversation_id, role, content, client_id) values ($1,$2,'visitor',$3,$4) returning id, seq", [c.org_id, c.id, i.text, i.clientId]))!;
    if (file) await tx.q("insert into message_files (org_id, message_id, name, mime, size, bytes) values ($1,$2,$3,$4,$5,$6)", [c.org_id, m.id, file.name, file.mime, file.bytes.length, file.bytes]);
    return { c, m, repeat: false };
  });
  if (!r.repeat) { announce(r.c as any); if (r.c.status === "ai" || r.c.status === "waiting") wakeAgent(who(v), r.c.id); }
  return { id: r.m.id as string, seq: r.m.seq as number };
}
export async function visitorFile(v: Visit, name: string, clientId: string, bytes: Buffer, ip: string) {
  if (!v.w.files_enabled) throw new ApiError(403, "files_off", "This chat doesn't take files.");
  await limit("chat-file", v.id, 10, 3600); await limit("chat-file-ip", ip, 40, 3600);
  if (!UUID.test(clientId)) throw new ApiError(422, "invalid", "That upload isn't valid.");
  // The type comes from the bytes, not from what the browser claims.
  const mime = imageType(bytes) ?? (bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null);
  if (!mime) throw new ApiError(422, "bad_file", "Send a PNG, JPEG, WebP or PDF file.");
  const clean = name.replace(/[\u0000-\u001f\u007f"\\/<>|:*?\u202a-\u202e\u2066-\u2069]/g, "_").trim().slice(-150) || "file";
  return visitorSays(v, { clientId, text: clean }, ip, { name: clean, mime, bytes });
}
export async function visitorAsksForPerson(v: Visit) {
  if (!v.w.handoff_enabled) throw new ApiError(403, "handoff_off", "This chat is answered by the assistant only.");
  await limit("chat-handoff", v.id, 10, 3600);
  const c = await asVisitor(who(v), async (tx) => { const c = await openOrStart(tx, v); await askForPerson(tx, c as any, "visitor"); return c; });
  announce(c as any);
}

// ---- settings
const DEFAULTS = { enabled: false, allowedDomains: [] as string[], welcomeMessage: "Hi! How can I help you today?", color: null as string | null, position: "right" as const, language: "auto" as const,
  askName: "off" as Ask, askEmail: "off" as Ask, askPhone: "off" as Ask, privacyUrl: null as string | null, handoffEnabled: true, filesEnabled: false, alertEmails: [] as string[] };
async function agentFor(tx: Tx, agentId: string, perm: string) {
  const a = await tx.one("select id, org_id, name, status from ai_agents where id = $1 and deleted_at is null", [agentId]);
  if (!a) throw notFound("That agent");
  const org = await need(tx, a.org_id, perm, "customer");
  return { a, org };
}
export async function settings(tx: Tx, agentId: string) {
  const { a, org } = await agentFor(tx, agentId, "agents.read");
  const s = await tx.one("select * from widget_settings where agent_id = $1", [agentId]);
  const brand = await tx.one("select primary_color from app.public_branding($1)", [org.slug]);
  const live = !!(await tx.one("select 1 from app.public_widget($1)", [agentId]));
  const values: z.input<typeof S.WidgetSettings> = s ? { enabled: s.enabled, allowedDomains: s.allowed_domains, title: s.title, welcomeMessage: s.welcome_message, color: s.color, position: s.position, language: s.language,
    askName: s.ask_name, askEmail: s.ask_email, askPhone: s.ask_phone, privacyUrl: s.privacy_url, handoffEnabled: s.handoff_enabled, filesEnabled: s.files_enabled, alertEmails: s.alert_emails } : { ...DEFAULTS, title: a.name.slice(0, 60) };
  // The first thing in the way, in the order the person would fix it.
  const blocker = live ? null : a.status !== "published" ? "Publish the agent first." : !s?.enabled ? "Turn the chat on below." : "Your account or plan isn't active. Ask your provider to check it.";
  const url = await chatUrl(tx, a.org_id);
  return { agent: { id: a.id as string, name: a.name as string }, values, live, blocker, brandColor: (brand?.primary_color ?? "#1f5fd6") as string,
    avatarUrl: s?.avatar_version && live ? `/api/v1/widget/${agentId}/avatar?v=${s.avatar_version.getTime()}` : null, hasAvatar: !!s?.avatar_version, saved: !!s,
    snippet: `<script src="${url}/widget.js" data-agent="${agentId}" async></script>`, link: `${url}/widget/${agentId}` };
}
export async function saveSettings(c: Ctx, agentId: string, i: z.infer<typeof S.WidgetSettings>) {
  const { a } = await agentFor(c.tx, agentId, "channels.write");
  await c.tx.q(`insert into widget_settings (agent_id, org_id, enabled, allowed_domains, title, welcome_message, color, position, language, ask_name, ask_email, ask_phone, privacy_url, handoff_enabled, files_enabled, alert_emails)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) on conflict (agent_id) do update set enabled = excluded.enabled, allowed_domains = excluded.allowed_domains, title = excluded.title, welcome_message = excluded.welcome_message,
      color = excluded.color, position = excluded.position, language = excluded.language, ask_name = excluded.ask_name, ask_email = excluded.ask_email, ask_phone = excluded.ask_phone, privacy_url = excluded.privacy_url,
      handoff_enabled = excluded.handoff_enabled, files_enabled = excluded.files_enabled, alert_emails = excluded.alert_emails`,
    [agentId, a.org_id, i.enabled, i.allowedDomains, i.title, i.welcomeMessage, i.color, i.position, i.language, i.askName, i.askEmail, i.askPhone, i.privacyUrl, i.handoffEnabled, i.filesEnabled, i.alertEmails]);
  await audit(c, a.org_id, "widget.updated", ["agent", agentId], { enabled: i.enabled, allowedDomains: i.allowedDomains });
}
export async function saveAvatar(c: Ctx, agentId: string, bytes: Buffer) {
  const { a } = await agentFor(c.tx, agentId, "channels.write");
  const mime = imageType(bytes);
  if (!mime) throw new ApiError(422, "bad_image", "Use a PNG, JPEG or WebP image.");
  const r = await c.tx.q("update widget_settings set avatar = $2, avatar_mime = $3, avatar_version = now() where agent_id = $1 returning 1", [agentId, bytes, mime]);
  if (!r.length) throw new ApiError(409, "not_saved", "Save the chat settings first, then add a picture.");
  await audit(c, a.org_id, "widget.avatar_uploaded", ["agent", agentId]);
}
export async function widgets(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  return tx.q<{ id: string; name: string; status: string; live: boolean; allowed_domains: string[] | null }>(`select a.id, a.name, a.status, w.allowed_domains, exists (select 1 from app.public_widget(a.id)) live
    from ai_agents a left join widget_settings w on w.agent_id = a.id where a.org_id = $1 and a.deleted_at is null order by a.created_at desc`, [orgId]);
}
