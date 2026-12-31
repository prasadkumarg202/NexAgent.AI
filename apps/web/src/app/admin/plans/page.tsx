import { Plans } from "@/components/billing";
import { PageHead } from "@/components/ui";
import { platformWorkspace } from "@/lib/session";
export default async function Page() { return <><PageHead title="Plans" note="What agencies pay you." /><Plans orgId={(await platformWorkspace()).id} kind="platform" /></>; }
