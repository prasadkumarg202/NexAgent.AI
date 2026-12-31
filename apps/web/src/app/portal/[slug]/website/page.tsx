import Link from "next/link";
import { widget } from "@agentops/server";
import { Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/website">) {
  const { slug } = await params, { org } = await workspace(slug, "customer"), list = await load((tx) => widget.widgets(tx, org.id));
  return <><PageHead title="Website chat" note="Put an agent on your website. Each agent has its own chat window and script." />
    <Panel>{list.length ? <Table head={["Agent", "Websites", "Status"]}>{list.map((a) => <tr key={a.id}><td><Link className="font-medium underline-offset-2 hover:underline" href={`/portal/${slug}/website/${a.id}`}>{a.name}</Link></td><td className="break-all">{a.allowed_domains?.join(", ") || <span className="text-soft">Not set up</span>}</td><td><Status value={a.live ? "live" : "chat_off"} /></td></tr>)}</Table> : <Empty title="No agents yet">Create an agent first. Then you can put it on your website here.</Empty>}</Panel></>;
}
