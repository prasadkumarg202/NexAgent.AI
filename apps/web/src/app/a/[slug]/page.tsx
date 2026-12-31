import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AuthPage, logoUrl } from "@/components/auth-page";
import { LoginForm } from "@/components/login";
import { currentUser, getBrand } from "@/lib/session";
import { brandMeta } from "@/lib/brand-meta";
type P = { params: Promise<{ slug: string }> };
export const generateMetadata = async ({ params }: P): Promise<Metadata> => brandMeta((await params).slug);
export default async function Page({ params }: P) {
  const { slug } = await params, b = await getBrand(slug);
  if (!b) notFound();
  if (await currentUser()) redirect("/");
  return <AuthPage brand={{ name: b.display_name, color: b.primary_color, logo: logoUrl(b), support: b.support_email }} heading={b.login_heading ?? "Sign in"}><LoginForm slug={slug} /></AuthPage>;
}
