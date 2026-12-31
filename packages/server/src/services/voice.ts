// Voice set-up and call history for signed-in people. Live calls are in ../voice.
import type { z } from "zod";
import { config, urlOn } from "../config";
import { encryptSecret, newToken, tokenHash } from "../crypto";
import type { Row, Tx } from "../db";
import { ApiError, notFound } from "../errors";
import type * as S from "../shared";
import { placeCall } from "../voice/twilio";
import { audit, need, type Ctx } from "./tenants";

const TICKET = "now() + interval '2 minutes'";
/** Where phone companies reach us: the agency's own domain when it has one, so customers never see the platform's. */
const home = async (tx: Tx, orgId: string) => urlOn((await tx.one("select app.agency_host($1) h", [orgId]))?.h);

async function agentOf(tx: Tx, id: string, perm: string) {
  const a = await tx.one<{ id: string; org_id: string; name: string; status: string }>("select id, org_id, name, status from ai_agents where id = $1 and deleted_at is null", [id]);
  if (!a) throw notFound("That agent");
  await need(tx, a.org_id, perm);
  return a;
}

export async function overview(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  const [agents, numbers, consents, connections] = [
    await tx.q("select a.id, a.name, a.status, coalesce(v.enabled, false) voice_on, v.language from ai_agents a left join voice_settings v on v.agent_id = a.id where a.org_id = $1 and a.deleted_at is null order by a.name", [orgId]),
    await tx.q("select n.id, n.e164, n.carrier, n.agent_id, a.name agent from voice_numbers n join ai_agents a on a.id = n.agent_id where n.org_id = $1 and n.deleted_at is null order by n.created_at", [orgId]),
    await tx.q("select id, phone, person, purpose, evidence, given_at from voice_consents where org_id = $1 and revoked_at is null order by created_at desc limit 200", [orgId]),
    await tx.q("select * from app.usable_voice_connections($1)", [orgId]),
  ];
  const at = await home(tx, orgId);
  return { agents, numbers: numbers.map((n): Row => ({ ...n, ...(n.carrier === "twilio" ? { webhookUrl: `${at}/voice/twilio/${n.id}/incoming` } : {}) })), consents, connections, builtin: !!config().SPEECH_URL };
}
export async function calls(tx: Tx, orgId: string, before?: string) {
  await need(tx, orgId, "agents.read", "customer");
  return tx.q(`select c.id, c.channel, c.direction, c.from_number, c.to_number, c.status, c.end_reason, c.outcome, c.duration_seconds, c.turns, c.avg_reply_ms, c.conversation_id, c.created_at, a.name agent
    from voice_calls c join ai_agents a on a.id = c.agent_id where c.org_id = $1 and ($2::timestamptz is null or c.created_at < $2) order by c.created_at desc limit 50`, [orgId, before ?? null]);
}
/** Counted from finished calls. Reply time is measured from the end of the caller's words to the first sound of the answer. */
export async function stats(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  return (await tx.one<{ calls: number; answered: number; seconds: number; transferred: number; reply_ms: number | null }>(
    `select count(*)::int calls, count(*) filter (where turns > 0)::int answered, coalesce(sum(duration_seconds), 0)::int seconds, count(*) filter (where outcome in ('transferred', 'handoff'))::int transferred, avg(avg_reply_ms)::int reply_ms
     from voice_calls where org_id = $1 and created_at > now() - interval '30 days'`, [orgId]))!;
}
export async function call(tx: Tx, id: string): Promise<Row & { transcript: Row[] }> {
  const c = await tx.one("select c.id, c.org_id, c.channel, c.direction, c.from_number, c.to_number, c.status, c.end_reason, c.outcome, c.duration_seconds, c.turns, c.avg_reply_ms, c.conversation_id, c.created_at, a.name agent from voice_calls c join ai_agents a on a.id = c.agent_id where c.id = $1", [id]);
  if (!c) throw notFound("That call");
  return { ...c, transcript: c.conversation_id ? await tx.q("select role, content, created_at from messages where conversation_id = $1 order by seq limit 500", [c.conversation_id]) : [] };
}

export async function settings(tx: Tx, agentId: string) {
  const a = await agentOf(tx, agentId, "agents.read");
  const s = await tx.one("select *, to_char(call_from, 'HH24:MI') f, to_char(call_until, 'HH24:MI') u from voice_settings where agent_id = $1", [agentId]);
  return { agent: a, saved: !!s, settings: {
    enabled: s?.enabled ?? false, language: s?.language ?? "en", greeting: s?.greeting ?? `Hello, this is ${a.name}. How can I help you?`, sttConnectionId: s?.stt_connection_id ?? null, sttModel: s?.stt_model ?? null,
    ttsConnectionId: s?.tts_connection_id ?? null, ttsModel: s?.tts_model ?? null, voice: s?.voice ?? "af_heart", speed: Number(s?.speed ?? 1), endSilenceMs: s?.end_silence_ms ?? 700, maxCallSeconds: s?.max_call_seconds ?? 600,
    transferNumber: s?.transfer_number ?? null, callFrom: s?.f ?? "09:00", callUntil: s?.u ?? "21:00", timezone: s?.timezone ?? "Asia/Kolkata" } };
}
export async function saveSettings(c: Ctx, agentId: string, i: z.infer<typeof S.VoiceSettings>) {
  const a = await agentOf(c.tx, agentId, "channels.write");
  if (i.enabled && !config().SPEECH_URL && !(i.sttConnectionId && i.ttsConnectionId)) throw new ApiError(422, "no_speech", "This server has no speech service of its own, so choose a provider for listening and for speaking.", { sttConnectionId: "Choose a provider.", ttsConnectionId: "Choose a provider." });
  await c.tx.q(`insert into voice_settings (agent_id, org_id, enabled, language, greeting, stt_connection_id, stt_model, tts_connection_id, tts_model, voice, speed, end_silence_ms, max_call_seconds, transfer_number, call_from, call_until, timezone)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    on conflict (agent_id) do update set enabled=$3, language=$4, greeting=$5, stt_connection_id=$6, stt_model=$7, tts_connection_id=$8, tts_model=$9, voice=$10, speed=$11, end_silence_ms=$12, max_call_seconds=$13, transfer_number=$14, call_from=$15, call_until=$16, timezone=$17`,
    [agentId, a.org_id, i.enabled, i.language, i.greeting, i.sttConnectionId, i.sttModel, i.ttsConnectionId, i.ttsModel, i.voice, i.speed, i.endSilenceMs, i.maxCallSeconds, i.transferNumber, i.callFrom, i.callUntil, i.timezone]);
  await audit(c, a.org_id, "voice.settings_saved", ["agent", agentId], { name: a.name, enabled: i.enabled });
}

export async function connections(tx: Tx, orgId: string) {
  await need(tx, orgId, "providers.write");
  return tx.q("select id, kind, name, account_id, secret_hint, shared, created_at from voice_connections where org_id = $1 and deleted_at is null order by created_at", [orgId]);
}
export async function addConnection(c: Ctx, orgId: string, i: z.infer<typeof S.NewVoiceConnection>) {
  const org = await need(c.tx, orgId, "providers.write");
  const r = await c.tx.one("insert into voice_connections (org_id, kind, name, account_id, secret_encrypted, secret_hint, shared) values ($1,$2,$3,$4,$5,$6,$7) returning id",
    [orgId, i.kind, i.name, i.accountId, encryptSecret(orgId, i.secret), "…" + i.secret.slice(-4), i.shared && org.type !== "customer"]);
  await audit(c, orgId, "voice.connection_added", ["voice_connection", r!.id], { name: i.name, kind: i.kind });
  return { id: r!.id as string };
}
export async function removeConnection(c: Ctx, id: string) {
  const r = await c.tx.one("update voice_connections set deleted_at = now() where id = $1 and deleted_at is null returning org_id, name", [id]);
  if (!r) throw notFound("That connection");
  await audit(c, r.org_id, "voice.connection_removed", ["voice_connection", id], { name: r.name });
}

export async function addNumber(c: Ctx, orgId: string, i: z.infer<typeof S.NewVoiceNumber>) {
  await need(c.tx, orgId, "channels.write", "customer");
  const a = await agentOf(c.tx, i.agentId, "channels.write");
  if (a.org_id !== orgId) throw notFound("That agent");
  const secret = i.carrier === "exotel" ? newToken() : null;
  const r = await c.tx.one("insert into voice_numbers (org_id, agent_id, e164, carrier, connection_id, stream_secret_hash) values ($1,$2,$3,$4,$5,$6) returning id", [orgId, i.agentId, i.e164, i.carrier, i.connectionId, secret && tokenHash(secret)]);
  const id = r!.id as string;
  await audit(c, orgId, "voice.number_added", ["voice_number", id], { name: i.e164 });
  const at = await home(c.tx, orgId);
  // The Exotel address holds a password and is shown only now.
  return { id, setupUrl: secret ? `${at}/voice/exotel`.replace(/^http/, "ws").replace("://", `://${id}:${secret}@`) : `${at}/voice/twilio/${id}/incoming` };
}
export async function removeNumber(c: Ctx, id: string) {
  const r = await c.tx.one("update voice_numbers set deleted_at = now() where id = $1 and deleted_at is null returning org_id, e164", [id]);
  if (!r) throw notFound("That number");
  await audit(c, r.org_id, "voice.number_removed", ["voice_number", id], { name: r.e164 });
}

export async function addConsent(c: Ctx, orgId: string, i: z.infer<typeof S.NewVoiceConsent>) {
  await need(c.tx, orgId, "channels.write", "customer");
  const r = await c.tx.one("insert into voice_consents (org_id, phone, person, purpose, evidence, given_at, recorded_by) values ($1,$2,$3,$4,$5,$6,$7) returning id", [orgId, i.phone, i.person, i.purpose, i.evidence, i.givenAt, c.user.id]);
  await audit(c, orgId, "voice.consent_recorded", ["voice_consent", r!.id], { name: i.person });
  return { id: r!.id as string };
}
export async function revokeConsent(c: Ctx, id: string) {
  const r = await c.tx.one("update voice_consents set revoked_at = now() where id = $1 and revoked_at is null returning org_id, person", [id]);
  if (!r) throw notFound("That consent");
  await audit(c, r.org_id, "voice.consent_withdrawn", ["voice_consent", id], { name: r.person });
}

/** A ticket for one call from the browser. The voice service swaps it for the call, once. */
export async function browserCall(c: Ctx, agentId: string) {
  const a = await agentOf(c.tx, agentId, "channels.write");
  if (a.status !== "published") throw new ApiError(409, "not_published", "Publish the agent first, then call it.");
  if (!(await c.tx.one("select 1 from voice_settings where agent_id = $1 and enabled", [agentId]))) throw new ApiError(409, "voice_off", "Turn on voice for this agent first.");
  const ticket = newToken();
  const r = await c.tx.one(`insert into voice_calls (org_id, agent_id, channel, direction, status, ticket_hash, ticket_expires_at, created_by) values ($1,$2,'browser','inbound','ringing',$3,${TICKET},$4) returning id`, [a.org_id, agentId, tokenHash(ticket), c.user.id]);
  return { id: r!.id as string, ticket, /** Relative, so the browser stays on the host name it is using. */ url: (config().VOICE_URL?.replace(/\/$/, "") ?? "") + "/voice/browser" };
}
/** The database refuses this without live consent for that exact number, and outside the agent's calling hours. */
export async function outboundCall(c: Ctx, orgId: string, i: z.infer<typeof S.NewOutboundCall>) {
  await need(c.tx, orgId, "channels.write", "customer");
  const n = await c.tx.one("select id, agent_id, carrier, e164 from voice_numbers where id = $1 and org_id = $2 and deleted_at is null", [i.numberId, orgId]);
  if (!n) throw notFound("That number");
  if (n.carrier !== "twilio") throw new ApiError(422, "not_supported", "Outbound calls work with Twilio numbers only for now.", { numberId: "Choose a Twilio number." });
  const p = await c.tx.one("select phone, person from voice_consents where id = $1 and org_id = $2 and revoked_at is null", [i.consentId, orgId]);
  if (!p) throw notFound("That consent");
  const r = await c.tx.one("insert into voice_calls (org_id, agent_id, number_id, consent_id, channel, direction, to_number, status, created_by) values ($1,$2,$3,$4,'twilio','outbound',$5,'queued',$6) returning id", [orgId, n.agent_id, n.id, i.consentId, p.phone, c.user.id]);
  const id = r!.id as string;
  await audit(c, orgId, "voice.call_started", ["voice_call", id], { name: p.person });
  c.after(() => void placeCall(orgId, id));
  return { id };
}
