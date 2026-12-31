import Link from "next/link";
import { notFound } from "next/navigation";
import { invoices, money, STATES, type Row } from "@agentops/server";
import { fmtDate, load } from "@/lib/session";
import { Confirm, Form, FormDialog, type Field } from "./form";
import { PayButton, PrintButton, Waiting } from "./pay";
import { Empty, Facts, PageHead, Panel, Status, Table } from "./ui";

const KIND: Record<string, string> = { subscription: "Plan", usage: "Usage", credit: "Prepaid credit" };
const state = (i: Row) => (i.status === "open" && new Date(i.due_at) < new Date() ? "overdue" : i.status);
export function InvoiceTable({ rows, base, buyers }: { rows: Row[]; base: string; buyers?: boolean }) {
  if (!rows.length) return <Empty title="No invoices yet" />;
  return <Table head={["Invoice", ...(buyers ? ["For"] : []), "What for", "Status", "Due", { label: "Amount", right: true }]}>{rows.map((i) => <tr key={i.id}><td className="num whitespace-nowrap"><Link className="font-medium underline-offset-2 hover:underline" href={`${base}/invoices/${i.id}`}>{i.number}</Link></td>{buyers && <td>{i.buyer_name}</td>}<td className="whitespace-nowrap">{KIND[i.kind]}</td><td><Status value={state(i)} /></td><td className="num whitespace-nowrap">{fmtDate(i.due_at)}</td><td className="num text-right whitespace-nowrap">{money(i.total_minor, i.currency)}</td></tr>)}</Table>;
}
export async function SellerInvoices({ orgId, base }: { orgId: string; base: string }) {
  const rows = await load((tx) => invoices.invoices(tx, orgId, true)), owed = rows.filter((i) => i.status === "open" && i.kind !== "credit").reduce((n, i) => n + i.total_minor, 0);
  return <Panel title={owed ? `${money(owed)} waiting to be paid` : "All invoices"}><InvoiceTable rows={rows} base={base} buyers /></Panel>;
}

const Party = ({ title, p, sac }: { title: string; p: Row; sac?: string | null }) => <div className="min-w-0 text-sm"><p className="text-soft">{title}</p><p className="font-semibold break-words">{p.name}</p>{p.address && <p className="whitespace-pre-line">{p.address}</p>}{p.stateCode && <p>{STATES[p.stateCode]} ({p.stateCode})</p>}{p.gstin && <p className="num">GSTIN {p.gstin}</p>}{sac && <p className="num">SAC {sac}</p>}</div>;
/** One page for both sides. orgId is the account whose workspace this is, so the address bar can't show another account's invoice inside it. */
export async function InvoiceView({ id, orgId, logo, returned }: { id: string; orgId: string; logo: string | null; returned: boolean }) {
  const i = (await load((tx) => invoices.invoice(tx, id))) as Row;
  if (i.seller_org_id !== orgId && i.subscriber_org_id !== orgId) notFound();
  const selling = i.is_seller && i.seller_org_id === orgId, on = i.status === "open", today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return <><div className="print:hidden"><PageHead title={i.kind === "credit" ? `Credit request ${i.number}` : `Invoice ${i.number}`}>
      <PrintButton />
      {on && selling && <FormDialog label="Record a payment" title="Record a payment" note="Use this for money you have already received by bank transfer or UPI." spec={{ schema: "InvoicePayment", method: "POST", url: `/invoices/${id}/payments`, submit: "Record payment", done: "Payment recorded", fields: [{ name: "amountMinor", label: `Amount received (${i.currency})`, type: "money", value: i.total_minor }, { name: "reference", label: "Bank or UPI reference", hint: "Each reference can be used once." }, { name: "paidAt", label: "Date paid", type: "date", value: today }] }} />}
      {on && selling && i.kind !== "subscription" && <FormDialog variant="danger" label="Withdraw" title="Withdraw this invoice?" note="It will no longer be payable. It stays in the records with your reason." spec={{ schema: "VoidInvoice", method: "POST", url: `/invoices/${id}/void`, submit: "Withdraw invoice", done: "Invoice withdrawn", fields: [{ name: "reason", label: "Reason" }] }} />}
      {on && !selling && i.can_pay && i.can_pay_online && <PayButton id={id} label={`Pay ${money(i.total_minor, i.currency)}`} />}
    </PageHead></div>
    {on && returned && <Waiting />}
    {on && !selling && !i.can_pay_online && <p className="mb-6 rounded-md bg-tint px-4 py-3 print:hidden">Pay by bank transfer or UPI, then ask {i.seller.brand} to record it.</p>}
    <article className="rounded-lg border border-line bg-card print:border-0">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line p-6"><div>{logo ? <img src={logo} alt={i.seller.brand} className="max-h-12 max-w-52 object-contain" /> : <p className="text-lg font-semibold">{i.seller.brand}</p>}</div>
        <div className="text-right"><p className="font-semibold">{i.kind === "credit" ? "Credit request" : i.seller.gstin ? "Tax invoice" : "Invoice"}</p><p className="num text-sm">{i.number}</p><p className="mt-1"><Status value={state(i)} /></p></div></div>
      <div className="grid gap-6 p-6 sm:grid-cols-3"><Party title="From" p={i.seller} sac={i.seller.gstin ? i.seller.sac : null} /><Party title="To" p={i.buyer} />
        <dl className="num space-y-1 text-sm">{[["Issued", fmtDate(i.issued_at)], ...(on ? [["Due", fmtDate(i.due_at)]] : []), ...(i.paid_at ? [["Paid", fmtDate(i.paid_at)]] : []), ...(i.period_start ? [["Period", `${fmtDate(i.period_start)} to ${fmtDate(new Date(new Date(i.period_end).getTime() - 1))}`]] : [])].map(([k, v]) => <div key={k}><dt className="inline text-soft">{k}: </dt><dd className="inline">{v}</dd></div>)}</dl></div>
      <Table head={["Description", { label: "Quantity", right: true }, { label: "Amount", right: true }]}>{i.lines.map((l: Row, n: number) => <tr key={n}><td>{l.description}</td><td className="num text-right">{l.quantity.toLocaleString("en-IN")}</td><td className="num text-right whitespace-nowrap">{money(l.amountMinor, i.currency)}</td></tr>)}
        {i.taxes.length > 0 && <tr><td colSpan={2} className="text-right text-soft">Before tax</td><td className="num text-right">{money(i.subtotal_minor, i.currency)}</td></tr>}
        {i.taxes.map((t: Row) => <tr key={t.name}><td colSpan={2} className="text-right text-soft">{t.name} {t.bps / 100}%</td><td className="num text-right">{money(t.amountMinor, i.currency)}</td></tr>)}
        <tr className="text-base font-semibold"><td colSpan={2} className="text-right">Total</td><td className="num text-right whitespace-nowrap">{money(i.total_minor, i.currency)}</td></tr></Table>
      {(i.payments.length > 0 || i.paid_with === "credits" || i.void_reason) && <div className="num space-y-1 border-t border-line p-6 text-sm">{i.payments.map((p: Row) => <p key={p.provider_ref}>Received {money(p.amount_minor, i.currency)} on {fmtDate(p.paid_at)}, reference {p.provider_ref}.{p.refunded_minor > 0 && ` ${money(p.refunded_minor, i.currency)} was refunded.`}</p>)}{i.paid_with === "credits" && <p>Paid from prepaid credit.</p>}{i.void_reason && <p>Withdrawn: {i.void_reason}.</p>}</div>}
    </article></>;
}

const REASON: Record<string, string> = { top_up: "Added", invoice: "Paid invoice", overpayment: "Extra payment kept" };
export async function CreditPanel({ orgId, base, can }: { orgId: string; base: string; can: boolean }) {
  const c = await load((tx) => invoices.credit(tx, orgId));
  return <Panel title="Prepaid credit" action={can && <FormDialog variant="outline" label="Add credit" title="Add credit" note="Credit pays your next invoices by itself, so your plan renews without you doing anything." spec={{ schema: "BuyCredit", method: "POST", url: `/orgs/${orgId}/credit`, submit: "Continue", next: `${base}/invoices/{id}`, fields: [{ name: "amountMinor", label: "Amount (₹)", type: "money" }] }} />}>
    <p className="num px-5 pt-4 text-2xl font-semibold">{money(c.balanceMinor)}</p>
    {c.entries.length > 0 ? <ul className="divide-y divide-line px-5 py-2 text-sm">{c.entries.slice(0, 8).map((e) => <li key={e.id} className="flex justify-between gap-3 py-2"><span>{REASON[e.reason]} {e.reason === "invoice" && e.number}<span className="block text-soft">{fmtDate(e.created_at)}</span></span><span className="num whitespace-nowrap">{e.delta_minor > 0 ? "+" : "−"}{money(Math.abs(e.delta_minor))}</span></li>)}</ul> : <p className="px-5 pt-1 pb-5 text-sm text-soft">No credit yet. It&apos;s optional unless your plan uses it for extra usage.</p>}
    {can && c.hasWallet && <div className="border-t border-line px-5 py-3"><FormDialog variant="quiet" label={`Warn me below ${money(c.lowBalanceMinor)}`} title="Low credit warning" spec={{ schema: "CreditSettings", method: "PUT", url: `/orgs/${orgId}/credit`, submit: "Save", done: "Saved", fields: [{ name: "lowBalanceMinor", label: "Email me when credit falls below (₹)", type: "money", value: c.lowBalanceMinor }] }} /></div>}
  </Panel>;
}
/** A seller also sets GST and invoice numbering. */
export async function DetailsPanel({ orgId, seller }: { orgId: string; seller?: boolean }) {
  const p = (await load((tx) => invoices.profile(tx, orgId))) as Row;
  return <Panel title={seller ? "Your details on invoices" : "Billing details"}><div className="p-5"><Form key={String(p.updated_at)} spec={{ schema: "BillingProfile", method: "PUT", url: `/orgs/${orgId}/billing-profile`, submit: "Save details", done: "Details saved", fields: [
    { name: "legalName", label: "Business name", value: p.legal_name }, { name: "address", label: "Address", type: "textarea", optional: true, value: p.address },
    { name: "gstin", label: "GSTIN", optional: true, value: p.gstin }, { name: "stateCode", label: "State", type: "select", options: [["", "Not chosen"], ...Object.entries(STATES).sort((a, b) => a[1].localeCompare(b[1]))], value: p.state_code ?? "", hint: "Decides between CGST with SGST, and IGST." },
    ...(seller ? [{ name: "taxBps", label: "GST rate (%)", type: "percent", half: true, value: p.tax_bps, hint: "0 if you don't charge GST. Added on top of your prices." }, { name: "sacCode", label: "SAC code", optional: true, half: true, value: p.sac_code, hint: "Ask your accountant." }, { name: "invoicePrefix", label: "Invoice number starts with", value: p.invoice_prefix, hint: "Up to 3 letters or numbers, for example INV/26-27/00001." }] as Field[] : []),
  ] }} /></div></Panel>;
}
export async function GatewayPanel({ orgId }: { orgId: string }) {
  const { gateway: g, webhookUrl } = await load((tx) => invoices.gateway(tx, orgId)), on = g?.active;
  return <Panel title="Online payments with Razorpay" action={on && <Status value="active" />}>
    {on && <Facts items={[["Key ID", g.keyId], ["Mode", g.live ? "Live, real money" : "Test, no real money"], ["Connected", fmtDate(g.updatedAt)]]} />}
    <div className="space-y-4 p-5 text-sm"><p>Your customers pay into your own Razorpay account. Until you connect it, they pay by bank transfer or UPI and you record it.</p>
      <ol className="list-decimal space-y-2 pl-5"><li>In the Razorpay dashboard, create an API key.</li><li>Add a webhook there with this address, and choose a long secret for it:<code className="mt-1 block rounded bg-paper px-2 py-1 break-all">{webhookUrl}</code></li><li>For its events, choose <code>payment_link.paid</code> and <code>refund.processed</code>.</li><li>Enter the key and the webhook secret here.</li></ol>
      <div className="flex flex-wrap gap-2"><FormDialog variant={on ? "outline" : "primary"} label={on ? "Change keys" : "Connect Razorpay"} title="Connect Razorpay" note="The keys are checked with Razorpay, then stored encrypted. Nobody can read them back." spec={{ schema: "Gateway", method: "PUT", url: `/orgs/${orgId}/gateway`, submit: "Check and save", done: "Razorpay connected", fields: [{ name: "keyId", label: "Key ID", value: on ? g.keyId : "" }, { name: "keySecret", label: "Key secret", type: "password" }, { name: "webhookSecret", label: "Webhook secret", type: "password", hint: "The one you chose in step 2." }] }} />
        {on && <Confirm label="Disconnect" title="Disconnect Razorpay?" note="Customers can no longer pay online. Payments already on their way are still counted." method="DELETE" url={`/orgs/${orgId}/gateway`} done="Razorpay disconnected" />}</div></div></Panel>;
}
