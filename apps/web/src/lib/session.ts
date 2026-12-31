import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ApiError, asPublic, asUser, auth, cookieName, tenants, textOn, type OrgType, type Tx } from "@agentops/server";

export const currentUser = cache(async () => auth.resolveSession((await cookies()).get(cookieName())?.value));
export async function requireUser(loginPath = "/login") { return (await currentUser()) ?? redirect(loginPath); }

/** Reads as the signed-in user, inside RLS. Anything they can't reach is simply not found. */
export async function load<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const u = await requireUser();
  try { return await asUser(u.id, fn); } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound(); throw e; }
}
export const getBrand = cache((slug: string) => asPublic((tx) => tenants.publicBranding(tx, slug)));
export const brandStyle = (color: string) => ({ "--brand": color, "--on-brand": textOn(color) }) as React.CSSProperties;

export const workspace = cache(async (slug: string, type: OrgType) => {
  await requireUser(`/a/${slug}`);
  return load(async (tx) => {
    const org = await tenants.orgBySlug(tx, slug, type);
    if (!org) notFound();
    return { org, perms: new Set(await tenants.permissions(tx, org.id)) };
  });
});
export const platformWorkspace = cache(() => load(async (tx) => {
  const org = await tx.one<{ id: string; name: string }>("select id, name from organizations where type = 'platform'");
  if (!org) notFound();
  return org;
}));
export const fmtDate = (d: Date | string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(d));
export const fmtTime = (d: Date | string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(d));
