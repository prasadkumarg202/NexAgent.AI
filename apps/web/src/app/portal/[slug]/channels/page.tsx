import { channels } from "@agentops/server";
import Link from "next/link";
import { button, Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { fmtTime, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/channels">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), { items, agents } = await load((tx) => channels.list(tx, org.id)), b = `/portal/${slug}/channels`;
  return <><PageHead title="WhatsApp and email" note="Connect a WhatsApp Business number or a mailbox. An agent answers there, and every chat shows in your inbox.">{perms.has("channels.write") && agents.length > 0 && <><Link className={button({ variant: items.length ? "outline" : "primary" })} href={`${b}/whatsapp`}>Connect WhatsApp</Link><Link className={button({ variant: "outline" })} href={`${b}/email`}>Connect a mailbox</Link></>}</PageHead>
    <Panel>{items.length ? <Table head={["Name", "Channel", "Agent", "Last message", "Status"]}>{items.map((k) => <tr key={k.id}><td className="min-w-44"><Link className="font-medium underline-offset-2 hover:underline" href={`${b}/${k.id}`}>{k.name}</Link><span className="block break-all text-soft">{k.address}</span></td><td>{k.kind === "whatsapp" ? "WhatsApp" : "Email"}</td><td>{k.agent}</td><td className="num text-soft">{k.last_event_at ? fmtTime(k.last_event_at) : "None yet"}</td><td><Status value={!k.enabled ? "off" : k.status === "pending" ? "connecting" : k.status} /></td></tr>)}</Table>
      : <Empty title="Nothing connected yet">{agents.length ? "Connect a number or a mailbox to start answering there." : "Create an agent first. Then you can connect it to WhatsApp or email here."}</Empty>}</Panel></>;
}
