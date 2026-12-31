"use client";
import { STAGES, type Stage } from "@agentops/server/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "../ui";
import { sourceName } from "./fields";

export interface Lead { id: string; title: string; stage: Stage; score: number | null; value_minor: number | null; source: string; contact_id: string; contact: string; owner: string | null }
export interface Column { stage: Stage; count: number; valueMinor: number; items: Lead[] }
const rupees = (m: number) => `₹${(m / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

export function Board({ columns, base, canMove }: { columns: Column[]; base: string; canMove: boolean }) {
  const router = useRouter(), [cols, setCols] = useState(columns), [drag, setDrag] = useState<string | null>(null), [over, setOver] = useState<Stage | null>(null);
  // Fresh numbers from the server replace the ones on screen.
  const [seen, setSeen] = useState(columns); if (seen !== columns) { setSeen(columns); setCols(columns); }
  async function move(id: string, to: Stage) {
    const from = cols.find((c) => c.items.some((l) => l.id === id)), lead = from?.items.find((l) => l.id === id);
    if (!from || !lead || from.stage === to) return;
    const v = lead.value_minor ?? 0, was = cols;
    setCols(cols.map((c) => (c.stage === from.stage ? { ...c, count: c.count - 1, valueMinor: c.valueMinor - v, items: c.items.filter((l) => l.id !== id) } : c.stage === to ? { ...c, count: c.count + 1, valueMinor: c.valueMinor + v, items: [{ ...lead, stage: to }, ...c.items] } : c)));
    try { await api("PATCH", `/leads/${id}`, { stage: to }); toast.success(`Moved to ${STAGES[to]}`); router.refresh(); } catch (e) { setCols(was); toast.error((e as Error).message); }
  }
  return <div role="region" aria-label="Pipeline" tabIndex={0} className="relative -mx-4 overflow-x-auto px-4 pb-4 sm:-mx-8 sm:px-8"><div className="grid min-w-max grid-flow-col auto-cols-[15.5rem] gap-3">{cols.map((c) =>
    <section key={c.stage} aria-label={STAGES[c.stage]} onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(c.stage); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }} onDrop={(e) => { e.preventDefault(); setOver(null); if (drag) void move(drag, c.stage); setDrag(null); }}
      className={cn("flex min-h-72 flex-col rounded-lg border border-line bg-line/35", over === c.stage && "border-brand bg-tint")}>
      <header className="px-3 pt-3 pb-2"><h2 className="flex justify-between gap-2 font-semibold"><span>{STAGES[c.stage]}</span><span className="num text-soft">{c.count}</span></h2><p className="num min-h-5 text-sm text-soft">{c.valueMinor > 0 && rupees(c.valueMinor)}</p></header>
      <ul className="flex-1 space-y-2 px-2 pb-2">{c.items.map((l) => <li key={l.id} draggable={canMove} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", l.title); setDrag(l.id); }} onDragEnd={() => { setDrag(null); setOver(null); }}
        className={cn("rounded-md border border-line bg-card p-3", canMove && "cursor-grab", drag === l.id && "opacity-50")}>
        <Link draggable={false} href={`${base}/contacts/${l.contact_id}`} className="font-medium break-words underline-offset-2 hover:underline">{l.contact}</Link><p className="mt-0.5 line-clamp-2 text-sm break-words">{l.title}</p>
        <p className="num mt-1.5 text-sm text-soft">{[l.value_minor ? rupees(l.value_minor) : "", l.score != null ? `Score ${l.score}` : "", l.owner ?? sourceName(l.source)].filter(Boolean).join(" · ")}</p>
        {canMove && <select aria-label={`Move ${l.contact}: ${l.title}`} value={c.stage} onChange={(e) => void move(l.id, e.target.value as Stage)} className="mt-2 min-h-9 w-full rounded-md border border-line bg-card px-2 text-sm">{Object.entries(STAGES).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>}
      </li>)}{c.count > c.items.length && <li className="px-1 text-sm text-soft">Showing the newest {c.items.length}. Search to find the rest.</li>}</ul>
    </section>)}</div></div>;
}
