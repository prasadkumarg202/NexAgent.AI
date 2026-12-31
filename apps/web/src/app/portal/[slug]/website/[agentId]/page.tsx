import { widget } from "@agentops/server";
import { Snippet, WidgetForm } from "@/components/chat/widget-form";
import { ImageUpload } from "@/components/form";
import { PageHead, Panel, Status } from "@/components/ui";
import { isId } from "@/lib/ids";
import { load, workspace } from "@/lib/session";
import { notFound } from "next/navigation";
export default async function Page({ params }: PageProps<"/portal/[slug]/website/[agentId]">) {
  const p = await params, { org, perms } = await workspace(p.slug, "customer"), id = isId(p.agentId), edit = perms.has("channels.write");
  const s = await load(async (tx) => { if (!(await widget.widgets(tx, org.id)).some((a) => a.id === id)) notFound(); return widget.settings(tx, id); });
  return <><PageHead title={s.agent.name} note={s.live ? "This agent is live on your website." : <>Not live yet. {s.blocker}</>}><Status value={s.live ? "live" : "chat_off"} /></PageHead>
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[1.4fr_1fr]"><WidgetForm agentId={id} initial={s.values} brandColor={s.brandColor} canEdit={edit} />
      <div className="space-y-6"><Panel title="Install it"><div className="space-y-4 p-5"><p>Paste this before the closing <code>&lt;/body&gt;</code> tag on every page that should show the chat.</p><Snippet code={s.snippet} />{s.live && <p>You can also <a className="underline" href={s.link} target="_blank" rel="noopener">open the chat on its own page</a> to try it or share the link.</p>}</div></Panel>
        {edit && <Panel title="Picture"><div className="p-5">{s.saved ? <ImageUpload label="Chat picture" url={`/agents/${id}/widget/avatar`} current={s.avatarUrl} /> : <p className="text-soft">Save the chat first, then add a picture.</p>}</div></Panel>}</div></div></>;
}
