import { Audit } from "@/components/audit";
import { workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/audit">) { const { org } = await workspace((await params).slug, "customer"), b = (await searchParams).before; return <Audit orgId={org.id} before={typeof b === "string" ? b : undefined} />; }
