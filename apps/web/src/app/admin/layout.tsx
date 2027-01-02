import { config, signups, tenants } from "@agentops/server";
import { Shell } from "@/components/shell";
import { load, platformWorkspace, requireUser } from "@/lib/session";
export const generateMetadata = () => ({ title: config().PLATFORM_NAME });
export default async function Layout({ children }: { children: React.ReactNode }) {
  const u = await requireUser(); await platformWorkspace();
  const { n, waiting } = await load(async (tx) => ({ n: (await tenants.workspaces(tx, u.id)).length, waiting: await signups.waiting(tx) }));
  return <Shell brand={config().PLATFORM_NAME} logo={null} role="Super Admin" user={{ name: u.full_name, email: u.email }} signOutTo="/login" canSwitch={n > 1} items={[{ href: "/admin", label: "Dashboard", icon: "dashboard" }, { href: "/admin/agencies", label: "Agencies", icon: "accounts" }, { href: "/admin/signups", label: "Sign-ups", icon: "signups", count: waiting }, { href: "/admin/plans", label: "Plans", icon: "plans" }, { href: "/admin/models", label: "AI models", icon: "models" }, { href: "/admin/invoices", label: "Invoices", icon: "invoices" }, { href: "/admin/usage", label: "Usage", icon: "usage" }, { href: "/admin/payments", label: "Getting paid", icon: "payments" }, { href: "/admin/team", label: "Team", icon: "team" }, { href: "/admin/audit", label: "Activity", icon: "audit" }]}>{children}</Shell>;
}
