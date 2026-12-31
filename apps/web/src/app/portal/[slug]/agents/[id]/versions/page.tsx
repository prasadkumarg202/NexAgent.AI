import Link from "next/link";
import { notFound } from "next/navigation";
import { AgentConfig, agents, knowledge, providers } from "@agentops/server";
import { Act } from "@/components/form";
import { button, PageHead, Panel, Status } from "@/components/ui";
import { isId } from "@/lib/ids";
import { fmtTime, load, workspace } from "@/lib/session";
const LABELS: Record<keyof AgentConfig, string> = { instructions: "Instructions", personality: "Personality", language: "Reply language", greeting: "Greeting", modelId: "AI model", fallbackModelIds: "Other models", temperature: "Creativity", maxOutputTokens: "Longest reply", historyMessages: "Messages it remembers", timeoutSec: "Wait for a model", fallbackMessage: "If no model can answer", handoff: "Passing to a person", knowledge: "Knowledge", hours: "Team hours", repliesPerHour: "Replies per chat, per hour" };
export default async function Page({ params }: PageProps<"/portal/[slug]/agents/[id]/versions">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer");
  const { a, models, kbs } = await load(async (tx) => ({ a: await agents.get(tx, id), models: await providers.usable(tx, org.id), kbs: await knowledge.list(tx, org.id) }));
  if (a.org_id !== org.id) notFound();
  const names = new Map([...models.map((m) => [m.model_id, m.label] as const), ...kbs.map((k) => [k.id as string, k.name as string] as const)]), name = (x: string) => names.get(x) ?? "Removed";
  const show = (c: AgentConfig, k: keyof AgentConfig): string => {
    if (k === "modelId") return c.modelId ? name(c.modelId) : "Automatic";
    if (k === "fallbackModelIds") return c.fallbackModelIds.map(name).join(", ") || "None";
    if (k === "language") return c.language === "auto" ? "Same as the visitor" : c.language;
    if (k === "handoff") return c.handoff.enabled ? `On. ${c.handoff.when}` : "Off";
    if (k === "knowledge") return c.knowledge.baseIds.length ? `${c.knowledge.baseIds.map(name).join(", ")}. ${c.knowledge.topK} passages${c.knowledge.strict ? ", only answers from knowledge" : ""}` : "None";
    if (k === "hours") return c.hours.enabled ? `${c.hours.days.map((d) => `${d.day} ${d.from} to ${d.to}`).join(", ")} (${c.hours.timezone}). ${c.hours.whenClosed === "answer" ? "The AI still answers when closed" : `When closed: ${c.hours.closedMessage}`}` : "Not set";
    return String(c[k]);
  };
  return <><PageHead title={`Versions of ${a.name}`} note="Each time you publish, the settings are kept here. Restoring one copies it into the draft, and visitors see no change until you publish."><Link className={button({ variant: "outline" })} href={`/portal/${p.slug}/agents/${id}`}>Back to the agent</Link></PageHead>
    <div className="space-y-4">{a.versions.map((v, i) => { const c = AgentConfig.parse(v.config), before = a.versions[i + 1] && AgentConfig.parse(a.versions[i + 1]!.config), changed = before ? (Object.keys(LABELS) as (keyof AgentConfig)[]).filter((k) => JSON.stringify(c[k]) !== JSON.stringify(before[k])) : [];
      return <Panel key={v.id} title={`Version ${v.number}`} action={<div className="flex items-center gap-2">{v.id === a.published_version_id && <Status value={a.status} />}{perms.has("agents.write") && <Act label="Copy to draft" method="POST" url={`/agents/${id}/versions/${v.id}/restore`} done={`Version ${v.number} copied to the draft`} />}</div>}><div className="space-y-3 p-5 text-sm"><p className="text-soft">Published {fmtTime(v.created_at)}{v.author ? ` by ${v.author}` : ""}</p>
        {before ? changed.length ? changed.map((k) => <details key={k} open={k !== "instructions"}><summary className="cursor-pointer font-medium">{LABELS[k]} changed</summary><div className="mt-2 grid gap-3 sm:grid-cols-2">{([["Before", before], ["After", c]] as const).map(([l, x]) => <div key={l} className="min-w-0 rounded-md bg-paper p-3"><p className="text-soft">{l}</p><p className="break-words whitespace-pre-wrap">{show(x, k)}</p></div>)}</div></details>) : <p>No settings changed.</p> : <p>First version.</p>}</div></Panel>; })}</div></>;
}
