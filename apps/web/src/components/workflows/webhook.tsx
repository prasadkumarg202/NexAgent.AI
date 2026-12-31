"use client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button, inputClass } from "../ui";
const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); toast.success("Copied"); } catch { toast.error("Select it and copy it by hand."); } };
/** The address holds the secret, so it is shown once. */
export function Webhook({ id, live }: { id: string; live: boolean }) {
  const [signed, setSigned] = useState(false), m = useMutation({ mutationFn: () => api<{ url: string; secret: string | null }>("POST", `/workflows/${id}/hook`, { signed }), onError: (e) => { toast.error(e.message); } });
  return <div className="space-y-3 rounded-md border border-line p-3"><p className="text-sm font-medium">Private address</p>
    {m.data ? <><p className="text-sm text-soft">Copy it now. You won&apos;t see it again. Anyone who has it can start this workflow{live ? "" : ", once you have published it"}.</p>
      {([["Address", m.data.url], ["Signing key", m.data.secret]] as const).map(([l, v]) => v && <div key={l}><p className="text-sm text-soft">{l}</p><div className="flex gap-1"><input readOnly aria-label={l} value={v} onFocus={(e) => e.target.select()} className={inputClass} /><Button variant="outline" onClick={() => void copy(v)}>Copy</Button></div></div>)}
      {m.data.secret && <p className="text-sm text-soft">Send X-Timestamp with the time in seconds, and X-Signature with sha256= and the HMAC of the timestamp, a full stop and the body.</p>}</>
    : <><p className="text-sm text-soft">Send data here with POST, as JSON or a web form. A new address replaces the old one at once.</p><label className="flex min-h-9 items-center gap-2.5 text-sm"><input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} className="size-4.5 accent-(--brand)" />Accept only signed calls</label><Button variant="outline" disabled={m.isPending} onClick={() => m.mutate()}>Make a new address</Button></>}</div>;
}
