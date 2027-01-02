import type { Metadata } from "next";
import Link from "next/link";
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
  return <AuthPage brand={{ name: await platformName() }} heading="Sign up" note="Tell us who you are. We check each request, then send you an invitation link.">
    <SignUpForm />
    <p className="mt-6 text-sm text-soft">We use these details only to answer your request.</p>
    <p className="mt-2 text-sm">Already have an account? <Link href="/login" className="underline">Sign in</Link></p>
  </AuthPage>;
}
