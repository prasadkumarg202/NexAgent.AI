"use client";
import { AgentConfig, DAYS } from "@agentops/server/shared";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Playground } from "./playground";
import { Button, cn, inputClass, Panel } from "./ui";

export interface ModelOption { id: string; label: string }
const LANGUAGES = ["English", "Hindi", "Telugu", "Tamil", "Kannada", "Malayalam", "Marathi", "Bengali", "Gujarati", "Punjabi", "Urdu", "Arabic", "Spanish", "French", "German", "Portuguese"];
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Australia/Sydney", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "UTC"];

function Row({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string; children: (p: { id: string; "aria-invalid"?: boolean; "aria-describedby"?: string }) => React.ReactNode }) {
  const id = useId();
  return <div><label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>{children({ id, "aria-invalid": !!error || undefined, "aria-describedby": hint || error ? id + "h" : undefined })}{(hint || error) && <p id={id + "h"} className={cn("mt-1 text-sm", error ? "text-bad" : "text-soft")}>{error ?? hint}</p>}</div>;
}
const Check = ({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) => <label className="flex gap-2.5 py-1"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4.5 shrink-0 accent-(--brand)" /><span><span className="block text-sm font-medium">{label}</span>{hint && <span className="block text-sm text-soft">{hint}</span>}</span></label>;

export function AgentBuilder({ id, base, name: name0, status, draft, live, models, knowledge, versions, canEdit }: { id: string; base: string; name: string; status: string; draft: AgentConfig; live: AgentConfig | null; models: ModelOption[]; knowledge: { id: string; name: string; ready: number }[]; versions: { id: string; number: number }[]; canEdit: boolean }) {
  const router = useRouter();
  const [c, setC] = useState(draft), [saved, setSaved] = useState(JSON.stringify([name0, draft])), [name, setName] = useState(name0), [errors, setErrors] = useState<Record<string, string>>({});
  const dirty = JSON.stringify([name, c]) !== saved, set = (x: Partial<AgentConfig>) => setC((o) => ({ ...o, ...x }));
  const changed = dirty || status === "draft" || JSON.stringify(live) !== JSON.stringify(c);
  useEffect(() => { if (!dirty) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener("beforeunload", f); return () => removeEventListener("beforeunload", f); }, [dirty]);

  /** Saves the draft if it changed. Returns false when something needs fixing first. */
  async function save(): Promise<boolean> {
    if (!canEdit) return false;
    const r = AgentConfig.safeParse(c);
    const errs: Record<string, string> = name.trim().length < 2 ? { name: "Enter at least 2 characters." } : {};
    if (!r.success) for (const i of r.error.issues) errs[i.path.join(".")] ??= i.code === "invalid_type" ? "Enter a number." : i.message;
    setErrors(errs);
    if (Object.keys(errs).length || !r.success) { toast.error(Object.values(errs)[0]!); return false; }
    if (!dirty) return true;
    try { await api("PATCH", `/agents/${id}`, { name: name.trim(), config: r.data }); } catch (e) { toast.error((e as Error).message); return false; }
    setC(r.data); setName(name.trim()); setSaved(JSON.stringify([name.trim(), r.data])); return true;
  }
  const saving = useMutation({ mutationFn: save, onSuccess: (ok) => { if (ok) { toast.success("Draft saved"); router.refresh(); } } });
  const publishing = useMutation({ mutationFn: async () => (await save()) && api("POST", `/agents/${id}/publish`), onSuccess: (r) => { if (r) { toast.success(`Version ${r.version} is live`); router.refresh(); } }, onError: (e) => { toast.error(e.message); } });
  const num = (k: "temperature" | "maxOutputTokens" | "historyMessages" | "timeoutSec" | "repliesPerHour", label: string, hint: string) => <Row label={label} hint={hint} error={errors[k]}>{(p) => <input {...p} type="number" step={k === "temperature" ? 0.1 : 1} value={Number.isNaN(c[k]) ? "" : c[k]} onChange={(e) => set({ [k]: e.target.valueAsNumber })} className={cn(inputClass, "num")} />}</Row>;
  const text = (k: "personality" | "greeting" | "fallbackMessage", label: string, hint: string) => <Row label={label} hint={hint} error={errors[k]}>{(p) => <input {...p} value={c[k]} onChange={(e) => set({ [k]: e.target.value })} className={inputClass} />}</Row>;
  const model = (i: number) => {
    const all = [c.modelId, ...c.fallbackModelIds], v = all[i] ?? "";
    return <Row key={i} label={i ? "If that fails, try" : "AI model"} error={i ? undefined : errors.modelId} hint={i ? undefined : "Automatic uses the first available model that answers."}>{(p) => <select {...p} value={v} onChange={(e) => { const n = [...all]; n[i] = e.target.value || null; const list = [...new Set(n.filter((x): x is string => !!x))]; set({ modelId: i === 0 && !e.target.value ? null : list[0] ?? null, fallbackModelIds: i === 0 && !e.target.value ? [] : list.slice(1, 5) }); }} className={inputClass}><option value="">{i ? "Nothing else" : "Automatic"}</option>{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}{v && !models.some((m) => m.id === v) && <option value={v}>No longer available</option>}</select>}</Row>;
  };
  const h = c.hours;
  return <div className="grid items-start gap-6 xl:grid-cols-[1fr_25rem]">
    <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
      <Panel title="What it does"><div className="space-y-4 p-5">
        <Row label="Agent name" hint="Only your team sees this." error={errors.name}>{(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />}</Row>
        <Row label="Instructions" hint="Say who it is, what it should do and what it must not do. Put facts such as prices in Knowledge." error={errors.instructions}>{(p) => <textarea {...p} rows={12} value={c.instructions} onChange={(e) => set({ instructions: e.target.value })} className={inputClass} />}</Row>
        <div className="grid gap-4 sm:grid-cols-2">{text("personality", "Personality", "How it should sound.")}
          <Row label="Reply language">{(p) => <select {...p} value={c.language} onChange={(e) => set({ language: e.target.value })} className={inputClass}><option value="auto">Same as the visitor</option>{[...new Set([...LANGUAGES, ...(c.language === "auto" ? [] : [c.language])])].map((l) => <option key={l}>{l}</option>)}</select>}</Row></div>
        {text("greeting", "Greeting", "The first thing a visitor sees.")}
      </div></Panel>
      <Panel title="Knowledge"><div className="space-y-3 p-5">
        {knowledge.length ? knowledge.map((k) => <Check key={k.id} label={k.name} hint={`${k.ready} document${k.ready === 1 ? "" : "s"} ready`} checked={c.knowledge.baseIds.includes(k.id)} onChange={(on) => set({ knowledge: { ...c.knowledge, baseIds: on ? [...c.knowledge.baseIds, k.id] : c.knowledge.baseIds.filter((x) => x !== k.id) } })} />) : <p className="text-soft">Add documents or your website, so it can answer from facts. <Link className="font-medium text-ink underline" href={`${base}/knowledge`}>Add knowledge</Link></p>}
        {c.knowledge.baseIds.length > 0 && <div className="space-y-3 border-t border-line pt-3"><Check label="Only answer from knowledge" hint="It says it doesn't know instead of guessing." checked={c.knowledge.strict} onChange={(strict) => set({ knowledge: { ...c.knowledge, strict } })} />
          <div className="max-w-60"><Row label="Passages to read per question" error={errors["knowledge.topK"]}>{(p) => <input {...p} type="number" min={1} max={12} value={Number.isNaN(c.knowledge.topK) ? "" : c.knowledge.topK} onChange={(e) => set({ knowledge: { ...c.knowledge, topK: e.target.valueAsNumber } })} className={cn(inputClass, "num")} />}</Row></div></div>}
      </div></Panel>
      <Panel title="AI model"><div className="space-y-4 p-5">
        {!models.length && <p role="alert" className="rounded-md bg-warn-bg px-3 py-2 text-sm text-warn">No AI model is available yet. <Link className="font-semibold underline" href={`${base}/models`}>Connect a provider</Link></p>}
        <div className="grid gap-4 sm:grid-cols-2">{[0, ...(c.modelId ? [1] : []), ...(c.fallbackModelIds.length ? [2] : [])].map(model)}</div>
        <details className="border-t border-line pt-3"><summary className="cursor-pointer text-sm font-semibold">Fine tuning</summary><div className="mt-4 grid gap-4 sm:grid-cols-2">
          {num("temperature", "Creativity", "0 is steady, 1.5 is most varied. Claude models ignore this.")}{num("maxOutputTokens", "Longest reply (tokens)", "About 4 characters each in English.")}{num("historyMessages", "Messages it remembers", "How much of the chat it reads each time.")}{num("timeoutSec", "Wait for a model (seconds)", "Then the next model is tried.")}{num("repliesPerHour", "Replies per chat, per hour", "Stops one visitor using up your plan.")}</div></details>
      </div></Panel>
      <Panel title="Passing to a person"><div className="space-y-4 p-5"><Check label="Let it pass chats to your team" checked={c.handoff.enabled} onChange={(enabled) => set({ handoff: { ...c.handoff, enabled } })} />
        {c.handoff.enabled && <Row label="When" error={errors["handoff.when"]}>{(p) => <textarea {...p} rows={2} value={c.handoff.when} onChange={(e) => set({ handoff: { ...c.handoff, when: e.target.value } })} className={inputClass} />}</Row>}
        {text("fallbackMessage", "If no model can answer", "Visitors see this, and you aren't charged for it.")}</div></Panel>
      <Panel title="Team hours"><div className="space-y-4 p-5"><Check label="My team has set hours" hint="The agent tells visitors when a person will reply." checked={h.enabled} onChange={(enabled) => set({ hours: { ...h, enabled } })} />
        {h.enabled && <><div className="space-y-2">{DAYS.map((day) => { const i = h.days.findIndex((d) => d.day === day), d = h.days[i], put = (x: object | null) => set({ hours: { ...h, days: x === null ? h.days.filter((y) => y.day !== day) : d ? h.days.map((y, j) => (j === i ? { ...y, ...x } : y)) : [...h.days, { day, from: "09:00", to: "18:00" }] } });
          return <div key={day} className="flex min-h-10 flex-wrap items-center gap-2 sm:gap-3"><label className="flex w-16 shrink-0 sm:w-20 items-center gap-2.5 text-sm font-medium"><input type="checkbox" checked={!!d} onChange={(e) => put(e.target.checked ? {} : null)} className="size-4.5 accent-(--brand)" />{day}</label>{d ? <><input type="time" aria-label={`${day} opens`} value={d.from} onChange={(e) => put({ from: e.target.value })} className={cn(inputClass, "w-auto min-w-0 flex-1 px-2 sm:w-32 sm:flex-none sm:px-3")} /><span className="text-soft">to</span><input type="time" aria-label={`${day} closes`} value={d.to} onChange={(e) => put({ to: e.target.value })} className={cn(inputClass, "w-auto min-w-0 flex-1 px-2 sm:w-32 sm:flex-none sm:px-3")} />{(errors[`hours.days.${i}.to`] ?? errors[`hours.days.${i}.from`]) && <span className="text-sm text-bad">{errors[`hours.days.${i}.to`] ?? errors[`hours.days.${i}.from`]}</span>}</> : <span className="text-sm text-soft">Closed</span>}</div>; })}</div>
          <div className="grid gap-4 sm:grid-cols-2"><Row label="Time zone">{(p) => <select {...p} value={h.timezone} onChange={(e) => set({ hours: { ...h, timezone: e.target.value } })} className={inputClass}>{[...new Set([h.timezone, ...ZONES])].map((z) => <option key={z}>{z}</option>)}</select>}</Row>
            <Row label="Outside these hours">{(p) => <select {...p} value={h.whenClosed} onChange={(e) => set({ hours: { ...h, whenClosed: e.target.value as "answer" } })} className={inputClass}><option value="answer">The AI still answers</option><option value="message">Send only the message below</option></select>}</Row></div>
          {h.whenClosed === "message" && <Row label="Closed message">{(p) => <input {...p} value={h.closedMessage} onChange={(e) => set({ hours: { ...h, closedMessage: e.target.value } })} className={inputClass} />}</Row>}</>}
      </div></Panel>
      {canEdit && <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper/95 px-4 py-3 sm:mx-0 sm:px-0"><p className="text-sm text-soft" aria-live="polite">{dirty ? "You have unsaved changes." : changed ? "This draft isn't live yet." : "This is what visitors get."}</p>
        <div className="flex gap-2"><Button variant="outline" disabled={!dirty || saving.isPending} onClick={() => saving.mutate()}>Save draft</Button><Button disabled={!changed || publishing.isPending} onClick={() => publishing.mutate()}>{publishing.isPending ? "Publishing…" : "Publish"}</Button></div></div>}
    </fieldset>
    {canEdit && <div className="xl:sticky xl:top-6"><Playground agentId={id} greeting={c.greeting} versions={versions} beforeSend={save} /></div>}
  </div>;
}
