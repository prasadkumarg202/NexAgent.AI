import { SellerInvoices } from "@/components/invoices";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/invoices">) { const { slug } = await params, { org } = await workspace(slug, "agency"); return <><PageHead title="Invoices" note="What you have billed your customers. New ones are made by themselves when a plan renews or a month ends." /><SellerInvoices orgId={org.id} base={`/agency/${slug}`} /></>; }
