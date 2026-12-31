import { Team } from "@/components/team";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/team">) { const { org, perms } = await workspace((await params).slug, "agency"); return <><PageHead title="Team" /><Team orgId={org.id} type="agency" canEdit={perms.has("members.write")} /></>; }
