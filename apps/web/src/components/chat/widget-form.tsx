"use client";
import { WidgetSettings } from "@agentops/server/shared";
import type { widget } from "@agentops/server";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import { api, CallError } from "@/lib/api";
import { Button, cn, inputClass, Panel } from "../ui";

type Settings = Awaited<ReturnType<typeof widget.settings>>;
const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
export function WidgetForm({ agentId, initial, brandColor, canEdit }: { agentId: string; initial: Settings["values"]; brandColor: string; canEdit: boolean }) {
  const router = useRouter(), id = useId();
  const [v, setV] = useState({ ...initial, color: initial.color ?? "", privacyUrl: initial.privacyUrl ?? "", sites: initial.allowedDomains.join("\n"), alerts: initial.alertEmails.join("\n") }), [errors, setErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((o) => ({ ...o, [k]: x }));
  const m = useMutation({
    mutationFn: (body: unknown) => api("PUT", `/agents/${agentId}/widget`, body),
    onSuccess: () => { toast.success("Website chat saved"); router.refresh(); },
    onError: (e: CallError) => setErrors(e.fields ?? {}),
  });
  const save = () => {
    const { sites, alerts, ...rest } = v, r = WidgetSettings.safeParse({ ...rest, allowedDomains: lines(sites), alertEmails: lines(alerts) });
    if (r.success) { setErrors({}); set("sites", r.data.allowedDomains.join("\n")); m.mutate(r.data); return; }
    setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message]).reverse()));
  };
  const F = (k: string, label: string, control: (p: { id: string; "aria-invalid"?: true; "aria-describedby"?: string }) => React.ReactNode, hint?: string) => {
    const err = errors[k], d = [err && id + k + "e", hint && id + k + "h"].filter(Boolean).join(" ") || undefined;
    return <div><label htmlFor={id + k} className="mb-1 block text-sm font-medium">{label}</label>{control({ id: id + k, "aria-invalid": err ? true : undefined, "aria-describedby": d })}{hint && <p id={id + k + "h"} className="mt-1 text-sm text-soft">{hint}</p>}{err && <p id={id + k + "e"} className="mt-1 text-sm text-bad">{err}</p>}</div>;
  };
  const Check = (k: "enabled" | "handoffEnabled" | "filesEnabled", label: string, hint: string) => <label className="flex gap-3"><input type="checkbox" checked={v[k]} onChange={(e) => set(k, e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-(--brand)" /><span><span className="block font-medium">{label}</span><span className="block text-sm text-soft">{hint}</span></span></label>;
  const Pick = <K extends "position" | "language" | "askName" | "askEmail" | "askPhone">(k: K, label: string, options: [string, string][]) => F(k, label, (p) => <select {...p} value={v[k]} onChange={(e) => set(k, e.target.value as (typeof v)[K])} className={inputClass}>{options.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select>);
  const ASK: [string, string][] = [["off", "Don't ask"], ["optional", "Optional"], ["required", "Required"]];
  return <form noValidate onSubmit={(e) => { e.preventDefault(); save(); }}><fieldset disabled={!canEdit} className="min-w-0 space-y-6">
    <Panel title="Where it appears"><div className="space-y-5 p-5">
      {Check("enabled", "Chat is on", "Turn it off to hide the chat from every website.")}
      {F("allowedDomains", "Websites", (p) => <textarea {...p} rows={2} value={v.sites} onChange={(e) => set("sites", e.target.value)} placeholder="example.com" className={inputClass} />, "One per line. The chat works only on these websites and their subdomains.")}
    </div></Panel>
    <Panel title="Look and words"><div className="grid gap-5 p-5 sm:grid-cols-2">
      <div className="sm:col-span-2">{F("title", "Title", (p) => <input {...p} value={v.title} onChange={(e) => set("title", e.target.value)} className={inputClass} />)}</div>
      <div className="sm:col-span-2">{F("welcomeMessage", "Welcome message", (p) => <textarea {...p} rows={2} value={v.welcomeMessage} onChange={(e) => set("welcomeMessage", e.target.value)} className={inputClass} />)}</div>
      {F("color", "Colour", (p) => <div className="flex gap-2"><input type="color" aria-label="Colour picker" value={/^#[0-9a-f]{6}$/i.test(v.color) ? v.color : brandColor} onChange={(e) => set("color", e.target.value)} className="h-10 w-12 shrink-0 rounded-md border border-field bg-card p-1" /><input {...p} value={v.color} placeholder={brandColor} onChange={(e) => set("color", e.target.value)} className={cn(inputClass, "num")} /></div>, "Leave it empty to use the brand colour.")}
      {Pick("position", "Side of the screen", [["right", "Right"], ["left", "Left"]])}
      {Pick("language", "Language of buttons and labels", [["auto", "Visitor's browser language"], ["en", "English"], ["hi", "Hindi"], ["te", "Telugu"], ["ta", "Tamil"]])}
      {F("privacyUrl", "Privacy policy link", (p) => <input {...p} type="url" value={v.privacyUrl} onChange={(e) => set("privacyUrl", e.target.value)} placeholder="https://example.com/privacy" className={inputClass} />)}
    </div></Panel>
    <Panel title="Before the chat starts"><div className="grid gap-5 p-5 sm:grid-cols-3">{Pick("askName", "Name", ASK)}{Pick("askEmail", "Email", ASK)}{Pick("askPhone", "Phone", ASK)}</div></Panel>
    <Panel title="People and files"><div className="space-y-5 p-5">
      {Check("handoffEnabled", "Visitors can ask for a person", "Also brings in a person when the AI can't answer.")}
      {F("alertEmails", "Email when a person is needed", (p) => <textarea {...p} rows={2} value={v.alerts} onChange={(e) => set("alerts", e.target.value)} className={inputClass} />, "One address per line, up to 5.")}
      {Check("filesEnabled", "Visitors can send files", "PNG, JPEG, WebP or PDF, up to 5 MB. Your team can open them. The AI can't read them.")}
    </div></Panel>
    {m.error && !Object.keys((m.error as CallError).fields ?? {}).length && <p role="alert" className="text-sm text-bad">{m.error.message}</p>}
    {Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-bad">Check the fields marked above.</p>}
    {canEdit && <Button type="submit" disabled={m.isPending}>{m.isPending ? "Saving…" : "Save website chat"}</Button>}
  </fieldset></form>;
}
export function Snippet({ code }: { code: string }) {
  return <div className="space-y-3"><pre className="overflow-x-auto rounded-md border border-line bg-paper p-3 text-sm whitespace-pre-wrap break-all"><code>{code}</code></pre><Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(code); toast.success("Script copied"); } catch { toast.error("Select the script and copy it by hand."); } }}>Copy script</Button></div>;
}
