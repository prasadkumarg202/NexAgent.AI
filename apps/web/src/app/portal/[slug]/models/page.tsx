import { providers } from "@agentops/server";
import { AiProviders } from "@/components/ai-providers";
import { Empty, PageHead, Panel, Table } from "@/components/ui";
import { load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]/models">) {
  const { org, perms } = await workspace((await params).slug, "customer"), list = await load((tx) => providers.usable(tx, org.id)), included = list.filter((m) => m.owner_type !== "customer");
  return <><PageHead title="AI models" note="Your agents can use any of these." /><div className="space-y-6"><Panel title="Included with your plan">{included.length ? <Table head={["Model", "Provider"]}>{included.map((m) => <tr key={m.model_id}><td className="font-medium">{m.label}</td><td>{m.provider_name}</td></tr>)}</Table> : <Empty title="No models included yet">{perms.has("providers.write") ? "Connect your own provider below." : "Ask your account's admin to connect one."}</Empty>}</Panel>
    {perms.has("providers.write") && <><h2 className="text-lg font-semibold">Your own providers</h2><AiProviders orgId={org.id} type="customer" /></>}</div></>;
}
