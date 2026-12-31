"use client";
import type { ChatItem, ConversationStatus } from "@agentops/server/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FileText } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useChat, useLive } from "@/lib/live";
import { ChatTemplate } from "../channels";
import { Confirm } from "../form";
import { Button, cn, inputClass } from "../ui";
import { RichText } from "./rich-text";

type Priority = "low" | "normal" | "high" | "urgent";
interface Row { id: string; status: ConversationStatus; priority: Priority; channel: string; assigned_to: string | null; assignee: string | null; last_message_at: string; last_message_preview: string; last_message_role: string | null; agent: string; visitor: string | null; email: string | null; phone: string | null; draft: boolean; waiting_since: string | null }
interface List { items: Row[]; more: boolean; counts: { open: number; waiting: number; mine: number; ai: number; drafts: number } }
interface Detail { id: string; status: ConversationStatus; priority: Priority; channel: string; assigned_to: string | null; assignee: string | null; created_at: string; agent: string; visitor: string | null; email: string | null; phone: string | null; language: string | null; page_url: string | null; typing: boolean;
  notes: { id: string; body: string; created_at: string; author: string | null }[]; handoff: { requested_by: string; reason: string; requested_at: string } | null; others: { id: string; status: string; created_at: string; last_message_preview: string }[]; people: { id: string; name: string }[];
  /** These come only with WhatsApp and email. */
  link?: { connection_id: string; connection_on: boolean; window_ends: string | null; opted_out: boolean } | null; draft?: { id: string; body: string } | null; deliveries?: { message_id: string; status: string; error: string | null }[]; subject?: string | null; triage?: { category: string; urgent: boolean; summary: string } | null; ticket?: { id: string; number: number; status: string } | null }
const SENT: Record<string, string> = { queued: "Sending", sending: "Sending", sent: "Sent", delivered: "Delivered", read: "Read" };
const TOPIC: Record<string, string> = { question: "Question", support: "Support", complaint: "Complaint", sales: "Sales", spam: "Spam", other: "Other", unsorted: "Not sorted" };
const VIEWS = [["open", "Open"], ["waiting", "Waiting"], ["drafts", "To approve"], ["mine", "Mine"], ["ai", "With AI"], ["resolved", "Closed"]] as const;
const STATE: Record<ConversationStatus, [string, string]> = { waiting: ["Waiting for a person", "bg-warn-bg text-warn"], human: ["With a person", "bg-tint text-ink"], ai: ["With AI", "bg-line text-soft"], resolved: ["Closed", "bg-line text-soft"] };
const CHANNEL: Record<string, string> = { widget: "Website", whatsapp: "WhatsApp", voice: "Voice", email: "Email", api: "API" };
const Tag = ({ s }: { s: ConversationStatus }) => <span className={cn("inline-block rounded px-2 py-0.5 text-sm font-medium whitespace-nowrap", STATE[s][1])}>{STATE[s][0]}</span>;
const called = (r: { visitor: string | null; email: string | null; phone: string | null; id: string }) => r.visitor ?? r.email ?? r.phone ?? `Visitor ${r.id.slice(0, 4)}`;
const clock = (d: string) => { const t = new Date(d), today = t.toDateString() === new Date().toDateString(); return new Intl.DateTimeFormat("en-IN", today ? { timeStyle: "short" } : { dateStyle: "medium" }).format(t); };
const full = (d: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(d));

export function InboxScreen({ orgId, me, canReply, canDelete }: { orgId: string; me: string; canReply: boolean; canDelete: boolean }) {
  const params = useSearchParams(), router = useRouter(), qc = useQueryClient();
  const id = params.get("c"), view = VIEWS.find(([v]) => v === params.get("view"))?.[0] ?? "open";
  const [q, setQ] = useState(""), [search, setSearch] = useState(""), [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setSearch(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const go = useCallback((n: { c?: string | null; view?: string }) => { const p = new URLSearchParams(params); for (const [k, v] of Object.entries(n)) { if (v) p.set(k, v); else p.delete(k); } router.push(`?${p}`, { scroll: false }); }, [params, router]);
  const list = useQuery({ queryKey: ["inbox", orgId, view, search, page], queryFn: () => api<List>("GET", `/orgs/${orgId}/conversations?view=${view}&page=${page}&q=${encodeURIComponent(search)}`), placeholderData: keepPreviousData });
  const [pulse, setPulse] = useState(0);
  useLive(`/api/v1/orgs/${orgId}/conversations/events`, null, () => { setPulse((n) => n + 1); void qc.invalidateQueries({ queryKey: ["inbox", orgId] }); void qc.invalidateQueries({ queryKey: ["chat"] }); });
  const waiting = list.data?.counts.waiting ?? 0;
  useEffect(() => { const old = document.title.replace(/^\(\d+\) /, ""); document.title = waiting ? `(${waiting}) ${old}` : old; return () => { document.title = old; }; }, [waiting]);

  return <><div className={cn("mb-4 flex flex-wrap items-end justify-between gap-3", id && "hidden lg:flex")}><h1 className="text-2xl font-semibold">Inbox</h1><p role="status" className="text-soft">{waiting ? `${waiting} ${waiting === 1 ? "person is" : "people are"} waiting for an answer from your team` : ""}</p></div>
    <div className="overflow-hidden rounded-lg border border-line bg-card lg:grid lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[19rem_1fr]">
      <section aria-label="Chats" className={cn("min-h-0 flex-col border-line lg:flex lg:border-r", id ? "hidden" : "flex")}>
        <div className="space-y-2 border-b border-line p-3">
          <input type="search" aria-label="Search chats" placeholder="Search name, email, phone or message" value={q} onChange={(e) => setQ(e.target.value)} className={inputClass} />
          <div role="group" aria-label="Filter" className="flex flex-wrap gap-1">{VIEWS.map(([v, l]) => { const n = v === "resolved" ? undefined : list.data?.counts[v]; return <button key={v} type="button" aria-pressed={view === v} onClick={() => { setPage(1); go({ view: v, c: null }); }} className={cn("min-h-9 rounded-md px-2.5 text-sm font-medium", view === v ? "bg-tint text-ink" : "text-soft hover:bg-paper")}>{l}{n ? <span className="num ml-1.5">{n}</span> : null}</button>; })}</div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {list.error ? <p role="alert" className="p-5 text-bad">{list.error.message}</p> : !list.data ? <p className="p-5 text-soft">Loading chats…</p> : !list.data.items.length ? <p className="p-5 text-soft">{search ? "No chats match your search." : view === "open" ? "No open chats. New ones appear here as visitors write." : "Nothing here."}</p>
            : <ul className="divide-y divide-line">{list.data.items.map((r) => <li key={r.id}><button type="button" aria-current={r.id === id ? "true" : undefined} onClick={() => go({ c: r.id })} className={cn("block w-full px-4 py-3 text-left hover:bg-paper", r.id === id && "bg-tint hover:bg-tint")}>
              <span className="flex items-baseline justify-between gap-2"><span className="truncate font-medium">{called(r)}</span><time className="num shrink-0 text-sm text-soft" dateTime={r.last_message_at}>{clock(r.last_message_at)}</time></span>
              <span className="block truncate text-sm text-soft">{r.last_message_role && r.last_message_role !== "visitor" ? (r.last_message_role === "agent" ? "AI: " : "Team: ") : ""}{r.last_message_preview || "No messages yet"}</span>
              <span className="mt-1.5 flex flex-wrap items-center gap-1.5">{r.status === "human" ? <span className="rounded bg-tint px-2 py-0.5 text-sm font-medium">{r.assigned_to === me ? "You" : r.assignee ?? "Your provider"}</span> : <Tag s={r.status} />}{(r.priority === "high" || r.priority === "urgent") && <span className="rounded bg-bad-bg px-2 py-0.5 text-sm font-medium text-bad">{r.priority === "high" ? "High" : "Urgent"}</span>}{r.draft && <span className="rounded bg-warn-bg px-2 py-0.5 text-sm font-medium text-warn">To approve</span>}{r.channel !== "widget" && <span className="text-sm text-soft">{CHANNEL[r.channel] ?? r.channel}</span>}</span>
            </button></li>)}</ul>}
          {(page > 1 || list.data?.more) && <div className="flex justify-between p-3"><Button variant="quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button><Button variant="quiet" disabled={!list.data?.more} onClick={() => setPage(page + 1)}>Older</Button></div>}
        </div>
      </section>
      {id ? <Chat key={id} id={id} me={me} pulse={pulse} canReply={canReply} canDelete={canDelete} open={(c) => go({ c })} /> : <p className="hidden place-content-center text-soft lg:grid">Choose a chat to read it.</p>}
    </div></>;
}

function Chat({ id, me, pulse, canReply, canDelete, open }: { id: string; me: string; pulse: number; canReply: boolean; canDelete: boolean; open: (id: string | null) => void }) {
  const qc = useQueryClient(), base = `/conversations/${id}`;
  const detail = useQuery({ queryKey: ["chat", id], queryFn: () => api<Detail>("GET", base), retry: false }), d = detail.data;
  const chat = useChat(async (q) => ({ messages: await api<ChatItem[]>("GET", `${base}/messages${q}`) }), (m) => api("POST", `${base}/messages`, m)), { refresh } = chat;
  useEffect(() => { void refresh(); }, [refresh, pulse]);
  const act = useMutation({ mutationFn: ([method, path, body]: [string, string, unknown?]) => api(method, /^\/(drafts|messages)\//.test(path) ? path : base + path, body), onError: (e) => toast.error(e.message), onSettled: () => { void qc.invalidateQueries({ queryKey: ["chat", id] }); void qc.invalidateQueries({ queryKey: ["inbox"] }); void refresh(); } });
  const log = useRef<HTMLDivElement>(null), stick = useRef(true), box = useRef<HTMLTextAreaElement>(null), [text, setText] = useState(""), [info, setInfo] = useState(false), [tpl, setTpl] = useState(false), [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  useLayoutEffect(() => { const el = log.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [chat.items, chat.out, d?.typing]);
  if (detail.error) return <div className="p-6"><p role="alert">{detail.error.message}</p><Button variant="outline" className="mt-3" onClick={() => open(null)}>Back to the inbox</Button></div>;
  if (!d) return <p className="p-6 text-soft">Loading the chat…</p>;
  const take = () => act.mutate(["POST", "/take-over", { from: d.assigned_to }], { onSuccess: () => setTimeout(() => box.current?.focus(), 100) });
  const send = () => { const t = text.trim(); if (!t) return; stick.current = true; setText(""); void chat.send(t); };
  const mine = d.status === "human" && d.assigned_to === me;
  const closed = d.channel === "whatsapp" && (!d.link?.window_ends || Date.parse(d.link.window_ends) < now), blocked = !d.link ? null : d.link.opted_out ? "This person wrote STOP, so they get no more messages. They can write START to change that." : !d.link.connection_on ? "This channel is turned off or removed, so replies can't be sent." : null;
  const reached = new Map(d.deliveries?.map((x) => [x.message_id, x]));
  return <section aria-label={`Chat with ${called(d)}`} className="flex h-[calc(100dvh-8rem)] min-h-0 min-w-0 flex-col lg:h-auto">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
      <button type="button" aria-label="Back to the inbox" onClick={() => open(null)} className="-ml-2 grid size-10 place-items-center lg:hidden"><ArrowLeft aria-hidden className="size-5" /></button>
      <div className="min-w-0 flex-1"><h2 className="truncate font-semibold">{called(d)}</h2><p className="truncate text-sm text-soft">{d.status === "human" ? (mine ? "You have this chat" : `${d.assignee ?? "Your provider"} has this chat`) : STATE[d.status][0]}, {d.agent}{d.subject ? `, ${d.subject}` : ""}</p></div>
      <div className="flex flex-wrap gap-2">
        {canReply && d.status !== "resolved" && (d.status === "human" || d.status === "waiting") && <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate(["POST", "/hand-back"])}>Give back to AI</Button>}
        {canReply && d.status !== "resolved" && <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate(["POST", "/resolve"])}>Close chat</Button>}
        <Button variant="quiet" aria-expanded={info} onClick={() => setInfo(!info)}>{info ? "Hide details" : "Details"}</Button>
      </div>
    </header>
    <div className="flex min-h-0 flex-1">
      <div className={cn("min-w-0 flex-1 flex-col", info ? "hidden xl:flex" : "flex")}>
        {d.status === "waiting" && d.handoff && <p className="border-b border-line bg-warn-bg px-4 py-2 text-sm text-warn">{d.handoff.requested_by === "visitor" ? "The visitor asked for a person." : d.handoff.requested_by === "agent" ? `The AI asked for a person${d.handoff.reason ? `: ${d.handoff.reason}` : "."}` : d.handoff.reason}</p>}
        <div ref={log} tabIndex={0} aria-label="Messages" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }} className="flex-1 overflow-y-auto px-4 py-4">
          {chat.older && <p className="mb-3 text-center"><Button variant="quiet" onClick={() => { stick.current = false; void chat.loadOlder(); }}>Show earlier messages</Button></p>}
          {chat.error && <p role="alert" className="mb-3 text-sm text-bad">{chat.error.message}</p>}
          <div role="log" className="space-y-3">{chat.items.map((m) => m.role === "system" ? <p key={m.id} className="text-center text-sm text-soft">{event(m)}, {clock(m.createdAt)}</p> : <div key={m.id} className={cn("flex flex-col", m.role === "visitor" ? "items-start" : "items-end")}>
            <p className="mb-0.5 text-sm text-soft">{m.role === "visitor" ? called(d) : m.role === "agent" ? "AI" : m.author ?? "Team"} <time className="num" dateTime={m.createdAt} title={full(m.createdAt)}>{clock(m.createdAt)}</time></p>
            <div className={cn("max-w-[82%] rounded-xl px-3.5 py-2.5", m.role === "visitor" ? "bg-paper" : m.role === "agent" ? "border border-line" : "bg-tint")}>{m.file ? <FileLink id={id} file={m.file} /> : m.role === "agent" ? <RichText text={m.content} /> : <p className="break-words whitespace-pre-wrap">{m.content}</p>}
              {m.sources.length > 0 && <p className="mt-2 text-sm text-soft">From: {m.sources.map((s) => s.title).join(", ")}</p>}</div>
            {reached.has(m.id) && <Sent {...reached.get(m.id)!} retry={canReply && !blocked ? () => act.mutate(["POST", `/messages/${m.id}/retry`]) : undefined} />}
          </div>)}
            {chat.out.map((o) => <div key={o.clientId} className="flex flex-col items-end"><div className={cn("max-w-[82%] rounded-xl bg-tint px-3.5 py-2.5", !o.failed && "opacity-70")}><p className="break-words whitespace-pre-wrap">{o.text}</p></div>{o.failed && <p role="alert" className="text-sm text-bad">Not sent. {o.failed} <button type="button" className="min-h-8 font-semibold underline" onClick={() => void chat.send(o.text, o.clientId)}>Try again</button></p>}</div>)}
            {d.typing && <p className="text-right text-sm text-soft">The AI is writing a reply…</p>}</div>
        </div>
        {canReply && d.draft && <Draft key={d.draft.id} body={d.channel === "email" ? d.draft.body.replace(/\*\*(.+?)\*\*/g, "$1") : d.draft.body} busy={act.isPending} send={(t) => act.mutate(["POST", `/drafts/${d.draft!.id}/approve`, { text: t }])} drop={() => act.mutate(["POST", `/drafts/${d.draft!.id}/reject`])} />}
        {canReply && <div className="border-t border-line p-3">{blocked && d.status !== "resolved" ? <p className="text-sm text-soft">{blocked}</p> : closed && d.link && d.status !== "resolved" ? <div className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-soft">More than 24 hours have passed since this person wrote, so WhatsApp only allows an approved template.</p><Button variant="outline" aria-expanded={tpl} onClick={() => setTpl(!tpl)}>{tpl ? "Cancel" : "Use a template"}</Button></div>{tpl && <ChatTemplate connectionId={d.link.connection_id} conversationId={id} onDone={() => { setTpl(false); stick.current = true; void refresh(); void qc.invalidateQueries({ queryKey: ["chat", id] }); }} />}</div>
          : d.status === "human" ? <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex items-end gap-2"><textarea ref={box} value={text} rows={2} maxLength={4000} aria-label="Your reply" placeholder={mine ? "Write a reply" : `Reply alongside ${d.assignee ?? "your provider"}`} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} className={cn(inputClass, "field-sizing-content max-h-40 resize-none")} /><Button type="submit" disabled={!text.trim()}>Send</Button></form>
          : <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-soft">{d.status === "resolved" ? "This chat is closed. Take it over to write again." : d.draft ? "Approve the draft, or take over to write your own reply." : "The AI is answering. Take over to reply yourself."}</p><Button disabled={act.isPending} onClick={take}>Take over</Button></div>}</div>}
      </div>
      {info && <Details d={d} me={me} canReply={canReply} canDelete={canDelete} act={(...a) => act.mutate(a)} open={open} />}
    </div>
  </section>;
}
const event = (m: ChatItem) => ({ handoff_requested: "A person was asked for", staff_joined: `${m.author ?? "Someone"} took over`, staff_left: `${m.author ?? "Someone"} gave the chat back to the AI`, resolved: `${m.author ?? "Someone"} closed the chat`, ai_failed: "The AI couldn't reply", draft_ready: "The AI wrote a draft for you to approve", opted_out: "They wrote STOP, so they get no more messages", marked_spam: "The AI closed this as spam" })[m.content] ?? m.content;
function Sent({ status, error, retry }: { status: string; error: string | null; retry?: () => void }) {
  return status === "failed" ? <p className="max-w-[82%] text-right text-sm text-bad">Not delivered. {error} {retry && <button type="button" className="min-h-8 font-semibold underline" onClick={retry}>Try again</button>}</p> : <p className="text-sm text-soft">{SENT[status] ?? status}</p>;
}
function Draft({ body, busy, send, drop }: { body: string; busy: boolean; send: (text: string) => void; drop: () => void }) {
  const [t, setT] = useState(body);
  return <form aria-label="AI draft" className="space-y-2 border-t border-line bg-warn-bg/50 p-3" onSubmit={(e) => { e.preventDefault(); send(t.trim()); }}><label className="block text-sm font-medium">The AI wrote this. Nothing is sent until you approve it.<textarea value={t} rows={4} maxLength={4000} onChange={(e) => setT(e.target.value)} className={cn(inputClass, "field-sizing-content mt-1 max-h-60 min-h-24 font-normal")} /></label>
    <div className="flex justify-end gap-2"><Button variant="quiet" disabled={busy} onClick={drop}>Don&apos;t send</Button><Button type="submit" disabled={busy || !t.trim()}>Approve and send</Button></div></form>;
}
function NewTicket({ subject, open }: { subject: string; open: (b: unknown) => void }) {
  const [s, setS] = useState(subject), [c, setC] = useState("support"), [show, setShow] = useState(false);
  if (!show) return <Button variant="outline" onClick={() => setShow(true)}>Open a ticket</Button>;
  return <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); open({ subject: s, category: c, priority: "normal" }); setShow(false); }}><input aria-label="Ticket subject" placeholder="What needs doing?" value={s} minLength={3} maxLength={300} required onChange={(e) => setS(e.target.value)} className={inputClass} /><select aria-label="Kind of ticket" value={c} onChange={(e) => setC(e.target.value)} className={inputClass}>{["question", "support", "complaint", "sales", "other"].map((k) => <option key={k} value={k}>{TOPIC[k]}</option>)}</select><Button type="submit" variant="outline">Open ticket</Button></form>;
}
function FileLink({ id, file }: { id: string; file: NonNullable<ChatItem["file"]> }) {
  const url = `/api/v1/conversations/${id}/files/${file.id}`;
  return <a href={url} target="_blank" rel="noopener" className="inline-flex items-center gap-2 break-all underline">{file.mime.startsWith("image/") ? <img src={url} alt={file.name} className="max-h-56 rounded-md" /> : <><FileText aria-hidden className="size-5 shrink-0" />{file.name}</>}</a>;
}
function Details({ d, me, canReply, canDelete, act, open }: { d: Detail; me: string; canReply: boolean; canDelete: boolean; act: (method: string, path: string, body?: unknown) => void; open: (id: string | null) => void }) {
  const [note, setNote] = useState("");
  const facts = ([["Email", d.email], ["Phone", d.phone], ["Page", d.page_url], ["Channel", CHANNEL[d.channel] ?? d.channel], ["Started", full(d.created_at)]] as const).filter(([, v]) => v);
  return <aside aria-label="Chat details" className="w-full shrink-0 space-y-5 overflow-y-auto p-4 xl:w-72 xl:border-l xl:border-line">
    <dl className="space-y-2 text-sm">{facts.map(([k, v]) => <div key={k}><dt className="text-soft">{k}</dt><dd className="font-medium break-all">{v}</dd></div>)}</dl>
    {canReply && <div className="space-y-3">
      <label className="block text-sm font-medium">Priority<select value={d.priority} onChange={(e) => act("PATCH", "", { priority: e.target.value })} className={cn(inputClass, "mt-1 font-normal")}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
      {d.status !== "resolved" && <label className="block text-sm font-medium">Assigned to<select value={d.assigned_to ?? ""} onChange={(e) => { if (e.target.value) act("PATCH", "", { assignedTo: e.target.value }); }} className={cn(inputClass, "mt-1 font-normal")}>{!d.people.some((p) => p.id === d.assigned_to) && <option value={d.assigned_to ?? ""}>{d.assigned_to ? "Your provider" : "Nobody"}</option>}{d.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === me ? " (you)" : ""}</option>)}</select></label>}
    </div>}
    {d.triage && d.triage.category !== "unsorted" && <div><h3 className="text-sm font-semibold">Sorted by AI</h3><p className="text-sm">{TOPIC[d.triage.category]}{d.triage.urgent && ", urgent"}{d.triage.summary && `: ${d.triage.summary}`}</p><p className="text-sm text-soft">This can be wrong.</p></div>}
    <div><h3 className="mb-1 text-sm font-semibold">Ticket</h3>{d.ticket && <p className="text-sm">#{d.ticket.number}, {{ open: "open", pending: "on hold", solved: "solved" }[d.ticket.status]}</p>}{canReply && (!d.ticket || d.ticket.status === "solved") ? <NewTicket subject={d.subject ?? ""} open={(b) => act("POST", "/ticket", b)} /> : !d.ticket && <p className="text-sm text-soft">None</p>}</div>
    <div><h3 className="text-sm font-semibold">Team notes</h3><p className="text-sm text-soft">Visitors never see these.</p>
      <ul className="mt-2 space-y-2">{d.notes.map((n) => <li key={n.id} className="rounded-md bg-paper p-2.5 text-sm"><p className="break-words whitespace-pre-wrap">{n.body}</p><p className="mt-1 text-soft">{n.author ?? "Your provider"}, {clock(n.created_at)}</p></li>)}</ul>
      {canReply && <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) { act("POST", "/notes", { body: note.trim() }); setNote(""); } }}><textarea aria-label="New note" rows={2} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} /><Button type="submit" variant="outline" disabled={!note.trim()}>Add note</Button></form>}</div>
    {d.others.length > 0 && <div><h3 className="text-sm font-semibold">Other chats with this visitor</h3><ul className="mt-1">{d.others.map((o) => <li key={o.id}><button type="button" className="min-h-9 w-full truncate text-left text-sm underline" onClick={() => open(o.id)}>{clock(o.created_at)}: {o.last_message_preview || "No messages"}</button></li>)}</ul></div>}
    {canDelete && <Confirm label="Delete chat" title="Delete this chat for good?" note="This erases its messages, files and notes, and the visitor's details if this is their only chat. It can't be undone." method="DELETE" url={`/conversations/${d.id}`} done="Chat deleted" />}
  </aside>;
}
