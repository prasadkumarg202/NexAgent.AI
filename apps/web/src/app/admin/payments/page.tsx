import { DetailsPanel, GatewayPanel } from "@/components/invoices";
import { PageHead } from "@/components/ui";
import { platformWorkspace } from "@/lib/session";
export default async function Page() { const org = await platformWorkspace(); return <><PageHead title="Getting paid" /><div className="grid items-start gap-6 lg:grid-cols-2"><GatewayPanel orgId={org.id} /><DetailsPanel orgId={org.id} seller /></div></>; }
