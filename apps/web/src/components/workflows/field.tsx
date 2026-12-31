"use client";
import { OPS, type NodeField } from "@agentops/server/shared";
import { Braces, Plus, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useId, useRef, useState } from "react";
import { Button, cn, inputClass } from "../ui";
import type { valuesFor } from "./looks";

export type Values = ReturnType<typeof valuesFor>;
export interface Choices { people: { id: string; name: string }[]; bases: { id: string; name: string }[]; models: { id: string; name: string }[]; mailboxes: { id: string; name: string }[]; templates: { id: string; name: string; body: string; variables: string[] }[] }
const zones = () => { const all = Intl.supportedValuesOf("timeZone"); return all.includes("Asia/Kolkata") ? all : ["Asia/Kolkata", ...all]; };

/** Text that may hold {{values}}, with a menu that puts one in at the cursor. */
function TemplateInput({ id, label, value, onChange, values, long, invalid, describedBy }: { id?: string; label?: string; value: string; onChange: (v: string) => void; values: Values; long?: boolean; invalid?: boolean; describedBy?: string }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null), after = useRef<number | null>(null);
  const put = (path: string) => { const el = ref.current!, a = el.selectionStart ?? value.length, b = el.selectionEnd ?? a, t = `{{${path}}}`; onChange(value.slice(0, a) + t + value.slice(b)); after.current = a + t.length; };
  const common = { id, ref, value, "aria-label": label, "aria-invalid": invalid || undefined, "aria-describedby": describedBy, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return <div className="relative">{long ? <textarea {...common} rows={5} className={cn(inputClass, "pr-11")} /> : <input {...common} type="text" autoComplete="off" className={cn(inputClass, "pr-11")} />}
    <DropdownMenu.Root><DropdownMenu.Trigger aria-label="Put in a value" title="Put in a value" className="absolute top-1 right-1 grid size-8 place-items-center rounded text-soft hover:bg-paper hover:text-ink"><Braces aria-hidden className="size-4" /></DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={4} onCloseAutoFocus={(e) => { if (after.current === null) return; e.preventDefault(); const at = after.current; after.current = null; ref.current?.focus(); ref.current?.setSelectionRange(at, at); }} className="z-50 max-h-80 w-64 overflow-y-auto rounded-lg border border-line bg-card p-1 text-sm shadow-lg">
        {values.map((g) => <DropdownMenu.Group key={g.title}><DropdownMenu.Label className="px-3 pt-2 pb-1 text-soft">{g.title}</DropdownMenu.Label>{g.items.map((v) => <DropdownMenu.Item key={v.path} onSelect={() => put(v.path)} className="cursor-pointer rounded px-3 py-1.5 outline-none data-highlighted:bg-tint">{v.label}</DropdownMenu.Item>)}</DropdownMenu.Group>)}
      </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root></div>;
}
/** The key is saved when the box is left, never half typed. */
function Secret({ id, value, onChange, invalid, describedBy }: { id: string; value: string; onChange: (v: string) => void; invalid?: boolean; describedBy?: string }) {
  const [t, setT] = useState("");
  if (value) return <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-paper px-3 py-1 text-sm"><span>A key is stored</span><Button variant="quiet" onClick={() => { setT(""); onChange(""); }}>Remove</Button></div>;
  return <input id={id} type="password" autoComplete="off" value={t} aria-invalid={invalid || undefined} aria-describedby={describedBy} onChange={(e) => setT(e.target.value)} onBlur={() => { if (t.trim()) onChange(t.trim()); }} className={inputClass} />;
}
const row = "rounded-md border border-line p-2 space-y-2", drop = "grid size-8 shrink-0 place-items-center rounded text-soft hover:bg-paper hover:text-bad";

export function ConfigField({ f, config, value, onChange, values, choices, error }: { f: NodeField; config: Record<string, any>; value: any; onChange: (v: any) => void; values: Values; choices: Choices; error?: string }) {
  const id = useId(), by = [error && id + "e", f.hint && id + "h"].filter(Boolean).join(" ") || undefined, list = (Array.isArray(value) ? value : []) as any[], common = { id, "aria-invalid": !!error || undefined, "aria-describedby": by };
  const notes = <>{f.hint && <p id={id + "h"} className="mt-1 text-sm text-soft">{f.hint}</p>}{error && <p id={id + "e"} className="mt-1 text-sm text-bad">{error}</p>}</>, name = <>{f.label}{f.optional && !["check", "person", "model"].includes(f.kind) && <span className="font-normal text-soft"> (optional)</span>}</>;
  if (f.kind === "check") return <div><label className="flex min-h-10 items-center gap-2.5 text-sm font-medium"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} className="size-4.5 accent-(--brand)" />{name}</label>{notes}</div>;
  if (f.kind === "blanks") {
    const t = choices.templates.find((x) => x.id === config.templateId); if (!t) return null;
    const of = (v: string) => list.find((b) => b.name === v)?.value ?? "";
    return <div className="space-y-3"><div><p className="text-sm font-medium">What it says</p><p className="mt-1 rounded-md bg-paper px-3 py-2 text-sm break-words whitespace-pre-wrap">{t.body}</p></div>
      {t.variables.map((v) => <div key={v}><label htmlFor={id + v} className="mb-1 block text-sm font-medium">Blank {`{{${v}}}`}</label><TemplateInput id={id + v} value={of(v)} values={values} invalid={!!error} describedBy={by} onChange={(value) => onChange(t.variables.map((name) => ({ name, value: name === v ? value : of(name) })))} /></div>)}{notes}</div>;
  }
  if (["people", "bases", "pairs", "rules"].includes(f.kind)) return <fieldset aria-describedby={by}><legend className="mb-1 text-sm font-medium">{name}</legend>
    {(f.kind === "people" || f.kind === "bases") && (choices[f.kind].length ? <div className="max-h-44 overflow-y-auto rounded-md border border-line px-3 py-1">{choices[f.kind].map((o) => <label key={o.id} className="flex min-h-9 items-center gap-2.5 text-sm"><input type="checkbox" checked={list.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...list, o.id] : list.filter((x) => x !== o.id))} className="size-4.5 shrink-0 accent-(--brand)" />{o.name}</label>)}</div> : <p className="text-sm text-soft">{f.kind === "bases" ? "You have no knowledge bases yet." : "Nobody is on the team yet."}</p>)}
    {f.kind === "pairs" && <div className="space-y-2">{list.map((p, i) => { const set = (x: object) => onChange(list.map((o, j) => (j === i ? { ...o, ...x } : o))); return <div key={i} className={row}><div className="flex gap-1"><input aria-label={`Name ${i + 1}`} placeholder="Name" value={p.name} onChange={(e) => set({ name: e.target.value })} className={inputClass} /><button type="button" aria-label={`Remove row ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))} className={drop}><X aria-hidden className="size-4" /></button></div><TemplateInput label={`${f.key === "details" ? "What it means" : "Value"} ${i + 1}`} value={p.value} values={values} onChange={(value) => set({ value })} /></div>; })}
      <Button variant="outline" className="min-h-9" onClick={() => onChange([...list, { name: "", value: "" }])}><Plus aria-hidden className="size-4" />Add a row</Button></div>}
    {f.kind === "rules" && <div className="space-y-2">{list.map((r, i) => { const set = (x: object) => onChange(list.map((o, j) => (j === i ? { ...o, ...x } : o))); return <div key={i} className={row}><TemplateInput label={`Condition ${i + 1}: value`} value={r.left} values={values} onChange={(left) => set({ left })} /><div className="flex gap-1"><select aria-label={`Condition ${i + 1}: comparison`} value={r.op} onChange={(e) => set({ op: e.target.value })} className={inputClass}>{Object.entries(OPS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{list.length > 1 && <button type="button" aria-label={`Remove condition ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))} className={drop}><X aria-hidden className="size-4" /></button>}</div>{!["filled", "empty"].includes(r.op) && <TemplateInput label={`Condition ${i + 1}: compare with`} value={r.right} values={values} onChange={(right) => set({ right })} />}</div>; })}
      <Button variant="outline" className="min-h-9" onClick={() => onChange([...list, { left: "", op: "is", right: "" }])}><Plus aria-hidden className="size-4" />Add a condition</Button></div>}
    {notes}</fieldset>;
  const options = f.kind === "select" ? f.options! : f.kind === "person" ? [["", f.key === "ownerId" ? "Leave as it is" : "Whoever looks after them"], ...choices.people.map((p) => [p.id, p.name])] : f.kind === "model" ? [["", "Automatic"], ...choices.models.map((m) => [m.id, m.name])] : f.kind === "mailbox" || f.kind === "template_id" ? [["", choices[f.kind === "mailbox" ? "mailboxes" : "templates"].length ? "Choose" : f.kind === "mailbox" ? "Connect one under WhatsApp and email first" : "No approved templates yet"], ...choices[f.kind === "mailbox" ? "mailboxes" : "templates"].map((m) => [m.id, m.name])] : f.kind === "zone" ? zones().map((z) => [z, z.replaceAll("_", " ")]) : null;
  return <div><label htmlFor={id} className="mb-1 block text-sm font-medium">{name}</label>
    {options ? <select {...common} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} className={inputClass}>{!options.some(([v]) => v === String(value ?? "")) && <option value={String(value ?? "")}>{value ? "No longer available" : "Choose"}</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      : f.kind === "number" ? <input {...common} type="number" min={f.min} max={f.max} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} className={cn(inputClass, "num")} />
      : f.kind === "time" ? <input {...common} type="time" value={value ?? ""} onChange={(e) => onChange(e.target.value)} className={inputClass} />
      : f.kind === "secret" ? <Secret id={id} value={value ?? ""} onChange={onChange} invalid={!!error} describedBy={by} />
      : <TemplateInput id={id} value={String(value ?? "")} onChange={onChange} values={values} long={f.kind === "long"} invalid={!!error} describedBy={by} />}
    {notes}</div>;
}
