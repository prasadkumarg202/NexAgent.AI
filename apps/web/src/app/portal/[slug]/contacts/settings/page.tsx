import { crm } from "@agentops/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Confirm, Form, FormDialog } from "@/components/form";
import { Empty, PageHead, Panel, Table } from "@/components/ui";
import { load, workspace } from "@/lib/session";
const KIND: Record<string, string> = { text: "Text", number: "Number", date: "Date", choice: "Choice" };
export default async function Page({ params }: PageProps<"/portal/[slug]/contacts/settings">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer");
  if (!perms.has("crm.delete")) notFound();
  const s = await load((tx) => crm.settings(tx, org.id));
  return <><PageHead title="Contact settings" note={<Link href={`/portal/${slug}/contacts`} className="underline underline-offset-2">All contacts</Link>} />
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-2">
      <Panel title="From chats and calls"><div className="p-5"><Form spec={{ schema: "CrmSettings", method: "PUT", url: `/orgs/${org.id}/crm-settings`, submit: "Save", done: "Settings saved", fields: [
        { name: "captureContacts", label: "Add people who leave an email address or phone number", type: "checkbox", value: s.captureContacts, hint: "Known people are recognised, so nobody is added twice. This uses no AI messages." },
        { name: "aiNotes", label: "Let the AI read finished chats", type: "checkbox", value: s.aiNotes, hint: "It writes a short summary and updates the lead. Each chat it reads counts as one AI message." }] }} /></div></Panel>
      <Panel title="Your own fields" action={<FormDialog variant="outline" label="Add field" title="Add a field" spec={{ schema: "NewCrmField", method: "POST", url: `/orgs/${org.id}/crm-fields`, submit: "Add field", done: "Field added", fields: [{ name: "label", label: "Name", hint: "For example, Budget or Move-in date." }, { name: "kind", label: "Kind", type: "select", options: Object.entries(KIND), value: "text" }, { name: "choices", label: "Choices", optional: true, hint: "Only for the kind Choice. Put commas between them." }] }} />}>
        {s.fields.length ? <Table head={["Name", "Kind", ""]}>{s.fields.map((f) => <tr key={f.id}><td className="font-medium">{f.label}{f.kind === "choice" && <span className="block font-normal text-soft">{f.choices.join(", ")}</span>}</td><td>{KIND[f.kind]}</td><td className="text-right"><Confirm variant="quiet" label="Remove" title={`Remove ${f.label}?`} note="It disappears from every contact. If you add a field with the same name again, the old values come back." method="DELETE" url={`/crm-fields/${f.id}`} done="Field removed" /></td></tr>)}</Table> : <Empty title="No fields of your own">Add what your business needs to know about each person.</Empty>}</Panel>
    </div></>;
}
