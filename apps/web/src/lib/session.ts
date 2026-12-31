import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ApiError, asPublic, asUser, auth, config, cookieName, domains, tenants, textOn, type OrgType, type Tx } from "@agentops/server";

export const currentUser = cache(async () => auth.resolveSession((await cookies()).get(cookieName())?.value));
export async function requireUser(loginPath = "/login") { return (await currentUser()) ?? redirect(loginPath); }

/** Reads as the signed-in user, inside RLS. Anything they can't reach is simply not found. */
export async function load<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const u = await requireUser();
  try { return await asUser(u.id, fn); } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound(); throw e; }
}
/** Which brand this address belongs to: the platform's own, one agency's, or null for an address nobody has set up. */
export const site = cache(async () => domains.hostBrand((await headers()).get("host")));
/** On an agency's own domain, every other agency's brand and accounts are simply not there. */
export const getBrand = cache(async (slug: string) => {
  const b = await asPublic((tx) => tenants.publicBranding(tx, slug)), s = await site();
  return s?.kind === "agency" && s.orgId !== b?.org_id ? undefined : b;
});
/** The platform's name appears only on the platform's own address. */
export const platformName = async () => ((await site())?.kind === "platform" ? config().PLATFORM_NAME : "Your account");
export const siteBrand = async () => { const s = await site(); return s?.kind === "agency" ? getBrand(s.slug) : undefined; };
export const brandStyle = (color: string) => ({ "--brand": color, "--on-brand": textOn(color) }) as React.CSSProperties;

export const workspace = cache(async (slug: string, type: OrgType) => {
  await requireUser(`/a/${slug}`);
  if ((await site())?.kind === "agency" && !(await getBrand(slug))) notFound();
  return load(async (tx) => {
    const org = await tenants.orgBySlug(tx, slug, type);
    if (!org) notFound();
    return { org, perms: new Set(await tenants.permissions(tx, org.id)) };
  });
});
export const platformWorkspace = cache(async () => { if ((await site())?.kind !== "platform") notFound(); return load(async (tx) => {
  const org = await tx.one<{ id: string; name: string }>("select id, name from organizations where type = 'platform'");
  if (!org) notFound();
  return org;
}); });
export const fmtDate = (d: Date | string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(d));
export const fmtTime = (d: Date | string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(d));
