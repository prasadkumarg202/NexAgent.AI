import { z } from "zod";
import type { SignedIn } from "../api";
import { ApiError } from "../errors";
import { limit } from "../ratelimit";
import * as S from "../shared";
import * as V from "../services/voice";

export function voiceRoutes(user: SignedIn) {
  user("GET", "/orgs/:id/voice", "A customer's voice agents, numbers, consents and usable connections", undefined, (c, r) => V.overview(c.tx, r.params.id!));
  user("GET", "/orgs/:id/voice/calls", "Calls, newest first, by ?before", undefined, (c, r) => {
    const before = r.query.get("before") ?? undefined;
    if (before && !z.iso.datetime().safeParse(before).success) throw new ApiError(422, "invalid", "before must be a timestamp.");
    return V.calls(c.tx, r.params.id!, before);
  });
  user("GET", "/voice-calls/:id", "One call with its transcript", undefined, (c, r) => V.call(c.tx, r.params.id!));
  user("GET", "/agents/:id/voice", "An agent's voice settings", undefined, (c, r) => V.settings(c.tx, r.params.id!));
  user("PUT", "/agents/:id/voice", "Save an agent's voice settings", S.VoiceSettings, (c, r, b) => V.saveSettings(c, r.params.id!, b));
  user("POST", "/agents/:id/voice/browser-call", "Get a one-time ticket to call an agent from the browser", undefined, async (c, r) => { await limit("voice-browser", c.user.id, 60, 3600); return V.browserCall(c, r.params.id!); });
  user("GET", "/orgs/:id/voice/connections", "Speech and phone connections an account owns", undefined, (c, r) => V.connections(c.tx, r.params.id!));
  user("POST", "/orgs/:id/voice/connections", "Add a speech or phone connection", S.NewVoiceConnection, (c, r, b) => V.addConnection(c, r.params.id!, b));
  user("DELETE", "/voice-connections/:id", "Remove a connection", undefined, (c, r) => V.removeConnection(c, r.params.id!));
  user("POST", "/orgs/:id/voice/numbers", "Add a phone number that you already have", S.NewVoiceNumber, (c, r, b) => V.addNumber(c, r.params.id!, b));
  user("DELETE", "/voice-numbers/:id", "Remove a phone number", undefined, (c, r) => V.removeNumber(c, r.params.id!));
  user("POST", "/orgs/:id/voice/consents", "Record that someone agreed to be called", S.NewVoiceConsent, (c, r, b) => V.addConsent(c, r.params.id!, b));
  user("DELETE", "/voice-consents/:id", "Withdraw someone's consent", undefined, (c, r) => V.revokeConsent(c, r.params.id!));
  user("POST", "/orgs/:id/voice/calls", "Call someone who has agreed to it", S.NewOutboundCall, async (c, r, b) => { await limit("voice-outbound", r.params.id!, 60, 3600); return V.outboundCall(c, r.params.id!, b); });
}
