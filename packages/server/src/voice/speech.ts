// Speech-to-text and text-to-speech providers behind one interface. Adding one means adding a case here.
import { readWav, wav } from "./audio";

export interface Clip { pcm: Int16Array; rate: number }
export interface Listener { name: string; transcribe(c: Clip, language: string, signal: AbortSignal): Promise<string> }
export interface Speaker { name: string; /** Longest text it takes at once. */ max: number; say(text: string, o: { language: string; voice: string; speed: number }, signal: AbortSignal): Promise<Clip> }

export const SPEECH_DEFAULTS = {
  builtin: { stt: "whisper", tts: "kokoro" },
  groq: { stt: "whisper-large-v3-turbo", tts: "canopylabs/orpheus-v1-english" },
  openai: { stt: "gpt-4o-mini-transcribe", tts: "gpt-4o-mini-tts" },
  sarvam: { stt: "saaras:v4", tts: "bulbul:v3" },
} as const;
export type SpeechKind = keyof typeof SPEECH_DEFAULTS;
// Fixed addresses: a customer can't point the server at an address of their choice.
const BASE = { groq: "https://api.groq.com/openai/v1", openai: "https://api.openai.com/v1", sarvam: "https://api.sarvam.ai" };

export interface SpeechSource { kind: SpeechKind; key?: string; model?: string | null; /** The built-in service's address. */ baseUrl?: string }

async function call(url: string, init: RequestInit, signal: AbortSignal, ms: number): Promise<Response> {
  const r = await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]), redirect: "error" });
  // The body can repeat the request, so only the status goes into logs.
  if (!r.ok) { await r.body?.cancel(); throw new Error(`speech provider answered ${r.status}`); }
  return r;
}
const base = (s: SpeechSource) => (s.kind === "builtin" ? s.baseUrl! : BASE[s.kind]);
const auth = (s: SpeechSource): Record<string, string> => (s.kind === "sarvam" ? { "api-subscription-key": s.key! } : s.key ? { authorization: `Bearer ${s.key}` } : {});
const region = (lang: string) => `${lang === "or" ? "od" : lang}-IN`;

export function listener(s: SpeechSource): Listener {
  const model = s.model || SPEECH_DEFAULTS[s.kind].stt;
  return { name: s.kind, async transcribe(c, language, signal) {
    const f = new FormData();
    f.set("file", new Blob([new Uint8Array(wav(c.pcm, c.rate))], { type: "audio/wav" }), "speech.wav"); f.set("model", model);
    if (s.kind === "sarvam") f.set("language_code", region(language));
    else { f.set("language", language); f.set("response_format", "json"); }
    const j = (await (await call(base(s) + (s.kind === "sarvam" ? "/speech-to-text" : "/audio/transcriptions"), { method: "POST", headers: auth(s), body: f }, signal, 20_000)).json()) as { text?: string; transcript?: string };
    const text = s.kind === "sarvam" ? j.transcript : j.text;
    if (typeof text !== "string") throw new Error("speech provider sent no transcript");
    return text.trim();
  } };
}
export function speaker(s: SpeechSource): Speaker {
  const model = s.model || SPEECH_DEFAULTS[s.kind].tts, headers = { ...auth(s), "content-type": "application/json" };
  return { name: s.kind, max: s.kind === "groq" ? 200 : 600, async say(text, o, signal) {
    if (s.kind === "sarvam") {
      const r = await call(base(s) + "/text-to-speech", { method: "POST", headers, body: JSON.stringify({ text, language_code: region(o.language), model, speaker: o.voice, pace: o.speed, speech_sample_rate: 24000 }) }, signal, 20_000);
      const a = ((await r.json()) as { audios?: string[] }).audios?.[0];
      if (!a) throw new Error("speech provider sent no audio");
      return readWav(Buffer.from(a, "base64"));
    }
    const r = await call(base(s) + "/audio/speech", { method: "POST", headers, body: JSON.stringify({ model, input: text, voice: o.voice, response_format: "wav", ...(s.kind === "groq" ? {} : { speed: o.speed }), ...(s.kind === "builtin" ? { lang_code: o.language } : {}) }) }, signal, 20_000);
    return readWav(Buffer.from(await r.arrayBuffer()));
  } };
}

/** Tries each in turn. A cancelled call isn't a failure, so it doesn't move on. */
export async function firstWorking<P extends { name: string }, T>(list: P[], signal: AbortSignal, use: (p: P) => Promise<T>, failed: (name: string, e: Error) => void): Promise<T> {
  let last: Error | undefined;
  for (const p of list) { try { return await use(p); } catch (e) { if (signal.aborted) throw e; failed(p.name, last = e as Error); } }
  throw last ?? new Error("no speech provider");
}
