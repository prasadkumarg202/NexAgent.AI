"use client";
import { FILE_TYPES } from "@agentops/server/shared";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button, cn, inputClass, Panel } from "./ui";

/** Reloads the list while documents are being read. */
export function Refresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => { if (!active) return; const t = setInterval(() => { if (!document.hidden) router.refresh(); }, 3000); return () => clearInterval(t); }, [active, router]);
  return null;
}
export function Upload({ kbId }: { kbId: string }) {
  const router = useRouter(), id = useId(), [over, setOver] = useState(false), [failed, setFailed] = useState<string[]>([]);
  const m = useMutation({
    mutationFn: async (files: File[]) => {
      const bad: string[] = [];
      for (const f of files) {
        if (f.size > 10_485_760) { bad.push(`${f.name}: use a file under 10 MB.`); continue; }
        try { await api("PUT", `/knowledge/${kbId}/files?name=${encodeURIComponent(f.name)}`, f); } catch (e) { bad.push(`${f.name}: ${(e as Error).message}`); }
      }
      return { bad, ok: files.length - bad.length };
    },
    onSuccess: ({ bad, ok }) => { setFailed(bad); if (ok) toast.success(ok === 1 ? "1 document added" : `${ok} documents added`); router.refresh(); },
  });
  const take = (l: FileList | null) => { if (l?.length && !m.isPending) m.mutate([...l]); };
  return <div><div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }} className={cn("rounded-lg border border-dashed border-field px-5 py-8 text-center", over && "border-brand bg-tint")}>
    <p className="font-semibold">{m.isPending ? "Uploading…" : "Drop documents here"}</p><p className="mt-1 text-sm text-soft">PDF, Word, Excel, CSV, text or Markdown, up to 10 MB each</p>
    <label htmlFor={id} className={cn("mt-3 inline-flex min-h-10 cursor-pointer items-center rounded-md border border-line bg-card px-4 text-sm font-semibold hover:bg-paper has-[:focus-visible]:outline-2", m.isPending && "opacity-55")}>Choose files<input id={id} type="file" multiple disabled={m.isPending} accept={FILE_TYPES.map((t) => "." + t).join(",")} className="sr-only" onChange={(e) => { take(e.target.files); e.target.value = ""; }} /></label></div>
    {failed.length > 0 && <ul role="alert" className="mt-3 space-y-1 rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{failed.map((f) => <li key={f}>{f}</li>)}</ul>}</div>;
}
export function TestSearch({ kbId }: { kbId: string }) {
  const [q, setQ] = useState("");
  const m = useMutation({ mutationFn: () => api<{ wordsOnly: boolean; results: { id: string; title: string; url: string | null; content: string }[] }>("POST", `/knowledge/${kbId}/search`, { q }) });
  return <Panel title="Test a question"><form className="flex gap-2 p-5" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}><input aria-label="Question" value={q} onChange={(e) => setQ(e.target.value)} placeholder="What would a visitor ask?" className={inputClass} /><Button type="submit" variant="outline" disabled={q.trim().length < 2 || m.isPending}>Search</Button></form>
    <div aria-live="polite" className="px-5 pb-5">{m.error && <p className="text-sm text-bad">{m.error.message}</p>}{m.data && (m.data.results.length ? <ol className="space-y-4">{m.data.results.map((r) => <li key={r.id} className="border-t border-line pt-3"><p className="text-sm font-medium break-words">{r.url ? <a className="underline" href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title}</p><p className="mt-1 line-clamp-5 text-sm whitespace-pre-wrap text-soft">{r.content}</p></li>)}</ol> : <p className="text-sm text-soft">Nothing matches. An agent would have no facts to answer this with.</p>)}{!m.data && !m.error && <p className="text-sm text-soft">See which passages an agent would be given.</p>}</div></Panel>;
}
