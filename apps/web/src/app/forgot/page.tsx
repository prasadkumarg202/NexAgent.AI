import { config } from "@agentops/server";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { brandMeta } from "@/lib/brand-meta";
import { getBrand } from "@/lib/session";
import { ForgotForm } from "./forgot-form";
type P = { searchParams: Promise<{ a?: string }> };
export async function generateMetadata({ searchParams }: P) { const { a } = await searchParams; return typeof a === "string" ? brandMeta(a) : {}; }
export default async function Page({ searchParams }: P) {
  const { a } = await searchParams, b = typeof a === "string" ? await getBrand(a) : undefined;
  return <AuthPage brand={b ? { name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email } : { name: config().PLATFORM_NAME }} heading="Reset your password"><ForgotForm slug={b?.slug} /></AuthPage>;
}
