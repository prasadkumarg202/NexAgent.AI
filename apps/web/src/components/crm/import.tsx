"use client";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "../ui";

interface Result { added: number; updated: number; skippedCount: number; skipped: { row: number; reason: string }[] }
const people = (n: number) => (n === 1 ? "1 contact" : `${n.toLocaleString("en-IN")} contacts`);
export function ImportDialog({ orgId }: { orgId: string }) {
  const [open, setOpen] = useState(false), [file, setFile] = useState<File | null>(null), [leads, setLeads] = useState(false), router = useRouter(), id = useId();
  const m = useMutation({ mutationFn: async () => { const csv = new TextDecoder("utf-8", { ignoreBOM: false }).decode(await file!.arrayBuffer()); return api<Result>("POST", `/orgs/${orgId}/contacts/import`, { csv, createLeads: leads }); }, onSuccess: () => router.refresh() });
  const r = m.data;
  return <Dialog.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) { m.reset(); setFile(null); setLeads(false); } }}><Dialog.Trigger asChild><Button variant="outline">Import</Button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-40 bg-ink/45" /><Dialog.Content className="fixed inset-x-3 top-1/2 z-50 mx-auto max-h-[calc(100dvh-2rem)] max-w-lg -translate-y-1/2 overflow-y-auto rounded-lg bg-card p-6 shadow-xl">
      <Dialog.Title className="text-lg font-semibold">Import contacts</Dialog.Title>
      <Dialog.Description className="mt-1 text-sm text-soft">Use a CSV file of up to 2,000 rows. The first row names the columns: Name, Email, Phone, Company, Tags, Stage, Note, or one of your own fields. People you already have are filled in, never overwritten.</Dialog.Description>
      {r ? <div className="mt-5 space-y-4" role="status"><p className="font-medium">Added {people(r.added)} and matched {people(r.updated)} you already had.</p>
        {r.skippedCount > 0 && <div><p className="text-sm font-medium">{r.skippedCount === 1 ? "1 row was left out:" : `${r.skippedCount} rows were left out:`}</p><ul className="mt-1 max-h-48 overflow-y-auto text-sm text-soft">{r.skipped.map((s) => <li key={s.row}>Row {s.row}: {s.reason}</li>)}</ul></div>}
        <div className="flex justify-end"><Button onClick={() => setOpen(false)}>Done</Button></div></div>
      : <form className="mt-5 space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) m.mutate(); }}>
        {m.error && <p role="alert" className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{m.error.message}</p>}
        <div><label htmlFor={id} className="mb-1 block text-sm font-medium">CSV file</label><input id={id} type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="w-full text-sm file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-line file:bg-card file:px-3 file:font-semibold" /></div>
        <label className="flex min-h-10 items-center gap-2.5 text-sm font-medium"><input type="checkbox" checked={leads} onChange={(e) => setLeads(e.target.checked)} className="size-4.5 accent-(--brand)" />Add a lead for each new contact</label>
        <div className="flex justify-end gap-2"><Button variant="quiet" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={!file || m.isPending} aria-busy={m.isPending}>{m.isPending ? "Importing…" : "Import"}</Button></div></form>}
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
