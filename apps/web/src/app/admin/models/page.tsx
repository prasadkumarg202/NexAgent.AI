import { AiProviders } from "@/components/ai-providers";
import { PageHead } from "@/components/ui";
import { platformWorkspace } from "@/lib/session";
export default async function Page() {
  const p = await platformWorkspace();
  return <><PageHead title="AI models" note="Providers you share here work for every agency and customer. Free tiers are small and split between everyone, so add a paid provider before you have many customers." /><AiProviders orgId={p.id} type="platform" /></>;
}
