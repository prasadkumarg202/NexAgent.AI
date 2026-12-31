import { logoUrl } from "@/components/auth-page";
import { InvoiceView } from "@/components/invoices";
import { isId } from "@/lib/ids";
import { getBrand, workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/agency/[slug]/invoices/[id]">) {
  const { slug, id } = await params, { org } = await workspace(slug, "agency");
  return <InvoiceView id={isId(id)} orgId={org.id} logo={logoUrl(await getBrand(slug))} returned={"returned" in (await searchParams)} />;
}
