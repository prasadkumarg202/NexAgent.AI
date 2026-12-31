import { invoices } from "@agentops/server";
import { MonthPicker, monthOf, PlatformUsage } from "@/components/usage";
import { PageHead } from "@/components/ui";
export default async function Page({ searchParams }: PageProps<"/admin/usage">) {
  const month = monthOf((await searchParams).month), r = invoices.monthRange(month);
  return <><PageHead title="Usage" note="Only you can see what AI costs. Agencies and customers don't."><MonthPicker month={r.month} current={r.current} /></PageHead><PlatformUsage month={month} /></>;
}
