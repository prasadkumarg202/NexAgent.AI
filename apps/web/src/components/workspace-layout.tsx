import { ROLES, tenants } from "@agentops/server";
import { brandStyle, getBrand, load, requireUser, workspace } from "@/lib/session";
import { logoUrl } from "./auth-page";
import { Shell, type NavItem } from "./shell";
/** Shared by agencies and customers, so the platform's name can't slip into either. */
export async function WorkspaceLayout({ slug, type, nav, children }: { slug: string; type: "agency" | "customer"; nav: (NavItem & { perm?: string })[]; children: React.ReactNode }) {
  const { org, perms } = await workspace(slug, type), u = await requireUser(), b = await getBrand(slug), list = await load((tx) => tenants.workspaces(tx, u.id));
  const mine = list.find((w) => w.id === org.id);
  return <div style={b ? brandStyle(b.primary_color) : undefined}><Shell brand={b?.display_name ?? org.name} logo={logoUrl(b)} account={type === "customer" ? org.name : undefined} role={mine ? ROLES[mine.role_key].name : "Viewing as provider"} user={{ name: u.full_name, email: u.email }} signOutTo={`/a/${slug}`} canSwitch={list.length > 1 || !mine} items={nav.filter((n) => !n.perm || perms.has(n.perm)).map(({ href, label, icon }) => ({ href, label, icon }))}>{children}</Shell></div>;
}
