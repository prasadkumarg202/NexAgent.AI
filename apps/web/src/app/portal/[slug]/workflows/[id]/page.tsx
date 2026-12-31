import { workflows } from "@agentops/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Confirm } from "@/components/form";
import { Builder, type Loaded } from "@/components/workflows/builder";
import type { Choices } from "@/components/workflows/field";
import { isId } from "@/lib/ids";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/workflows/[id]">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer"), w = await load((tx) => workflows.get(tx, id)) as any, base = `/portal/${p.slug}/workflows`;
  if (w.org_id !== org.id) notFound();
  const canEdit = perms.has("workflows.write"), link = "underline underline-offset-2 hover:text-ink";
  return <div className="mx-auto xl:-mx-10 2xl:-mx-32"><nav aria-label="Workflow" className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-soft"><Link href={base} className={link}>All workflows</Link><Link href={`${base}/runs?workflow=${id}`} className={link}>Its runs</Link>{w.versions.length > 0 && <Link href={`${base}/${id}/versions`} className={link}>Versions</Link>}</nav>
    <Builder w={{ id, name: w.name, status: w.status, graph: w.graph, changed: w.changed, trigger_type: w.trigger_type } as Loaded} choices={{ people: w.people, bases: w.bases, models: w.models, mailboxes: w.mailboxes, templates: w.templates } as Choices} canEdit={canEdit} runs={`${base}/runs`} />
    {canEdit && <div className="mt-6"><Confirm variant="quiet" label="Delete workflow" title={`Delete ${w.name}?`} note="It stops starting at once. Runs that have started will finish, and its history stays for 90 days." method="DELETE" url={`/workflows/${id}`} done="Workflow deleted" next={base} /></div>}</div>;
}
