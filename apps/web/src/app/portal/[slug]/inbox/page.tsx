import { Suspense } from "react";
import { InboxScreen } from "@/components/chat/inbox";
import { currentUser, workspace } from "@/lib/session";
import { notFound } from "next/navigation";
export default async function Page({ params }: PageProps<"/portal/[slug]/inbox">) {
  const { org, perms } = await workspace((await params).slug, "customer"), me = await currentUser();
  if (!perms.has("agents.read") || !me) notFound();
  return <Suspense><InboxScreen orgId={org.id} me={me.id} canReply={perms.has("conversations.reply")} canDelete={perms.has("conversations.delete")} /></Suspense>;
}
