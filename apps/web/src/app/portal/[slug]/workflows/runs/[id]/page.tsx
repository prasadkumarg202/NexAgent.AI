import { workflows } from "@agentops/server";
import { spec } from "@agentops/server/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Confirm } from "@/components/form";
import { Refresh } from "@/components/knowledge-tools";
import { button, Empty, Facts, PageHead, Panel, Status } from "@/components/ui";
import { Steps, type Step } from "@/components/workflows/steps";
import { isId } from "@/lib/ids";
import { fmtTime, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/workflows/runs/[id]">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer"), r = await load((tx) => workflows.run(tx, id)) as any, base = `/portal/${p.slug}/workflows`;
  if (r.org_id !== org.id) notFound();
  const over = ["completed", "failed", "cancelled"].includes(r.status), write = perms.has("workflows.write"), t = r.trigger ?? {};
  return <><Refresh active={r.status === "queued" || r.status === "running"} /><PageHead title={r.workflow} note={`${r.test ? "Test run" : "Run"} of ${fmtTime(r.created_at)}`}>
    <Link href={`${base}/runs?workflow=${r.workflow_id}`} className={button({ variant: "quiet" })}>All its runs</Link><Link href={`${base}/${r.workflow_id}`} className={button({ variant: "outline" })}>Open workflow</Link>
    {write && !over && <Confirm label="Stop" title="Stop this run?" note="Steps that are done stay done." method="POST" url={`/workflow-runs/${id}/stop`} done="Run stopped" />}
    {write && over && !r.test && <Confirm variant="outline" label="Run again" title="Run it again?" note="It starts from the beginning with the same data and version. Messages are really sent, and records are really changed." method="POST" url={`/workflow-runs/${id}/replay`} done="Started again" next={`${base}/runs?workflow=${r.workflow_id}`} />}</PageHead>
    {r.error && <p role="alert" className="mb-6 rounded-md bg-bad-bg px-4 py-3 text-bad">{r.error}</p>}
    {r.approval && <p className="mb-6 rounded-md bg-warn-bg px-4 py-3 text-warn">It is waiting for an answer: <Link href={`${base}/approvals`} className="font-semibold underline underline-offset-2">{r.approval.title}</Link></p>}
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[1.6fr_1fr]"><Panel title="Steps">{r.steps.length ? <Steps steps={r.steps as Step[]} /> : <Empty title="It hasn't started yet" />}</Panel>
      <Panel title="Details"><Facts items={([["State", <Status key="s" value={`run_${r.status}`} />], ["Started by", spec(`start.${r.trigger_type}`)?.label], ["Version", r.version ?? (r.test ? "The draft" : null)], ["Goes on", r.status === "waiting" && !r.approval ? fmtTime(r.resume_at) : null], ["Finished", r.finished_at ? fmtTime(r.finished_at) : null],
        ["Contact", !r.test && t.contactId ? <Link key="c" href={`/portal/${p.slug}/contacts/${t.contactId}`} className="underline underline-offset-2">Open contact</Link> : null], ["Chat", !r.test && t.conversationId ? <Link key="h" href={`/portal/${p.slug}/inbox?c=${t.conversationId}`} className="underline underline-offset-2">Open chat</Link> : null],
        ["First run", r.replay_of ? <Link key="r" href={`${base}/runs/${r.replay_of}`} className="underline underline-offset-2">Open it</Link> : null]] as [string, React.ReactNode][]).filter(([, v]) => v != null)} /></Panel></div></>;
}
