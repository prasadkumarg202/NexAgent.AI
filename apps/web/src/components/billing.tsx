import { billing, money, type Row } from "@agentops/server";
import { fmtDate, load } from "@/lib/session";
import { Confirm, FormDialog, type Field } from "./form";
import { Empty, Facts, Panel, Status, Table } from "./ui";
export const per = (i: string) => (i === "year" ? "a year" : "a month");
const live = (s?: Row) => !!s && ["trialing", "active", "past_due"].includes(s.status);
export const planOptions = (plans: Row[]) => plans.filter((p) => p.is_active).map((p) => [p.id, `${p.name}, ${p.monthly_minor !== null ? money(p.monthly_minor, p.currency) + " a month" : money(p.annual_minor, p.currency) + " a year"}`] as [string, string]);
export const intervalField: Field = { name: "interval", label: "Billed", type: "select", options: [["month", "Monthly"], ["year", "Annually"]], value: "month" };

/** The seller sees controls. The subscriber sees the same facts without them. */
export async function SubscriptionPanel({ orgId, sellerId }: { orgId: string; sellerId?: string }) {
  const { s, pays, plans } = await load(async (tx) => ({ s: await billing.liveSubscription(tx, orgId), pays: await billing.paymentsFor(tx, orgId), plans: sellerId ? await billing.plans(tx, sellerId) : [] }));
  const opts = planOptions(plans), on = live(s);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return <div className="space-y-6">
    <Panel title="Subscription" action={sellerId && (opts.length ? <FormDialog variant={on ? "outline" : "primary"} label={on ? "Change plan" : "Start a plan"} title={on ? "Change plan" : "Start a plan"} note={on ? "The new price applies from the next payment. Nothing is charged now." : undefined}
      spec={{ schema: "AssignPlan", method: "PUT", url: `/orgs/${orgId}/subscription`, submit: on ? "Change plan" : "Start plan", done: "Plan saved", fields: [{ name: "planId", label: "Plan", type: "select", options: opts, value: on ? s!.plan_id : opts[0]![0] }, { ...intervalField, value: on ? s!.interval : "month" }] }} /> : <span className="text-sm text-soft">Create a plan first</span>)}>
      {!s ? <Empty title="No plan yet">{sellerId ? "Start a plan to track what this account pays." : "Ask your provider to start your plan."}</Empty> : <>
        <Facts items={[["Plan", s.plan_name], ["Price", `${money(s.amount_minor, s.currency)} ${per(s.interval)}`], ["Status", <Status key="s" value={s.status} />],
          ...(on ? [[s.cancel_at_period_end ? "Ends on" : s.status === "trialing" ? "Trial ends" : s.status === "past_due" ? "Pay by" : "Renews on", fmtDate(s.status === "past_due" ? s.grace_until : s.current_period_end)] as [string, string]] : [["Ended on", fmtDate(s.ended_at)] as [string, string]])]} />
        {sellerId && on && <div className="flex flex-wrap gap-2 border-t border-line px-5 py-4">
          <FormDialog label="Record a payment" title="Record a payment" note="Use this for money you have already received by bank transfer or UPI. It pays for one billing period." spec={{ schema: "OfflinePayment", method: "POST", url: `/subscriptions/${s.id}/payments`, submit: "Record payment", done: "Payment recorded", fields: [{ name: "amountMinor", label: `Amount received (${s.currency})`, type: "money", value: s.amount_minor }, { name: "reference", label: "Bank or UPI reference", hint: "Each reference can be used once." }, { name: "paidAt", label: "Date paid", type: "date", value: today }] }} />
          {!s.cancel_at_period_end && <Confirm label="Cancel at period end" title="Cancel at the end of this period?" note={`The plan keeps working until ${fmtDate(s.current_period_end)} and then stops.`} method="POST" url={`/subscriptions/${s.id}/cancel`} body={{ atPeriodEnd: true }} done="Cancellation scheduled" />}
          <Confirm label="Cancel now" title="Cancel this plan now?" note="The plan stops straight away. Payments already recorded stay in the history." method="POST" url={`/subscriptions/${s.id}/cancel`} body={{ atPeriodEnd: false }} done="Plan cancelled" /></div>}
      </>}
    </Panel>
    <Panel title="Payments">{pays.length ? <Table head={["Date", "Reference", { label: "Amount", right: true }]}>{pays.map((p) => <tr key={p.id}><td className="num whitespace-nowrap">{fmtDate(p.paid_at)}</td><td className="break-all">{p.provider_ref}</td><td className="num text-right whitespace-nowrap">{money(p.amount_minor, p.currency)}</td></tr>)}</Table> : <Empty title="No payments recorded" />}</Panel>
  </div>;
}

const planFields = (kind: "platform" | "agency", p?: Row): Field[] => [
  { name: "name", label: "Name", value: p?.name }, { name: "description", label: "Description", optional: true, value: p?.description },
  { name: "monthlyMinor", label: "Monthly price (₹)", type: "money", half: true, value: p?.monthly_minor }, { name: "annualMinor", label: "Annual price (₹)", type: "money", half: true, value: p?.annual_minor, hint: "Leave a price empty if you don't offer it." },
  { name: "setupFeeMinor", label: "Setup fee (₹)", type: "money", half: true, value: p?.setup_fee_minor ?? 0 }, { name: "trialDays", label: "Free trial (days)", type: "number", half: true, value: p?.trial_days ?? 14 },
  ...(kind === "platform" ? [{ name: "limits.customers", label: "Customers allowed", type: "number", half: true, value: p?.limits.customers, hint: "Empty means no limit." } as Field] : []),
  { name: "limits.seats", label: "Team members allowed", type: "number", half: true, value: p?.limits.seats, hint: "Empty means no limit." },
];
export async function Plans({ orgId, kind }: { orgId: string; kind: "platform" | "agency" }) {
  const plans = await load((tx) => billing.plans(tx, orgId));
  return <Panel title="Plans" action={<FormDialog label="New plan" title="New plan" spec={{ schema: "NewPlan", method: "POST", url: `/orgs/${orgId}/plans`, submit: "Create plan", done: "Plan created", fields: planFields(kind) }} />}>
    {!plans.length ? <Empty title="No plans yet">Create one to set what your customers pay.</Empty> : <Table head={["Plan", { label: "Monthly", right: true }, { label: "Annual", right: true }, { label: "Subscribers", right: true }, "Status", ""]}>{plans.map((p) => <tr key={p.id}>
      <td><p className="font-medium">{p.name}</p><p className="text-soft">{[p.limits.customers != null && `${p.limits.customers} customers`, p.limits.seats != null && `${p.limits.seats} team members`, p.trial_days > 0 && `${p.trial_days}-day trial`].filter(Boolean).join(", ") || p.description}</p></td>
      <td className="num text-right whitespace-nowrap">{p.monthly_minor === null ? "Not offered" : money(p.monthly_minor, p.currency)}</td><td className="num text-right whitespace-nowrap">{p.annual_minor === null ? "Not offered" : money(p.annual_minor, p.currency)}</td><td className="num text-right">{p.subscribers}</td><td><Status value={p.is_active ? "active" : "retired"} /></td>
      <td><div className="flex justify-end gap-2"><FormDialog variant="quiet" label="Edit" title={`Edit ${p.name}`} note="Existing subscribers keep the price they started with." spec={{ schema: "EditPlan", method: "PATCH", url: `/plans/${p.id}`, submit: "Save plan", done: "Plan saved", fields: planFields(kind, p) }} />
        <Confirm variant={p.is_active ? "danger" : "outline"} label={p.is_active ? "Retire" : "Offer again"} title={p.is_active ? `Retire ${p.name}?` : `Offer ${p.name} again?`} note={p.is_active ? "Nobody new can start it. Current subscribers aren't affected." : "It can be chosen for new subscriptions again."} method="PATCH" url={`/plans/${p.id}`} body={{ isActive: !p.is_active }} done={p.is_active ? "Plan retired" : "Plan available"} /></div></td></tr>)}</Table>}
  </Panel>;
}
export function Renewals({ rows, base }: { rows: Row[]; base: string }) {
  return <Panel title="Due in the next 30 days">{rows.length ? <Table head={["Account", "Plan", "Status", "Date", { label: "Amount", right: true }]}>{rows.map((r) => <tr key={r.id}><td><a href={`${base}/${r.org_id}`} className="font-medium underline-offset-2 hover:underline">{r.name}</a></td><td className="whitespace-nowrap">{r.plan_name}</td><td><Status value={r.cancel_at_period_end ? "cancelled" : r.status} /></td><td className="num whitespace-nowrap">{fmtDate(r.current_period_end)}</td><td className="num text-right whitespace-nowrap">{money(r.amount_minor, r.currency)}</td></tr>)}</Table> : <Empty title="Nothing due" />}</Panel>;
}
