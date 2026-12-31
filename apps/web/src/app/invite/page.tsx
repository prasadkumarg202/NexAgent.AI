import { headers } from "next/headers";
import { auth, clientIp } from "@agentops/server";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { Form } from "@/components/form";
import { getBrand, platformName } from "@/lib/session";
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams, h = await headers();
  const i = typeof token === "string" && token ? await auth.inspectInvite(token, { ip: clientIp(h), userAgent: "" }) : null;
  if (!i) return <AuthPage brand={{ name: "Invitation" }} heading="This invitation doesn't work" note="It expired, was withdrawn, or was already used. Ask for a new one.">{null}</AuthPage>;
  const b = await getBrand(i.slug);
  return <AuthPage brand={b ? { name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email } : { name: await platformName() }} heading={`Join ${i.orgName}`} note={i.hasAccount ? `You already have an account for ${i.email}. Enter its password to join.` : `Create your account for ${i.email}.`}>
    <Form spec={{ schema: "AcceptInvite", method: "POST", url: "/auth/accept-invite", submit: "Join", next: "/", fields: [{ name: "token", label: "", type: "hidden", value: token }, ...(i.hasAccount ? [] : [{ name: "fullName", label: "Your name", autoComplete: "name" }]), { name: "password", label: "Password", type: "password", autoComplete: i.hasAccount ? "current-password" : "new-password", hint: i.hasAccount ? undefined : "At least 12 characters." }] }} /></AuthPage>;
}
