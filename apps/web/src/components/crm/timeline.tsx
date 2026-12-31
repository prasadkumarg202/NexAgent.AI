"use client";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "../ui";
import { stageName } from "./fields";

export interface Entry { id: number; kind: string; actor: string; body: string; changes: Record<string, [unknown, unknown]>; conversation_id: string | null; lead: string | null; created_at: Date | string; who: string | null }
const ACTOR: Record<string, string> = { visitor: "The contact, in a chat", ai: "AI", workflow: "A workflow", import: "An import", person: "Someone who has left" };
const FIELD: Record<string, string> = { name: "name", email: "email", phone: "phone", company: "company", tags: "tags", owner_user_id: "who looks after them", title: "what they want", score: "score", value_minor: "value", summary: "summary", lost_reason: "why it was lost" };
const STATUS: Record<string, string> = { booked: "Booked again", completed: "Done", cancelled: "Cancelled", no_show: "Didn't come" };
const when = (d: unknown) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(d as string));

function words(e: Entry, people: Record<string, string>, own: Record<string, string>): string {
  const show = (k: string, v: unknown): string => (v == null || v === "" || (Array.isArray(v) && !v.length) ? "nothing" : k === "owner_user_id" ? people[String(v)] ?? "someone else" : k === "value_minor" ? `₹${(Number(v) / 100).toLocaleString("en-IN")}` : Array.isArray(v) ? v.join(", ") : String(v));
  const c = e.changes;
  if (e.kind === "created") return e.lead || e.body ? `Added the lead “${e.lead ?? e.body}”` : "Added this contact";
  if (e.kind === "stage") return `Moved ${e.lead ? `“${e.lead}”` : "the lead"} from ${stageName(String(c.stage?.[0]))} to ${stageName(String(c.stage?.[1]))}`;
  if (e.kind === "reminder") return `Added a follow-up: ${e.body}`;
  if (e.kind === "appointment") return [c.starts_at ? (c.starts_at[0] ? `Moved “${e.body}” to ${when(c.starts_at[1])}` : `Booked “${e.body}” for ${when(c.starts_at[1])}`) : "", c.status ? `${STATUS[String(c.status[1])]}: ${e.body}` : ""].filter(Boolean).join(". ");
  if (e.kind === "changed" && !e.body) return Object.entries(c).flatMap(([k, [a, b]]) => (k === "custom" ? Object.keys({ ...(a as object), ...(b as object) }).filter((x) => (a as any)?.[x] !== (b as any)?.[x]).map((x) => `Changed ${own[x] ?? x} to ${show(x, (b as any)?.[x])}`)
    : k === "summary" ? ["Changed the summary"] : [`Changed ${FIELD[k] ?? k} ${a == null || a === "" ? "" : `from ${show(k, a)} `}to ${show(k, b)}`])).join(". ");
  return e.body;
}
export function Timeline({ contactId, first, people, own, inbox }: { contactId: string; first: Entry[]; people: Record<string, string>; own: Record<string, string>; inbox: string }) {
  const [older, setOlder] = useState<Entry[]>([]), [end, setEnd] = useState(first.length < 50), all = [...first, ...older.filter((o) => !first.some((f) => f.id === o.id))];
  const m = useMutation({ mutationFn: () => api<Entry[]>("GET", `/contacts/${contactId}/activity?before=${all.at(-1)!.id}`), onSuccess: (r) => { setOlder([...older, ...r]); setEnd(r.length < 50); }, onError: (e) => { toast.error(e.message); } });
  return <><ol className="divide-y divide-line">{all.map((e) => <li key={e.id} className="px-5 py-3">
    <p className="text-sm text-soft"><span className="font-medium text-ink">{e.who ?? ACTOR[e.actor]}</span>, <time className="num">{when(e.created_at)}</time></p>
    <p className="mt-0.5 break-words whitespace-pre-wrap">{words(e, people, own)}</p>
    {e.conversation_id && <Link href={`${inbox}?c=${e.conversation_id}`} className="text-sm underline underline-offset-2">Open the chat</Link>}
  </li>)}</ol>{!end && <div className="border-t border-line p-3 text-center"><Button variant="quiet" disabled={m.isPending} onClick={() => m.mutate()}>Show earlier</Button></div>}</>;
}
