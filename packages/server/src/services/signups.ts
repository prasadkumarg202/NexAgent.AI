import type { z } from "zod";
import { config } from "../config";
import { asPublic, type Tx } from "../db";
import { conflict, notFound } from "../errors";
import { limit } from "../ratelimit";
import type * as S from "../shared";
import { hostBrand } from "./domains";
import { audit, createAgency, type Ctx } from "./tenants";

export interface Signup { id: string; business_name: string; contact_name: string; email: string; phone: string | null; message: string | null; status: "pending" | "approved" | "declined"; agency_id: string | null; created_at: Date; decided_at: Date | null }

/** Says the same thing for a new and a repeated request. Offered on the platform's own address only. */
export async function request(i: z.infer<typeof S.SignUp>, ip: string, host: string | null) {
  if ((await hostBrand(host))?.kind !== "platform") throw notFound("That address");
  await limit("signup-ip", ip, 5, 3600);
  const c = config();
  await asPublic((tx) => tx.q("select app.request_signup($1,$2,$3,$4,$5,$6,$7)", [i.businessName, i.contactName, i.email, i.phone, i.message, c.PLATFORM_NAME, c.SMTP_URL ? `${c.APP_URL.replace(/\/$/, "")}/admin/signups` : null]));
}
/** RLS returns nothing to anyone but a Super Admin. Waiting requests come first. */
export const list = (tx: Tx) => tx.q<Signup>("select id, business_name, contact_name, email, phone, message, status, agency_id, created_at, decided_at from signup_requests order by (status = 'pending') desc, created_at desc limit 600");
export const waiting = async (tx: Tx) => (await tx.one<{ n: number }>("select count(*) n from signup_requests where status = 'pending'"))!.n;

async function find(c: Ctx, id: string) {
  // The lock makes two people approving at once take turns, so one request can't create two agencies.
  const r = await c.tx.one<Signup & { org_id: string }>("select * from signup_requests where id = $1 for update", [id]);
  if (!r) throw notFound("That request");
  return r;
}
/** Creates the agency and answers the request together, or neither. */
export async function approve(c: Ctx, id: string, i: z.infer<typeof S.NewAgency>) {
  const r = await find(c, id);
  if (r.status !== "pending") throw conflict("already_decided", "This request was already answered.");
  const a = await createAgency(c, i);
  await c.tx.q("update signup_requests set status = 'approved', agency_id = $2, decided_by = $3, decided_at = now() where id = $1", [id, a.id, c.user.id]);
  await audit(c, r.org_id, "signup.approved", ["signup_request", id], { name: r.business_name });
  return a;
}
export async function setStatus(c: Ctx, id: string, status: "pending" | "declined") {
  const r = await find(c, id);
  if (r.status === "approved") throw conflict("already_decided", "This request was already approved. Suspend the agency instead.");
  if (r.status === status) return;
  await c.tx.q("update signup_requests set status = $2, decided_by = case when $2 = 'pending' then null else $3::uuid end, decided_at = case when $2 = 'pending' then null else now() end where id = $1", [id, status, c.user.id]);
  await audit(c, r.org_id, status === "declined" ? "signup.declined" : "signup.reopened", ["signup_request", id], { name: r.business_name });
}
/** Erases the person's details. The activity log keeps only that a request was deleted. */
export async function remove(c: Ctx, id: string) {
  const r = await find(c, id);
  if (r.status === "pending") throw conflict("still_waiting", "Approve or decline this request first.");
  await c.tx.q("delete from signup_requests where id = $1", [id]);
  await audit(c, r.org_id, "signup.deleted", ["signup_request", id]);
}
