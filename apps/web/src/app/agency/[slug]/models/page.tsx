import { notFound } from "next/navigation";
import { AiProviders } from "@/components/ai-providers";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/models">) {
  const { org, perms } = await workspace((await params).slug, "agency");
  if (!perms.has("providers.write")) notFound();
  return <><PageHead title="AI models" note="Your customers can already use the models included with your plan. Connect your own to give them more." /><AiProviders orgId={org.id} type="agency" /></>;
}
