// Talks to AI models. Every provider except Anthropic uses the same OpenAI-style interface.
import Anthropic from "@anthropic-ai/sdk";
import type { ProviderKind } from "../shared";

export interface ModelCall { kind: ProviderKind; baseUrl: string; key: string | null; model: string; system: string; messages: { role: "user" | "assistant"; content: string }[]; temperature: number; maxTokens: number }
export interface Usage { inputTokens: number; outputTokens: number }
/** reason is safe to show the account's own staff. It never holds a key. */
export class ModelError extends Error { constructor(public reason: "key" | "limit" | "missing" | "timeout" | "refused" | "cut_off" | "provider", message: string, public retryAfterSec?: number) { super(message); } }

// Some models think before they answer, and that counts towards the limit. The prompt keeps the visible reply short.
const THINKING_ROOM = 2000;
const guess = (n: number) => Math.ceil(n / 4);

function failure(status: number, retryAfter: string | null): ModelError {
  const wait = Number(retryAfter) || undefined;
  if (status === 401 || status === 403) return new ModelError("key", "The provider refused the API key.");
  if (status === 402) return new ModelError("limit", "The provider account has no credit.", 600);
  if (status === 429) return new ModelError("limit", "The provider's rate limit is reached.", wait ?? 60);
  if (status === 404) return new ModelError("missing", "The provider doesn't have this model any more.", 600);
  return new ModelError("provider", `The provider answered with error ${status}.`);
}

export async function* streamModel(c: ModelCall, signal: AbortSignal): AsyncGenerator<string, Usage> {
  return yield* c.kind === "anthropic" ? anthropic(c, signal) : openAi(c, signal);
}

async function* anthropic(c: ModelCall, signal: AbortSignal): AsyncGenerator<string, Usage> {
  const client = new Anthropic({ apiKey: c.key, authToken: null, baseURL: c.baseUrl, maxRetries: 0 });
  try {
    // No temperature: current Claude models reject it.
    const s = client.messages.stream({ model: c.model, max_tokens: c.maxTokens + THINKING_ROOM, system: c.system, messages: c.messages, output_config: { effort: "low" } }, { signal });
    for await (const e of s) if (e.type === "content_block_delta" && e.delta.type === "text_delta") yield e.delta.text;
    const m = await s.finalMessage();
    if (m.stop_reason === "refusal") throw new ModelError("refused", "The model declined to answer.");
    return { inputTokens: m.usage.input_tokens, outputTokens: m.usage.output_tokens };
  } catch (e) {
    if (e instanceof Anthropic.APIError && e.status) throw failure(e.status, e.headers?.get("retry-after") ?? null);
    throw e;
  }
}

async function* openAi(c: ModelCall, signal: AbortSignal): AsyncGenerator<string, Usage> {
  const body: Record<string, unknown> = {
    model: c.model, stream: true, stream_options: { include_usage: true }, temperature: c.temperature,
    messages: [{ role: "system", content: c.system }, ...c.messages],
    [c.kind === "openai" ? "max_completion_tokens" : "max_tokens"]: c.maxTokens + (c.kind === "ollama" ? 0 : THINKING_ROOM),
  };
  if (c.kind === "ollama") body.reasoning_effort = "none"; // thinking on a processor takes minutes
  else if (c.model.includes("gpt-oss")) body.reasoning_effort = "low";
  let r: Response;
  for (let tries = 0; ; tries++) {
    r = await fetch(`${c.baseUrl.replace(/\/+$/, "")}/chat/completions`, { method: "POST", signal, redirect: "error", headers: { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) }, body: JSON.stringify(body) });
    if (r.ok) break;
    const text = (await r.text()).slice(0, 2000);
    // Models differ in which options they accept. Drop the one it names and try once more.
    const odd = ["temperature", "reasoning_effort", "stream_options"].find((k) => k in body && text.includes(k));
    if (r.status === 400 && odd && tries < 3) { delete body[odd]; continue; }
    throw failure(r.status, r.headers.get("retry-after"));
  }
  let usage: Usage | undefined, out = 0, finish: string | null = null, buf = "";
  const decoder = new TextDecoder();
  for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(part, { stream: true });
    const lines = buf.split("\n"); buf = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith("data:")) continue;
      const data = l.slice(5).trim();
      if (data === "[DONE]") { finish ??= "stop"; continue; }
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw failure(Number(j.error.code) || 500, null);
      if (j.usage) usage = { inputTokens: j.usage.prompt_tokens ?? 0, outputTokens: j.usage.completion_tokens ?? 0 };
      const ch = j.choices?.[0];
      if (ch?.delta?.content) { out += ch.delta.content.length; yield ch.delta.content; }
      if (ch?.finish_reason) finish = ch.finish_reason;
    }
  }
  if (finish === "content_filter") throw new ModelError("refused", "The provider's filter stopped the reply.");
  if (!finish || finish === "error") throw new ModelError("cut_off", "The provider's reply was cut off.");
  return usage ?? { inputTokens: guess(c.system.length + c.messages.reduce((n, m) => n + m.content.length, 0)), outputTokens: guess(out) };
}

/** Checks a key and lists the models it can use. */
export async function checkProvider(kind: ProviderKind, baseUrl: string, key: string | null): Promise<string[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const get = async (path: string, headers: Record<string, string>) => {
    let r: Response;
    try { r = await fetch(base + path, { headers, redirect: "error", signal: AbortSignal.timeout(12_000) }); }
    catch { throw new ModelError("provider", "That provider can't be reached from this server."); }
    if (!r.ok) throw failure(r.status, null);
    return (await r.json().catch(() => { throw new ModelError("provider", "That address isn't an AI provider."); })) as any;
  };
  if (kind === "anthropic") {
    try { return (await new Anthropic({ apiKey: key, authToken: null, baseURL: base, maxRetries: 0, timeout: 12_000 }).models.list({ limit: 100 })).data.map((m) => m.id); }
    catch (e) { throw e instanceof Anthropic.APIError && e.status ? failure(e.status, null) : new ModelError("provider", "That provider can't be reached from this server."); }
  }
  const auth: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  if (kind === "openrouter") await get("/key", auth); // its model list needs no key, so it proves nothing
  const list = await get("/models", auth);
  if (!Array.isArray(list?.data)) throw new ModelError("provider", "That address isn't an AI provider.");
  return list.data.map((m: any) => String(m.id).replace(/^models\//, ""));
}
