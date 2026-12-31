import Link from "next/link";
import { billing, tenants } from "@agentops/server";
import { AccountsTable, Search } from "@/components/accounts";
import { intervalField, planOptions } from "@/components/billing";
import { FormDialog } from "@/components/form";
import { button, Empty, PageHead, Panel } from "@/components/ui";
import { load, platformWorkspace } from "@/lib/session";
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = String((await searchParams).q ?? ""), p = await platformWorkspace();
  const { rows, plans } = await load(async (tx) => ({ rows: await tenants.agencies(tx, q), plans: await billing.plans(tx, p.id) }));
  const opts = planOptions(plans);
  return <><PageHead title="Agencies">{opts.length ? <FormDialog label="New agency" title="New agency" note="This starts the plan and invites the agency's first admin." spec={{ schema: "NewAgency", method: "POST", url: "/agencies", submit: "Create agency", done: "Agency created", next: "/admin/agencies/{id}", fields: [{ name: "name", label: "Agency name" }, { name: "slug", label: "Web address", slugFrom: "name", hint: "Its sign-in page is at /a/ followed by this. It can't change later." }, { name: "contactEmail", label: "Contact email", type: "email", half: true }, { name: "adminEmail", label: "Admin's email", type: "email", half: true }, { name: "planId", label: "Plan", type: "select", options: opts, value: opts[0]![0], half: true }, { ...intervalField, half: true }] }} /> : <Link href="/admin/plans" className={button()}>Create a plan first</Link>}</PageHead>
    <Search q={q} label="Search agencies" /><Panel>{rows.length ? <AccountsTable rows={rows} base="/admin/agencies" customers /> : <Empty title={q ? "No agency matches that" : "No agencies yet"}>{q ? undefined : "Create the first one to start selling."}</Empty>}</Panel></>;
}
