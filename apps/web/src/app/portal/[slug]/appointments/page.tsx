import { crm } from "@agentops/server";
import Link from "next/link";
import { appointmentSpec } from "@/components/crm/fields";
import { Act, FormDialog } from "@/components/form";
import { cn, Empty, PageHead, Panel, Status, Table } from "@/components/ui";
import { fmtTime, load, workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/portal/[slug]/appointments">) {
  const { slug } = await params, past = (await searchParams).past === "1", { org, perms } = await workspace(slug, "customer"), base = `/portal/${slug}`, write = perms.has("crm.write");
  const { list, todo, people } = await load(async (tx) => ({ list: await crm.appointments(tx, org.id, past), todo: await crm.openReminders(tx, org.id), people: await crm.people(tx, org.id) }));
  const person = (r: any) => <Link href={`${base}/contacts/${r.contact_id}`} className="font-medium underline-offset-2 hover:underline">{r.contact}</Link>;
  return <><PageHead title="Appointments" note="Times are in India time.">{write && <FormDialog label="Book appointment" title="Book an appointment" spec={appointmentSpec(org.id, people)} />}</PageHead>
    <nav aria-label="Which appointments" className="mb-4 flex gap-1 text-sm font-medium">{([["Coming up", false], ["Earlier", true]] as const).map(([t, v]) => <Link key={t} href={v ? `${base}/appointments?past=1` : `${base}/appointments`} aria-current={v === past ? "page" : undefined} className={cn("rounded-md px-3 py-2", v === past ? "bg-tint" : "text-soft hover:text-ink")}>{t}</Link>)}</nav>
    <Panel className="mb-6">{list.length ? <Table head={["When", "Who", "What for", "With", "State", ""]}>{list.map((a) => <tr key={a.id}><td className="num whitespace-nowrap">{fmtTime(a.starts_at)}</td><td>{person(a)}</td><td>{a.title}{a.place && <span className="block text-soft">{a.place}</span>}</td><td className="whitespace-nowrap">{a.assignee}</td><td><Status value={a.status} /></td><td className="text-right">{write && past && a.status === "booked" && <span className="flex justify-end gap-2"><Act label="It happened" method="PATCH" url={`/appointments/${a.id}`} body={{ status: "completed" }} /><Act label="Didn't come" method="PATCH" url={`/appointments/${a.id}`} body={{ status: "no_show" }} /></span>}</td></tr>)}</Table> : <Empty title={past ? "No earlier appointments" : "Nothing coming up"} />}</Panel>
    <Panel title="Follow-ups to do">{todo.length ? <Table head={["Due", "Who", "What to do", "Given to", ""]}>{todo.map((r) => <tr key={r.id}><td className="num whitespace-nowrap">{fmtTime(r.due_at)} {r.late && <Status value="late" />}</td><td>{person(r)}</td><td>{r.title}</td><td className="whitespace-nowrap">{r.assignee}</td><td className="text-right">{write && <Act label="Mark done" method="PATCH" url={`/reminders/${r.id}`} body={{ done: true }} />}</td></tr>)}</Table> : <Empty title="No open follow-ups" />}</Panel></>;
}
