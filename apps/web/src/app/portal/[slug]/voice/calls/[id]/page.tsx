import { voice } from "@agentops/server";
import { Empty, Facts, PageHead, Panel, Status } from "@/components/ui";
import { Transcript } from "@/components/voice/test-call";
import { clock, eventWords, reason } from "@/components/voice/words";
import { isId } from "@/lib/ids";
import { fmtTime, load, workspace } from "@/lib/session";
import { notFound } from "next/navigation";
const WHO: Record<string, string> = { visitor: "caller", agent: "agent" };
export default async function Page({ params }: PageProps<"/portal/[slug]/voice/calls/[id]">) {
  const p = await params, { org } = await workspace(p.slug, "customer"), c = await load((tx) => voice.call(tx, isId(p.id)));
  if (c.org_id !== org.id) notFound();
  return <><PageHead title={`Call with ${c.agent}`} note={fmtTime(c.created_at)}><Status value={`call_${c.status}`} /></PageHead>
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[1.6fr_1fr]">
      <Panel title="What was said">{c.transcript.length ? <div className="p-5"><Transcript className="" lines={c.transcript.map((m) => ({ role: WHO[m.role] ?? "note", text: WHO[m.role] ? m.content : m.role === "system" ? eventWords(m.content) : m.content }))} /></div> : <Empty title="Nothing was said" />}</Panel>
      <Panel title="Details"><Facts items={[["With", c.channel === "browser" ? "Browser test" : c.direction === "outbound" ? c.to_number : c.from_number || "A hidden number"], ["Direction", c.direction === "outbound" ? "The agent called them" : "They called the agent"], ["Length", clock(c.duration_seconds) || "None"], ["Replies", c.turns], ...(c.avg_reply_ms ? [["Average reply time", `${(c.avg_reply_ms / 1000).toFixed(1)} s`] as [string, string]] : []), ["How it ended", reason(c.end_reason) || "Still going"]]} /></Panel></div></>;
}
