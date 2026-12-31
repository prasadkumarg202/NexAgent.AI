"use client";
import type { AgentResult } from "@agentops/server";
import { useEffect, useRef, useState } from "react";
import { Button, cn, inputClass, Panel } from "./ui";

interface Msg { role: "user" | "assistant"; content: string; result?: AgentResult; error?: string; live?: boolean }
export function Playground({ agentId, greeting, versions, beforeSend }: { agentId: string; greeting: string; versions: { id: string; number: number }[]; beforeSend: () => Promise<boolean> }) {
  const [msgs, setMsgs] = useState<Msg[]>([]), [q, setQ] = useState(""), [version, setVersion] = useState(""), [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null), end = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = end.current?.parentElement; if (b) b.scrollTop = b.scrollHeight; }, [msgs]);
  useEffect(() => () => stop.current?.abort(), []);
  const last = (x: Partial<Msg> | ((m: Msg) => Partial<Msg>)) => setMsgs((all) => all.map((m, i) => (i === all.length - 1 ? { ...m, ...(typeof x === "function" ? x(m) : x) } : m)));

  async function send() {
    const content = q.trim();
    if (!content || busy) return;
    setBusy(true);
    if (!version && !(await beforeSend())) return setBusy(false);
    const history = [...msgs.filter((m) => m.content && !m.error), { role: "user" as const, content }];
    setQ(""); setMsgs([...msgs, { role: "user", content }, { role: "assistant", content: "", live: true }]);
    const ctl = (stop.current = new AbortController());
    try {
      const r = await fetch(`/api/v1/agents/${agentId}/test`, { method: "POST", signal: ctl.signal, body: JSON.stringify({ messages: history.slice(-49).map(({ role, content }) => ({ role, content })), ...(version ? { versionId: version } : {}) }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "Something went wrong. Try again.");
      const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader(); let buf = "", done = false;
      for (;;) {
        const n = await reader.read(); if (n.done) break;
        buf += n.value; const parts = buf.split("\n\n"); buf = parts.pop()!;
        for (const p of parts) {
          const e = JSON.parse(p.slice(6));
          if (e.type === "text") last((m) => ({ content: m.content + e.text }));
          else if (e.type === "done") { done = true; last({ content: e.result.text, result: e.result, live: false }); }
          else throw new Error(e.message);
        }
      }
      if (!done) throw new Error("The connection dropped. Try again.");
    } catch (e) { last(ctl.signal.aborted ? { live: false, error: "Stopped." } : { live: false, error: (e as Error).message }); }
    setBusy(false);
  }
  return <Panel title="Test it" action={<select aria-label="Version to test" value={version} onChange={(e) => { setVersion(e.target.value); setMsgs([]); }} className={cn(inputClass, "w-auto")}><option value="">Draft</option>{versions.map((v) => <option key={v.id} value={v.id}>Version {v.number}</option>)}</select>}>
    <div className="h-[26rem] space-y-4 overflow-y-auto overscroll-contain p-5" role="log" aria-label="Test conversation">
      {greeting && <Bubble mine={false}>{greeting}</Bubble>}
      {msgs.map((m, i) => <div key={i}>{(m.content || m.live) && <Bubble mine={m.role === "user"}>{m.content || <span className="text-soft">Thinking…</span>}</Bubble>}{m.error && <p role="alert" className="mt-1 text-sm text-bad">{m.error}</p>}{m.result && <Details r={m.result} />}</div>)}
      <div ref={end} />
    </div>
    <form className="flex gap-2 border-t border-line p-4" onSubmit={(e) => { e.preventDefault(); void send(); }}><input aria-label="Message" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask as a visitor" maxLength={8000} className={inputClass} />{busy ? <Button variant="outline" onClick={() => stop.current?.abort()}>Stop</Button> : <Button type="submit" disabled={!q.trim()}>Send</Button>}</form>
    <div className="flex items-center justify-between gap-2 px-4 pb-3 text-sm text-soft"><span>Each test reply counts as one message.</span>{msgs.length > 0 && !busy && <Button variant="quiet" onClick={() => setMsgs([])}>Clear</Button>}</div>
  </Panel>;
}
const Bubble = ({ mine, children }: { mine: boolean; children: React.ReactNode }) => <div className={cn("w-fit max-w-[88%] rounded-lg px-3.5 py-2 break-words whitespace-pre-wrap", mine ? "ml-auto bg-brand text-on-brand" : "bg-paper")}>{children}</div>;
function Details({ r }: { r: AgentResult }) {
  const t = r.trace, secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return <div className="mt-1.5 space-y-1 text-sm text-soft">
    {r.sources.length > 0 && <p>From {r.sources.map((s, i) => <span key={i}>{i > 0 && ", "}{s.url ? <a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : s.title}</span>)}</p>}
    {r.handoff && <p className="font-medium text-warn">Would pass to your team: {r.handoff.reason}</p>}
    {t?.note && <p className="font-medium text-warn">{t.note}</p>}
    <details><summary className="cursor-pointer">{r.usage ? <span className="num">{secs(r.latencyMs)}, {(r.usage.inputTokens + r.usage.outputTokens).toLocaleString("en")} tokens</span> : "What happened"}</summary>
      <div className="mt-2 space-y-3 border-l-2 border-line pl-3">
        {t?.attempts.map((a, i) => <p key={i} className="break-words"><span className="font-medium text-ink">{a.model}</span> ({a.provider}) {a.error ? <span className="text-bad">{a.error}</span> : "answered"} <span className="num">in {secs(a.ms)}</span></p>)}
        {r.usage && <p className="num">Read {r.usage.inputTokens.toLocaleString("en")} tokens, wrote {r.usage.outputTokens.toLocaleString("en")}</p>}
        {t && t.knowledge.length > 0 && <div><p className="font-medium text-ink">Knowledge it was given{t.wordsOnly ? " (matched by words only)" : ""}</p>{t.knowledge.map((k, i) => <details key={k.id} className="mt-1"><summary className="cursor-pointer">[{i + 1}] {k.title}</summary><p className="mt-1 whitespace-pre-wrap">{k.content}</p></details>)}</div>}
      </div></details>
  </div>;
}
