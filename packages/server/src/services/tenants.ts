import type { z } from "zod";
import { asUser, type Tx } from "../db";
import { config, urlOn } from "../config";
import { newToken, tokenHash } from "../crypto";
import { ApiError, conflict, forbidden, notFound } from "../errors";
import { ROLES, type OrgType, type RoleKey } from "../shared";
import type * as S from "../shared";
import type { User } from "./auth";
import { queueEmail } from "./email";
import { assignPlan } from "./billing";

export interface Ctx { tx: Tx; user: User; ip: string; /** Runs once the transaction has committed. */ after(fn: () => void): void }
/** One transaction as this user. Work given to after() runs only once it has committed. */
export async function inTx<T>(user: User, ip: string, fn: (c: Ctx) => Promise<T>) {
  const later: (() => void)[] = [];
  const out = await asUser(user.id, (tx) => fn({ tx, user, ip, after: (f) => later.push(f) }));
  for (const f of later) f();
  return out;
}
export interface Org { id: string; type: OrgType; parent_id: string | null; name: string; slug: string; status: "active" | "suspended"; created_at: Date }

export const audit = (c: Pick<Ctx, "tx" | "user" | "ip">, orgId: string, action: string, target: [string, string], details: object = {}) =>
  c.tx.q("insert into audit_logs (org_id, actor_user_id, action, target_type, target_id, details, ip) values ($1,$2,$3,$4,$5,$6,$7)",
    [orgId, c.user.id, action, target[0], target[1], details, c.ip]);

export const permissions = async (tx: Tx, orgId: string) =>
  (await tx.q<{ key: string }>("select key from permissions where $1::uuid in (select app.org_ids(key))", [orgId])).map((r) => r.key);

/** RLS is the guard. This turns a silent empty result into a clear 403 or 404. */
export async function need(tx: Tx, orgId: string, perm: string, type?: OrgType): Promise<Org> {
  const r = await tx.one<Org & { ok: boolean }>("select o.*, o.id in (select app.org_ids($2)) ok from organizations o where id = $1 and deleted_at is null", [orgId, perm]);
  if (!r || (type && r.type !== type)) throw notFound("That account");
  if (!r.ok) throw forbidden();
  return r;
}
export const orgBySlug = (tx: Tx, slug: string, type: OrgType) =>
  tx.one<Org>("select o.* from organizations o where slug = $1 and type = $2 and deleted_at is null and id in (select app.org_ids())", [slug, type]);

export const workspaces = (tx: Tx, userId: string) =>
  tx.q<{ id: string; type: OrgType; name: string; slug: string; role_key: RoleKey }>(
    `select o.id, o.type, o.name, o.slug, m.role_key from memberships m join organizations o on o.id = m.org_id
     where m.user_id = $1 and o.id in (select app.org_ids()) order by o.type, o.name`, [userId]);

/** Where a customer's website loads the chat from: the agency's chat address, else its main one, else the shared one. */
export async function chatUrl(tx: Tx, orgId: string) {
  return urlOn((await tx.one("select coalesce(app.agency_host($1, 'chat'), app.agency_host($1)) h", [orgId]))?.h);
}
/** The address an account's people should see: the agency's own domain once verified, or the shared one. */
export async function siteUrl(tx: Tx, orgId: string) {
  return urlOn((await tx.one("select app.agency_host($1) h", [orgId]))?.h);
}

// ---- team
export async function invite(c: Ctx, orgId: string, input: z.infer<typeof S.Invite>) {
  const org = await need(c.tx, orgId, "members.write");
  if (ROLES[input.role].scope !== org.type) throw new ApiError(422, "invalid", "That role doesn't belong to this kind of account.", { role: "Choose another role." });
  if (await c.tx.one("select 1 from memberships m join users u on u.id = m.user_id where m.org_id = $1 and u.email = $2", [orgId, input.email]))
    throw conflict("already_member", "That person is already on this team.");
  await c.tx.q("update invitations set revoked_at = now() where org_id = $1 and email = $2 and accepted_at is null and revoked_at is null", [orgId, input.email]);
  const token = newToken();
  const inv = await c.tx.one("insert into invitations (org_id, email, role_key, token_hash, invited_by, expires_at) values ($1,$2,$3,$4,$5, now() + interval '7 days') returning id",
    [orgId, input.email, input.role, tokenHash(token), c.user.id]);
  // Mail to an agency's own customers and staff carries the agency's name, never the platform's.
  const brandOrg = org.type === "customer" ? org.parent_id : org.type === "agency" ? org.id : null;
  const b = brandOrg && org.type === "customer"
    ? await c.tx.one("select o.name, w.display_name, w.email_sender_name, w.support_email from organizations o left join white_label_settings w on w.org_id = o.id where o.id = $1", [brandOrg]) : undefined;
  // A customer's admin can't read the agency's row, so fall back to the public branding.
  const pub = org.type === "customer" && !b ? await c.tx.one("select display_name, support_email from app.public_branding($1)", [org.slug]) : undefined;
  const fromName = b?.email_sender_name ?? b?.display_name ?? b?.name ?? pub?.display_name ?? config().PLATFORM_NAME;
  const url = `${await siteUrl(c.tx, orgId)}/invite?token=${token}`;
  await queueEmail(c.tx, { orgId, to: input.email, fromName, replyTo: b?.support_email ?? pub?.support_email, subject: `You're invited to ${org.name}`,
    text: `${c.user.full_name} invited you to join ${org.name} as ${ROLES[input.role].name}.\n\nAccept the invitation:\n${url}\n\nThe link works once and expires in 7 days.` });
  await audit(c, orgId, "member.invited", ["invitation", inv!.id], { email: input.email, role: input.role });
  // With no mail server configured, the inviter has to pass the link on by hand.
  return { id: inv!.id as string, inviteUrl: config().SMTP_URL ? null : url };
}
export async function revokeInvite(c: Ctx, id: string) {
  const r = await c.tx.one("update invitations set revoked_at = now() where id = $1 and accepted_at is null and revoked_at is null returning org_id, email", [id]);
  if (!r) throw notFound("That invitation");
  await audit(c, r.org_id, "member.invite_revoked", ["invitation", id], { email: r.email });
}
export async function team(tx: Tx, orgId: string) {
  await need(tx, orgId, "members.read");
  const members = await tx.q("select m.id, m.role_key, m.created_at, u.id user_id, u.full_name, u.email, u.last_login_at from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by m.created_at", [orgId]);
  const invitations = await tx.q("select id, email, role_key, created_at, expires_at, expires_at < now() expired from invitations where org_id = $1 and accepted_at is null and revoked_at is null order by created_at desc", [orgId]);
  return { members, invitations };
}
export async function editMember(c: Ctx, id: string, input: z.infer<typeof S.EditMember>) {
  const m = await c.tx.one("select m.org_id, m.role_key, o.type from memberships m join organizations o on o.id = m.org_id where m.id = $1", [id]);
  if (!m) throw notFound("That team member");
  await need(c.tx, m.org_id, "members.write");
  if (ROLES[input.role].scope !== m.type) throw new ApiError(422, "invalid", "That role doesn't belong to this kind of account.");
  await c.tx.q("update memberships set role_key = $2 where id = $1", [id, input.role]);
  await audit(c, m.org_id, "member.role_changed", ["membership", id], { from: m.role_key, to: input.role });
}
export async function removeMember(c: Ctx, id: string) {
  const m = await c.tx.one("select m.org_id, u.email from memberships m join users u on u.id = m.user_id where m.id = $1", [id]);
  if (!m) throw notFound("That team member");
  await need(c.tx, m.org_id, "members.write");
  await audit(c, m.org_id, "member.removed", ["membership", id], { email: m.email });
  await c.tx.q("delete from memberships where id = $1", [id]);
}

// ---- agencies
export const agencies = (tx: Tx, search = "") => tx.q(
  `select o.id, o.name, o.slug, o.status, o.created_at, a.contact_email, s.plan_name, s.status sub_status, s.amount_minor, s.interval, s.currency, s.current_period_end,
     (select count(*) from organizations c where c.parent_id = o.id and c.deleted_at is null) customers
   from organizations o join agencies a on a.org_id = o.id left join subscriptions s on s.subscriber_org_id = o.id and s.status in ('trialing','active','past_due')
   where o.deleted_at is null and ($1 = '' or o.name ilike '%' || $1 || '%' or a.contact_email ilike '%' || $1 || '%') order by o.created_at desc limit 200`, [like(search)]);
export const agency = async (tx: Tx, id: string) => {
  const r = await tx.one("select o.id, o.name, o.slug, o.status, o.created_at, a.contact_email, a.commission_bps, a.notes from organizations o join agencies a on a.org_id = o.id where o.id = $1 and o.deleted_at is null", [id]);
  if (!r) throw notFound("That agency");
  return r;
};
export async function createAgency(c: Ctx, input: z.infer<typeof S.NewAgency>) {
  const p = await c.tx.one("select id from organizations where type = 'platform'");
  if (!p) throw forbidden();
  await need(c.tx, p.id, "platform.manage");
  const o = await c.tx.one("insert into organizations (type, parent_id, name, slug) values ('agency',$1,$2,$3) returning id", [p.id, input.name, input.slug]);
  const id = o!.id as string;
  await c.tx.q("insert into agencies (org_id, contact_email) values ($1,$2)", [id, input.contactEmail]);
  await c.tx.q("insert into white_label_settings (org_id, display_name) values ($1,$2)", [id, input.name.slice(0, 80)]);
  await audit(c, id, "agency.created", ["organization", id], { name: input.name });
  await assignPlan(c, id, { planId: input.planId, interval: input.interval });
  const inv = await invite(c, id, { email: input.adminEmail, role: "agency_admin" });
  return { id, slug: input.slug, inviteUrl: inv.inviteUrl };
}
export async function editAgency(c: Ctx, id: string, i: z.infer<typeof S.EditAgency>) {
  await need(c.tx, id, "platform.manage", "agency");
  await c.tx.q("update organizations set name = coalesce($2, name), status = coalesce($3::org_status, status) where id = $1", [id, i.name ?? null, i.status ?? null]);
  await c.tx.q("update agencies set contact_email = coalesce($2, contact_email), commission_bps = coalesce($3, commission_bps), notes = coalesce($4, notes) where org_id = $1", [id, i.contactEmail ?? null, i.commissionBps ?? null, i.notes ?? null]);
  await audit(c, id, i.status ? `agency.${i.status}` : "agency.updated", ["organization", id], i);
}

// ---- customers
const like = (s: string) => s.trim().slice(0, 100).replace(/[\\%_]/g, "\\$&");
export async function customers(tx: Tx, agencyId: string, search = "", page = 1) {
  await need(tx, agencyId, "customers.read", "agency");
  const rows = await tx.q(
    `select o.id, o.name, o.slug, o.status, o.created_at, c.contact_email, c.phone, s.plan_name, s.status sub_status, s.amount_minor, s.interval, s.currency, s.current_period_end, count(*) over () total
     from organizations o join customers c on c.org_id = o.id left join subscriptions s on s.subscriber_org_id = o.id and s.status in ('trialing','active','past_due')
     where c.agency_id = $1 and o.deleted_at is null and ($2 = '' or o.name ilike '%' || $2 || '%' or c.contact_email ilike '%' || $2 || '%')
     order by o.created_at desc, o.id limit 50 offset $3`, [agencyId, like(search), (page - 1) * 50]);
  return { total: (rows[0]?.total as number) ?? 0, page, items: rows.map(({ total: _, ...r }) => r) };
}
export async function customer(tx: Tx, id: string) {
  const r = await tx.one("select o.id, o.name, o.slug, o.status, o.created_at, c.agency_id, c.contact_email, c.phone, c.notes, c.usage_limits from organizations o join customers c on c.org_id = o.id where o.id = $1 and o.deleted_at is null", [id]);
  if (!r) throw notFound("That customer");
  return r;
}
export async function createCustomer(c: Ctx, agencyId: string, input: z.infer<typeof S.NewCustomer>) {
  await need(c.tx, agencyId, "customers.write", "agency");
  const o = await c.tx.one("insert into organizations (type, parent_id, name, slug) values ('customer',$1,$2,$3) returning id", [agencyId, input.name, input.slug]);
  const id = o!.id as string;
  await c.tx.q("insert into customers (org_id, agency_id, contact_email, phone) values ($1,$2,$3,$4)", [id, agencyId, input.contactEmail, input.phone]);
  await audit(c, id, "customer.created", ["organization", id], { name: input.name });
  if (input.planId) await assignPlan(c, id, { planId: input.planId, interval: input.interval });
  const inv = input.adminEmail ? await invite(c, id, { email: input.adminEmail, role: "customer_admin" }) : null;
  return { id, slug: input.slug, inviteUrl: inv?.inviteUrl ?? null };
}
export async function editCustomer(c: Ctx, id: string, i: z.infer<typeof S.EditCustomer>) {
  await need(c.tx, id, "customers.write", "customer");
  await c.tx.q("update organizations set name = coalesce($2, name), status = coalesce($3::org_status, status) where id = $1", [id, i.name ?? null, i.status ?? null]);
  await c.tx.q("update customers set contact_email = coalesce($2, contact_email), phone = coalesce($3, phone), notes = coalesce($4, notes), usage_limits = usage_limits || coalesce($5::jsonb, '{}') where org_id = $1",
    [id, i.contactEmail ?? null, i.phone ?? null, i.notes ?? null, i.usageLimits ? JSON.stringify(i.usageLimits) : null]);
  await audit(c, id, i.status ? `customer.${i.status}` : "customer.updated", ["organization", id], i);
}

// ---- branding
export const publicBranding = (tx: Tx, slug: string) => tx.one<{ org_id: string; slug: string; display_name: string; primary_color: string; secondary_color: string; support_email: string | null; login_heading: string | null; logo_version: Date | null; favicon_version: Date | null }>("select * from app.public_branding($1)", [slug]);
export async function branding(tx: Tx, orgId: string) {
  const o = await need(tx, orgId, "branding.write", "agency");
  return (await tx.one("select * from white_label_settings where org_id = $1", [orgId])) ?? { org_id: orgId, display_name: o.name, primary_color: "#1f5fd6", secondary_color: "#0e7c66", support_email: null, email_sender_name: null, login_heading: null };
}
export async function saveBranding(c: Ctx, orgId: string, i: z.infer<typeof S.Branding>) {
  await need(c.tx, orgId, "branding.write", "agency");
  await c.tx.q(`insert into white_label_settings (org_id, display_name, primary_color, secondary_color, support_email, email_sender_name, login_heading) values ($1,$2,$3,$4,$5,$6,$7)
    on conflict (org_id) do update set display_name = excluded.display_name, primary_color = excluded.primary_color, secondary_color = excluded.secondary_color, support_email = excluded.support_email, email_sender_name = excluded.email_sender_name, login_heading = excluded.login_heading`,
    [orgId, i.displayName, i.primaryColor, i.secondaryColor, i.supportEmail, i.emailSenderName, i.loginHeading]);
  await audit(c, orgId, "branding.updated", ["organization", orgId]);
}
/** The type comes from the file's own bytes. SVG is refused because it can carry scripts. */
export function imageType(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}
export async function saveAsset(c: Ctx, orgId: string, kind: "logo" | "favicon", bytes: Buffer) {
  await need(c.tx, orgId, "branding.write", "agency");
  if (bytes.length > 524288) throw new ApiError(413, "too_large", "Use an image under 512 KB.");
  const mime = imageType(bytes);
  if (!mime) throw new ApiError(422, "bad_image", "Use a PNG, JPEG or WebP image.");
  await c.tx.q("delete from branding_assets where org_id = $1 and kind = $2", [orgId, kind]);
  await c.tx.q("insert into branding_assets (org_id, kind, mime, bytes) values ($1,$2,$3,$4)", [orgId, kind, mime, bytes]);
  await audit(c, orgId, `branding.${kind}_uploaded`, ["organization", orgId]);
}

// ---- audit log
export async function auditLog(tx: Tx, orgId: string, before?: string) {
  const org = await need(tx, orgId, "audit.read");
  return tx.q(`select a.id, a.action, a.target_type, a.details, a.ip, a.created_at, u.full_name actor, o.name org_name
    from audit_logs a left join users u on u.id = a.actor_user_id left join organizations o on o.id = a.org_id
    where ($2 = 'platform' or a.org_id = $1 or o.parent_id = $1) and ($3::timestamptz is null or a.created_at < $3) order by a.created_at desc limit 100`, [orgId, org.type, before ?? null]);
}
