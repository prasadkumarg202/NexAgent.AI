import { AuthPage } from "@/components/auth-page";
import { Form } from "@/components/form";
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  return <AuthPage brand={{ name: "Password reset" }} heading="Choose a new password"><Form spec={{ schema: "Reset", method: "POST", url: "/auth/reset", submit: "Save password", done: "Password saved. Sign in with it.", next: "/login", fields: [{ name: "token", label: "", type: "hidden", value: (await searchParams).token ?? "" }, { name: "password", label: "New password", type: "password", autoComplete: "new-password", hint: "At least 12 characters." }] }} /></AuthPage>;
}
