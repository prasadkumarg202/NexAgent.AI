"use client";
import * as S from "@agentops/server/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { AlertDialog, Dialog } from "radix-ui";
import { useEffect, useId, useState } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { toast } from "sonner";
import type { ZodType } from "zod";
import { api, CallError } from "@/lib/api";
import { Button, cn, inputClass, type ButtonVariant } from "./ui";

/** Plain data, so a server page can describe a form without shipping functions. Dotted names nest. */
export interface Field {
  name: string; label: string; type?: "text" | "email" | "password" | "textarea" | "select" | "money" | "number" | "percent" | "color" | "date" | "tel" | "hidden" | "usd" | "checkbox" | "datetime" | "contact";
  value?: string | number | boolean | null; hint?: string; options?: [string, string][]; optional?: boolean; slugFrom?: string; autoComplete?: string; half?: boolean; /** For type contact: whose contacts to search. */ orgId?: string;
}
export interface FormSpec { schema: keyof typeof S; method: string; url: string; fields: Field[]; submit: string; done?: string; /** Where to go afterwards. {slug} and {id} come from the reply. */ next?: string; /** A value from the reply that is shown once. */ reveal?: { from: string; label: string; note: string } }
type Values = Record<string, string>;
const key = (n: string) => n.replaceAll(".", "__");
const shown = (f: Field) => (f.value == null ? "" : f.type === "money" || f.type === "percent" ? String(Number(f.value) / 100) : f.type === "usd" ? String(Number(f.value) / 1e6) : String(f.value));
const start = (f: Field) => (f.type === "checkbox" ? !!f.value : shown(f)) as string;

function prepare(fields: Field[], v: Values) {
  const out: Record<string, any> = {};
  for (const f of fields) {
    const raw = v[key(f.name)] ?? "";
    let val: unknown = raw;
    if (f.type === "money" || f.type === "percent") val = raw.trim() === "" ? null : Math.round(Number(raw.replaceAll(",", "")) * 100);
    if (f.type === "number") val = raw.trim() === "" ? null : Number(raw);
    if (f.type === "usd") val = raw.trim() === "" ? 0 : Math.round(Number(raw.replaceAll(",", "")) * 1e6);
    if (f.type === "checkbox") val = !!raw;
    if (f.type === "hidden" && typeof f.value === "boolean") val = f.value;
    const path = f.name.split("."), last = path.pop()!;
    let o = out; for (const p of path) o = o[p] ??= {};
    o[last] = val;
  }
  return out;
}

export function Form({ spec, onDone, onCancel }: { spec: FormSpec; onDone?: () => void; onCancel?: () => void }) {
  const router = useRouter(), uid = useId();
  const [shownOnce, setShownOnce] = useState<string | null>(null);
  const { register, handleSubmit, setError, setValue, getFieldState, formState: { errors, dirtyFields } } = useForm<Values>({
    defaultValues: Object.fromEntries(spec.fields.map((f) => [key(f.name), start(f)])),
    resolver: (values) => {
      const r = (S[spec.schema] as unknown as ZodType).safeParse(prepare(spec.fields, values));
      if (r.success) return { values, errors: {} };
      const errs: FieldErrors<Values> = {};
      for (const i of r.error.issues) errs[key(i.path.join("."))] ??= { type: "invalid", message: i.code === "invalid_type" ? "Enter a value." : i.message };
      return { values: {}, errors: errs };
    },
  });
  const m = useMutation({
    mutationFn: (v: Values) => api(spec.method, spec.url, prepare(spec.fields, v)),
    onSuccess: (r: any) => {
      if (spec.done) toast.success(spec.done);
      const once = r?.inviteUrl ?? (spec.reveal && r?.[spec.reveal.from]);
      if (once) { setShownOnce(once); return; }
      if (spec.next) router.push(spec.next.replace("{slug}", r?.slug ?? "").replace("{id}", r?.id ?? ""));
      router.refresh(); onDone?.();
    },
    onError: (e: CallError) => { for (const [k, msg] of Object.entries(e.fields ?? {})) if (spec.fields.some((f) => f.name === k)) setError(key(k), { message: msg }); },
  });
  // Refreshed only once the link is put away: a refresh can take this form off the page, and the link with it.
  useEffect(() => (shownOnce ? () => router.refresh() : undefined), [shownOnce, router]);
  if (shownOnce) return <div className="space-y-4">
    <p>{spec.reveal?.note ?? "Email isn't set up yet, so send this invitation link yourself. It works once and expires in 7 days. You won't see it again."}</p>
    <input readOnly value={shownOnce} aria-label={spec.reveal?.label ?? "Invitation link"} className={inputClass} onFocus={(e) => e.target.select()} />
    <div className="flex justify-end gap-2"><Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(shownOnce); toast.success("Link copied"); } catch { toast.error("Select the link and copy it by hand."); } }}>Copy link</Button><Button onClick={() => { setShownOnce(null); onDone?.(); }}>Done</Button></div>
  </div>;
  const loose = Object.entries(errors).filter(([k]) => !spec.fields.some((f) => key(f.name) === k)).map(([, e]) => e?.message);
  const banner = m.error && !Object.keys((m.error as CallError).fields ?? {}).some((k) => spec.fields.some((f) => f.name === k)) ? m.error.message : loose[0];
  return <form noValidate method="post" onSubmit={handleSubmit((v) => m.mutate(v))} className="grid grid-cols-2 gap-4">
    {banner && <p role="alert" className="col-span-2 rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{banner}</p>}
    {spec.fields.map((f) => {
      const k = key(f.name), id = uid + k, err = errors[k]?.message, desc = [err && id + "e", f.hint && id + "h"].filter(Boolean).join(" ") || undefined;
      if (f.type === "hidden") return <input key={k} type="hidden" {...register(k)} />;
      const reg = register(k, { onChange: (e) => { for (const s of spec.fields) if (s.slugFrom === f.name && !dirtyFields[key(s.name)] && !getFieldState(key(s.name)).isDirty) setValue(key(s.name), S.slugify(e.target.value), { shouldValidate: !!errors[key(s.name)] }); } });
      const common = { id, "aria-invalid": !!err || undefined, "aria-describedby": desc, ...reg };
      if (f.type === "checkbox") return <div key={k} className="col-span-2"><label className="flex min-h-10 items-center gap-2.5 text-sm font-medium"><input type="checkbox" {...common} className="size-4.5 accent-(--brand)" />{f.label}</label>{f.hint && <p id={id + "h"} className="text-sm text-soft">{f.hint}</p>}</div>;
      return <div key={k} className={cn("col-span-2", f.half && "sm:col-span-1")}>
        <label htmlFor={id} className="mb-1 block text-sm font-medium">{f.label}{f.optional && <span className="font-normal text-soft"> (optional)</span>}</label>
        {f.type === "select" ? <select {...common} className={inputClass}>{f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          : f.type === "textarea" ? <textarea {...common} rows={3} className={inputClass} />
          : f.type === "contact" ? <ContactPicker common={common} orgId={f.orgId!} label={f.label} />
          : f.type === "color" ? <ColorInput common={common} label={f.label} initial={shown(f)} onPick={(v) => setValue(k, v, { shouldDirty: true })} />
          : <input {...common} className={cn(inputClass, ["money", "number", "usd"].includes(f.type!) && "num")} autoComplete={f.autoComplete ?? "off"} type={f.type === "datetime" ? "datetime-local" : ["email", "password", "date", "tel"].includes(f.type!) ? f.type : "text"} inputMode={f.type === "money" || f.type === "usd" || f.type === "percent" ? "decimal" : f.type === "number" ? "numeric" : undefined} />}
        {f.hint && <p id={id + "h"} className="mt-1 text-sm text-soft">{f.hint}</p>}
        {err && <p id={id + "e"} className="mt-1 text-sm text-bad">{err}</p>}
      </div>;
    })}
    <div className={cn("col-span-2 flex justify-end gap-2 pt-1", !onCancel && !onDone && "justify-start")}>
      {onCancel && <Button variant="quiet" onClick={onCancel}>Cancel</Button>}
      <Button type="submit" disabled={m.isPending} aria-busy={m.isPending}>{m.isPending ? "Working…" : spec.submit}</Button>
    </div>
  </form>;
}
/** Searches as you type, then a plain list to choose from. */
function ContactPicker({ common, orgId, label }: { common: any; orgId: string; label: string }) {
  const [q, setQ] = useState("");
  const r = useQuery({ queryKey: ["contact-picker", orgId, q], queryFn: () => api<{ items: { id: string; name: string | null; email: string | null; phone: string | null }[] }>("GET", `/orgs/${orgId}/contacts?q=${encodeURIComponent(q)}`), placeholderData: keepPreviousData });
  const list = r.data?.items ?? [];
  return <div className="space-y-2"><input type="search" aria-label={`Search: ${label}`} placeholder="Search by name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} className={inputClass} />
    <select {...common} className={inputClass}><option value="">{r.isPending ? "Loading…" : list.length ? "Choose a contact" : "Nobody found. Add them under Contacts first."}</option>{list.map((c) => <option key={c.id} value={c.id}>{[c.name, c.phone ?? c.email].filter(Boolean).join(", ")}</option>)}</select></div>;
}
function ColorInput({ common, label, initial, onPick }: { common: any; label: string; initial: string; onPick: (v: string) => void }) {
  const [c, setC] = useState(initial);
  const { onChange, ...rest } = common;
  return <div className="flex gap-2"><input type="color" aria-label={`${label} picker`} value={/^#[0-9a-f]{6}$/i.test(c) ? c : "#000000"} onChange={(e) => { setC(e.target.value); onPick(e.target.value); }} className="h-10 w-12 shrink-0 rounded-md border border-field bg-card p-1" /><input {...rest} onChange={(e) => { setC(e.target.value); return onChange(e); }} className={cn(inputClass, "num")} /></div>;
}

export const overlay = "fixed inset-0 z-40 bg-ink/45", box = "fixed inset-x-3 top-1/2 z-50 mx-auto max-h-[calc(100dvh-2rem)] max-w-lg -translate-y-1/2 overflow-y-auto rounded-lg bg-card p-6 shadow-xl";
export function FormDialog({ label, title, note, spec, variant }: { label: string; title: string; note?: string; spec: FormSpec; variant?: ButtonVariant }) {
  const [open, setOpen] = useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild><Button variant={variant}>{label}</Button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className={overlay} /><Dialog.Content className={box} {...(note ? {} : { "aria-describedby": undefined })}>
      <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>{note && <Dialog.Description className="mt-1 text-sm text-soft">{note}</Dialog.Description>}
      <div className="mt-5"><Form spec={spec} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} /></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
export function Confirm({ label, title, note, method, url, body, done, next, variant = "danger" }: { next?: string; label: string; title: string; note: string; method: string; url: string; body?: unknown; done: string; variant?: ButtonVariant }) {
  const router = useRouter(), [open, setOpen] = useState(false);
  const m = useMutation({ mutationFn: () => api(method, url, body), onSuccess: () => { toast.success(done); setOpen(false); if (next) router.push(next); router.refresh(); } });
  return <AlertDialog.Root open={open} onOpenChange={(o) => { setOpen(o); m.reset(); }}><AlertDialog.Trigger asChild><Button variant={variant}>{label}</Button></AlertDialog.Trigger>
    <AlertDialog.Portal><AlertDialog.Overlay className={overlay} /><AlertDialog.Content className={box}>
      <AlertDialog.Title className="text-lg font-semibold">{title}</AlertDialog.Title><AlertDialog.Description className="mt-1 text-soft">{note}</AlertDialog.Description>
      {m.error && <p role="alert" className="mt-4 rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{m.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2"><AlertDialog.Cancel asChild><Button variant="quiet">Go back</Button></AlertDialog.Cancel><Button variant={variant} disabled={m.isPending} onClick={() => m.mutate()}>{label}</Button></div>
    </AlertDialog.Content></AlertDialog.Portal></AlertDialog.Root>;
}
/** A change that is easy to undo, so it asks nothing. */
export function Act({ label, method, url, body, done, variant = "outline", children }: { label: string; method: string; url: string; body?: unknown; done?: string; variant?: ButtonVariant; children?: React.ReactNode }) {
  const router = useRouter();
  const m = useMutation({ mutationFn: () => api(method, url, body), onSuccess: () => { if (done) toast.success(done); router.refresh(); }, onError: (e) => { toast.error(e.message); } });
  return <Button variant={variant} disabled={m.isPending} aria-busy={m.isPending} aria-label={children ? label : undefined} onClick={() => m.mutate()}>{children ?? label}</Button>;
}
export function ImageUpload({ url, label, current }: { url: string; label: string; current: string | null }) {
  const router = useRouter(), id = useId();
  const m = useMutation({ mutationFn: (f: File) => api("PUT", url, f), onSuccess: () => { toast.success(`${label} saved`); router.refresh(); } });
  return <div><label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
    <div className="flex items-center gap-3"><div className="grid h-14 w-24 shrink-0 place-items-center rounded-md border border-line bg-paper p-2 text-sm text-soft">{current ? <img src={current} alt={`Current ${label.toLowerCase()}`} className="max-h-10 max-w-20 object-contain" /> : "None"}</div>
      <input id={id} type="file" accept="image/png,image/jpeg,image/webp" disabled={m.isPending} onChange={(e) => { const f = e.target.files?.[0]; if (f) m.mutate(f); }} className="min-w-0 text-sm file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-line file:bg-card file:px-3 file:font-semibold" /></div>
    <p className={cn("mt-1 text-sm", m.error ? "text-bad" : "text-soft")} role={m.error ? "alert" : undefined}>{m.error?.message ?? "PNG, JPEG or WebP, up to 512 KB."}</p></div>;
}
