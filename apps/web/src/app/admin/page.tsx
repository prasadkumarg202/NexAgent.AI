import { billing, money } from "@agentops/server";
import { Renewals } from "@/components/billing";
import { Figures, PageHead } from "@/components/ui";
import { load } from "@/lib/session";
export default async function Page() {
  const d = await load((tx) => billing.platformDashboard(tx));
  return <><PageHead title="Dashboard" /><Figures items={[{ label: "Monthly recurring revenue", value: money(d.mrrMinor), note: `${money(d.arrMinor)} a year. Paying agencies only, trials not counted.` }, { label: "Collected this month", value: money(d.collectedThisMonthMinor) }, { label: "Agencies", value: d.agencies, note: d.suspendedAgencies ? `${d.suspendedAgencies} suspended` : undefined }, { label: "Customers", value: d.customers, note: `${d.activeCustomers} active` }, { label: "Users", value: d.users }, { label: "Paying agencies", value: d.active }, { label: "On trial", value: d.trialing }, { label: "Payment due", value: d.pastDue }, { label: "Left in 30 days", value: d.churned30d }]} /><Renewals rows={d.renewals} base="/admin/agencies" /></>;
}
