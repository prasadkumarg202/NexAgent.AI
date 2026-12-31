import { invoices } from "@agentops/server";
import { MonthPicker, monthOf, UsageView } from "@/components/usage";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/usage">) {
  const { slug } = await params, { org } = await workspace(slug, "customer"), month = monthOf((await searchParams).month), r = invoices.monthRange(month);
  return <><PageHead title="Usage"><MonthPicker month={r.month} current={r.current} /></PageHead><UsageView orgId={org.id} month={month} base={`/portal/${slug}`} /></>;
}
