import { notFound } from "next/navigation";
import { VoiceConnections } from "@/components/voice/connections";
import { PageHead } from "@/components/ui";
import { workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/voice">) {
  const { org, perms } = await workspace((await params).slug, "agency");
  if (!perms.has("providers.write")) notFound();
  return <><PageHead title="Voice calls" note="Speech and phone accounts for your customers' voice agents. Each customer sets up their own agents and numbers in their portal." /><VoiceConnections orgId={org.id} type="agency" /></>;
}
