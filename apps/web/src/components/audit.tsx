import { tenants } from "@agentops/server";
import Link from "next/link";
import { fmtTime, load } from "@/lib/session";
import { button, Empty, PageHead, Panel, Table } from "./ui";
const WORDS: Record<string, string> = {
  "auth.login": "Signed in", "auth.password_reset": "Reset their password", "auth.password_changed": "Changed their password", "platform.admin_created": "Set up the platform", "agency.created": "Created the agency", "agency.updated": "Edited the agency", "agency.active": "Activated the agency", "agency.suspended": "Suspended the agency",
  "customer.created": "Created the customer", "customer.updated": "Edited the customer", "customer.active": "Activated the customer", "customer.suspended": "Suspended the customer", "member.invited": "Invited someone", "member.invite_revoked": "Withdrew an invitation", "member.joined": "Joined the team", "member.role_changed": "Changed a role", "member.removed": "Removed a team member",
  "plan.created": "Created a plan", "plan.updated": "Edited a plan", "subscription.started": "Started a plan", "subscription.plan_changed": "Changed the plan", "subscription.cancel_scheduled": "Scheduled a cancellation", "subscription.cancelled": "Cancelled the plan", "subscription.past_due": "Payment became due", "subscription.expired": "Plan expired", "subscription.renewed": "Plan renewed",
  "payment.recorded": "Recorded a payment", "branding.updated": "Changed branding", "branding.logo_uploaded": "Uploaded a logo", "branding.favicon_uploaded": "Uploaded a favicon",
  "channel.connected": "Connected a channel", "channel.updated": "Changed a channel", "channel.removed": "Removed a channel", "channel.reconnected": "Checked a channel again", "channel.secret_replaced": "Replaced a channel's password", "channel.template_submitted": "Sent a template to Meta", "channel.chat_started": "Wrote to someone first",
  "draft.approved": "Approved an AI reply", "draft.rejected": "Dropped an AI reply", "ticket.opened": "Opened a ticket", "ticket.updated": "Changed a ticket",
  "voice.settings_saved": "Changed voice settings", "voice.connection_added": "Added a voice connection", "voice.connection_removed": "Removed a voice connection", "voice.number_added": "Added a phone number", "voice.number_removed": "Removed a phone number", "voice.consent_recorded": "Recorded consent to be called", "voice.consent_withdrawn": "Withdrew consent to be called", "voice.call_started": "Called someone",
};
export async function Audit({ orgId, before }: { orgId: string; before?: string }) {
  const rows = await load((tx) => tenants.auditLog(tx, orgId, before && !Number.isNaN(Date.parse(before)) ? before : undefined));
  return <><PageHead title="Activity" note="Every change, newest first. Entries can't be edited or deleted." /><Panel>{rows.length ? <Table head={["When", "Who", "What", "Account", "Details"]}>{rows.map((r) => <tr key={r.id}><td className="num whitespace-nowrap text-soft">{fmtTime(r.created_at)}</td><td className="whitespace-nowrap">{r.actor ?? "System"}</td><td className="whitespace-nowrap">{WORDS[r.action] ?? r.action}</td><td>{r.org_name ?? ""}</td><td className="text-soft">{r.details.email ?? r.details.name ?? r.details.reference ?? r.details.to ?? r.details.plan ?? ""}</td></tr>)}</Table> : <Empty title="Nothing here yet" />}</Panel>
    {rows.length === 100 && <Link href={`?before=${rows.at(-1)!.created_at.toISOString()}`} className={button({ variant: "outline", className: "mt-4" })}>Older activity</Link>}</>;
}
