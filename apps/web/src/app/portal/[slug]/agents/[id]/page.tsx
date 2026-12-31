import Link from "next/link";
import { notFound } from "next/navigation";
import { AGENT_TYPES, AgentConfig, agents, knowledge, providers } from "@agentops/server";
import { AgentBuilder } from "@/components/agent-builder";
import { Act, Confirm } from "@/components/form";
import { button, PageHead, Status } from "@/components/ui";
import { isId } from "@/lib/ids";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/agents/[id]">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer"), base = `/portal/${p.slug}`;
  const { a, models, kbs } = await load(async (tx) => ({ a: await agents.get(tx, id), models: await providers.usable(tx, org.id), kbs: await knowledge.list(tx, org.id) }));
  if (a.org_id !== org.id) notFound();
  const canEdit = perms.has("agents.write"), live = a.versions.find((v) => v.id === a.published_version_id);
  return <><PageHead title={a.name} note={<><Status value={a.status} /> {AGENT_TYPES[a.type]?.name}{live ? `, version ${live.number}` : ""}</>}>
    {a.versions.length > 0 && <Link className={button({ variant: "outline" })} href={`${base}/agents/${id}/versions`}>Versions</Link>}
    {canEdit && a.status !== "draft" && <Act label={a.status === "paused" ? "Resume" : "Pause"} method="PATCH" url={`/agents/${id}`} body={{ status: a.status === "paused" ? "published" : "paused" }} done={a.status === "paused" ? "Agent is live again" : "Agent paused"} />}
    {canEdit && <Confirm label="Delete" title={`Delete ${a.name}?`} note="It stops answering straight away, everywhere you use it. Past conversations are kept." method="DELETE" url={`/agents/${id}`} done="Agent deleted" next={`${base}/agents`} />}</PageHead>
    <AgentBuilder id={id} base={base} name={a.name} status={a.status} draft={a.draft} live={live ? AgentConfig.parse(live.config) : null} canEdit={canEdit} versions={a.versions.map(({ id, number }) => ({ id, number }))}
      models={models.map((m) => ({ id: m.model_id, label: `${m.label} (${m.provider_name})` }))} knowledge={kbs.map((k) => ({ id: k.id, name: k.name, ready: k.ready }))} /></>;
}
