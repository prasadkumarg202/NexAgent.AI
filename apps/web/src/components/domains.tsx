import { domains } from "@agentops/server";
import { load } from "@/lib/session";
import { Confirm, FormDialog } from "./form";
import { CheckDomain } from "./pay";
import { Empty, Panel, Status, Table } from "./ui";
export async function DomainsPanel({ orgId }: { orgId: string }) {
  const rows = await load((tx) => domains.domains(tx, orgId));
  return <Panel title="Your own web addresses" action={<FormDialog variant="outline" label="Add an address" title="Add an address" note="Use a name on a domain that you own. You'll get the DNS records to add." spec={{ schema: "NewDomain", method: "POST", url: `/orgs/${orgId}/domains`, submit: "Add address", done: "Address added", fields: [{ name: "hostname", label: "Address", hint: "For example portal.youragency.com" }, { name: "kind", label: "Used for", type: "select", options: [["portal", "Sign-in and dashboards"], ["chat", "Website chat widget"]], value: "portal" }] }} />}>
    {!rows.length ? <Empty title="No address of your own yet">Customers use the shared address until you add one, for example portal.youragency.com.</Empty> : <div className="divide-y divide-line">{rows.map((d: any) => <div key={d.id} className="py-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5"><p className="min-w-0"><span className="font-semibold break-all">{d.hostname}</span> <Status value={d.status === "failed" ? "stopped" : d.status} /><span className="block text-sm text-soft">{d.kind === "portal" ? "Sign-in and dashboards" : "Website chat widget"}</span></p><div className="flex gap-2"><CheckDomain id={d.id} /><Confirm label="Remove" title={`Remove ${d.hostname}?`} note="Links that use it stop working straight away." method="DELETE" url={`/domains/${d.id}`} done="Address removed" /></div></div>
      {d.problem && <p className="mt-2 px-5 text-sm text-bad">{d.problem}</p>}
      {d.status !== "verified" && <div className="mt-3"><p className="px-5 text-sm text-soft">Add these where you manage the domain&apos;s DNS. We check every few minutes for a week.</p><Table head={["Type", "Name", "Value"]}>{d.records.map((r: any) => <tr key={r.type + r.value}><td>{r.type}</td><td className="break-all">{r.name}</td><td className="font-mono break-all">{r.value}</td></tr>)}</Table>{d.records.length < 2 && <p className="px-5 pt-2 text-sm">You also need an A record that points to this server. Ask your provider for its address.</p>}</div>}
      {d.status === "verified" && <p className="mt-2 px-5 text-sm text-soft">Keep both DNS records. If they&apos;re removed for three days, the address stops working.</p>}
    </div>)}</div>}</Panel>;
}
