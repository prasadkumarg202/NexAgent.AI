import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { LoginForm } from "@/components/login";
import { currentUser, siteBrand, platformName } from "@/lib/session";
export const generateMetadata = async () => ({ title: (await siteBrand())?.display_name ?? await platformName() });
export default async function Page() { if (await currentUser()) redirect("/");
  const b = await siteBrand();
  if (b) return <AuthPage brand={{ name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email }} heading={b.login_heading ?? "Sign in"}><LoginForm slug={b.slug} /></AuthPage>;
  return <AuthPage brand={{ name: await platformName() }} heading="Sign in"><LoginForm /><p className="mt-2 text-sm">No account yet? <Link className="underline" href="/signup">Sign up</Link></p></AuthPage>; }
