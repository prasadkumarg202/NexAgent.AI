import { Team } from "@/components/team";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/team">) { const { org, perms } = await workspace((await params).slug, "customer"); return <><PageHead title="Team" /><Team orgId={org.id} type="customer" canEdit={perms.has("members.write")} /></>; }
