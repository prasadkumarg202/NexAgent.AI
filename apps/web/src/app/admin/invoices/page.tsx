import { SellerInvoices } from "@/components/invoices";
import { PageHead } from "@/components/ui";
import { platformWorkspace } from "@/lib/session";
export default async function Page() { const p = await platformWorkspace(); return <><PageHead title="Invoices" note="What you have billed agencies." /><SellerInvoices orgId={p.id} base="/admin" /></>; }
