import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export const cn = (...c: ClassValue[]) => twMerge(clsx(c));

export const button = cva("inline-flex items-center justify-center gap-2 rounded-md text-sm font-semibold whitespace-nowrap transition-colors disabled:opacity-55 min-h-10 px-4", {
  variants: { variant: {
    primary: "bg-brand text-on-brand hover:bg-[color-mix(in_oklab,var(--brand)_88%,black)]",
    outline: "border border-line bg-card hover:bg-paper",
    quiet: "text-soft hover:text-ink hover:bg-line/50 px-3",
    danger: "border border-bad/40 bg-card text-bad hover:bg-bad-bg",
  } }, defaultVariants: { variant: "primary" },
});
export type ButtonVariant = VariantProps<typeof button>["variant"];
export const Button = ({ variant, className, ...p }: React.ComponentProps<"button"> & { variant?: ButtonVariant }) => <button type="button" {...p} className={cn(button({ variant }), className)} />;
export const inputClass = "block w-full min-h-10 rounded-md border border-field bg-card px-3 py-2 text-base sm:text-sm aria-invalid:border-bad placeholder:text-soft";

export function PageHead({ title, note, children }: { title: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h1 className="text-2xl font-semibold break-words">{title}</h1>{note && <p className="mt-1 max-w-[65ch] text-soft">{note}</p>}</div>{children && <div className="flex flex-wrap items-center gap-2">{children}</div>}</div>;
}
export function Panel({ title, action, children, className }: { title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return <section className={cn("rounded-lg border border-line bg-card", className)}>{title && <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2"><h2 className="font-semibold">{title}</h2>{action}</div>}{children}</section>;
}
export const Empty = ({ title, children }: { title: string; children?: React.ReactNode }) => <div className="px-5 py-12 text-center"><p className="font-semibold">{title}</p>{children && <p className="mx-auto mt-1 max-w-[48ch] text-soft">{children}</p>}</div>;

/** One ruled strip of figures. The first is the one that matters, so it is larger. */
export function Figures({ items }: { items: { label: string; value: string | number; note?: string }[] }) {
  return <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">{items.map((f, i) =>
    <div key={f.label} className={cn("bg-card px-5 py-4", i === 0 && "col-span-2 lg:row-span-2 lg:flex lg:flex-col lg:justify-end")}><dt className="text-sm text-soft">{f.label}</dt><dd className={cn("num font-semibold", i === 0 ? "text-4xl" : "text-xl")}>{f.value}</dd>{f.note && <dd className="text-sm text-soft">{f.note}</dd>}</div>)}</dl>;
}
const TONES: Record<string, [string, string]> = {
  active: ["Active", "bg-good-bg text-good"], trialing: ["Trial", "bg-tint text-ink"], past_due: ["Payment due", "bg-warn-bg text-warn"], suspended: ["Suspended", "bg-bad-bg text-bad"],
  cancelled: ["Cancelled", "bg-line text-soft"], expired: ["Expired", "bg-bad-bg text-bad"], retired: ["Retired", "bg-line text-soft"], invited: ["Invited", "bg-tint text-ink"], link_expired: ["Invite expired", "bg-line text-soft"], draft: ["Draft", "bg-line text-soft"], published: ["Live", "bg-good-bg text-good"], paused: ["Paused", "bg-warn-bg text-warn"], queued: ["Waiting", "bg-tint text-ink"], processing: ["Reading", "bg-tint text-ink"], ready: ["Ready", "bg-good-bg text-good"], failed: ["Failed", "bg-bad-bg text-bad"], off: ["Off", "bg-line text-soft"], open: ["To pay", "bg-warn-bg text-warn"], overdue: ["Overdue", "bg-bad-bg text-bad"], paid: ["Paid", "bg-good-bg text-good"], void: ["Withdrawn", "bg-line text-soft"], pending: ["Waiting for DNS", "bg-warn-bg text-warn"], verified: ["Working", "bg-good-bg text-good"], stopped: ["Stopped", "bg-bad-bg text-bad"],
  asked: ["Waiting", "bg-warn-bg text-warn"], declined: ["Declined", "bg-line text-soft"],
  none: ["No plan", "bg-line text-soft"],
  voice_on: ["On", "bg-good-bg text-good"], voice_off: ["Off", "bg-line text-soft"], unpublished: ["Not published", "bg-warn-bg text-warn"],
  call_queued: ["Waiting", "bg-tint text-ink"], call_ringing: ["Ringing", "bg-tint text-ink"], call_in_progress: ["On the call", "bg-tint text-ink"], call_completed: ["Finished", "bg-good-bg text-good"], call_no_answer: ["No answer", "bg-line text-soft"], call_busy: ["Busy", "bg-line text-soft"], call_failed: ["Failed", "bg-bad-bg text-bad"], call_cancelled: ["Cancelled", "bg-line text-soft"],
  booked: ["Booked", "bg-tint text-ink"], completed: ["Done", "bg-good-bg text-good"], no_show: ["Didn't come", "bg-warn-bg text-warn"], late: ["Late", "bg-bad-bg text-bad"],
  run_queued: ["Starting", "bg-tint text-ink"], run_running: ["Running", "bg-tint text-ink"], run_waiting: ["Waiting", "bg-warn-bg text-warn"], run_completed: ["Finished", "bg-good-bg text-good"], run_failed: ["Failed", "bg-bad-bg text-bad"], run_cancelled: ["Stopped", "bg-line text-soft"],
  ask_pending: ["Needs an answer", "bg-warn-bg text-warn"], ask_approved: ["Approved", "bg-good-bg text-good"], ask_refused: ["Refused", "bg-bad-bg text-bad"], ask_expired: ["Ran out of time", "bg-line text-soft"], ask_cancelled: ["Withdrawn", "bg-line text-soft"],
  new: ["New lead", "bg-tint text-ink"], contacted: ["Contacted", "bg-tint text-ink"], qualified: ["Qualified", "bg-tint text-ink"], appointment: ["Appointment", "bg-tint text-ink"], converted: ["Converted", "bg-good-bg text-good"], lost: ["Lost", "bg-line text-soft"],
  live: ["Live", "bg-good-bg text-good"], chat_off: ["Not live", "bg-line text-soft"],
  connected: ["Connected", "bg-good-bg text-good"], error: ["Needs attention", "bg-bad-bg text-bad"], connecting: ["Connecting", "bg-warn-bg text-warn"],
  wa_approved: ["Approved", "bg-good-bg text-good"], wa_pending: ["In review", "bg-warn-bg text-warn"], wa_in_appeal: ["In review", "bg-warn-bg text-warn"], wa_rejected: ["Rejected", "bg-bad-bg text-bad"], wa_paused: ["Paused by Meta", "bg-warn-bg text-warn"], wa_disabled: ["Disabled by Meta", "bg-bad-bg text-bad"],
};
export const Status = ({ value }: { value: string }) => <span className={cn("inline-block rounded px-2 py-0.5 text-sm font-medium whitespace-nowrap", TONES[value]?.[1])}>{TONES[value]?.[0] ?? value}</span>;

export function Table({ head, children }: { head: (string | { label: string; right?: boolean })[]; children: React.ReactNode }) {
  return <div className="relative overflow-x-auto"><table className="w-full text-left text-sm [&_td]:px-5 [&_td]:py-3 [&_tbody_tr]:border-t [&_tbody_tr]:border-line"><thead className="text-soft"><tr>{head.map((h, i) => { const o = typeof h === "string" ? { label: h, right: false } : h; return <th key={i} scope="col" className={cn("px-5 py-2.5 font-medium whitespace-nowrap", o.right && "text-right")}>{o.label || <span className="sr-only">Actions</span>}</th>; })}</tr></thead><tbody>{children}</tbody></table></div>;
}
export const Facts = ({ items }: { items: [string, React.ReactNode][] }) => <dl className="divide-y divide-line px-5">{items.map(([k, v]) => <div key={k} className="flex flex-wrap justify-between gap-x-6 py-3 text-sm"><dt className="text-soft">{k}</dt><dd className="min-w-0 font-medium break-words">{v}</dd></div>)}</dl>;
