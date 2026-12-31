import { notFound } from "next/navigation";
import { knowledge } from "@agentops/server";
import { Act, Confirm, FormDialog } from "@/components/form";
import { Refresh, TestSearch, Upload } from "@/components/knowledge-tools";
import { Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { isId } from "@/lib/ids";
import { load, workspace } from "@/lib/session";
const KIND: Record<string, string> = { file: "File", text: "Text", page: "Web page", website: "Website", sitemap: "Sitemap" };
export default async function Page({ params }: PageProps<"/portal/[slug]/knowledge/[id]">) {
  const p = await params, id = isId(p.id), { org, perms } = await workspace(p.slug, "customer"), k = await load((tx) => knowledge.get(tx, id));
  if (k.org_id !== org.id) notFound();
  const can = perms.has("agents.write"), url = `/knowledge/${id}`;
  return <><Refresh active={k.documents.some((d) => d.status === "queued" || d.status === "processing")} />
    <PageHead title={k.name}>{can && <><FormDialog variant="outline" label="Rename" title="Rename" spec={{ schema: "NewKnowledge", method: "PATCH", url, submit: "Save", done: "Renamed", fields: [{ name: "name", label: "Name", value: k.name }] }} /><Confirm label="Delete" title={`Delete ${k.name}?`} note="Its documents are deleted too, and agents stop using them. This can't be undone." method="DELETE" url={url} done="Knowledge base deleted" next={`/portal/${p.slug}/knowledge`} /></>}</PageHead>
    <div className="grid items-start gap-6 lg:grid-cols-[2fr_1fr]"><div className="min-w-0 space-y-6">{can && <Upload kbId={id} />}
      <Panel title="Documents" action={can && <div className="flex flex-wrap gap-2"><FormDialog variant="outline" label="Add website" title="Add from the web" note="Only pages that anyone can open are read. We respect the site's robots.txt." spec={{ schema: "NewPages", method: "POST", url: `${url}/pages`, submit: "Add", done: "Added. Reading starts shortly.", fields: [{ name: "url", label: "Web address" }, { name: "source", label: "What to read", type: "select", value: "website", options: [["page", "Only this page"], ["website", "This page and the pages it links to on the same site"], ["sitemap", "Every page in this sitemap"]] }, { name: "maxPages", label: "Most pages to read", type: "number", value: 25, hint: "Up to 200." }] }} />
        <FormDialog variant="outline" label="Add text" title="Add text" spec={{ schema: "NewText", method: "POST", url: `${url}/text`, submit: "Add text", done: "Text added", fields: [{ name: "title", label: "Title" }, { name: "text", label: "Text", type: "textarea" }] }} /></div>}>
        {k.documents.length ? <Table head={["Document", "State", { label: "Passages", right: true }, ""]}>{k.documents.map((d) => <tr key={d.id}><td className="max-w-80"><p className="font-medium break-words">{d.title}</p><p className="text-soft">{KIND[d.source]}{d.note ? `, ${d.note}` : ""}</p>{d.error && <p className="text-bad">{d.error}</p>}</td><td><Status value={d.status} /></td><td className="num text-right">{d.chunks}</td>
          <td>{can && <div className="flex justify-end gap-1">{(d.status === "ready" || d.status === "failed") && <Act variant="quiet" label={d.status === "failed" ? "Try again" : "Read again"} method="POST" url={`/documents/${d.id}/reprocess`} done="Reading it again" />}<Confirm label="Delete" title={`Delete ${d.title}?`} note="Agents stop using it straight away. This can't be undone." method="DELETE" url={`/documents/${d.id}`} done="Document deleted" /></div>}</td></tr>)}</Table> : <Empty title="No documents yet">{can ? "Upload files, add your website or paste text." : undefined}</Empty>}</Panel></div>
      <TestSearch kbId={id} /></div></>;
}
