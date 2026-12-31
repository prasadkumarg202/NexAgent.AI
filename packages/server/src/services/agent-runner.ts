// The one way to get a reply from an agent. Channels depend on this file's types, so change them with care.
export type Channel = "playground" | "widget" | "api" | "whatsapp" | "voice" | "email";
export interface AgentRequest {
  /** The customer, worked out on the server. */
  orgId: string; agentId: string;
  /** Null in the playground before anything is stored. */
  conversationId: string | null;
  /** The visitor's newest message. Usage is recorded once per messageId, so a repeat call is never charged twice. */
  messageId: string;
  channel: Channel;
  /** Oldest first, ending with the visitor's newest message. */
  history: { role: "user" | "assistant"; content: string }[];
  signal?: AbortSignal;
  /** Run the unpublished draft. Playground only, after a permission check. */
  draft?: boolean;
}
export interface AgentResult {
  /** answered: the model replied. fallback: every model failed or the account is over its limit, and text is the agent's own fallback message. failed: the agent isn't available. */
  status: "answered" | "fallback" | "failed";
  text: string;
  sources: { title: string; url?: string }[];
  handoff: { reason: string } | null;
  usage: { provider: string; model: string; inputTokens: number; outputTokens: number; costUsdMicros: number } | null;
  latencyMs: number;
}
export type AgentEvent = { type: "text"; text: string };

/** Yields text as it arrives and returns the full result. Needs no signed-in user and no open transaction. */
// eslint-disable-next-line require-yield
export async function* streamAgent(_req: AgentRequest): AsyncGenerator<AgentEvent, AgentResult> { throw new Error("agent runner is not built yet"); }

/** The same, waiting for the whole reply. */
export async function runAgent(req: AgentRequest): Promise<AgentResult> {
  const it = streamAgent(req);
  for (;;) { const n = await it.next(); if (n.done) return n.value; }
}
