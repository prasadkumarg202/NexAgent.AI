import { crm } from "@agentops/server";
import { Board, type Column } from "@/components/crm/board";
import { leadFields } from "@/components/crm/fields";
import { FormDialog } from "@/components/form";
import { button, cn, inputClass, PageHead } from "@/components/ui";
import { load, workspace } from "@/lib/session";
import { UUID } from "@/lib/ids";
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/leads">) {
  const { slug } = await params, s = await searchParams, q = one(s.q), owner = UUID.test(one(s.owner)) ? one(s.owner) : "", { org, perms } = await workspace(slug, "customer"), base = `/portal/${slug}`;
  const { cols, people } = await load(async (tx) => ({ cols: await crm.board(tx, org.id, { q, owner: owner || undefined }), people: await crm.people(tx, org.id) }));
  return <><PageHead title="Leads" note={cols.every((c) => !c.count) && !q && !owner ? "Nobody is in your pipeline yet. Leads come from chats, calls, workflows and imports, or you add them." : undefined}>{perms.has("crm.write") && <FormDialog label="Add lead" title="Add a lead" spec={{ schema: "NewLead", method: "POST", url: `/orgs/${org.id}/leads`, submit: "Add lead", done: "Lead added", fields: [{ name: "contactId", label: "Contact", type: "contact", orgId: org.id }, ...leadFields(people)] }} />}</PageHead>
    <form action={`${base}/leads`} className="mb-4 flex flex-wrap gap-2"><input type="search" name="q" defaultValue={q} aria-label="Search leads" placeholder="Name, email or what they want" className={cn(inputClass, "max-w-sm min-w-60 flex-1")} /><select name="owner" defaultValue={owner} aria-label="Looked after by" className={cn(inputClass, "w-auto")}><option value="">Everyone&apos;s leads</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className={button({ variant: "outline" })}>Show</button></form>
    <Board columns={cols as unknown as Column[]} base={base} canMove={perms.has("crm.write")} /></>;
}
