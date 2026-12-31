// Twilio: signed webhooks, call instructions, and placing outbound calls.
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config";
import { asTenant } from "../db";
import { connection, failCall, issueTicket, log, numberRoute, refusal } from "./calls";

const base = () => config().APP_URL.replace(/\/$/, "");
/** Twilio signs the full address followed by every form field, sorted by name. */
export function twilioSignature(token: string, url: string, form: Record<string, string>) {
  return createHmac("sha1", token).update(url + Object.keys(form).sort().map((k) => k + form[k]).join("")).digest("base64");
}
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const say = (body: string) => ({ status: 200, body: `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>` });
const DENIED = { status: 403, body: "" };

/** `path` is the address as Twilio called it, with its query. `host` is the name it called, which may be an agency's own domain. */
export async function twilioWebhook(numberId: string, action: "incoming" | "status" | "after", path: string, form: Record<string, string>, signature: string | undefined, host = ""): Promise<{ status: number; body: string }> {
  const route = await numberRoute(numberId);
  if (!route || route.carrier !== "twilio" || !signature) return DENIED;
  const orgId = route.org_id, sid = form.CallSid ?? "";
  const n = await asTenant(orgId, async (tx) => {
    const x = await tx.one("select id, agent_id, e164, connection_id from voice_numbers where id = $1", [numberId]);
    return x && { agent_id: x.agent_id as string, e164: x.e164 as string, conn: await connection(tx, x.connection_id) };
  });
  // The signature covers the address, so a made-up host name never matches.
  const at = n?.conn && [base(), `${base().split("://")[0]}://${host}`].find((x) => same(signature, twilioSignature(n.conn!.secret, x + path, form)));
  if (!n?.conn || !at || form.AccountSid !== n.conn.account_id || !/^CA[0-9a-f]{32}$/.test(sid)) return DENIED;
  const ours = new URL(path, at).searchParams.get("call");

  if (action === "status") {
    const to = ({ busy: "busy", "no-answer": "no_answer", canceled: "cancelled", failed: "failed", completed: "failed" } as Record<string, string>)[form.CallStatus ?? ""];
    // A call that reached the agent is closed by the agent's side. This closes only the ones that never did.
    if (to) await asTenant(orgId, (tx) => tx.q("update voice_calls set status = $3, end_reason = $4, ended_at = now(), ticket_hash = null where number_id = $1 and (provider_call_id = $2 or id::text = $5) and status in ('queued', 'ringing')", [numberId, sid, to, "carrier_" + form.CallStatus, ours]));
    return { status: 204, body: "" };
  }
  if (action === "after") {
    const r = await asTenant(orgId, (tx) => tx.one("select c.end_reason, s.transfer_number from voice_calls c join voice_settings s on s.agent_id = c.agent_id where c.number_id = $1 and c.provider_call_id = $2", [numberId, sid]));
    return say(r?.end_reason === "agent_transfer" && r.transfer_number ? `<Dial>${xml(r.transfer_number)}</Dial>` : "<Hangup/>");
  }
  const t = await asTenant(orgId, async (tx) => {
    let call;
    if (ours) call = await tx.one("update voice_calls set provider_call_id = $3 where id::text = $1 and number_id = $2 and direction = 'outbound' and (provider_call_id is null or provider_call_id = $3) returning id, status", [ours, numberId, sid]);
    else {
      await tx.q("insert into voice_calls (org_id, agent_id, number_id, channel, direction, provider_call_id, from_number, to_number) values ($1,$2,$3,'twilio','inbound',$4,$5,$6) on conflict (number_id, provider_call_id) where provider_call_id is not null do nothing",
        [orgId, n.agent_id, numberId, sid, (form.From ?? "").slice(0, 30), n.e164]);
      call = await tx.one("select id, status from voice_calls where number_id = $1 and provider_call_id = $2", [numberId, sid]);
    }
    if (!call || !["queued", "ringing"].includes(call.status)) return null;
    const no = await refusal(tx, orgId, n.agent_id);
    if (no) {
      log("info", "call refused", { callId: call.id, reason: no });
      await tx.q("update voice_calls set status = 'failed', end_reason = $2, ended_at = now() where id = $1", [call.id, no]);
      return null;
    }
    return issueTicket(tx, call.id);
  });
  if (!t) return say(ours ? "<Hangup/>" : '<Reject reason="busy"/>');
  return say(`<Connect><Stream url="${xml((config().VOICE_URL?.replace(/\/$/, "") ?? at.replace(/^http/, "ws")) + "/voice/twilio/stream")}"><Parameter name="ticket" value="${xml(t)}"/></Stream></Connect><Redirect method="POST">${xml(`${at}/voice/twilio/${numberId}/after`)}</Redirect>`);
}

/** Asks Twilio to ring someone. Consent and calling hours were checked when the call was queued, and consent is checked again here. */
export async function placeCall(orgId: string, callId: string) {
  try {
    const job = await asTenant(orgId, async (tx) => {
      const c = await tx.one("update voice_calls set status = 'ringing' where id = $1 and status = 'queued' and direction = 'outbound' returning number_id, to_number, agent_id, consent_id", [callId]);
      if (!c) return null;
      const no = await refusal(tx, orgId, c.agent_id), n = await tx.one("select e164, connection_id from voice_numbers where id = $1 and deleted_at is null", [c.number_id]);
      const conn = n && (await connection(tx, n.connection_id)), max = await tx.one("select max_call_seconds from voice_settings where agent_id = $1", [c.agent_id]);
      return { c, n, conn, no: no ?? (!conn ? "no_connection" : null), max: max?.max_call_seconds as number };
    });
    if (!job) return;
    if (job.no) return void (await failCall(orgId, callId, job.no));
    const { c, n, conn } = job, hook = `${base()}/voice/twilio/${c.number_id}`;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${conn!.account_id}/Calls.json`, {
      method: "POST", signal: AbortSignal.timeout(15_000), redirect: "error",
      headers: { authorization: "Basic " + Buffer.from(`${conn!.account_id}:${conn!.secret}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: c.to_number, From: n!.e164, Url: `${hook}/incoming?call=${callId}`, StatusCallback: `${hook}/status?call=${callId}`, StatusCallbackEvent: "completed", Timeout: "30", TimeLimit: String(job.max + 60) }),
    });
    const j = (await r.json().catch(() => ({}))) as { sid?: string; code?: number };
    if (!r.ok || !j.sid) { log("error", "twilio refused a call", { callId, status: r.status, code: j.code }); return void (await failCall(orgId, callId, `carrier_error_${j.code ?? r.status}`)); }
    await asTenant(orgId, (tx) => tx.q("update voice_calls set provider_call_id = $2 where id = $1 and provider_call_id is null", [callId, j.sid]));
  } catch (e) {
    // We can't tell whether Twilio got the request, so it isn't sent again.
    log("error", "could not place a call", { callId, error: (e as Error).message });
    await failCall(orgId, callId, "carrier_unreachable").catch(() => {});
  }
}
