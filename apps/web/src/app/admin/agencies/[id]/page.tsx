import { tenants } from "@agentops/server";
import { SubscriptionPanel } from "@/components/billing";
import { Confirm, FormDialog } from "@/components/form";
import { Team } from "@/components/team";
import { Facts, PageHead, Panel, Status } from "@/components/ui";
import { fmtDate, load, platformWorkspace } from "@/lib/session";
import { isId } from "@/lib/ids";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const id = isId((await params).id), p = await platformWorkspace(), a = await load((tx) => tenants.agency(tx, id)), off = a.status === "suspended";
  return <><PageHead title={a.name}><FormDialog variant="outline" label="Edit" title="Edit agency" spec={{ schema: "EditAgency", method: "PATCH", url: `/agencies/${id}`, submit: "Save", done: "Agency saved", fields: [{ name: "name", label: "Name", value: a.name }, { name: "contactEmail", label: "Contact email", type: "email", value: a.contact_email }, { name: "commissionBps", label: "Commission (%)", type: "percent", value: a.commission_bps, hint: "Your share of what this agency collects. It is added to its monthly usage invoice." }, { name: "notes", label: "Private notes", type: "textarea", optional: true, value: a.notes }] }} />
    <Confirm variant={off ? "primary" : "danger"} label={off ? "Activate" : "Suspend"} title={off ? `Activate ${a.name}?` : `Suspend ${a.name}?`} note={off ? "Its team and customers can sign in again." : "Its team and all its customers lose access until you activate it. Nothing is deleted."} method="PATCH" url={`/agencies/${id}`} body={{ status: off ? "active" : "suspended" }} done={off ? "Agency activated" : "Agency suspended"} /></PageHead>
    <div className="grid items-start gap-6 lg:grid-cols-[2fr_1fr]"><div className="min-w-0 space-y-6"><SubscriptionPanel orgId={id} sellerId={p.id} base="/admin" /><Team orgId={id} type="agency" canEdit /></div>
      <Panel title="Details"><Facts items={[["Status", <Status key="s" value={a.status} />], ["Contact", a.contact_email], ["Sign-in page", <a key="l" className="underline" href={`/a/${a.slug}`}>/a/{a.slug}</a>], ["Commission", `${a.commission_bps / 100}%`], ["Joined", fmtDate(a.created_at)], ...(a.notes ? [["Notes", a.notes] as [string, string]] : [])]} /></Panel></div></>;
}
