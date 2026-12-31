import { SubscriptionPanel } from "@/components/billing";
import { CreditPanel, DetailsPanel } from "@/components/invoices";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/subscription">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), base = `/portal/${slug}`, can = perms.has("billing.pay");
  return <><PageHead title="Your subscription" /><div className="grid items-start gap-6 lg:grid-cols-[2fr_1fr]"><div className="min-w-0"><SubscriptionPanel orgId={org.id} base={base} /></div><div className="space-y-6"><CreditPanel orgId={org.id} base={base} can={can} />{can && <DetailsPanel orgId={org.id} />}</div></div></>;
}
