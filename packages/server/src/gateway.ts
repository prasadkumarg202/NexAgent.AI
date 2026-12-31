// Payment gateways. Each seller uses its own account, so money goes straight to that seller.
// Another gateway needs the same four functions. Used by the API and the worker.
import { createHmac, timingSafeEqual } from "node:crypto";

export interface Keys { keyId: string; keySecret: string }
export interface LinkRequest { attemptId: string; invoiceId: string; number: string; amountMinor: number; currency: string; description: string; name: string; email: string; returnUrl: string; expiresAt: Date }
export interface Paid { ref: string; amountMinor: number; currency: string; paidAt: Date }
export type GatewayEvent =
  | { type: "paid"; linkRef: string; invoiceId?: string; payment: Paid }
  | { type: "refund"; ref: string; paymentRef: string; amountMinor: number }
  | { type: "ignored"; name: string };

/** Compared over the exact bytes received, in constant time. */
export function signatureOk(secret: string, body: string, given: string) {
  const want = createHmac("sha256", secret).update(body, "utf8").digest(), got = Buffer.from(/^[0-9a-f]{64}$/i.test(given) ? given : "", "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

const base = () => process.env.RAZORPAY_API_URL || "https://api.razorpay.com/v1";
async function call(k: Keys, method: string, path: string, body?: unknown) {
  const r = await fetch(base() + path, { method, signal: AbortSignal.timeout(10_000), redirect: "error",
    headers: { authorization: "Basic " + Buffer.from(`${k.keyId}:${k.keySecret}`).toString("base64"), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => null)) as any;
  if (!r.ok) throw Object.assign(new Error(`Razorpay ${r.status}: ${String(j?.error?.description ?? "no details").slice(0, 200)}`), { status: r.status });
  return j;
}

export const razorpay = {
  /** Fails unless Razorpay accepts the keys. */
  check: (k: Keys) => call(k, "GET", "/payment_links?count=1"),
  async createLink(k: Keys, l: LinkRequest) {
    const j = await call(k, "POST", "/payment_links", {
      amount: l.amountMinor, currency: l.currency, accept_partial: false, reference_id: l.attemptId, description: l.description.slice(0, 2048), customer: { name: l.name, email: l.email },
      notify: { sms: false, email: false }, reminder_enable: false, notes: { invoice_id: l.invoiceId, invoice_number: l.number }, callback_url: l.returnUrl, callback_method: "get", expire_by: Math.floor(l.expiresAt.getTime() / 1000) });
    if (typeof j?.id !== "string" || !/^https:\/\//.test(j.short_url)) throw new Error("Razorpay sent an unexpected reply");
    return { ref: j.id as string, url: j.short_url as string };
  },
  async linkState(k: Keys, ref: string, currency: string): Promise<{ status: "open" | "expired" } | { status: "paid"; payment: Paid }> {
    const j = await call(k, "GET", `/payment_links/${encodeURIComponent(ref)}`);
    if (j.status === "paid") {
      const p = (j.payments ?? []).find((x: any) => x.status === "captured");
      if (p) return { status: "paid", payment: { ref: p.payment_id, amountMinor: Number(p.amount), currency: j.currency ?? currency, paidAt: new Date(p.created_at * 1000) } };
    }
    return { status: ["expired", "cancelled"].includes(j.status) ? "expired" : "open" };
  },
  parse(body: string): GatewayEvent {
    const e = JSON.parse(body), p = e.payload;
    if (e.event === "payment_link.paid") {
      const pay = p.payment.entity, link = p.payment_link.entity;
      if (pay.status !== "captured") return { type: "ignored", name: `payment ${pay.status}` };
      return { type: "paid", linkRef: String(link.id), invoiceId: link.notes?.invoice_id, payment: { ref: String(pay.id), amountMinor: Number(pay.amount), currency: String(pay.currency), paidAt: new Date(pay.created_at * 1000) } };
    }
    if (e.event === "refund.processed") { const r = p.refund.entity; return { type: "refund", ref: String(r.id), paymentRef: String(r.payment_id), amountMinor: Number(r.amount) }; }
    return { type: "ignored", name: String(e.event) };
  },
};
