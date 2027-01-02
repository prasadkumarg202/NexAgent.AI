"use client";
import { textOn } from "@agentops/server/shared";
import { Bot, ContactRound, Inbox, Workflow } from "lucide-react";
import { useId, useState } from "react";
import { cn, inputClass } from "../ui";
const COLOURS = [["Green", "#0b6e5f"], ["Blue", "#1f5fd6"], ["Plum", "#7a2e6b"], ["Marigold", "#f0a202"]] as const;
const NAV = [[Inbox, "Inbox"], [Bot, "Agents"], [ContactRound, "Contacts"], [Workflow, "Workflows"]] as const;
/** Shows what white-label means: the reader's own name and colour on the dashboard their client signs in to. Nothing typed here is sent anywhere. */
export function BrandPreview() {
  const id = useId(), [name, setName] = useState(""), [color, setColor] = useState<string>(COLOURS[0][1]);
  const shown = name.trim() || "Your agency", bubble = "w-fit max-w-[88%] rounded-lg px-3 py-2";
  return <div className="rounded-xl border border-line bg-card" style={{ "--brand": color, "--on-brand": textOn(color) } as React.CSSProperties}>
    <div className="flex flex-wrap items-end gap-x-6 gap-y-4 border-b border-line p-5">
      <div className="min-w-0 flex-1 basis-44"><label htmlFor={id} className="mb-1 block text-sm font-medium">Try your agency&apos;s name</label><input id={id} value={name} maxLength={40} autoComplete="off" placeholder="Your agency" onChange={(e) => setName(e.target.value)} className={inputClass} /></div>
      <fieldset><legend className="mb-1 text-sm font-medium">And colour</legend><div className="flex gap-1">{COLOURS.map(([label, c]) => <label key={c} className="grid size-10 cursor-pointer place-items-center rounded-full has-checked:ring-2 has-checked:ring-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"><input type="radio" name={id + "c"} value={c} checked={color === c} onChange={() => setColor(c)} className="sr-only" /><span aria-hidden className="size-7 rounded-full" style={{ background: c }} /><span className="sr-only">{label}</span></label>)}</div></fieldset>
    </div>
    <figure className="p-5"><figcaption className="mb-3 text-sm text-soft">Example: what your client, a dental clinic, sees when they sign in</figcaption>
      <div className="overflow-hidden rounded-lg border border-line sm:grid sm:grid-cols-[10.5rem_1fr]">
        <div className="border-b border-line p-3 sm:border-r sm:border-b-0">
          <p className="flex items-center gap-2 font-semibold"><span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-brand text-on-brand">{[...shown][0]!.toUpperCase()}</span><span className="min-w-0 truncate">{shown}</span></p>
          <ul className="mt-4 hidden space-y-0.5 text-sm font-medium text-soft sm:block">{NAV.map(([Icon, label], i) => <li key={label} className={cn("flex min-h-9 items-center gap-2.5 rounded-md px-2", i === 0 && "bg-tint text-ink")}><Icon aria-hidden className="size-4" />{label}</li>)}</ul>
        </div>
        <div className="space-y-3 bg-paper p-4 text-sm">
          <div><p className="mb-1 text-soft">Website visitor</p><p className={cn(bubble, "border border-line bg-card")}>Are you open on Sunday?</p></div>
          <div className="flex flex-col items-end"><p className="mb-1 text-soft">AI agent</p><p className={cn(bubble, "bg-brand text-on-brand")}>Yes, from 10 am to 2 pm. A check-up takes about 30 minutes.</p></div>
          <div><p className="mb-1 text-soft">Website visitor</p><p className={cn(bubble, "border border-line bg-card")}>Can I talk to someone first?</p></div>
          <p className="rounded-md bg-warn-bg px-3 py-2 font-medium text-warn">Waiting for a person to take over</p>
        </div>
      </div></figure>
  </div>;
}
