import Link from "next/link";
import { billing, signups, slugify } from "@agentops/server";
import { intervalField, planOptions } from "@/components/billing";
import { Act, Confirm, FormDialog } from "@/components/form";
import { button, Empty, PageHead, Panel, Status } from "@/components/ui";
import { fmtTime, load, platformWorkspace } from "@/lib/session";
export default async function Page() {
  const p = await platformWorkspace();
  const { rows, plans } = await load(async (tx) => ({ rows: await signups.list(tx), plans: await billing.plans(tx, p.id) }));
  const opts = planOptions(plans), waiting = rows.filter((r) => r.status === "pending"), answered = rows.filter((r) => r.status !== "pending");
  const item = (r: signups.Signup) => <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-4">
    <div className="min-w-0 flex-1 basis-72 break-words"><p className="font-medium">{r.business_name}{r.status !== "pending" && <> <Status value={r.status === "approved" ? "wa_approved" : "declined"} /></>}</p>
      <p className="text-sm text-soft">{r.contact_name}, <a className="underline" href={`mailto:${r.email}`}>{r.email}</a>{r.phone && `, ${r.phone}`}</p>
      {r.message && <p className="mt-2 max-w-[65ch] text-sm whitespace-pre-line">{r.message}</p>}
      <p className="num mt-1 text-sm text-soft">Asked {fmtTime(r.created_at)}</p></div>
    <div className="flex flex-wrap gap-2">{r.status === "pending" ? <>
      {opts.length ? <FormDialog label="Approve" title={`Approve ${r.business_name}`} note="This creates the agency, starts the plan and makes an invitation link for its first admin." spec={{ schema: "NewAgency", method: "POST", url: `/signup-requests/${r.id}/approve`, submit: "Approve and create", done: "Agency created", fields: [
        { name: "name", label: "Agency name", value: r.business_name }, { name: "slug", label: "Web address", slugFrom: "name", value: slugify(r.business_name), hint: "Its sign-in page is at /a/ followed by this. It can't change later." },
        { name: "contactEmail", label: "Contact email", type: "email", value: r.email, half: true }, { name: "adminEmail", label: "Admin's email", type: "email", value: r.email, half: true },
        { name: "planId", label: "Plan", type: "select", options: opts, value: opts[0]![0], half: true }, { ...intervalField, half: true }] }} /> : <Link href="/admin/plans" className={button()}>Create a plan first</Link>}
      <Act label="Decline" method="PATCH" url={`/signup-requests/${r.id}`} body={{ status: "declined" }} done="Request declined" /></>
      : <>{r.status === "declined" && <Act label="Move back" method="PATCH" url={`/signup-requests/${r.id}`} body={{ status: "pending" }} done="Request is waiting again" />}
        {r.agency_id && <Link href={`/admin/agencies/${r.agency_id}`} className={button({ variant: "outline" })}>Open agency</Link>}
        <Confirm label="Delete" title="Delete this request?" note={`The name, contact details and message from ${r.business_name} are erased. This can't be undone.${r.status === "approved" ? " The agency stays." : ""}`} method="DELETE" url={`/signup-requests/${r.id}`} done="Request deleted" /></>}</div></li>;
  return <><PageHead title="Sign-ups" note="People who asked for an account on your website. Nobody gets in until you approve them. Declining doesn't send them a message." />
    <div className="space-y-6"><Panel title="Waiting for you">{waiting.length ? <ul className="divide-y divide-line">{waiting.map(item)}</ul> : <Empty title="No requests waiting">New ones from your sign-up page show here.</Empty>}</Panel>
      {answered.length > 0 && <Panel title="Answered"><ul className="divide-y divide-line">{answered.map(item)}</ul></Panel>}</div></>;
}
