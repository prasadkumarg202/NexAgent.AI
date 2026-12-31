"use client";
import type { ChatItem, ConversationStatus } from "@agentops/server/shared";
import type { widget } from "@agentops/server";
import { FileText, Paperclip, SendHorizontal, UserRound, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { words, type Lang } from "@/lib/chat-words";
import { useChat, useLive } from "@/lib/live";
import { Button, cn, inputClass } from "../ui";
import { RichText } from "./rich-text";

type Config = widget.PublicConfig;
interface State { messages: ChatItem[]; status: ConversationStatus; typing: boolean }
class Refused extends Error { constructor(public status: number, message: string, public fields?: Record<string, string>) { super(message); } }

// Browsers can block storage inside a frame. The chat then lasts until the page is closed.
const keep = (k: string, v?: string | null) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} return null; };
const framed = () => window.parent !== window;
const toPage = (m: object) => { if (framed()) window.parent.postMessage(m, "*"); };

export function VisitorChat({ config: c, lang }: { config: Config; lang: Lang }) {
  const w = words(lang), key = `chat:${c.agentId}`, base = `/api/v1/widget/${c.agentId}`;
  const token = useRef<string | null>(null), starting = useRef<Promise<void> | null>(null);
  const [ready, setReady] = useState(false), [hasToken, setHasToken] = useState<string | null>(null), [inFrame, setInFrame] = useState(false), [problem, setProblem] = useState("");
  // While the chat is closed, the newest message the visitor had seen. Null while it is open.
  const seenTo = useRef<number | null>(null), newest = useRef(0);
  const needsForm = [c.askName, c.askEmail, c.askPhone].some((a) => a !== "off");

  const call = useCallback(async (method: string, path: string, body?: BodyInit) => {
    const r = await fetch(base + path, { method, body, headers: token.current ? { authorization: `Bearer ${token.current}` } : {} });
    if (r.ok) return r;
    const e = (await r.json().catch(() => null))?.error;
    if (r.status === 401) { token.current = null; keep(key, null); setHasToken(null); }
    throw new Refused(r.status, e?.message ?? w.offline, e?.fields);
  }, [base, key, w]);
  const begin = useCallback((details: object = {}) => {
    if (token.current) return Promise.resolve();
    return (starting.current ??= (async () => {
      const page = new URLSearchParams(location.hash.slice(1)).get("page");
      const t = (await (await call("POST", "/visitors", JSON.stringify({ ...details, language: lang, pageUrl: page }))).json()).token as string;
      token.current = t; keep(key, t); setHasToken(t);
    })().finally(() => { starting.current = null; }));
  }, [call, key, lang]);

  const chat = useChat<State>(async (q) => (token.current ? (await call("GET", "/messages" + q)).json() : { messages: [], status: "ai", typing: false }), async (m) => { await begin(); await call("POST", "/messages", JSON.stringify(m)); });
  const { refresh } = chat;
  useEffect(() => {
    const t = keep(key);
    token.current = t;
    const id = requestAnimationFrame(() => { setHasToken(t); setInFrame(framed()); void refresh().then(() => setReady(true)); });
    const hear = (e: MessageEvent) => { if (e.source === window.parent && e.data?.chat) { if (e.data.chat === "opened") { seenTo.current = null; input.current?.focus(); } else seenTo.current ??= newest.current; } };
    window.addEventListener("message", hear); toPage({ chat: "ready" });
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") toPage({ chat: "close" }); };
    window.addEventListener("keydown", esc);
    return () => { cancelAnimationFrame(id); window.removeEventListener("message", hear); window.removeEventListener("keydown", esc); };
  }, [key, refresh]);
  useLive(hasToken ? `${base}/events` : null, hasToken, refresh);

  // Counts replies that arrive while the chat is closed, for the badge on the button.
  useEffect(() => {
    newest.current = chat.items.at(-1)?.seq ?? 0;
    const from = seenTo.current;
    if (from !== null) toPage({ chat: "unread", count: chat.items.filter((m) => m.seq > from && (m.role === "agent" || m.role === "staff")).length });
  }, [chat.items]);

  const status = chat.latest?.status ?? "ai", typing = (chat.latest?.typing ?? false) || (chat.out.some((o) => !o.failed) && status !== "human");
  const input = useRef<HTMLTextAreaElement>(null), log = useRef<HTMLDivElement>(null), stick = useRef(true), [text, setText] = useState(""), file = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { const el = log.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [chat.items, chat.out, typing]);
  const submit = () => { const t = text.trim(); if (!t) return; stick.current = true; setProblem(""); setText(""); void chat.send(t); input.current?.focus(); };
  const act = async (fn: () => Promise<unknown>) => { setProblem(""); try { await fn(); await refresh(); } catch (e) { setProblem((e as Error).message || w.offline); } };
  const upload = (f: File) => act(async () => { if (f.size > 5242880) throw new Error(w.tooBig); await begin(); await call("POST", `/files?name=${encodeURIComponent(f.name)}&clientId=${crypto.randomUUID()}`, f); });
  const staff = chat.items.findLast((m) => m.role === "staff" || m.content === "staff_joined")?.author;
  const formFirst = ready && needsForm && !hasToken;
  const gone = chat.error instanceof Refused && chat.error.status === 404;

  return <main className="flex h-dvh flex-col bg-card text-[15px]">
    <header className="flex min-h-16 shrink-0 items-center gap-3 bg-brand px-4 text-on-brand">
      {c.avatarUrl && <img src={c.avatarUrl} alt="" className="size-9 rounded-full object-cover" />}
      <div className="min-w-0 flex-1"><h1 className="truncate font-semibold">{c.title}</h1><p className="truncate text-sm">{status === "human" ? (staff ?? w.team) : w.assistant}</p></div>
      {inFrame && <button type="button" aria-label={w.close} onClick={() => toPage({ chat: "close" })} className="grid size-11 shrink-0 place-items-center rounded-md"><X aria-hidden /></button>}
    </header>
    <div ref={log} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }} className="flex-1 overflow-y-auto px-4 py-4" tabIndex={0} aria-label={c.title}>
      {chat.older && <p className="mb-3 text-center"><Button variant="quiet" onClick={() => { stick.current = false; void chat.loadOlder(); }}>{w.older}</Button></p>}
      <div role="log" aria-live="polite" className="space-y-3">
        {!chat.older && <Bubble who={w.assistant}><RichText text={c.welcomeMessage} /></Bubble>}
        {chat.items.map((m) => m.role === "system" ? <Note key={m.id} text={note(m, w)} /> : <Bubble key={m.id} mine={m.role === "visitor"} who={m.role === "visitor" ? w.you : m.role === "staff" ? (m.author ?? w.team) : w.assistant} show={m.role === "staff"}>
          {m.file ? <Attachment file={m.file} load={async () => (await call("GET", `/files/${m.file!.id}`)).blob()} /> : m.role === "agent" ? <RichText text={m.content} /> : <p className="whitespace-pre-wrap break-words">{m.content}</p>}
          {m.sources.some((s) => s.url) && <p className="mt-2 text-sm">{w.sources}: {m.sources.filter((s) => /^https?:\/\//.test(s.url ?? "")).map((s, i) => <span key={i}>{i > 0 && ", "}<a href={s.url} target="_blank" rel="noopener noreferrer" className="underline">{s.title}</a></span>)}</p>}
        </Bubble>)}
        {chat.out.map((o) => <Bubble key={o.clientId} mine who={w.you} faded={!o.failed} after={o.failed && <span role="alert" className="text-sm text-bad">{w.notSent} {o.failed} <button type="button" className="min-h-8 font-semibold underline" onClick={() => void chat.send(o.text, o.clientId)}>{w.retry}</button></span>}><p className="whitespace-pre-wrap break-words">{o.text}</p></Bubble>)}
        {typing && !gone && <Bubble who={w.assistant}><span className="flex h-6 items-center gap-1"><span className="sr-only">{w.typing}</span>{[0, 1, 2].map((i) => <span key={i} aria-hidden className="size-1.5 animate-pulse rounded-full bg-soft" style={{ animationDelay: `${i * 200}ms` }} />)}</span></Bubble>}
      </div>
    </div>
    {formFirst && !gone ? <Details c={c} w={w} begin={begin} /> : <div className="shrink-0 border-t border-line px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {(problem || chat.error) && <p role="alert" className="px-1 pb-2 text-sm text-bad">{problem || (chat.error instanceof Refused ? chat.error.message : w.offline)}</p>}
      {!gone && <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex items-end gap-1">
        {c.filesEnabled && <><input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} /><button type="button" aria-label={w.attach} onClick={() => file.current?.click()} className="grid size-11 shrink-0 place-items-center rounded-md text-soft hover:text-ink"><Paperclip aria-hidden className="size-5" /></button></>}
        <textarea ref={input} value={text} rows={1} maxLength={4000} aria-label={w.hint} placeholder={w.hint} enterKeyHint="send" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} className={cn(inputClass, "field-sizing-content max-h-32 min-h-11 resize-none sm:text-base")} />
        <button type="submit" aria-label={w.send} disabled={!text.trim()} className="grid size-11 shrink-0 place-items-center rounded-md bg-brand text-on-brand disabled:opacity-50"><SendHorizontal aria-hidden className="size-5" /></button>
      </form>}
      {!gone && ((c.handoffEnabled && status === "ai") || c.privacyUrl) && <div className="flex min-h-9 items-center justify-between gap-3 px-1 pt-1 text-sm text-soft">
        {c.handoffEnabled && status === "ai" ? <button type="button" className="inline-flex min-h-9 items-center gap-1.5 font-medium underline-offset-2 hover:underline" onClick={() => void act(async () => { await begin(); await call("POST", "/person"); })}><UserRound aria-hidden className="size-4" />{w.person}</button> : <span />}
        {c.privacyUrl && <a href={c.privacyUrl} target="_blank" rel="noopener noreferrer" className="underline">{w.privacy}</a>}
      </div>}
    </div>}
  </main>;
}
type W = ReturnType<typeof words>;
const note = (m: ChatItem, w: W) => ({ handoff_requested: w.waiting, staff_joined: w.joined.replace("{name}", m.author ?? w.team), staff_left: w.left, resolved: w.closed, ai_failed: w.failed })[m.content] ?? "";
const Note = ({ text }: { text: string }) => (text ? <p className="px-4 text-center text-sm text-balance text-soft">{text}</p> : null);
function Bubble({ mine, who, show, faded, after, children }: { mine?: boolean; who: string; show?: boolean; faded?: boolean; after?: React.ReactNode; children: React.ReactNode }) {
  return <div className={cn("flex flex-col", mine ? "items-end" : "items-start")}><span className={show ? "mb-0.5 text-sm text-soft" : "sr-only"}>{who}</span>
    <div className={cn("max-w-[86%] rounded-xl px-3.5 py-2.5", mine ? "bg-brand text-on-brand" : "bg-paper", faded && "opacity-70")}>{children}</div>{after}</div>;
}
function Attachment({ file, load }: { file: NonNullable<ChatItem["file"]>; load: () => Promise<Blob> }) {
  const [url, setUrl] = useState<string | null>(null), image = file.mime.startsWith("image/"), get = useRef(load);
  useEffect(() => {
    if (!image) return;
    let u: string | undefined, off = false;
    get.current().then((b) => { if (!off) setUrl((u = URL.createObjectURL(b))); }, () => {});
    return () => { off = true; if (u) URL.revokeObjectURL(u); };
  }, [image]);
  if (image && url) return <img src={url} alt={file.name} className="max-h-56 rounded-md" />;
  return <button type="button" className="inline-flex items-center gap-2 text-left break-all underline" onClick={async () => { const u = URL.createObjectURL(await get.current()), a = document.createElement("a"); a.href = u; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000); }}><FileText aria-hidden className="size-5 shrink-0" />{file.name}</button>;
}
function Details({ c, w, begin }: { c: Config; w: W; begin: (d: object) => Promise<void> }) {
  const id = useId(), [errors, setErrors] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false);
  const fields = ([["name", w.name, c.askName, "text", "name"], ["email", w.email, c.askEmail, "email", "email"], ["phone", w.phone, c.askPhone, "tel", "tel"]] as const).filter((f) => f[2] !== "off");
  return <form noValidate className="shrink-0 space-y-3 border-t border-line p-4" onSubmit={async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>, bad: Record<string, string> = {};
    for (const [k, , rule] of fields) if (rule === "required" && !v[k]?.trim()) bad[k] = w.needed;
    if (v.email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) bad.email = w.badEmail;
    setErrors(bad); if (Object.keys(bad).length) return;
    setBusy(true);
    try { await begin(v); } catch (x) { setErrors((x as Refused).fields ?? { _: (x as Error).message }); setBusy(false); }
  }}>
    {errors._ && <p role="alert" className="text-sm text-bad">{errors._}</p>}
    {fields.map(([k, label, rule, type, auto]) => <div key={k}><label htmlFor={id + k} className="mb-1 block text-sm font-medium">{label}{rule === "optional" && <span className="font-normal text-soft"> ({w.optional})</span>}</label><input id={id + k} name={k} type={type} autoComplete={auto} aria-invalid={!!errors[k] || undefined} aria-describedby={errors[k] ? id + k + "e" : undefined} className={cn(inputClass, "sm:text-base")} />{errors[k] && <p id={id + k + "e"} className="mt-1 text-sm text-bad">{errors[k]}</p>}</div>)}
    <Button type="submit" disabled={busy} className="min-h-11 w-full">{w.start}</Button>
    {c.privacyUrl && <p className="text-center text-sm text-soft"><a href={c.privacyUrl} target="_blank" rel="noopener noreferrer" className="underline">{w.privacy}</a></p>}
  </form>;
}
