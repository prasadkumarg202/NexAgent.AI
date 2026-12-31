import { DetailsPanel, GatewayPanel } from "@/components/invoices";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/payments">) { const { org } = await workspace((await params).slug, "agency"); return <><PageHead title="Getting paid" /><div className="grid items-start gap-6 lg:grid-cols-2"><GatewayPanel orgId={org.id} /><DetailsPanel orgId={org.id} seller /></div></>; }
