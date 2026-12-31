import { crm } from "@agentops/server";
import Link from "next/link";
import { contactFields, type OwnField } from "@/components/crm/fields";
import { ImportDialog } from "@/components/crm/import";
import { FormDialog } from "@/components/form";
import { button, cn, Empty, inputClass, PageHead, Panel, Status, Table } from "@/components/ui";
import { fmtDate, load, workspace } from "@/lib/session";
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/contacts">) {
  const { slug } = await params, s = await searchParams, q = one(s.q), tag = one(s.tag), { org, perms } = await workspace(slug, "customer"), base = `/portal/${slug}/contacts`;
  const { r, own, people } = await load(async (tx) => ({ r: await crm.contacts(tx, org.id, { q, tag, page: Number(one(s.page)) || 1 }), own: await crm.fields(tx, org.id), people: await crm.people(tx, org.id) }));
  const at = (x: Record<string, string | number>) => { const u = new URLSearchParams(Object.entries({ q, tag, ...x }).filter(([, v]) => v !== "").map(([k, v]) => [k, String(v)])); return u.size ? `${base}?${u}` : base; };
  return <><PageHead title="Contacts" note="People who wrote, called or were added by your team.">
    {perms.has("crm.delete") && <><Link href={`${base}/settings`} className={button({ variant: "quiet" })}>Settings</Link><a href={`/api/v1/orgs/${org.id}/contacts.csv`} download className={button({ variant: "outline" })}>Export</a><ImportDialog orgId={org.id} /></>}
    {perms.has("crm.write") && <FormDialog label="Add contact" title="Add a contact" spec={{ schema: "NewContact", method: "POST", url: `/orgs/${org.id}/contacts`, submit: "Add contact", next: `${base}/{id}`, fields: contactFields(people, own as unknown as OwnField[]) }} />}</PageHead>
    <form action={base} className="mb-4 flex flex-wrap gap-2"><input type="search" name="q" defaultValue={q} aria-label="Search contacts" placeholder="Name, email, phone or company" className={cn(inputClass, "max-w-sm flex-1")} />{tag && <input type="hidden" name="tag" value={tag} />}<button className={button({ variant: "outline" })}>Search</button></form>
    {r.tags.length > 0 && <nav aria-label="Tags" className="mb-4 flex flex-wrap gap-2 text-sm">{r.tags.slice(0, 15).map((t) => <Link key={t.tag} href={at({ tag: t.tag === tag ? "" : t.tag })} aria-current={t.tag === tag ? "true" : undefined} className={cn("rounded-full border border-line bg-card px-3 py-1", t.tag === tag && "border-brand bg-tint font-medium")}>{t.tag} <span className="num text-soft">{t.n}</span></Link>)}</nav>}
    <Panel>{r.items.length ? <Table head={["Name", "Phone", "Email", "Lead", "Looked after by", "Added"]}>{r.items.map((c) => <tr key={c.id}><td className="min-w-40"><Link href={`${base}/${c.id}`} className="font-medium underline-offset-2 hover:underline">{c.name ?? c.email ?? c.phone}</Link>{c.company && <span className="block text-soft">{c.company}</span>}</td><td className="num whitespace-nowrap">{c.phone}</td><td>{c.email}</td><td>{c.stage && <Status value={c.stage} />}</td><td className="whitespace-nowrap">{c.owner}</td><td className="num whitespace-nowrap text-soft">{fmtDate(c.created_at)}</td></tr>)}</Table>
      : q || tag ? <Empty title="Nobody matches">Try fewer words, or clear the tag.</Empty> : <Empty title="No contacts yet">People are added here when they leave an email address or phone number in a chat or a call. You can also add or import them.</Empty>}</Panel>
    {r.total > 50 && <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-3 text-sm text-soft"><p className="num">{r.total.toLocaleString("en-IN")} contacts, page {r.page} of {Math.ceil(r.total / 50)}</p><div className="flex gap-2">{r.page > 1 && <Link href={at({ page: r.page - 1 })} className={button({ variant: "outline" })}>Previous</Link>}{r.page * 50 < r.total && <Link href={at({ page: r.page + 1 })} className={button({ variant: "outline" })}>Next</Link>}</div></nav>}</>;
}
