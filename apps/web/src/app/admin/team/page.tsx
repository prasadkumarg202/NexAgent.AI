import { Team } from "@/components/team";
import { PageHead } from "@/components/ui";
import { platformWorkspace } from "@/lib/session";
export default async function Page() { return <><PageHead title="Team" note="Super Admins can see and change every agency and customer." /><Team orgId={(await platformWorkspace()).id} type="platform" canEdit /></>; }
