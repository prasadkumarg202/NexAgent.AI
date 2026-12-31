// The official WhatsApp Business Platform (Cloud API). Nothing here touches the database.
import { createHmac, timingSafeEqual } from "node:crypto";

const base = () => (process.env.META_GRAPH_URL || "https://graph.facebook.com/v26.0").replace(/\/+$/, "");
export interface WaSecret { accessToken: string; appSecret: string }

/** retry: worth another try. auth: the token no longer works. unknown: it may have been sent, so never send it again by ourselves. */
export class MetaError extends Error { constructor(public kind: "retry" | "auth" | "refused" | "unknown", message: string, public code?: number) { super(message); } }
const KNOWN: Record<number, string> = {
  100: "Meta didn't recognise one of the details. Check the IDs and that the token has access to this account.",
  131026: "This number can't receive WhatsApp messages from you. It may not be on WhatsApp.",
  131030: "This is a test number. Add the recipient to its allowed list in the Meta dashboard first.",
  131042: "Meta has no working payment method for this WhatsApp account. Add one in WhatsApp Manager.",
  131047: "More than 24 hours have passed since this person wrote. Send an approved template instead.",
  131049: "Meta held this message back to limit marketing messages to this person.",
  131050: "This person stopped marketing messages from you.",
  131051: "WhatsApp doesn't support this kind of message.",
  132000: "The template's blanks don't match. Refresh the templates and try again.",
  132001: "This template no longer exists in this language.",
  132015: "Meta paused this template because of its quality.",
  132016: "Meta turned this template off because of its quality.",
  133010: "This phone number isn't registered for the Cloud API yet. Connect it again with its 6-digit PIN.",
};
const BUSY = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131048, 131056, 131057, 133004]);
export function explain(e: { code?: number; message?: string; title?: string; error_data?: { details?: string } }) {
  return (KNOWN[e.code ?? 0] ?? `WhatsApp said: ${e.error_data?.details ?? e.message ?? e.title ?? "unknown error"}`).slice(0, 400);
}

async function call<T = any>(s: WaSecret, method: string, path: string, body?: object, sending = false): Promise<T> {
  // Proves that the token and the app secret belong together, so a wrong secret is found now and not at the first webhook.
  const proof = createHmac("sha256", s.appSecret).update(s.accessToken).digest("hex");
  let r: Response;
  try { r = await fetch(`${base()}/${path}${path.includes("?") ? "&" : "?"}appsecret_proof=${proof}`, { method, redirect: "error", signal: AbortSignal.timeout(20_000), headers: { authorization: `Bearer ${s.accessToken}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) }); }
  catch (e) {
    const refused = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes((e as any)?.cause?.code);
    throw new MetaError(sending && !refused ? "unknown" : "retry", sending && !refused ? "WhatsApp didn't confirm this message, so it may or may not have arrived." : "WhatsApp can't be reached right now.");
  }
  const j = (await r.json().catch(() => null)) as any;
  if (r.ok && j) return j;
  const e = j?.error ?? {}, code = Number(e.code) || undefined;
  if (/appsecret_proof/i.test(e.message ?? "")) throw new MetaError("auth", "The app secret doesn't belong to the app that made this token.", code);
  if (r.status === 401 || code === 190) throw new MetaError("auth", "Meta no longer accepts the access token. Paste a new one.", code);
  if (code === 10 || (code && code >= 200 && code < 300)) throw new MetaError("auth", "The token doesn't have permission. It needs whatsapp_business_messaging and whatsapp_business_management.", code);
  if (r.status === 429 || (code && BUSY.has(code)) || (!code && r.status >= 500)) throw new MetaError("retry", explain(e), code);
  if (r.ok) throw new MetaError(sending ? "unknown" : "retry", "WhatsApp sent an answer that we couldn't read.");
  throw new MetaError("refused", explain(e), code);
}

export const phoneInfo = (s: WaSecret, phoneId: string) => call<{ display_phone_number: string; verified_name?: string; quality_rating?: string; status?: string }>(s, "GET", `${phoneId}?fields=display_phone_number,verified_name,quality_rating,status`);
export async function ownsPhone(s: WaSecret, wabaId: string, phoneId: string) {
  let after = "";
  for (let i = 0; i < 10; i++) {
    const r = await call(s, "GET", `${wabaId}/phone_numbers?fields=id&limit=100${after}`);
    if (r.data?.some((p: any) => p.id === phoneId)) return true;
    if (!r.paging?.next || !r.paging.cursors?.after) return false;
    after = `&after=${encodeURIComponent(r.paging.cursors.after)}`;
  }
  return false;
}
export const register = (s: WaSecret, phoneId: string, pin: string) => call(s, "POST", `${phoneId}/register`, { messaging_product: "whatsapp", pin });
/** Meta calls our address with the verify token before this returns, so the connection must already be saved. */
export async function subscribe(s: WaSecret, wabaId: string, phoneId: string, url: string, verifyToken: string) {
  await call(s, "POST", `${wabaId}/subscribed_apps`);
  await call(s, "POST", phoneId, { webhook_configuration: { override_callback_uri: url, verify_token: verifyToken } });
}
export const unsubscribe = (s: WaSecret, phoneId: string) => call(s, "POST", phoneId, { webhook_configuration: { override_callback_uri: "" } });

export interface Template { meta_id: string; name: string; language: string; category: string; status: string; body: string; variables: string[]; named: boolean; unsupported: string | null }
export function readTemplate(t: any): Template {
  const parts: any[] = t.components ?? [], body: string = parts.find((c) => c.type === "BODY")?.text ?? "";
  const blanks = (s: string) => [...new Set([...s.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)].map((m) => m[1]!))];
  const head = parts.find((c) => c.type === "HEADER"), buttons: any[] = parts.find((c) => c.type === "BUTTONS")?.buttons ?? [];
  const unsupported = !body ? "It has no message text." : t.category === "AUTHENTICATION" ? "One-time codes aren't supported yet." : head && (head.format !== "TEXT" || blanks(head.text ?? "").length) ? "Pictures, files or blanks in the header aren't supported yet."
    : buttons.some((b) => !["QUICK_REPLY", "URL", "PHONE_NUMBER"].includes(b.type) || /\{\{/.test(b.url ?? "")) ? "This kind of button isn't supported yet." : parts.some((c) => !["HEADER", "BODY", "FOOTER", "BUTTONS"].includes(c.type)) ? "This kind of template isn't supported yet." : null;
  const named = String(t.parameter_format ?? "").toUpperCase() === "NAMED", v = blanks(body);
  return { meta_id: String(t.id), name: t.name, language: t.language, category: t.category, status: t.status, body, variables: named ? v : v.sort((a, b) => Number(a) - Number(b)), named, unsupported };
}
export async function templates(s: WaSecret, wabaId: string) {
  const out: Template[] = []; let after = "";
  for (let i = 0; i < 20; i++) {
    const r = await call(s, "GET", `${wabaId}/message_templates?fields=id,name,language,category,status,parameter_format,components&limit=100${after}`);
    out.push(...(r.data ?? []).map(readTemplate));
    if (!r.paging?.next || !r.paging.cursors?.after) break;
    after = `&after=${encodeURIComponent(r.paging.cursors.after)}`;
  }
  return out;
}
export const createTemplate = (s: WaSecret, wabaId: string, t: { name: string; language: string; category: string; body: string; examples: string[] }) => call(s, "POST", `${wabaId}/message_templates`, {
  name: t.name, language: t.language, category: t.category, parameter_format: "POSITIONAL", components: [{ type: "BODY", text: t.body, ...(t.examples.length ? { example: { body_text: [t.examples] } } : {}) }] });
export const fill = (body: string, variables: string[], params: string[]) => body.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (all, v) => params[variables.indexOf(v)] ?? all);

export type Outgoing = { text: string } | { template: { name: string; language: string; named: boolean; variables: string[]; params: string[] } };
/** ref comes back in every status webhook, so a message is matched even when Meta's answer to this call was lost. */
export async function send(s: WaSecret, phoneId: string, to: { address: string | null; userId: string | null }, m: Outgoing, ref: string): Promise<string> {
  const r = await call(s, "POST", `${phoneId}/messages`, {
    messaging_product: "whatsapp", recipient_type: "individual", ...(to.address ? { to: to.address.replace(/^\+/, "") } : { recipient: to.userId }), biz_opaque_callback_data: ref,
    ...("text" in m ? { type: "text", text: { body: toWhatsApp(m.text), preview_url: false } } : { type: "template", template: { name: m.template.name, language: { code: m.template.language },
      ...(m.template.params.length ? { components: [{ type: "body", parameters: m.template.params.map((text, i) => ({ type: "text", text, ...(m.template.named ? { parameter_name: m.template.variables[i] } : {}) })) }] } : {}) } }),
  }, true);
  const id = r.messages?.[0]?.id;
  if (!id) throw new MetaError("unknown", "WhatsApp didn't confirm this message, so it may or may not have arrived.");
  return id;
}
/** Blue ticks, and "typing…" for up to 25 seconds. */
export const typing = (s: WaSecret, phoneId: string, messageId: string) => call(s, "POST", `${phoneId}/messages`, { messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } });
export async function media(s: WaSecret, phoneId: string, id: string, max: number): Promise<Buffer | null> {
  const m = await call(s, "GET", `${encodeURIComponent(id)}?phone_number_id=${phoneId}`);
  const u = new URL(m.url);
  // The token goes with this request, so it may only go to Meta.
  if (!process.env.META_GRAPH_URL && !(u.protocol === "https:" && /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(u.hostname))) throw new MetaError("refused", "Unexpected download address.");
  if (Number(m.file_size) > max) return null;
  let r: Response;
  try { r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${s.accessToken}` } }); } catch { throw new MetaError("retry", "The file couldn't be downloaded."); }
  if (!r.ok) throw new MetaError("retry", "The file couldn't be downloaded.");
  const chunks: Uint8Array[] = []; let n = 0;
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) { if ((n += c.length) > max) return null; chunks.push(c); }
  return Buffer.concat(chunks);
}

/** WhatsApp has its own light formatting. Models write Markdown. */
export const toWhatsApp = (t: string) => t.replace(/^#{1,6}\s+(.+)$/gm, (_, h: string) => `*${h.replace(/\*+/g, "").trim()}*`).replace(/\*\*(.+?)\*\*/g, "*$1*").replace(/__(.+?)__/g, "*$1*").replace(/~~(.+?)~~/g, "~$1~")
  .replace(/!?\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, a: string, u: string) => (a === u ? u : `${a}: ${u}`)).replace(/^(\s*)\*\s+/gm, "$1- ");

export function validSignature(appSecret: string, body: Buffer, header: string | null) {
  const given = Buffer.from(header?.match(/^sha256=([0-9a-f]{64})$/i)?.[1] ?? "", "hex"), want = createHmac("sha256", appSecret).update(body).digest();
  return given.length === want.length && timingSafeEqual(given, want);
}

export type WaEvent =
  | { type: "message"; id: string; at: number; phone: string | null; userId: string | null; name: string | null; text: string; media: { id: string; name: string } | null }
  | { type: "status"; id: string; ref: string | null; status: "sent" | "delivered" | "read" | "failed"; at: number; error: string | null; code: number | null; priceCategory: string | null; priceType: string | null };
const WORDS: Record<string, string> = { audio: "(Voice message)", video: "(Video)", sticker: "(Sticker)", contacts: "(Shared a contact)", order: "(Sent an order)" };
/** Turns one webhook into the events that concern this phone number. Anything unexpected is left out, not guessed at. */
export function readWebhook(body: any, phoneId: string): { key: string; event: WaEvent }[] {
  const out: { key: string; event: WaEvent }[] = [];
  for (const entry of body?.entry ?? []) for (const ch of entry?.changes ?? []) {
    const v = ch?.value;
    if (ch?.field !== "messages" || String(v?.metadata?.phone_number_id) !== phoneId) continue;
    for (const m of v.messages ?? []) {
      if (typeof m?.id !== "string" || m.group_id || m.type === "reaction" || m.type === "system") continue;
      const contact = (v.contacts ?? []).find((c: any) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id));
      const phone = /^\d{8,15}$/.test(m.from ?? "") ? `+${m.from}` : null, userId = typeof m.from_user_id === "string" ? m.from_user_id.slice(0, 200) : null;
      if (!phone && !userId) continue;
      const file = m.type === "image" || m.type === "document" ? m[m.type] : null;
      const text: string | undefined = m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive" ? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title
        : m.type === "location" ? `(Location: ${[m.location?.name, m.location?.address, `${m.location?.latitude}, ${m.location?.longitude}`].filter(Boolean).join(", ")})` : file ? file.caption : undefined;
      out.push({ key: `m:${m.id}`, event: { type: "message", id: m.id, at: Number(m.timestamp) || Math.floor(Date.now() / 1000), phone, userId, name: typeof contact?.profile?.name === "string" ? contact.profile.name.slice(0, 120) : null,
        text: String(text ?? (file ? "" : WORDS[m.type] ?? "(A message that WhatsApp doesn't pass on)")).slice(0, 8000), media: file?.id ? { id: String(file.id), name: String(file.filename ?? (m.type === "image" ? "photo" : "document")) } : null } });
    }
    for (const s of v.statuses ?? []) {
      const status = s?.status === "played" ? "read" : s?.status;
      if (typeof s?.id !== "string" || !["sent", "delivered", "read", "failed"].includes(status)) continue;
      const e = s.errors?.[0];
      out.push({ key: `s:${s.id}:${status}`, event: { type: "status", id: s.id, ref: typeof s.biz_opaque_callback_data === "string" ? s.biz_opaque_callback_data : null, status, at: Number(s.timestamp) || Math.floor(Date.now() / 1000),
        error: status === "failed" ? explain(e ?? {}) : null, code: Number(e?.code) || null, priceCategory: s.pricing?.category?.slice?.(0, 60) ?? null, priceType: s.pricing?.type?.slice?.(0, 60) ?? null } });
    }
  }
  return out;
}
