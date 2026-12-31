import { Plans } from "@/components/billing";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/plans">) { const { org } = await workspace((await params).slug, "agency"); return <><PageHead title="Plans" note="What your customers pay you. They never see what you pay for the platform." /><Plans orgId={org.id} kind="agency" /></>; }
