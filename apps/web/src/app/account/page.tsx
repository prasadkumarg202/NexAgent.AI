import Link from "next/link";
import { Form } from "@/components/form";
import { Facts, PageHead, Panel } from "@/components/ui";
import { requireUser } from "@/lib/session";
export default async function Page() {
  const u = await requireUser();
  return <main className="mx-auto max-w-xl px-4 py-8"><Link href="/" className="mb-4 inline-block text-sm underline">Back to your dashboard</Link><PageHead title="Your account" /><div className="space-y-6"><Panel><Facts items={[["Name", u.full_name], ["Email", u.email]]} /></Panel>
    <Panel title="Change password"><div className="p-5"><Form spec={{ schema: "ChangePassword", method: "POST", url: "/auth/password", submit: "Change password", done: "Password changed. Other devices were signed out.", fields: [{ name: "current", label: "Current password", type: "password", autoComplete: "current-password" }, { name: "password", label: "New password", type: "password", autoComplete: "new-password", hint: "At least 12 characters." }] }} /></div></Panel></div></main>;
}
