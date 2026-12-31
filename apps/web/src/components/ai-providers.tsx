import { PROVIDERS, providers, type OrgType, type ProviderKind } from "@agentops/server";
import { load } from "@/lib/session";
import { ConnectProvider } from "./connect-provider";
import { Act, Confirm, FormDialog } from "./form";
import { Empty, Panel, Status, Table } from "./ui";

const usd = (micros: number) => (micros ? `$${(micros / 1e6).toLocaleString("en", { maximumFractionDigits: 3 })}` : "Free");
export async function AiProviders({ orgId, type }: { orgId: string; type: OrgType }) {
  const list = await load((tx) => providers.list(tx, orgId)), below = type === "platform" ? "all agencies and customers" : "your customers";
  return <div className="space-y-6">
    {!list.length && <Panel><Empty title="No AI provider connected yet">{type === "customer" ? "Connect your own if you want your agents to use it." : `Connect one with a free key, share it with ${below}, and their agents can start answering.`}</Empty></Panel>}
    {list.map((p) => <Panel key={p.id} title={p.name} action={<div className="flex flex-wrap items-center gap-2">{!p.enabled && <Status value="off" />}{type !== "customer" && <span className="text-sm text-soft">{p.shared ? `Shared with ${below}` : "Not shared"}</span>}
      {type !== "customer" && <Act variant="quiet" label={p.shared ? "Stop sharing" : "Share"} method="PATCH" url={`/providers/${p.id}`} body={{ shared: !p.shared }} done={p.shared ? "No longer shared" : "Shared"} />}
      <Act variant="quiet" label={p.enabled ? "Turn off" : "Turn on"} method="PATCH" url={`/providers/${p.id}`} body={{ enabled: !p.enabled }} done={p.enabled ? "Turned off" : "Turned on"} />
      <FormDialog variant="quiet" label="Replace key" title={`Replace the ${p.name} key`} note="The new key is checked before it is saved." spec={{ schema: "EditProvider", method: "PATCH", url: `/providers/${p.id}`, submit: "Check and save", done: "Key replaced", fields: [{ name: "key", label: "New API key", type: "password", hint: p.key_hint ? `The current key ends in ${p.key_hint}` : undefined }] }} />
      <Confirm label="Remove" title={`Remove ${p.name}?`} note="Its key is erased. Agents that use its models switch to another model you allow, or show their fallback message." method="DELETE" url={`/providers/${p.id}`} done="Provider removed" /></div>}>
      {p.models.length ? <Table head={["Model", { label: "Reading, per million tokens", right: true }, { label: "Writing, per million tokens", right: true }, ""]}>{p.models.map((m: any) => <tr key={m.id}><td><p className="font-medium">{m.label} {!m.enabled && <Status value="off" />}</p><p className="text-soft break-all">{m.model}</p></td><td className="num text-right">{usd(m.inputUsdMicros)}</td><td className="num text-right">{usd(m.outputUsdMicros)}</td>
        <td><div className="flex justify-end gap-1"><FormDialog variant="quiet" label="Prices" title={`Prices for ${m.label}`} spec={{ schema: "EditModel", method: "PATCH", url: `/models/${m.id}`, submit: "Save prices", done: "Prices saved", fields: priceFields(m) }} /><Act variant="quiet" label={m.enabled ? "Turn off" : "Turn on"} method="PATCH" url={`/models/${m.id}`} body={{ enabled: !m.enabled }} /><Act variant="quiet" label="Remove" method="DELETE" url={`/models/${m.id}`} done="Model removed" /></div></td></tr>)}</Table>
        : <Empty title="No models yet">Add the ID of a model that this provider offers.</Empty>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3"><p className="max-w-[60ch] text-sm text-soft">{PROVIDERS[p.kind as ProviderKind].note}</p>
        <FormDialog variant="outline" label="Add a model" title={`Add a model from ${p.name}`} spec={{ schema: "NewModel", method: "POST", url: `/providers/${p.id}/models`, submit: "Add model", done: "Model added", fields: [{ name: "model", label: "Model ID", hint: "Exactly as the provider writes it." }, { name: "label", label: "Name to show", optional: true }, ...priceFields()] }} /></div>
    </Panel>)}
    <ConnectProvider orgId={orgId} type={type} below={below} />
  </div>;
}
const priceFields = (m?: any) => [{ name: "inputUsdMicros", label: "Reading price ($ per million)", type: "usd" as const, value: m?.inputUsdMicros ?? 0, half: true }, { name: "outputUsdMicros", label: "Writing price ($ per million)", type: "usd" as const, value: m?.outputUsdMicros ?? 0, half: true, hint: "Use 0 for a free model." }];
