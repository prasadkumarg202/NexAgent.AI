import { voice } from "@agentops/server";
import { PageHead, Status } from "@/components/ui";
import { TestCall } from "@/components/voice/test-call";
import { VoiceForm } from "@/components/voice/voice-form";
import { isId } from "@/lib/ids";
import { load, workspace } from "@/lib/session";
import { notFound } from "next/navigation";
export default async function Page({ params }: PageProps<"/portal/[slug]/voice/[agentId]">) {
  const p = await params, { org, perms } = await workspace(p.slug, "customer"), id = isId(p.agentId), edit = perms.has("channels.write");
  const { s, v } = await load(async (tx) => { const s = await voice.settings(tx, id); if (s.agent.org_id !== org.id) notFound(); return { s, v: await voice.overview(tx, org.id) }; });
  const live = s.agent.status === "published", blocker = !live ? "Publish the agent first, then you can call it." : !s.settings.enabled ? "Turn voice on and save, then you can call it." : null;
  return <><PageHead title={s.agent.name} note="How this agent sounds and behaves on calls."><Status value={!s.settings.enabled ? "voice_off" : live ? "voice_on" : "unpublished"} /></PageHead>
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[1.4fr_1fr]"><VoiceForm agentId={id} initial={s.settings} connections={v.connections as { id: string; kind: string; name: string }[]} builtin={v.builtin} canEdit={edit} />{edit && <TestCall agentId={id} blocker={blocker} />}</div></>;
}
