"use client";
import type { ChatItem } from "@agentops/server/shared";
import { useCallback, useEffect, useRef, useState } from "react";

/** Calls onChange when the server says something changed. If the stream drops, it checks every few seconds instead. */
export function useLive(url: string | null, token: string | null, onChange: () => void) {
  const cb = useRef(onChange);
  useEffect(() => { cb.current = onChange; });
  useEffect(() => {
    if (!url) return;
    const stop = new AbortController();
    let live = false, fails = 0, timer: ReturnType<typeof setTimeout>;
    const check = () => { timer = setTimeout(() => { cb.current(); check(); }, live ? 30_000 : 5_000); };
    check();
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const r = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: stop.signal });
          if (!r.ok || !r.body) throw new Error();
          live = true; fails = 0;
          const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
          for (;;) { const { done, value } = await reader.read(); if (done) break; if (value.includes("data:")) cb.current(); }
        } catch {}
        live = false;
        if (!stop.signal.aborted) await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** fails++)));
      }
    })();
    return () => { stop.abort(); clearTimeout(timer); };
  }, [url, token]);
}

interface Outgoing { clientId: string; text: string; failed?: string }
/** One chat's messages: newest first load, then only what is new. Sent messages show at once and are matched by clientId. */
export function useChat<T extends { messages: ChatItem[] }>(get: (query: string) => Promise<T>, post: (m: { clientId: string; text: string }) => Promise<unknown>) {
  const [items, setItems] = useState<ChatItem[]>([]), [latest, setLatest] = useState<T | null>(null), [older, setOlder] = useState(false), [out, setOut] = useState<Outgoing[]>([]), [error, setError] = useState<Error | null>(null);
  const all = useRef<ChatItem[]>([]), busy = useRef(false), again = useRef(false), fns = useRef({ get, post });
  useEffect(() => { fns.current = { get, post }; });
  const merge = useCallback((more: ChatItem[]) => {
    if (!more.length) return;
    all.current = [...new Map([...all.current, ...more].map((m) => [m.id, m])).values()].sort((a, b) => a.seq - b.seq);
    setItems(all.current);
    setOut((o) => o.filter((x) => !all.current.some((m) => m.clientId === x.clientId)));
  }, []);
  const refresh = useCallback(async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    try {
      do {
        again.current = false;
        const last = all.current.at(-1)?.seq, r = await fns.current.get(last === undefined ? "" : `?after=${last}`);
        if (last === undefined) setOlder(r.messages.length === 50); else if (r.messages.length === 200) again.current = true;
        merge(r.messages); setLatest(r); setError(null);
      } while (again.current);
    } catch (e) { setError(e as Error); } finally { busy.current = false; }
  }, [merge]);
  const loadOlder = useCallback(async () => {
    const first = all.current[0]?.seq;
    if (first === undefined) return;
    try { const r = await fns.current.get(`?before=${first}`); setOlder(r.messages.length === 50); merge(r.messages); } catch (e) { setError(e as Error); }
  }, [merge]);
  const send = useCallback(async (text: string, retry?: string) => {
    const clientId = retry ?? crypto.randomUUID();
    setOut((o) => [...o.filter((x) => x.clientId !== clientId), { clientId, text }]);
    try { await fns.current.post({ clientId, text }); await refresh(); return true; }
    catch (e) { setOut((o) => o.map((x) => (x.clientId === clientId ? { ...x, failed: (e as Error).message } : x))); return false; }
  }, [refresh]);
  return { items, latest, out, older, error, refresh, loadOlder, send };
}
