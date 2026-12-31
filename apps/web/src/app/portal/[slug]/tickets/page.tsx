import { channels } from "@agentops/server";
import Link from "next/link";
import { TicketControls } from "@/components/channels";
import { cn, Empty, PageHead, Panel, Table } from "@/components/ui";
import { fmtTime, load, workspace } from "@/lib/session";
const KIND: Record<string, string> = { question: "Question", support: "Support", complaint: "Complaint", sales: "Sales", other: "Other" };
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/tickets">) {
  const { slug } = await params, solved = (await searchParams).status === "solved", { org, perms } = await workspace(slug, "customer"), { items, open } = await load((tx) => channels.tickets(tx, org.id, solved ? "solved" : "open"));
  const tab = (on: boolean) => cn("flex min-h-9 items-center rounded-md px-2.5 text-sm font-medium", on ? "bg-tint text-ink" : "text-soft hover:bg-paper");
  return <><PageHead title="Tickets" note="Problems that need following up. The AI opens them from email, and your team can open one from any chat." />
    <nav aria-label="Filter" className="mb-3 flex gap-1"><Link href="?" aria-current={solved ? undefined : "page"} className={tab(!solved)}>To do{open ? <span className="num ml-1.5">{open}</span> : null}</Link><Link href="?status=solved" aria-current={solved ? "page" : undefined} className={tab(solved)}>Solved</Link></nav>
    <Panel>{items.length ? <Table head={["Ticket", "Customer", "Opened", perms.has("conversations.reply") ? "Status and priority" : "Priority"]}>{items.map((t) => <tr key={t.id}><td className="min-w-56"><span className="num text-soft">#{t.number}</span> {t.conversation_id ? <Link className="font-medium underline-offset-2 hover:underline" href={`/portal/${slug}/inbox?c=${t.conversation_id}${solved ? "&view=resolved" : ""}`}>{t.subject}</Link> : <span className="font-medium">{t.subject}</span>}<span className="block text-soft">{KIND[t.category]}{t.summary && `: ${t.summary}`}</span></td><td className="min-w-32 break-words">{t.customer ?? "Not known"}</td><td className="num whitespace-nowrap text-soft">{fmtTime(t.created_at)}<span className="block">{t.created_by === "ai" ? "by the AI" : "by your team"}</span></td><td>{perms.has("conversations.reply") ? <TicketControls id={t.id} status={t.status} priority={t.priority} /> : t.priority}</td></tr>)}</Table>
      : <Empty title={solved ? "No solved tickets" : "Nothing to follow up"}>{solved ? undefined : "Open a ticket from a chat's details when something needs more work."}</Empty>}</Panel></>;
}
