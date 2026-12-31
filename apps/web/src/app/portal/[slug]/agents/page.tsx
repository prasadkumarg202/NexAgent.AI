import Link from "next/link";
import { AGENT_TYPES, agents } from "@agentops/server";
import { FormDialog } from "@/components/form";
import { Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { fmtTime, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/agents">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), list = await load((tx) => agents.list(tx, org.id)), base = `/portal/${slug}/agents`;
  const create = perms.has("agents.write") && <FormDialog label="New agent" title="New agent" note="Pick what fits best. It fills in starting instructions that you can change." spec={{ schema: "NewAgent", method: "POST", url: `/orgs/${org.id}/agents`, submit: "Create agent", next: `${base}/{id}`, fields: [{ name: "name", label: "Agent name", hint: "Only your team sees this." }, { name: "type", label: "What it is for", type: "select", options: Object.entries(AGENT_TYPES).map(([k, t]) => [k, `${t.name}: ${t.about.toLowerCase()}`]), value: "support" }] }} />;
  return <><PageHead title="Agents">{create}</PageHead><Panel>{list.length ? <Table head={["Agent", "Status", "Version", "Last change"]}>{list.map((a) => <tr key={a.id}><td><Link href={`${base}/${a.id}`} className="font-medium underline-offset-2 hover:underline">{a.name}</Link><p className="text-soft">{AGENT_TYPES[a.type]?.name}</p></td><td><Status value={a.status} /></td><td className="num">{a.published_number ?? "None"}</td><td className="num whitespace-nowrap text-soft">{fmtTime(a.updated_at)}</td></tr>)}</Table> : <Empty title="No agents yet">{create ? "Create one, give it your documents, test it, then publish it." : "Your account's admin can create one."}</Empty>}</Panel></>;
}
