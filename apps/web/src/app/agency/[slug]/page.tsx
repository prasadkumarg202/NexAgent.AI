import { billing, money } from "@agentops/server";
import Link from "next/link";
import { Renewals } from "@/components/billing";
import { button, Empty, Figures, PageHead, Panel } from "@/components/ui";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]">) {
  const { slug } = await params, { org } = await workspace(slug, "agency"), d = await load((tx) => billing.agencyDashboard(tx, org.id)), b = d.billing;
  return <><PageHead title="Dashboard" />
    {b ? <Figures items={[{ label: "Monthly recurring revenue", value: money(b.mrrMinor), note: b.platformCostMinor ? `${money(b.spreadMinor)} a month after your ${money(b.platformCostMinor)} platform plan, before other costs.` : "Paying customers only, trials not counted." }, { label: "Collected this month", value: money(b.collectedThisMonthMinor) }, { label: "Customers", value: d.customers, note: `${d.activeCustomers} active` }, { label: "Payment due", value: b.pastDue }, { label: "Left in 30 days", value: b.churned30d }]} />
      : <Figures items={[{ label: "Customers", value: d.customers, note: `${d.activeCustomers} active` }]} />}
    {!d.customers ? <Panel><Empty title="Add your first customer">Create a plan with your own price, then add a customer and invite them.</Empty><p className="pb-10 text-center"><Link href={`/agency/${slug}/customers`} className={button()}>Go to customers</Link></p></Panel> : b && <Renewals rows={b.renewals} base={`/agency/${slug}/customers`} />}</>;
}
