import { LEAD_SOURCES, spec, STAGES } from "@agentops/server/shared";
import { Status } from "../ui";
import { iconOf } from "./looks";
export interface Step { position: number; node_id: string; node_type: string; name: string | null; status: string; attempts: number; output: Record<string, unknown> | null; error: string | null }
const WORDS: Record<string, string> = { to: "To", text: "Text", would: "It would use", sent: "Sent", why: "Why not", people: "People told", subject: "Subject", result: "Result", count: "Items", until: "Waits until", decision: "Decision", note: "Note", status: "Status", body: "Answer", found: "Passages found", isNew: "New contact", changed: "Changed", startsAt: "Starts" };
const show = (v: unknown): string => (typeof v === "boolean" ? (v ? "Yes" : "No") : typeof v === "string" ? (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(v)) : v) : typeof v === "number" ? String(v) : JSON.stringify(v, null, 2));
const CHANNEL: Record<string, string> = { widget: "Website chat", whatsapp: "WhatsApp", email: "Email", voice: "Phone call" };
const HIDE = /^(test|leadId|contactId|conversationId|messageId|appointmentId|callId)$/;
function label(type: string, k: string) { const s = spec(type); return s?.gives.find(([g]) => g === k)?.[1] ?? WORDS[k] ?? k.replaceAll("_", " "); }
/** What each step did, in order. Used for tests and for real runs. */
export function Steps({ steps }: { steps: Step[] }) {
  return <ol className="divide-y divide-line">{steps.map((s) => {
    const Icon = iconOf(s.node_type), out = Object.entries(s.output ?? {}).filter(([k, v]) => !HIDE.test(k) && v !== "" && v !== null && !(k === "body" && JSON.stringify(v) === "{}")), would = out.find(([k]) => k === "would")?.[1] as Record<string, unknown> | undefined, plain = would ? [] : out;
    return <li key={s.position} className="px-5 py-3.5"><div className="flex items-start justify-between gap-3"><p className="flex min-w-0 items-center gap-2 font-medium"><Icon aria-hidden className="size-4 shrink-0 text-soft" /><span className="min-w-0 break-words">{s.name ?? spec(s.node_type)?.label ?? s.node_type}</span></p><Status value={`run_${s.status}`} /></div>
      {s.error && <p className="mt-1 text-sm text-bad">{s.error}{s.status === "waiting" && " It will be tried again."}</p>}{s.attempts > 1 && <p className="mt-1 text-sm text-soft">Tried {s.attempts} times.</p>}
      {would && <p className="mt-1 text-sm text-soft">Not really done, because this is a test. It would use:</p>}
      {(would ? Object.entries(would) : plain).length > 0 && <dl className="mt-2 space-y-1 text-sm">{(would ? Object.entries(would).map(([k, v]) => [spec(s.node_type)?.fields.find((f) => f.key === k)?.label ?? k, Array.isArray(v) && ["people", "bases"].includes(k) ? `${v.length} chosen` : v] as const) : plain.map(([k, v]) => [label(s.node_type, k), k === "channel" ? CHANNEL[String(v)] ?? v : k === "stage" || k === "from" ? STAGES[v as keyof typeof STAGES] ?? v : k === "source" ? LEAD_SOURCES[v as keyof typeof LEAD_SOURCES] ?? v : v] as const)).map(([k, v]) => <div key={k} className="sm:flex sm:gap-3"><dt className="shrink-0 text-soft sm:w-36">{k}</dt><dd className="max-h-56 min-w-0 flex-1 overflow-y-auto break-words whitespace-pre-wrap">{show(v)}</dd></div>)}</dl>}</li>;
  })}</ol>;
}
