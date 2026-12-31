import { config } from "@agentops/server";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { getBrand } from "@/lib/session";
import { ForgotForm } from "./forgot-form";
export default async function Page({ searchParams }: { searchParams: Promise<{ a?: string }> }) {
  const { a } = await searchParams, b = typeof a === "string" ? await getBrand(a) : undefined;
  return <AuthPage brand={b ? { name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email } : { name: config().PLATFORM_NAME }} heading="Reset your password"><ForgotForm slug={b?.slug} /></AuthPage>;
}
