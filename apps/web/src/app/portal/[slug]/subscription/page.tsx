import { SubscriptionPanel } from "@/components/billing";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/subscription">) { const { org } = await workspace((await params).slug, "customer"); return <><PageHead title="Your subscription" /><SubscriptionPanel orgId={org.id} /></>; }
