import Link from "next/link";
import { billing, tenants } from "@agentops/server";
import { AccountsTable, Search } from "@/components/accounts";
import { intervalField, planOptions } from "@/components/billing";
import { FormDialog } from "@/components/form";
import { button, Empty, PageHead, Panel } from "@/components/ui";
import { load, workspace } from "@/lib/session";
export default async function Page({ params, searchParams }: PageProps<"/agency/[slug]/customers">) {
  const { slug } = await params, s = await searchParams, q = String(s.q ?? ""), page = Math.min(Math.max(parseInt(String(s.page)) || 1, 1), 10000), { org, perms } = await workspace(slug, "agency"), can = perms.has("customers.write");
  const { list, plans } = await load(async (tx) => ({ list: await tenants.customers(tx, org.id, q, page), plans: can ? await billing.plans(tx, org.id) : [] }));
  const go = (n: number) => `?${new URLSearchParams({ ...(q ? { q } : {}), page: String(n) })}`;
  return <><PageHead title="Customers">{can && <FormDialog label="New customer" title="New customer" spec={{ schema: "NewCustomer", method: "POST", url: `/agencies/${org.id}/customers`, submit: "Create customer", done: "Customer created", next: `/agency/${slug}/customers/{id}`, fields: [{ name: "name", label: "Business name" }, { name: "slug", label: "Web address", slugFrom: "name", hint: "Used in links to their portal. It can't change later." }, { name: "contactEmail", label: "Contact email", type: "email", half: true }, { name: "phone", label: "Phone", type: "tel", optional: true, half: true }, { name: "adminEmail", label: "Invite their admin by email", type: "email", optional: true }, { name: "planId", label: "Plan", type: "select", options: [["", "No plan yet"], ...planOptions(plans)], half: true }, { ...intervalField, half: true }] }} />}</PageHead>
    <Search q={q} label="Search customers" /><Panel>{list.items.length ? <AccountsTable rows={list.items} base={`/agency/${slug}/customers`} /> : <Empty title={q ? "No customer matches that" : "No customers yet"} />}</Panel>
    {(page > 1 || page * 50 < list.total) && <nav aria-label="Pages" className="mt-4 flex gap-2">{page > 1 && <Link className={button({ variant: "outline" })} href={go(page - 1)}>Newer</Link>}{page * 50 < list.total && <Link className={button({ variant: "outline" })} href={go(page + 1)}>Older</Link>}</nav>}</>;
}
