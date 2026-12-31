import { InvoiceView } from "@/components/invoices";
import { isId } from "@/lib/ids";
import { platformWorkspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/admin/invoices/[id]">) { const p = await platformWorkspace(); return <InvoiceView id={isId((await params).id)} orgId={p.id} logo={null} returned={false} />; }
