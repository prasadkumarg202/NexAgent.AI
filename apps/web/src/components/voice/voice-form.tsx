"use client";
import { BUILTIN_VOICES, VOICE_LANGUAGES, VoiceSettings } from "@agentops/server/shared";
import type { voice } from "@agentops/server";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import { api, CallError } from "@/lib/api";
import { Button, inputClass, Panel } from "../ui";

type Initial = Awaited<ReturnType<typeof voice.settings>>["settings"];
// Voices to suggest. The provider's own list is longer, so any name can be typed.
const VOICES: Record<string, string[]> = { groq: ["hannah", "autumn", "diana", "austin", "daniel", "troy"], sarvam: ["shubh", "priya", "neha"], openai: ["coral", "alloy", "sage", "ash"] };
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

export function VoiceForm({ agentId, initial, connections, builtin, canEdit }: { agentId: string; initial: Initial; connections: { id: string; kind: string; name: string }[]; builtin: boolean; canEdit: boolean }) {
  const router = useRouter(), id = useId(), [errors, setErrors] = useState<Record<string, string>>({});
  const [v, setV] = useState({ ...initial, sttConnectionId: initial.sttConnectionId ?? "", ttsConnectionId: initial.ttsConnectionId ?? "", transferNumber: initial.transferNumber ?? "", speed: String(initial.speed), endSilenceMs: String(initial.endSilenceMs), minutes: String(initial.maxCallSeconds / 60) });
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((o) => ({ ...o, [k]: x }));
  const m = useMutation({ mutationFn: (b: unknown) => api("PUT", `/agents/${agentId}/voice`, b), onSuccess: () => { toast.success("Voice settings saved"); router.refresh(); }, onError: (e: CallError) => setErrors(e.fields ?? {}) });
  const save = () => {
    const { minutes, ...rest } = v, r = VoiceSettings.safeParse({ ...rest, speed: Number(v.speed), endSilenceMs: Number(v.endSilenceMs), maxCallSeconds: Math.round(Number(minutes) * 60) });
    if (r.success) { setErrors({}); m.mutate(r.data); return; }
    setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.path[0] === "maxCallSeconds" ? "Enter 0.5 to 60 minutes." : i.message]).reverse()));
  };
  const F = (k: string, label: string, control: (p: { id: string; "aria-invalid"?: true; "aria-describedby"?: string; className: string }) => React.ReactNode, hint?: string) => {
    const err = errors[k], d = [err && id + k + "e", hint && id + k + "h"].filter(Boolean).join(" ") || undefined;
    return <div><label htmlFor={id + k} className="mb-1 block text-sm font-medium">{label}</label>{control({ id: id + k, "aria-invalid": err ? true : undefined, "aria-describedby": d, className: inputClass })}{hint && <p id={id + k + "h"} className="mt-1 text-sm text-soft">{hint}</p>}{err && <p id={id + k + "e"} className="mt-1 text-sm text-bad">{err}</p>}</div>;
  };
  const speech = connections.filter((c) => c.kind !== "twilio"), own = !!VOICE_LANGUAGES.find((l) => l.code === v.language)?.builtin && builtin;
  const kind = speech.find((c) => c.id === v.ttsConnectionId)?.kind, ready = BUILTIN_VOICES[v.language] ?? [];
  // A voice belongs to one speaker and language, so changing either picks a voice that works.
  const change = (x: Partial<typeof v>) => setV((o) => { const n = { ...o, ...x }, k = speech.find((c) => c.id === n.ttsConnectionId)?.kind; return { ...n, voice: k ? (VOICES[k]?.[0] ?? "") : (BUILTIN_VOICES[n.language]?.[0]?.[0] ?? "") }; });
  const source: [string, string][] = [["", builtin ? "Our own server (free)" : "Choose a provider"], ...speech.map((c): [string, string] => [c.id, c.name])];
  const options = (list: readonly (readonly [string, string])[]) => list.map(([a, b]) => <option key={a} value={a}>{b}</option>);
  return <form noValidate onSubmit={(e) => { e.preventDefault(); save(); }}><fieldset disabled={!canEdit} className="min-w-0 space-y-6">
    <Panel title="The call"><div className="space-y-5 p-5">
      <label className="flex gap-3"><input type="checkbox" checked={v.enabled} onChange={(e) => set("enabled", e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-(--brand)" /><span><span className="block font-medium">Voice is on</span><span className="block text-sm text-soft">Turn it off and this agent takes and makes no calls.</span></span></label>
      {F("greeting", "What it says first", (p) => <textarea {...p} rows={2} value={v.greeting} onChange={(e) => set("greeting", e.target.value)} />, "Say who is calling and that this is an automated assistant. Write it in the language of the call.")}
      <div className="grid gap-5 sm:grid-cols-2">
        {F("maxCallSeconds", "Longest call, in minutes", (p) => <input {...p} inputMode="decimal" value={v.minutes} onChange={(e) => set("minutes", e.target.value)} />)}
        {F("transferNumber", "Pass the caller to this number", (p) => <input {...p} type="tel" value={v.transferNumber} placeholder="+919876543210" onChange={(e) => set("transferNumber", e.target.value)} />, "Optional. Used when they ask for a person. Works on Twilio calls.")}
      </div>
    </div></Panel>
    <Panel title="Language and voice"><div className="grid gap-5 p-5 sm:grid-cols-2">
      {F("language", "Language", (p) => <select {...p} value={v.language} onChange={(e) => change({ language: e.target.value })}>{options(VOICE_LANGUAGES.map((l) => [l.code, l.name] as const))}</select>, own ? undefined : "This language needs a speech provider, such as Sarvam.")}
      {F("speed", "Speaking speed", (p) => <select {...p} value={v.speed} onChange={(e) => set("speed", e.target.value)}>{options([["0.8", "Slow"], ["0.9", "A little slow"], ["1", "Normal"], ["1.1", "A little fast"], ["1.25", "Fast"], ...(["0.8", "0.9", "1", "1.1", "1.25"].includes(v.speed) ? [] : [[v.speed, v.speed] as [string, string]])])}</select>)}
      {F("sttConnectionId", "Listening", (p) => <select {...p} value={v.sttConnectionId} onChange={(e) => set("sttConnectionId", e.target.value)}>{options(source)}</select>, v.language !== "en" && own && !v.sttConnectionId ? "Our own server mishears some words in this language. A provider does better." : undefined)}
      {F("ttsConnectionId", "Speaking", (p) => <select {...p} value={v.ttsConnectionId} onChange={(e) => change({ ttsConnectionId: e.target.value })}>{options(source)}</select>, kind === "groq" && v.language !== "en" ? "Groq speaks English only." : undefined)}
      {F("voice", "Voice", (p) => v.ttsConnectionId ? <><input {...p} list={id + "voices"} value={v.voice} onChange={(e) => set("voice", e.target.value)} /><datalist id={id + "voices"}>{(VOICES[kind ?? ""] ?? []).map((x) => <option key={x} value={x} />)}</datalist></> : <select {...p} value={v.voice} onChange={(e) => set("voice", e.target.value)}>{ready.length ? options(ready) : <option value="">Choose a provider first</option>}</select>, v.ttsConnectionId ? "The provider's name for the voice." : undefined)}
      {F("endSilenceMs", "Replies after a pause of", (p) => <select {...p} value={v.endSilenceMs} onChange={(e) => set("endSilenceMs", e.target.value)}>{options([["500", "Half a second"], ["700", "0.7 seconds"], ["1000", "1 second"], ["1500", "1.5 seconds"], ...(["500", "700", "1000", "1500"].includes(v.endSilenceMs) ? [] : [[v.endSilenceMs, `${v.endSilenceMs} ms`] as [string, string]])])}</select>, "Longer suits callers who pause while they think.")}
    </div></Panel>
    <Panel title="When it may call people"><div className="grid gap-5 p-5 sm:grid-cols-3">
      {F("callFrom", "From", (p) => <input {...p} type="time" value={v.callFrom} onChange={(e) => set("callFrom", e.target.value)} />)}
      {F("callUntil", "Until", (p) => <input {...p} type="time" value={v.callUntil} onChange={(e) => set("callUntil", e.target.value)} />)}
      {F("timezone", "Time zone", (p) => <select {...p} value={v.timezone} onChange={(e) => set("timezone", e.target.value)}>{options([...new Set([...ZONES, v.timezone])].map((z) => [z, z.replaceAll("_", " ")] as const))}</select>)}
    </div></Panel>
    {m.error && !Object.keys((m.error as CallError).fields ?? {}).length && <p role="alert" className="text-sm text-bad">{m.error.message}</p>}
    {Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-bad">Check the fields marked above.</p>}
    {canEdit && <Button type="submit" disabled={m.isPending}>{m.isPending ? "Saving…" : "Save voice settings"}</Button>}
  </fieldset></form>;
}
