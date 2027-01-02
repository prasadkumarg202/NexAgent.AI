import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ROLES, tenants } from "@agentops/server";
import { AuthPage } from "@/components/auth-page";
import { HomePage } from "@/components/home/home-page";
import { currentUser, getBrand, load, requireUser, site, siteBrand, platformName } from "@/lib/session";
/** Visitors see the platform's home page on its own address only. An agency's address goes straight to its sign-in page. */
const visiting = async () => !(await currentUser()) && (await site())?.kind === "platform";
export async function generateMetadata(): Promise<Metadata> {
  if (!(await visiting())) return {};
  const title = `${await platformName()}: AI agents you can sell under your own brand`, description = "AI chat agents that agencies offer to their clients, with their own name, logo and colours. See what it does and how to sign up.";
  return { title, description, robots: { index: true }, openGraph: { title, description, type: "website" } };
}
export default async function Home({ searchParams }: { searchParams: Promise<{ switch?: string }> }) {
  if (await visiting()) return <HomePage />;
  const u = await requireUser();
  const all = await load((tx) => tenants.workspaces(tx, u.id)), own = await siteBrand();
  // An agency's domain offers only that agency's accounts.
  const list = (await site())?.kind === "agency" ? (await Promise.all(all.map(async (w) => ((await getBrand(w.slug)) ? w : null)))).filter((w) => w !== null) : all;
  const href = (w: (typeof list)[number]) => (w.type === "platform" ? "/admin" : w.type === "agency" ? `/agency/${w.slug}` : `/portal/${w.slug}`);
  if (list.length === 1 && !(await searchParams).switch) redirect(href(list[0]!));
  if (!list.length) return <AuthPage brand={{ name: own?.display_name ?? "Your account" }} heading="No active account" note="Your access was removed or paused. Contact whoever invited you."><Link href="/account" className="underline">Your account</Link></AuthPage>;
  return <AuthPage brand={{ name: list.some((w) => w.type === "platform") ? await platformName() : own?.display_name ?? "Your accounts" }} heading="Choose an account"><ul className="divide-y divide-line rounded-lg border border-line bg-card">{list.map((w) => <li key={w.id}><Link href={href(w)} className="block px-4 py-3 hover:bg-paper"><span className="font-medium">{w.name}</span><span className="block text-sm text-soft">{ROLES[w.role_key].name}</span></Link></li>)}</ul></AuthPage>;
}
