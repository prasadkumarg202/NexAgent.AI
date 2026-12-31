import Link from "next/link";
import { knowledge } from "@agentops/server";
import { FormDialog } from "@/components/form";
import { Refresh } from "@/components/knowledge-tools";
import { Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { fmtDate, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/knowledge">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), list = await load((tx) => knowledge.list(tx, org.id)), base = `/portal/${slug}/knowledge`;
  const create = perms.has("agents.write") && <FormDialog label="New knowledge base" title="New knowledge base" note="A set of documents and web pages that agents can answer from." spec={{ schema: "NewKnowledge", method: "POST", url: `/orgs/${org.id}/knowledge`, submit: "Create", next: `${base}/{id}`, fields: [{ name: "name", label: "Name", hint: "For example, Prices and services." }] }} />;
  return <><Refresh active={list.some((k) => k.waiting > 0)} /><PageHead title="Knowledge">{create}</PageHead><Panel>{list.length ? <Table head={["Name", { label: "Documents", right: true }, "State", "Added"]}>{list.map((k) => <tr key={k.id}><td><Link href={`${base}/${k.id}`} className="font-medium underline-offset-2 hover:underline">{k.name}</Link></td><td className="num text-right">{k.documents}</td><td>{k.waiting ? <Status value="processing" /> : k.failed ? <Status value="failed" /> : k.ready ? <Status value="ready" /> : <span className="text-soft">Empty</span>}</td><td className="num whitespace-nowrap text-soft">{fmtDate(k.created_at)}</td></tr>)}</Table> : <Empty title="No knowledge yet">{create ? "Create a knowledge base, then add your documents or website to it." : undefined}</Empty>}</Panel></>;
}
