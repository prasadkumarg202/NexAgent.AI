import type { z } from "zod";
import { asAuth, type Tx } from "../db";
import { checkPassword, hashPassword, newToken, tokenHash } from "../crypto";
import { ApiError } from "../errors";
import { limit } from "../ratelimit";
import { config } from "../config";
import type * as S from "../shared";
import { queueEmail } from "./email";

export interface User { id: string; email: string; full_name: string }
export interface Meta { ip: string; userAgent: string }
export const SESSION_DAYS = 14;
const IDLE_DAYS = 7;

async function startSession(tx: Tx, userId: string, meta: Meta) {
  const token = newToken();
  await tx.q("insert into sessions (user_id, token_hash, user_agent, ip, expires_at) values ($1,$2,$3,$4, now() + make_interval(days => $5))",
    [userId, tokenHash(token), meta.userAgent.slice(0, 300), meta.ip, SESSION_DAYS]);
  await tx.q("update users set last_login_at = now() where id = $1", [userId]);
  return token;
}
const audit = (tx: Tx, userId: string, action: string, ip: string, orgId: string | null = null) =>
  tx.q("insert into audit_logs (org_id, actor_user_id, action, target_type, target_id, ip) values ($1,$2::uuid,$3,'user',$2::uuid::text,$4)", [orgId, userId, action, ip]);

export async function login(input: z.infer<typeof S.Login>, meta: Meta) {
  await limit("login-ip", meta.ip, 30, 900);
  await limit("login-email", input.email, 10, 900);
  const u = await asAuth((tx) => tx.one("select id, password_hash, status from users where email = $1", [input.email]));
  const ok = await checkPassword(u?.password_hash, input.password);
  if (!ok || u?.status !== "active") throw new ApiError(401, "bad_credentials", "That email and password don't match an account.");
  return asAuth(async (tx) => { await audit(tx, u.id, "auth.login", meta.ip); return startSession(tx, u.id, meta); });
}

export async function resolveSession(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  return asAuth(async (tx) => {
    const r = await tx.one(
      `select s.id sid, s.last_seen_at < now() - interval '5 minutes' stale, u.id, u.email, u.full_name
       from sessions s join users u on u.id = s.user_id and u.status = 'active'
       where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - make_interval(days => $2)`, [tokenHash(token), IDLE_DAYS]);
    if (!r) return null;
    if (r.stale) await tx.q("update sessions set last_seen_at = now() where id = $1", [r.sid]);
    return { id: r.id, email: r.email, full_name: r.full_name };
  });
}
export const logout = (token: string | undefined) => asAuth(async (tx) => { if (token) await tx.q("delete from sessions where token_hash = $1", [tokenHash(token)]); });

/** Says the same thing whether or not the account exists. */
export async function forgotPassword(input: z.infer<typeof S.Forgot>, meta: Meta, brandName?: string, site = config().APP_URL) {
  await limit("forgot-ip", meta.ip, 20, 3600);
  await limit("forgot-email", input.email, 5, 3600);
  await asAuth(async (tx) => {
    const u = await tx.one("select id from users where email = $1 and status = 'active'", [input.email]);
    if (!u) return;
    const token = newToken();
    await tx.q("delete from password_resets where user_id = $1", [u.id]);
    await tx.q("insert into password_resets (user_id, token_hash, expires_at) values ($1,$2, now() + interval '1 hour')", [u.id, tokenHash(token)]);
    const brand = brandName ?? config().PLATFORM_NAME;
    await queueEmail(tx, { orgId: null, to: input.email, fromName: brand, subject: `Reset your ${brand} password`,
      text: `Use this link to choose a new password. It works once and expires in 1 hour.\n\n${site}/reset?token=${token}\n\nIf you didn't ask for this, you can ignore this email.` });
  });
}

export async function resetPassword(input: z.infer<typeof S.Reset>, meta: Meta) {
  await limit("reset-ip", meta.ip, 20, 3600);
  const pw = await hashPassword(input.password);
  await asAuth(async (tx) => {
    const r = await tx.one("update password_resets set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id", [tokenHash(input.token)]);
    if (!r) throw new ApiError(400, "bad_link", "This link has expired or was already used. Ask for a new one.");
    await tx.q("update users set password_hash = $2 where id = $1", [r.user_id, pw]);
    await tx.q("delete from sessions where user_id = $1", [r.user_id]);
    await audit(tx, r.user_id, "auth.password_reset", meta.ip);
  });
}

export async function changePassword(user: User, input: z.infer<typeof S.ChangePassword>, currentToken: string, meta: Meta) {
  await limit("change-pw", user.id, 10, 900);
  const u = await asAuth((tx) => tx.one("select password_hash from users where id = $1", [user.id]));
  if (!(await checkPassword(u?.password_hash, input.current))) throw new ApiError(422, "bad_password", "Your current password isn't right.", { current: "That isn't your current password." });
  const pw = await hashPassword(input.password);
  await asAuth(async (tx) => {
    await tx.q("update users set password_hash = $2 where id = $1", [user.id, pw]);
    await tx.q("delete from sessions where user_id = $1 and token_hash <> $2", [user.id, tokenHash(currentToken)]);
    await audit(tx, user.id, "auth.password_changed", meta.ip);
  });
}

const OPEN_INVITE = `select i.id, i.org_id, i.email, i.role_key, o.name org_name, o.slug, u.id user_id, u.password_hash, u.status user_status
  from invitations i join organizations o on o.id = i.org_id and o.status = 'active' and o.deleted_at is null left join users u on u.email = i.email
  where i.token_hash = $1 and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()`;
const badInvite = () => new ApiError(400, "bad_link", "This invitation has expired or was already used. Ask for a new one.");

export async function inspectInvite(token: string, meta: Meta) {
  await limit("invite-ip", meta.ip, 60, 3600);
  const i = await asAuth((tx) => tx.one(OPEN_INVITE, [tokenHash(token)]));
  return i ? { email: i.email as string, orgName: i.org_name as string, slug: i.slug as string, hasAccount: !!i.user_id } : null;
}

export async function acceptInvite(input: z.infer<typeof S.AcceptInvite>, meta: Meta) {
  await limit("accept-ip", meta.ip, 20, 900);
  const i = await asAuth((tx) => tx.one(OPEN_INVITE, [tokenHash(input.token)]));
  if (!i) throw badInvite();
  let pw: string | undefined;
  if (i.user_id) {
    // The link alone never signs someone in to an account that already exists.
    await limit("login-email", i.email, 10, 900);
    if (!(await checkPassword(i.password_hash, input.password)) || i.user_status !== "active")
      throw new ApiError(422, "bad_password", "That isn't the password for this account.", { password: "That isn't the password for this account." });
  } else {
    if (!input.fullName) throw new ApiError(422, "invalid", "Enter your name.", { fullName: "Enter your name." });
    if (input.password.length < 12) throw new ApiError(422, "invalid", "Use at least 12 characters.", { password: "Use at least 12 characters." });
    pw = await hashPassword(input.password);
  }
  return asAuth(async (tx) => {
    const claimed = await tx.one("update invitations set accepted_at = now() where id = $1 and accepted_at is null and revoked_at is null returning id", [i.id]);
    if (!claimed) throw badInvite();
    const userId = i.user_id ?? (await tx.one("insert into users (email, full_name, password_hash) values ($1,$2,$3) returning id", [i.email, input.fullName, pw]))!.id;
    await tx.q("insert into memberships (org_id, user_id, role_key) values ($1,$2,$3) on conflict (org_id, user_id) do nothing", [i.org_id, userId, i.role_key]);
    await audit(tx, userId, "member.joined", meta.ip, i.org_id);
    return startSession(tx, userId, meta);
  });
}
