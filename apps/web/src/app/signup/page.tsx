import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AuthPage } from "@/components/auth-page";
import { currentUser, platformName, site } from "@/lib/session";
import { SignUpForm } from "./signup-form";
// An agency's own address has no sign-up: its customers come by invitation from the agency.
const ours = async () => (await site())?.kind === "platform";
export async function generateMetadata(): Promise<Metadata> { return (await ours()) ? { title: `Sign up for ${await platformName()}`, robots: { index: true } } : {}; }
export default async function Page() {
  if (!(await ours())) notFound();
  if (await currentUser()) redirect("/");
  return <AuthPage brand={{ name: await platformName() }} heading="Sign up">
    <SignUpForm />
  </AuthPage>;
}
