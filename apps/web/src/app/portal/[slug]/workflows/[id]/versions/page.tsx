import { workflows } from "@agentops/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Confirm } from "@/components/form";
import { button, Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { isId } from "@/lib/ids";
import { fmtTime, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/workflows/[id]/versions">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer"), w = await load((tx) => workflows.get(tx, id)) as any, url = `/portal/${p.slug}/workflows/${id}`;
  if (w.org_id !== org.id) notFound();
  return <><PageHead title={`Versions of ${w.name}`} note="Each time you publish, the drawing is kept here. Runs that have started stay on their version."><Link href={url} className={button({ variant: "outline" })}>Back to the workflow</Link></PageHead>
    <Panel>{w.versions.length ? <Table head={["Version", "Published", "By", ""]}>{w.versions.map((v: any) => <tr key={v.id}><td className="num font-medium">Version {v.number} {v.id === w.published_version_id && <Status value={w.status === "active" ? "live" : w.status} />}</td><td className="num whitespace-nowrap">{fmtTime(v.created_at)}</td><td>{v.who}</td><td className="text-right">{perms.has("workflows.write") && <Confirm variant="outline" label="Copy to draft" title={`Copy version ${v.number} to the draft?`} note="It replaces the drawing you are working on. Nothing goes live until you publish." method="POST" url={`/workflows/${id}/versions/${v.number}/restore`} done={`Version ${v.number} copied to the draft`} next={url} />}</td></tr>)}</Table> : <Empty title="Not published yet" />}</Panel></>;
}
