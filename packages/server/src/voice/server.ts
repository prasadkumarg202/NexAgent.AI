// The voice service: phone webhooks over HTTP and live audio over WebSockets, all under /voice/.
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { tokenHash } from "../crypto";
import { asTenant } from "../db";
import { fromBytes, muLawDecode, muLawEncode, toBytes } from "./audio";
import { claimTicket, failCall, log, numberRoute, openCall } from "./calls";
import type { CallSession, Link } from "./session";
import { twilioWebhook } from "./twilio";

const HELLO_MS = 10_000, UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const HOOK = new RegExp(`^/voice/twilio/${UUID}/(incoming|status|after)$`);
type Kind = "browser" | "twilio" | "exotel";

/** How each side wraps audio. `read` turns a message into audio or an event, and `link` sends ours back. */
interface Wire { read(d: RawData, binary: boolean): { audio?: Int16Array; start?: { ticket?: string; sid?: string; from?: string; to?: string }; stop?: boolean } | null; link: Omit<Link, "close"> }
function wire(kind: Kind, ws: WebSocket): Wire {
  const json = (o: object) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
  const parse = (d: RawData) => { try { const j = JSON.parse(d.toString()); return j && typeof j === "object" ? j : null; } catch { return null; } };
  if (kind === "browser") return {
    read: (d, binary) => { if (binary) return { audio: fromBytes(d as Buffer) }; const j = parse(d); return j?.type === "start" ? { start: { ticket: String(j.ticket ?? "") } } : j?.type === "stop" ? { stop: true } : null; },
    link: { rate: 16000, send: (p) => { if (ws.readyState === ws.OPEN) ws.send(toBytes(p)); }, clear: () => json({ type: "clear" }), event: json },
  };
  // Twilio and Exotel share a message shape. They differ in the name of the stream id and in how audio is encoded.
  const twilio = kind === "twilio"; let sid = "";
  const id = () => (twilio ? { streamSid: sid } : { stream_sid: sid });
  return {
    read: (d) => {
      const j = parse(d);
      if (j?.event === "media" && typeof j.media?.payload === "string") { const b = Buffer.from(j.media.payload, "base64"); return { audio: twilio ? muLawDecode(b) : fromBytes(b) }; }
      if (j?.event === "start") { sid = String(j.streamSid ?? j.stream_sid ?? ""); const s = j.start ?? {}; return { start: { ticket: s.customParameters?.ticket, sid: String(s.call_sid ?? ""), from: String(s.from ?? ""), to: String(s.to ?? "") } }; }
      return j?.event === "stop" ? { stop: true } : null;
    },
    link: { rate: 8000, clear: () => json({ event: "clear", ...id() }),
      send: (p) => json({ event: "media", ...id(), media: { payload: Buffer.from(twilio ? muLawEncode(p) : toBytes(p)).toString("base64") } }) },
  };
}

async function exotelNumber(req: IncomingMessage) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization ?? ""), [id, secret] = m ? Buffer.from(m[1]!, "base64").toString().split(":") : [];
  if (!id || !secret || !new RegExp(`^${UUID}$`).test(id)) return null;
  const r = await numberRoute(id);
  return r?.carrier === "exotel" && r.stream_secret_hash && timingSafeEqual(r.stream_secret_hash, tokenHash(secret)) ? { id, orgId: r.org_id } : null;
}
async function exotelCall(n: { id: string; orgId: string }, s: { sid?: string; from?: string; to?: string }) {
  return asTenant(n.orgId, async (tx) => {
    const x = await tx.one("select agent_id, e164 from voice_numbers where id = $1", [n.id]);
    if (!x || !s.sid) return null;
    const c = await tx.one(`insert into voice_calls (org_id, agent_id, number_id, channel, direction, provider_call_id, from_number, to_number, status, started_at) values ($1,$2,$3,'exotel','inbound',$4,$5,$6,'in_progress',now())
      on conflict (number_id, provider_call_id) where provider_call_id is not null do nothing returning id`, [n.orgId, x.agent_id, n.id, s.sid.slice(0, 100), (s.from ?? "").slice(0, 30), x.e164]);
    return c ? { id: c.id as string, org_id: n.orgId } : null;
  });
}

export interface VoiceServer { http: Server; active(): number; close(): Promise<void> }
export function voiceServer(o: { maxCalls: number }): VoiceServer {
  const calls = new Set<CallSession>(); let opening = 0, closing = false;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65_536, perMessageDeflate: false });

  const http = createServer(async (req, res) => {
    const path = req.url ?? "/", m = HOOK.exec(path.split("?")[0]!);
    const done = (status: number, body = "", type = "text/xml") => { res.writeHead(status, body ? { "content-type": type } : {}); res.end(body); };
    try {
      if (req.method === "GET" && path === "/voice/health") return done(closing ? 503 : 200, JSON.stringify({ ok: !closing, calls: calls.size }), "application/json");
      if (req.method !== "POST" || !m) return done(404);
      let body = ""; for await (const c of req) { body += c; if (body.length > 65_536) return done(413); }
      // A full server says it is busy, so the caller hears an engaged tone and not silence.
      if (m[2] === "incoming" && (closing || calls.size + opening >= o.maxCalls)) return done(200, '<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="busy"/></Response>');
      const r = await twilioWebhook(m[1]!, m[2] as "incoming", path, Object.fromEntries(new URLSearchParams(body)), req.headers["x-twilio-signature"] as string | undefined, req.headers.host);
      done(r.status, r.body);
    } catch (e) { log("error", "voice webhook", { path: path.split("?")[0], error: (e as Error).message }); if (!res.headersSent) done(500); }
  });

  http.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => {});
    const refuse = (s: string) => { socket.end(`HTTP/1.1 ${s}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    try {
      const kind = ({ "/voice/browser": "browser", "/voice/twilio/stream": "twilio", "/voice/exotel": "exotel" } as Record<string, Kind>)[(req.url ?? "").split("?")[0]!];
      if (!kind) return refuse("404 Not Found");
      if (closing || calls.size + opening >= o.maxCalls) return refuse("503 Service Unavailable");
      const exotel = kind === "exotel" ? await exotelNumber(req) : null;
      if (kind === "exotel" && !exotel) return refuse("401 Unauthorized");
      wss.handleUpgrade(req, socket, head, (ws) => serve(ws, kind, exotel));
    } catch (e) { log("error", "voice upgrade", { error: (e as Error).message }); refuse("500 Internal Server Error"); }
  });

  function serve(ws: WebSocket, kind: Kind, exotel: { id: string; orgId: string } | null) {
    const w = wire(kind, ws); let call: CallSession | null = null, started = false, alive = true, heard = 0, since = 0;
    opening++; let waiting = true; const ready = () => { if (waiting) { waiting = false; opening--; } };
    const hello = setTimeout(() => { if (!started) ws.close(1008, "no start"); }, HELLO_MS);
    const beat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
    ws.on("pong", () => { alive = true; }); ws.on("error", () => {});
    ws.on("close", () => { clearTimeout(hello); clearInterval(beat); ready(); void call?.hangUp(); });
    const begin = async (s: { ticket?: string; sid?: string; from?: string; to?: string }) => {
      const c = exotel ? await exotelCall(exotel, s) : s.ticket ? await claimTicket(s.ticket) : null;
      if (!c) return ws.close(1008, "not allowed");
      let session: CallSession | null = null;
      try { session = await openCall(c.org_id, c.id, { ...w.link, close: () => ws.close(1000) }); }
      catch (e) { log("error", "could not open a call", { callId: c.id, error: (e as Error).message }); await failCall(c.org_id, c.id, "error").catch(() => {}); }
      if (!session) return ws.close(1011, "unavailable");
      call = session; calls.add(session); ready(); void session.closed.then(() => calls.delete(session!));
      since = Date.now(); session.start();
      // They hung up, or we began to shut down, while the call was being set up.
      if (ws.readyState !== ws.OPEN) void session.hangUp(); else if (closing) void session.end("shutdown");
    };
    ws.on("message", (d, binary) => {
      const m = w.read(d, binary);
      if (m?.start && !started) { started = true; begin(m.start).catch((e: Error) => { log("error", "voice start", { error: e.message }); ws.close(1011); }); }
      else if (m?.stop) void (call ? call.hangUp() : ws.close(1000));
      else if (m?.audio && call) {
        heard += m.audio.length / w.link.rate;
        // Real speech can't arrive faster than time passes. This stops someone from pouring in hours of audio.
        if (heard > ((Date.now() - since) / 1000) * 1.2 + 10) { log("error", "audio arrived too fast"); return ws.close(1008, "too fast"); }
        call.audio(m.audio);
      }
    });
  }
  return { http, active: () => calls.size, async close() { closing = true; await Promise.all([...calls].map((c) => c.end("shutdown"))); wss.clients.forEach((c) => c.close(1001)); await new Promise<void>((r) => http.close(() => r())); } };
}
