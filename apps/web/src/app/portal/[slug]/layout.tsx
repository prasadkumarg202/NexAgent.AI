import type { Metadata } from "next";
import { WorkspaceLayout } from "@/components/workspace-layout";
import { brandMeta } from "@/lib/brand-meta";
export const generateMetadata = async ({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> => brandMeta((await params).slug);
export default async function Layout({ params, children }: LayoutProps<"/portal/[slug]">) {
  const { slug } = await params, b = `/portal/${slug}`;
  return <WorkspaceLayout slug={slug} type="customer" nav={[{ href: b, label: "Overview", icon: "dashboard" }, { href: `${b}/inbox`, label: "Inbox", icon: "inbox", perm: "agents.read" }, { href: `${b}/tickets`, label: "Tickets", icon: "tickets", perm: "agents.read" }, { href: `${b}/website`, label: "Website chat", icon: "website", perm: "agents.read" }, { href: `${b}/channels`, label: "WhatsApp and email", icon: "channels", perm: "agents.read" }, { href: `${b}/voice`, label: "Voice calls", icon: "voice", perm: "agents.read" }, { href: `${b}/agents`, label: "Agents", icon: "agents", perm: "agents.read" }, { href: `${b}/knowledge`, label: "Knowledge", icon: "knowledge", perm: "agents.read" }, { href: `${b}/models`, label: "AI models", icon: "models", perm: "agents.read" }, { href: `${b}/usage`, label: "Usage", icon: "usage", perm: "billing.read" }, { href: `${b}/team`, label: "Team", icon: "team" }, { href: `${b}/subscription`, label: "Your subscription", icon: "billing", perm: "billing.read" }, { href: `${b}/audit`, label: "Activity", icon: "audit", perm: "audit.read" }]}>{children}</WorkspaceLayout>;
}
