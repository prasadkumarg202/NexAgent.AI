import Link from "next/link";
import { redirect } from "next/navigation";
import { ROLES, tenants } from "@agentops/server";
import { AuthPage } from "@/components/auth-page";
import { getBrand, load, requireUser, site, siteBrand, platformName } from "@/lib/session";
export default async function Home({ searchParams }: { searchParams: Promise<{ switch?: string }> }) {
  const u = await requireUser();
  const all = await load((tx) => tenants.workspaces(tx, u.id)), own = await siteBrand();
  // An agency's domain offers only that agency's accounts.
  const list = (await site())?.kind === "agency" ? (await Promise.all(all.map(async (w) => ((await getBrand(w.slug)) ? w : null)))).filter((w) => w !== null) : all;
  const href = (w: (typeof list)[number]) => (w.type === "platform" ? "/admin" : w.type === "agency" ? `/agency/${w.slug}` : `/portal/${w.slug}`);
  if (list.length === 1 && !(await searchParams).switch) redirect(href(list[0]!));
  if (!list.length) return <AuthPage brand={{ name: own?.display_name ?? "Your account" }} heading="No active account" note="Your access was removed or paused. Contact whoever invited you."><Link href="/account" className="underline">Your account</Link></AuthPage>;
  return <AuthPage brand={{ name: list.some((w) => w.type === "platform") ? await platformName() : own?.display_name ?? "Your accounts" }} heading="Choose an account"><ul className="divide-y divide-line rounded-lg border border-line bg-card">{list.map((w) => <li key={w.id}><Link href={href(w)} className="block px-4 py-3 hover:bg-paper"><span className="font-medium">{w.name}</span><span className="block text-sm text-soft">{ROLES[w.role_key].name}</span></Link></li>)}</ul></AuthPage>;
}
