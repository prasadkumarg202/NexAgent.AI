"use client";
import { MAIL_PRESETS } from "@agentops/server/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { toast } from "sonner";
import { api, type CallError } from "@/lib/api";
import { box, Form, overlay } from "./form";
import { Button, cn, inputClass } from "./ui";

type Agents = { id: string; name: string }[];
const agentField = (agents: Agents, value?: string) => ({ name: "agentId", label: "Agent that answers", type: "select" as const, value: value ?? agents[0]?.id, options: agents.map((a) => [a.id, a.name] as [string, string]) });

export function MailboxForm({ orgId, back, agents }: { orgId: string; back: string; agents: Agents }) {
  const [kind, setKind] = useState<keyof typeof MAIL_PRESETS>("gmail"), p = MAIL_PRESETS[kind];
  return <div className="space-y-5">
    <label className="block text-sm font-medium">Email provider<select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className={cn(inputClass, "mt-1 font-normal")}>{Object.entries(MAIL_PRESETS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></label>
    <p className="rounded-md bg-tint px-3 py-2 text-sm">{p.help}</p>
    <Form key={kind} spec={{ schema: "NewMailbox", method: "POST", url: `/orgs/${orgId}/channels/email`, submit: "Check and connect", done: "Mailbox connected", next: `${back}/{id}`, fields: [
      { name: "name", label: "Name", value: "Support mailbox", hint: "People see this as the sender's name." }, agentField(agents),
      { name: "address", label: "Email address", type: "email" }, { name: "password", label: "Password or app password", type: "password", autoComplete: "new-password", hint: "Stored encrypted. Nobody can read it again here." },
      { name: "username", label: "Sign-in name", optional: true, hint: "Only if it differs from the email address." },
      { name: "imapHost", label: "Incoming server (IMAP)", value: p.imapHost, half: true }, { name: "smtpHost", label: "Outgoing server (SMTP)", value: p.smtpHost, half: true }, { name: "smtpPort", label: "Outgoing port", type: "select", value: String(p.smtpPort), options: [["465", "465 (usual)"], ["587", "587"]], half: true }] }} />
  </div>;
}

export interface Template { id: string; name: string; language: string; category: string; status: string; body: string; variables: string[]; unsupported: string | null }
/** Picks an approved template and fills in its blanks. */
export function TemplateForm({ templates, url, extra, submit, onDone }: { templates: Template[]; url: string; extra?: boolean; submit: string; onDone: (r: { conversationId: string }) => void }) {
  const usable = templates.filter((t) => t.status === "APPROVED" && !t.unsupported);
  const [id, setId] = useState(usable[0]?.id ?? ""), [params, setParams] = useState<string[]>([]), [to, setTo] = useState(""), [name, setName] = useState(""), [agreed, setAgreed] = useState(false), [clientId, setClientId] = useState(() => crypto.randomUUID());
  const t = usable.find((x) => x.id === id), values = t?.variables.map((_, i) => params[i] ?? "") ?? [];
  const m = useMutation({ mutationFn: () => api<{ conversationId: string }>("POST", url, { clientId, templateId: id, params: values, ...(extra ? { to, name, agreed } : {}) }), onSuccess: (r) => { toast.success("Message on its way"); setClientId(crypto.randomUUID()); setParams([]); onDone(r); } });
  if (!usable.length) return <p className="text-sm text-soft">There is no approved template yet. Someone who manages channels can send one to Meta for approval.</p>;
  let text = t?.body ?? ""; t?.variables.forEach((v, i) => { text = text.replaceAll(new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`, "g"), () => values[i]!.trim() || `[${v}]`); });
  const f = (m.error as CallError | null)?.fields ?? {};
  const err = (k: string) => f[k] && <span className="mt-1 block font-normal text-bad">{f[k]}</span>;
  return <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
    {m.error && <p role="alert" className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{m.error.message}</p>}
    {extra && <><label className="block text-sm font-medium">WhatsApp number<input value={to} onChange={(e) => setTo(e.target.value)} type="tel" placeholder="+91 98765 43210" className={cn(inputClass, "mt-1 font-normal")} />{err("to")}</label>
      <label className="block text-sm font-medium">Their name <span className="font-normal text-soft">(optional)</span><input value={name} onChange={(e) => setName(e.target.value)} className={cn(inputClass, "mt-1 font-normal")} /></label></>}
    <label className="block text-sm font-medium">Template<select value={id} onChange={(e) => { setId(e.target.value); setParams([]); }} className={cn(inputClass, "mt-1 font-normal")}>{usable.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.language})</option>)}</select></label>
    {t?.variables.map((v, i) => <label key={v} className="block text-sm font-medium">Blank {v}<input value={values[i]} maxLength={500} onChange={(e) => setParams(values.map((x, j) => (j === i ? e.target.value : x)))} className={cn(inputClass, "mt-1 font-normal")} /></label>)}
    <div><p className="text-sm font-medium">They will see</p><p className="mt-1 rounded-md bg-paper px-3 py-2 text-sm break-words whitespace-pre-wrap">{text}</p></div>
    {extra && <div><label className="flex items-start gap-2.5 text-sm"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-4.5 shrink-0 accent-(--brand)" />This person agreed to get WhatsApp messages from this business.</label><span className="text-sm">{err("agreed")}</span></div>}
    <Button type="submit" disabled={m.isPending || values.some((v) => !v.trim())} aria-busy={m.isPending}>{m.isPending ? "Sending…" : submit}</Button>
  </form>;
}
/** The same picker inside a chat, which only knows the connection. */
export function ChatTemplate({ connectionId, conversationId, onDone }: { connectionId: string; conversationId: string; onDone: () => void }) {
  const q = useQuery({ queryKey: ["channel", connectionId], queryFn: () => api<{ whatsapp: { templates: Template[] } }>("GET", `/channels/${connectionId}`), retry: false });
  if (q.error) return <p role="alert" className="text-sm text-bad">{q.error.message}</p>;
  return q.data ? <TemplateForm templates={q.data.whatsapp.templates} url={`/conversations/${conversationId}/template`} submit="Send template" onDone={onDone} /> : <p className="text-sm text-soft">Loading templates…</p>;
}
export function StartChat({ id, templates, inbox }: { id: string; templates: Template[]; inbox: string }) {
  const [open, setOpen] = useState(false), router = useRouter();
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild><Button>Message someone</Button></Dialog.Trigger><Dialog.Portal><Dialog.Overlay className={overlay} /><Dialog.Content className={box}>
    <Dialog.Title className="text-lg font-semibold">Message someone first</Dialog.Title><Dialog.Description className="mt-1 mb-5 text-sm text-soft">WhatsApp only lets a business write first with an approved template. Meta charges for each one delivered.</Dialog.Description>
    <TemplateForm extra templates={templates} url={`/channels/${id}/chats`} submit="Send" onDone={(r) => router.push(`${inbox}?c=${r.conversationId}`)} />
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
export function Copy({ label, value }: { label: string; value: string }) {
  return <div className="flex items-end gap-2"><label className="min-w-0 flex-1 text-sm font-medium">{label}<input readOnly value={value} onFocus={(e) => e.target.select()} className={cn(inputClass, "mt-1 font-mono font-normal")} /></label><Button variant="outline" aria-label={`Copy ${label.toLowerCase()}`} onClick={async () => { try { await navigator.clipboard.writeText(value); toast.success("Copied"); } catch { toast.error("Select the text and copy it by hand."); } }}>Copy</Button></div>;
}
export function TicketControls({ id, status, priority }: { id: string; status: string; priority: string }) {
  const router = useRouter(), m = useMutation({ mutationFn: (b: object) => api("PATCH", `/tickets/${id}`, b), onSuccess: () => router.refresh(), onError: (e) => { toast.error(e.message); router.refresh(); } }), c = cn(inputClass, "w-auto min-w-28");
  return <div className="flex gap-2"><select aria-label="Status" value={status} disabled={m.isPending} onChange={(e) => m.mutate({ status: e.target.value })} className={c}><option value="open">Open</option><option value="pending">On hold</option><option value="solved">Solved</option></select>
    <select aria-label="Priority" value={priority} disabled={m.isPending} onChange={(e) => m.mutate({ priority: e.target.value })} className={c}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></div>;
}
