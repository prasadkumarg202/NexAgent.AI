import Link from "next/link";
import { notFound } from "next/navigation";
import { tenants } from "@agentops/server";
import { SubscriptionPanel } from "@/components/billing";
import { Confirm, FormDialog } from "@/components/form";
import { Team } from "@/components/team";
import { Facts, button, PageHead, Panel, Status } from "@/components/ui";
import { isId } from "@/lib/ids";
import { fmtDate, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/customers/[id]">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "agency"), c = await load((tx) => tenants.customer(tx, id));
  if (c.agency_id !== org.id) notFound();
  const off = c.status === "suspended", can = perms.has("customers.write");
  return <><PageHead title={c.name}>{perms.has("agents.read") && !off && <Link href={`/portal/${c.slug}/agents`} className={button({ variant: "outline" })}>Open their portal</Link>}{can && <><FormDialog variant="outline" label="Edit" title="Edit customer" spec={{ schema: "EditCustomer", method: "PATCH", url: `/customers/${id}`, submit: "Save", done: "Customer saved", fields: [{ name: "name", label: "Business name", value: c.name }, { name: "contactEmail", label: "Contact email", type: "email", value: c.contact_email }, { name: "phone", label: "Phone", type: "tel", optional: true, value: c.phone }, { name: "usageLimits.messagesPerMonth", label: "Most AI messages a month", type: "number", value: c.usage_limits.messagesPerMonth, hint: "A lower cap for this customer. Empty follows the plan." }, { name: "notes", label: "Private notes", type: "textarea", optional: true, value: c.notes, hint: "The customer can't see these." }] }} />
    <Confirm variant={off ? "primary" : "danger"} label={off ? "Activate" : "Suspend"} title={off ? `Activate ${c.name}?` : `Suspend ${c.name}?`} note={off ? "Their team can sign in again." : "Their team loses access until you activate them. Nothing is deleted."} method="PATCH" url={`/customers/${id}`} body={{ status: off ? "active" : "suspended" }} done={off ? "Customer activated" : "Customer suspended"} /></>}</PageHead>
    <div className="grid items-start gap-6 lg:grid-cols-[2fr_1fr]"><div className="min-w-0 space-y-6">{perms.has("subscriptions.write") && <SubscriptionPanel orgId={id} sellerId={org.id} base={`/agency/${p.slug}`} />}<Team orgId={id} type="customer" canEdit={perms.has("members.write")} /></div>
      <Panel title="Details"><Facts items={[["Status", <Status key="s" value={c.status} />], ["Contact", c.contact_email], ["Phone", c.phone ?? "Not given"], ["Sign-in page", <a key="l" className="underline" href={`/a/${c.slug}`}>/a/{c.slug}</a>], ["Added", fmtDate(c.created_at)], ...(c.notes ? [["Notes", c.notes] as [string, string]] : [])]} /></Panel></div></>;
}
