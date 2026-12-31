import { channels } from "@agentops/server";
import { notFound } from "next/navigation";
import { Form } from "@/components/form";
import { PageHead, Panel } from "@/components/ui";
import { load, workspace } from "@/lib/session";
const A = ({ href, children }: { href: string; children: React.ReactNode }) => <a className="underline" href={href} target="_blank" rel="noopener">{children}</a>;
export default async function Page({ params }: PageProps<"/portal/[slug]/channels/whatsapp">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), { agents } = await load((tx) => channels.list(tx, org.id));
  if (!perms.has("channels.write") || !agents.length) notFound();
  return <><PageHead title="Connect WhatsApp" note="This uses Meta's official WhatsApp Business Platform. You need a phone number that isn't in use in the WhatsApp app." />
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[1.4fr_1fr]"><Panel title="Details from Meta"><div className="p-5"><Form spec={{ schema: "NewWhatsApp", method: "POST", url: `/orgs/${org.id}/channels/whatsapp`, submit: "Check and connect", done: "Number saved", next: `/portal/${slug}/channels/{id}`, fields: [
      { name: "name", label: "Name", value: "WhatsApp", hint: "Only your team sees this." }, { name: "agentId", label: "Agent that answers", type: "select", value: agents[0]!.id, options: agents.map((a) => [a.id, a.name]) },
      { name: "phoneNumberId", label: "Phone number ID" }, { name: "wabaId", label: "WhatsApp Business account ID" }, { name: "accessToken", label: "Permanent access token", type: "password", autoComplete: "new-password" }, { name: "appSecret", label: "App secret", type: "password", autoComplete: "new-password", hint: "The token and the secret are stored encrypted. Nobody can read them again here." },
      { name: "pin", label: "Two-step PIN", optional: true, hint: "Six digits. Only for a number that was never registered with Meta: this registers it with the PIN you choose." }] }} /></div></Panel>
      <Panel title="Where to find them"><ol className="list-decimal space-y-3 py-5 pr-5 pl-9 text-sm">
        <li>Go to <A href="https://developers.facebook.com/apps">Meta for Developers</A>, create a Business app and add WhatsApp to it.</li>
        <li>In the app, open WhatsApp, then API setup. Add your number, and copy the phone number ID and the WhatsApp Business account ID.</li>
        <li>In App settings, then Basic, copy the app secret. Publish the app, or Meta sends no real messages to it.</li>
        <li>In <A href="https://business.facebook.com/settings/system-users">Business settings, System users</A>, make a system user, give it the app and the WhatsApp account, and create a token that never expires with the permissions whatsapp_business_messaging and whatsapp_business_management.</li>
        <li>Add a payment method to the WhatsApp account. Meta bills you directly for messages.</li></ol></Panel></div></>;
}
