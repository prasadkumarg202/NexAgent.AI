import { invoices } from "@agentops/server";
import { MonthPicker, monthOf, UsageByCustomer, UsageView } from "@/components/usage";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/agency/[slug]/usage">) {
  const { slug } = await params, { org } = await workspace(slug, "agency"), month = monthOf((await searchParams).month), base = `/agency/${slug}`, r = invoices.monthRange(month);
  return <><PageHead title="Usage" note="All your customers together. Your own plan is measured on this total."><MonthPicker month={r.month} current={r.current} /></PageHead><div className="space-y-6"><UsageByCustomer agencyId={org.id} month={month} base={base} /><UsageView orgId={org.id} month={month} base={base} /></div></>;
}
