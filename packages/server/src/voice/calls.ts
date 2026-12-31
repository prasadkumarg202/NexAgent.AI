// Connects a live call to the database, the agent and the speech providers. Always acts for one customer.
import { config } from "../config";
import { decryptSecret, newToken, tokenHash } from "../crypto";
import { asTenant, type Tx } from "../db";
import { streamAgent } from "../services/agent-runner";
import { announce, askForPerson } from "../services/conversations";
import { BUILTIN_VOICES } from "../shared-voice";
import { CallSession, type CallDeps, type Link, type Summary } from "./session";
import { firstWorking, listener, speaker, type SpeechSource } from "./speech";
import { LINES } from "./text";

export const log = (level: "info" | "error", msg: string, extra: object = {}) => console.log(JSON.stringify({ level, msg, ...extra }));

/** Before a customer is known. The function answers one narrow question and shows nothing else. */
export const numberRoute = (id: string) => asTenant("00000000-0000-0000-0000-000000000000", (tx) => tx.one<{ org_id: string; carrier: string; stream_secret_hash: Buffer | null }>("select * from app.voice_number_route($1)", [id]));
export const claimTicket = (ticket: string) => asTenant("00000000-0000-0000-0000-000000000000", (tx) => tx.one<{ id: string; org_id: string }>("select * from app.claim_voice_ticket($1)", [tokenHash(ticket)]));

export interface Connection { id: string; owner_org_id: string; kind: string; account_id: string | null; secret: string }
export async function connection(tx: Tx, id: string): Promise<Connection | undefined> {
  const c = await tx.one("select * from app.tenant_voice_connection($1)", [id]);
  return c && ({ ...c, secret: decryptSecret(c.owner_org_id, c.secret_encrypted) } as unknown as Connection);
}

/** Why a call can't be taken, or null when it can. Any doubt means no. */
export async function refusal(tx: Tx, orgId: string, agentId: string): Promise<string | null> {
  const a = await tx.one("select a.status, v.enabled, v.stt_connection_id, v.tts_connection_id from ai_agents a left join voice_settings v on v.agent_id = a.id where a.id = $1", [agentId]);
  if (!a || a.status !== "published") return "agent_not_published";
  if (!a.enabled) return "voice_off";
  if (!config().SPEECH_URL && !(a.stt_connection_id && a.tts_connection_id)) return "no_speech_service";
  const ok = await tx.one("select allowed, reason from app.check_allowance($1, true)", [orgId]);
  return ok?.allowed ? null : (ok?.reason ?? "not_allowed");
}
export async function issueTicket(tx: Tx, callId: string) {
  const t = newToken();
  await tx.q("update voice_calls set ticket_hash = $2, ticket_expires_at = now() + interval '2 minutes', status = 'ringing' where id = $1", [callId, tokenHash(t)]);
  return t;
}
export const failCall = (orgId: string, id: string, reason: string, status = "failed") => asTenant(orgId, (tx) =>
  tx.q("update voice_calls set status = $3, end_reason = $2, ended_at = now(), ticket_hash = null where id = $1 and status in ('queued', 'ringing', 'in_progress')", [id, reason.slice(0, 200), status]));

/** Takes over a claimed call and runs it. Returns null when it can't be taken. */
export async function openCall(orgId: string, callId: string, link: Link): Promise<CallSession | null> {
  const setup = await asTenant(orgId, async (tx) => {
    const c = await tx.one("select * from voice_calls where id = $1", [callId]);
    if (!c) return { no: "not_found" };
    const no = await refusal(tx, orgId, c.agent_id);
    if (no) return { no };
    const s = (await tx.one("select * from voice_settings where agent_id = $1", [c.agent_id]))!;
    const source = async (id: string | null, model: string | null): Promise<SpeechSource | null> => {
      if (!id) return null;
      const x = await connection(tx, id);
      return x ? { kind: x.kind as SpeechSource["kind"], key: x.secret, model } : null;
    };
    const phone = c.direction === "outbound" ? c.to_number : c.from_number;
    const v = await tx.one("insert into visitors (org_id, agent_id, phone, language) values ($1,$2,$3,$4) returning id", [orgId, c.agent_id, /^\+\d+$/.test(phone ?? "") ? phone : null, s.language]);
    const conv = await tx.one("insert into conversations (org_id, agent_id, channel, visitor_id) values ($1,$2,'voice',$3) returning *", [orgId, c.agent_id, v!.id]);
    await tx.q("update voice_calls set conversation_id = $2 where id = $1", [callId, conv!.id]);
    return { c, s, conv: conv!, stt: await source(s.stt_connection_id, s.stt_model), tts: await source(s.tts_connection_id, s.tts_model) };
  });
  if ("no" in setup) { log("info", "call refused", { callId, reason: setup.no }); await failCall(orgId, callId, setup.no!); return null; }
  const { c, s, conv } = setup, url = config().SPEECH_URL, lang = s.language as string;
  const builtin: SpeechSource | null = url ? { kind: "builtin", baseUrl: url } : null, spare = BUILTIN_VOICES[lang]?.[0]?.[0];
  // The chosen provider first. Our own server steps in when that one fails and it knows the language.
  const ears = [setup.stt, builtin].filter((x) => !!x).map(listener);
  const mouths = [setup.tts && { p: speaker(setup.tts), voice: s.voice as string }, builtin && spare && { p: speaker(builtin), voice: setup.tts || s.tts_connection_id ? spare : (s.voice as string) }].filter((x) => !!x).map((m) => ({ ...m, name: m.p.name }));
  const failed = (what: string) => (name: string, e: Error) => log("error", `${what} failed`, { callId, provider: name, error: e.message });

  const deps: CallDeps = {
    greeting: s.greeting, language: lang, endSilenceMs: s.end_silence_ms, maxSeconds: s.max_call_seconds, canTransfer: c.channel === "twilio" && !!s.transfer_number,
    maxSentence: Math.min(...mouths.map((m) => m.p.max)),
    listen: (clip, signal) => firstWorking(ears, signal, (p) => p.transcribe(clip, lang, signal), failed("speech to text")),
    speak: (text, signal) => firstWorking(mouths, signal, (m) => m.p.say(text, { language: lang, voice: m.voice, speed: Number(s.speed) }, signal), failed("text to speech")),
    async *answer(history, messageId, signal) {
      const now = await asTenant(orgId, (tx) => tx.one("select status from conversations where id = $1", [conv.id]));
      // Someone took the conversation over in the inbox. They can't speak here, so pass the caller on.
      if (now?.status === "human") return { status: "fallback", text: LINES[lang]?.handoff ?? "", sources: [], handoff: { reason: "A team member took over" }, usage: null, latencyMs: 0 };
      return yield* streamAgent({ orgId, agentId: c.agent_id, conversationId: conv.id, messageId, channel: "voice", history, signal });
    },
    async record(role, text) {
      const id = await asTenant(orgId, async (tx) => {
        await tx.q("select 1 from conversations where id = $1 for update", [conv.id]);
        return (await tx.one("insert into messages (org_id, conversation_id, role, content) values ($1,$2,$3,$4) returning id", [orgId, conv.id, role === "caller" ? "visitor" : "agent", text.slice(0, 8000)]))!.id as string;
      });
      announce(conv as any); return id;
    },
    async handoff(reason) {
      await asTenant(orgId, async (tx) => { const x = await tx.one("select * from conversations where id = $1 for update", [conv.id]); if (x) await askForPerson(tx, x as any, "agent", reason); });
      announce(conv as any);
    },
    finish: (r) => finish(orgId, callId, c.agent_id, conv as any, r),
    log: (level, msg, extra) => log(level, msg, { callId, ...extra }),
  };
  return new CallSession(link, deps);
}

async function finish(orgId: string, callId: string, agentId: string, conv: { id: string; org_id: string; visitor_id: string | null }, r: Summary) {
  const bad = ["speech_error", "error", "agent_unavailable"].includes(r.reason) && r.turns === 0;
  await asTenant(orgId, async (tx) => {
    const first = await tx.one(`update voice_calls set status = $2, end_reason = $3, outcome = $4, ended_at = now(), duration_seconds = $5, turns = $6, stt_seconds = $7, tts_characters = $8, avg_reply_ms = $9
      where id = $1 and status = 'in_progress' returning id`, [callId, bad ? "failed" : "completed", r.reason, r.transferred ? "transferred" : r.handoff ? "handoff" : r.turns ? "answered" : "no_reply", r.seconds, r.turns, r.sttSeconds, r.ttsCharacters, r.avgReplyMs]);
    // One still waiting for a person stays in the inbox.
    await tx.q("update conversations set status = 'resolved', resolved_at = now() where id = $1 and status = 'ai'", [conv.id]);
    // Billed only when the agent answered at least once. The key makes a repeat harmless.
    if (first && r.turns > 0) await tx.q("select app.record_usage($1,$2,'voice',$3,$4,null,null,0,0,0,0,$5,0)", [orgId, `voice:${callId}`, agentId, conv.id, r.seconds]);
  });
  announce(conv as any);
  log("info", "call ended", { callId, reason: r.reason, seconds: r.seconds, turns: r.turns, avgReplyMs: r.avgReplyMs });
}
