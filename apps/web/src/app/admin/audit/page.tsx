import { Audit } from "@/components/audit";
import { platformWorkspace } from "@/lib/session";
export default async function Page({ searchParams }: { searchParams: Promise<{ before?: string }> }) { return <Audit orgId={(await platformWorkspace()).id} before={(await searchParams).before} />; }
