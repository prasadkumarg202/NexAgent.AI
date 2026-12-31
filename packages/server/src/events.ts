// Live updates. Events only say that something changed. The reader then fetches it through the
// normal API, so every byte of content still passes the usual access checks.
import type { Redis } from "ioredis";
import { redis } from "./ratelimit";

const g = globalThis as unknown as { __sub?: Redis; __listeners?: Map<string, Set<() => void>> };
const listeners = () => (g.__listeners ??= new Map());
export const orgChannel = (id: string) => `chat:org:${id}`;
export const visitorChannel = (id: string) => `chat:visitor:${id}`;

/** Never fails the caller: screens also check for news on a timer. */
export function publish(...channels: string[]) {
  for (const c of channels) redis().publish(c, "1").catch((e: Error) => console.error(JSON.stringify({ level: "error", msg: "publish", error: e.message })));
}
function subscriber() {
  if (!g.__sub) {
    g.__sub = redis().duplicate({ maxRetriesPerRequest: null });
    g.__sub.on("error", (e: Error) => console.error(JSON.stringify({ level: "error", msg: "redis subscriber", error: e.message })));
    g.__sub.on("message", (c: string) => { for (const fn of listeners().get(c) ?? []) fn(); });
  }
  return g.__sub;
}
function listen(channel: string, fn: () => void) {
  const all = listeners(), set = all.get(channel) ?? new Set();
  if (!set.size) { all.set(channel, set); void subscriber().subscribe(channel).catch(() => {}); }
  set.add(fn);
  return () => { set.delete(fn); if (!set.size && all.get(channel) === set) { all.delete(channel); void subscriber().unsubscribe(channel).catch(() => {}); } };
}

const LIFETIME = 5 * 60_000, BEAT = 20_000;
/** A server-sent event stream. It ends every few minutes, and the reader must pass the access check again to reopen it. */
export function eventStream(channel: string, signal: AbortSignal, lifetime = LIFETIME) {
  const enc = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(ctl) {
      const send = (s: string) => { try { ctl.enqueue(enc.encode(s)); } catch { stop(); } };
      const off = listen(channel, () => send("data: changed\n\n"));
      const beat = setInterval(() => send(": beat\n\n"), BEAT), end = setTimeout(() => stop(), lifetime);
      stop = () => { stop = () => {}; off(); clearInterval(beat); clearTimeout(end); try { ctl.close(); } catch {} };
      signal.addEventListener("abort", () => stop(), { once: true });
      send("data: ready\n\n");
    },
    cancel() { stop(); },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
export async function closeEvents() { g.__sub?.disconnect(); g.__sub = undefined; g.__listeners?.clear(); }
