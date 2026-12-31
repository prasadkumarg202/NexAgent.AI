"use client";
import { spec } from "@agentops/server/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import { Button, inputClass, Panel, Status } from "../ui";
import { Steps, type Step } from "./steps";

interface Run { id: string; status: string; error: string | null; steps: Step[] }
const over = (s?: string) => !!s && ["completed", "failed", "cancelled"].includes(s);
/** Runs the drawing as it is now, with example data. */
export function TestPanel({ id, start, save, runs, onClose }: { id: string; start: string; save: () => Promise<void>; runs: string; onClose: () => void }) {
  const uid = useId(), s = spec(start), sample = Object.entries(s?.sample ?? {}).filter(([k, v]) => !(v === "" || k === "channel"));
  const [data, setData] = useState<Record<string, string>>(() => Object.fromEntries(sample.map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v, null, 2)]))), [who, setWho] = useState({ name: "Asha Rao", phone: "+919800000000", email: "asha@example.com" });
  const m = useMutation({ mutationFn: async () => {
    const out: Record<string, unknown> = { ...s?.sample };
    for (const [k, v] of sample) if (typeof v === "string") out[k] = data[k]; else try { out[k] = JSON.parse(data[k]!); } catch { throw new Error(`“${label(k)}” isn't valid JSON.`); }
    await save(); return (await api<{ id: string }>("POST", `/workflows/${id}/test`, { data: out, contact: who })).id;
  } });
  const q = useQuery({ queryKey: ["test-run", m.data], enabled: !!m.data, queryFn: () => api<Run>("GET", `/workflow-runs/${m.data}`), refetchInterval: (x) => (over(x.state.data?.status) ? false : 1000) }), r = m.data ? q.data : undefined;
  const label = (k: string) => s?.gives.find(([g]) => g === k)?.[1] ?? { first: "First message in the chat" }[k] ?? k;
  return <Panel title="Test" action={<Button variant="quiet" onClick={onClose}>Close</Button>}>
    <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <p className="text-sm text-soft">Nobody is contacted and nothing is changed. AI steps really run, and each counts as one AI message. Waits are skipped and approvals are given.</p>
      {sample.map(([k, v]) => <div key={k}><label htmlFor={uid + k} className="mb-1 block text-sm font-medium">{label(k)}</label>{(typeof v === "object" || k === "text") ? <textarea id={uid + k} rows={4} value={data[k]} onChange={(e) => setData({ ...data, [k]: e.target.value })} className={inputClass} /> : <input id={uid + k} value={data[k]} onChange={(e) => setData({ ...data, [k]: e.target.value })} className={inputClass} />}</div>)}
      <details><summary className="cursor-pointer text-sm font-medium">Example contact</summary><div className="mt-3 space-y-3">{(["name", "phone", "email"] as const).map((k) => <div key={k}><label htmlFor={uid + "c" + k} className="mb-1 block text-sm font-medium capitalize">{k}</label><input id={uid + "c" + k} value={who[k]} onChange={(e) => setWho({ ...who, [k]: e.target.value })} className={inputClass} /></div>)}</div></details>
      {m.error && <p role="alert" className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{m.error.message}</p>}
      <Button type="submit" disabled={m.isPending || (!!m.data && !over(r?.status))}>{m.data ? "Run it again" : "Run test"}</Button>
    </form>
    {m.data && <div className="border-t border-line" aria-live="polite"><div className="flex items-center justify-between gap-2 px-5 py-3"><Status value={`run_${r?.status ?? "queued"}`} /><Link href={`${runs}/${m.data}`} className="text-sm underline underline-offset-2">Open this run</Link></div>{q.error && <p className="px-5 pb-3 text-sm text-bad">{q.error.message}</p>}{r && <Steps steps={r.steps} />}</div>}
  </Panel>;
}
