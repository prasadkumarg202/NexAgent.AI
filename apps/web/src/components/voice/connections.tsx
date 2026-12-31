import { SPEECH_KINDS } from "@agentops/server/shared";
import { voice } from "@agentops/server";
import { load } from "@/lib/session";
import { Confirm, FormDialog } from "../form";
import { Empty, Panel, Table } from "../ui";

const KINDS = { ...SPEECH_KINDS, twilio: "Twilio phone calls" } as Record<string, string>;
/** An account's own keys for speech and phone calls. Agencies can share theirs with their customers. */
export async function VoiceConnections({ orgId, type }: { orgId: string; type: "agency" | "customer" }) {
  const list = await load((tx) => voice.connections(tx, orgId)), agency = type === "agency";
  const add = <FormDialog variant="outline" label="Add connection" title="Add a connection" note="The key is encrypted when you save it. Nobody can read it back, including you." spec={{ schema: "NewVoiceConnection", method: "POST", url: `/orgs/${orgId}/voice/connections`, submit: "Add connection", done: "Connection added", fields: [
    { name: "kind", label: "Provider", type: "select", options: Object.entries(KINDS), value: "groq", hint: "Groq has a free daily allowance. Sarvam covers Indian languages. Twilio carries phone calls." },
    { name: "name", label: "Name", hint: "Shown when you choose it, for example Groq main account." },
    { name: "accountId", label: "Twilio Account SID", optional: true, hint: "Only for Twilio. It starts with AC." },
    { name: "secret", label: "API key, or Twilio Auth Token", type: "password", autoComplete: "new-password" },
    ...(agency ? [{ name: "shared", label: "Who can use it", type: "select" as const, options: [["false", "Only this agency"], ["true", "All our customers"]] as [string, string][], value: "true" }] : []),
  ] }} />;
  return <Panel title="Speech and phone connections" action={add}>{list.length ? <Table head={["Name", "Provider", "Key", ...(agency ? ["Used by"] : []), ""]}>{list.map((c) => <tr key={c.id}><td className="font-medium">{c.name}</td><td>{KINDS[c.kind]}</td><td className="num text-soft">{c.secret_hint}</td>{agency && <td>{c.shared ? "All customers" : "This agency"}</td>}<td className="text-right"><Confirm variant="quiet" label="Remove" title={`Remove ${c.name}?`} note="Agents and phone numbers that use it stop working with it at once." method="DELETE" url={`/voice-connections/${c.id}`} done="Connection removed" /></td></tr>)}</Table> : <Empty title="No connections yet">{agency ? "Add a speech provider or a Twilio account, and share it with your customers." : "Add your own speech provider or Twilio account here."}</Empty>}</Panel>;
}
