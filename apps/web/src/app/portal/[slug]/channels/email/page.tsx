import { channels } from "@agentops/server";
import { notFound } from "next/navigation";
import { MailboxForm } from "@/components/channels";
import { PageHead, Panel } from "@/components/ui";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/channels/email">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), { agents } = await load((tx) => channels.list(tx, org.id));
  if (!perms.has("channels.write") || !agents.length) notFound();
  return <><PageHead title="Connect a mailbox" note="Only new email is read, and nothing in the mailbox is changed or deleted. The AI writes drafts, and a person approves each one until you decide otherwise." /><Panel className="max-w-2xl"><div className="p-5"><MailboxForm orgId={org.id} back={`/portal/${slug}/channels`} agents={agents.map(({ id, name }) => ({ id, name }))} /></div></Panel></>;
}
