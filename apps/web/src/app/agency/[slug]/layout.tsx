import type { Metadata } from "next";
import { WorkspaceLayout } from "@/components/workspace-layout";
import { brandMeta } from "@/lib/brand-meta";
export const generateMetadata = async ({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> => brandMeta((await params).slug);
export default async function Layout({ params, children }: LayoutProps<"/agency/[slug]">) {
  const { slug } = await params, b = `/agency/${slug}`;
  return <WorkspaceLayout slug={slug} type="agency" nav={[{ href: b, label: "Dashboard", icon: "dashboard" }, { href: `${b}/customers`, label: "Customers", icon: "accounts" }, { href: `${b}/plans`, label: "Plans", icon: "plans", perm: "plans.write" }, { href: `${b}/models`, label: "AI models", icon: "models", perm: "providers.write" }, { href: `${b}/invoices`, label: "Invoices", icon: "invoices", perm: "subscriptions.write" }, { href: `${b}/usage`, label: "Usage", icon: "usage", perm: "billing.read" }, { href: `${b}/payments`, label: "Getting paid", icon: "payments", perm: "payments.setup" }, { href: `${b}/voice`, label: "Voice calls", icon: "voice", perm: "providers.write" }, { href: `${b}/team`, label: "Team", icon: "team" }, { href: `${b}/branding`, label: "Branding", icon: "branding", perm: "branding.write" }, { href: `${b}/subscription`, label: "Your subscription", icon: "billing", perm: "billing.read" }, { href: `${b}/audit`, label: "Activity", icon: "audit", perm: "audit.read" }]}>{children}</WorkspaceLayout>;
}
