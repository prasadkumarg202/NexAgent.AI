const REASONS: Record<string, string> = {
  caller_hung_up: "The caller hung up", caller_silent: "The caller went quiet", time_limit: "Reached the longest call allowed", agent_transfer: "Passed to a person", speech_error: "Listening or speaking failed", error: "Something went wrong", lost: "The connection was lost", shutdown: "The server restarted",
  agent_unavailable: "The agent couldn't answer", agent_not_published: "The agent isn't published", voice_off: "Voice is off for this agent", no_speech_service: "No speech provider is set up", voice_limit: "The plan's voice minutes are used up", no_subscription: "There is no active plan", no_connection: "The phone connection was removed",
  carrier_unreachable: "The phone company couldn't be reached", "carrier_no-answer": "Nobody picked up", carrier_busy: "The line was busy", carrier_canceled: "The call was cancelled", carrier_failed: "The phone company couldn't connect the call", carrier_completed: "It ended before the agent joined",
};
const EVENTS: Record<string, string> = { handoff_requested: "The agent asked for a person", ai_failed: "The agent couldn't answer" };
export const eventWords = (e: string) => EVENTS[e] ?? "The team changed this conversation";
export const reason = (r: string | null) => (!r ? "" : (REASONS[r] ?? (r.startsWith("carrier_error_") ? `The phone company refused the call (error ${r.slice(14)})` : "The call couldn't be taken")));
export const clock = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
