import { billing, money, tenants } from "@agentops/server";
import { per } from "@/components/billing";
import { Facts, PageHead, Panel, Status } from "@/components/ui";
import { fmtDate, getBrand, load, workspace } from "@/lib/session";
export default async function Page({ params }: PageProps<"/portal/[slug]">) {
  const { slug } = await params, { org, perms } = await workspace(slug, "customer"), b = await getBrand(slug);
  const { t, s } = await load(async (tx) => ({ t: await tenants.team(tx, org.id), s: perms.has("billing.read") ? await billing.liveSubscription(tx, org.id) : undefined }));
  return <><PageHead title={org.name} /><Panel title="Your account"><Facts items={[["Team members", t.members.length], ...(perms.has("billing.read") ? [["Plan", s ? <span key="p">{s.plan_name}, {money(s.amount_minor, s.currency)} {per(s.interval)} <Status value={s.status} /></span> : "No plan yet"] as [string, React.ReactNode]] : []), ["Customer since", fmtDate(org.created_at)], ...(b?.support_email ? [["Support", <a key="m" className="underline" href={`mailto:${b.support_email}`}>{b.support_email}</a>] as [string, React.ReactNode]] : [])]} /></Panel></>;
}
