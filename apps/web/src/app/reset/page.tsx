import { siteBrand } from "@/lib/session";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { Form } from "@/components/form";
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const b = await siteBrand();
  return <AuthPage brand={b ? { name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email } : { name: "Password reset" }} heading="Choose a new password"><Form spec={{ schema: "Reset", method: "POST", url: "/auth/reset", submit: "Save password", done: "Password saved. Sign in with it.", next: "/login", fields: [{ name: "token", label: "", type: "hidden", value: (await searchParams).token ?? "" }, { name: "password", label: "New password", type: "password", autoComplete: "new-password", hint: "At least 12 characters." }] }} /></AuthPage>;
}
