import { tenants } from "@agentops/server";
import { logoUrl } from "@/components/auth-page";
import { DomainsPanel } from "@/components/domains";
import { Form, ImageUpload } from "@/components/form";
import { PageHead, Panel } from "@/components/ui";
import { getBrand, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/agency/[slug]/branding">) {
  const { slug } = await params, { org } = await workspace(slug, "agency"), b = await load((tx) => tenants.branding(tx, org.id)), pub = await getBrand(slug);
  const icon = pub?.favicon_version ? `/api/v1/brand/${org.id}/favicon?v=${pub.favicon_version.getTime()}` : null;
  return <><PageHead title="Branding" note={<>Your customers see this on every screen, invitation and email. <a className="underline" href={`/a/${slug}`}>Your sign-in page</a> uses it too.</>} />
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2"><Panel title="Name and colours"><div className="p-5"><Form key={b.updated_at?.toISOString()} spec={{ schema: "Branding", method: "PUT", url: `/orgs/${org.id}/branding`, submit: "Save branding", done: "Branding saved", fields: [{ name: "displayName", label: "Name customers see", value: b.display_name }, { name: "primaryColor", label: "Main colour", type: "color", value: b.primary_color, half: true, hint: "Buttons and highlights." }, { name: "secondaryColor", label: "Second colour", type: "color", value: b.secondary_color, half: true, hint: "Used by the chat widget." }, { name: "loginHeading", label: "Sign-in page heading", optional: true, value: b.login_heading }, { name: "supportEmail", label: "Support email", type: "email", optional: true, value: b.support_email }, { name: "emailSenderName", label: "Name on emails", optional: true, value: b.email_sender_name, hint: "Uses the name above if empty." }] }} /></div></Panel>
      <Panel title="Images"><div className="space-y-6 p-5"><ImageUpload label="Logo" url={`/orgs/${org.id}/branding/logo`} current={logoUrl(pub)} /><ImageUpload label="Favicon" url={`/orgs/${org.id}/branding/favicon`} current={icon} /></div></Panel></div>
    <div className="mt-6"><DomainsPanel orgId={org.id} /></div></>;
}
