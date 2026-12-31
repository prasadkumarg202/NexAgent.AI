import { ROLES, tenants, type OrgType, type RoleKey } from "@agentops/server";
import { fmtDate, load } from "@/lib/session";
import { Confirm, FormDialog } from "./form";
import { Panel, Status, Table } from "./ui";
export async function Team({ orgId, type, canEdit }: { orgId: string; type: OrgType; canEdit: boolean }) {
  const t = await load((tx) => tenants.team(tx, orgId));
  const roles = Object.entries(ROLES).filter(([, r]) => r.scope === type).map(([k, r]) => [k, r.name] as [string, string]).reverse();
  return <Panel title="Team" action={canEdit && <FormDialog label="Invite someone" title="Invite someone" spec={{ schema: "Invite", method: "POST", url: `/orgs/${orgId}/invitations`, submit: "Send invitation", done: "Invitation created", fields: [{ name: "email", label: "Email", type: "email" }, { name: "role", label: "Role", type: "select", options: roles, value: roles[0]![0] }] }} />}>
    <Table head={["Person", "Role", "Last sign-in", ""]}>
      {t.members.map((m) => <tr key={m.id}><td><p className="font-medium">{m.full_name}</p><p className="text-soft">{m.email}</p></td><td className="whitespace-nowrap">{ROLES[m.role_key as RoleKey].name}</td><td className="num whitespace-nowrap text-soft">{m.last_login_at ? fmtDate(m.last_login_at) : "Never"}</td>
        <td>{canEdit && <div className="flex justify-end gap-2">{roles.length > 1 && <FormDialog variant="quiet" label="Change role" title={`Change ${m.full_name}'s role`} spec={{ schema: "EditMember", method: "PATCH", url: `/memberships/${m.id}`, submit: "Save role", done: "Role changed", fields: [{ name: "role", label: "Role", type: "select", options: roles, value: m.role_key }] }} />}<Confirm variant="danger" label="Remove" title={`Remove ${m.full_name}?`} note="They lose access straight away. You can invite them again later." method="DELETE" url={`/memberships/${m.id}`} done="Removed from the team" /></div>}</td></tr>)}
      {t.invitations.map((i) => <tr key={i.id}><td>{i.email}</td><td className="whitespace-nowrap">{ROLES[i.role_key as RoleKey].name}</td><td><Status value={i.expired ? "link_expired" : "invited"} /></td><td><div className="flex justify-end"><Confirm variant="danger" label="Withdraw" title={`Withdraw the invitation to ${i.email}?`} note="The link stops working." method="DELETE" url={`/invitations/${i.id}`} done="Invitation withdrawn" /></div></td></tr>)}
    </Table></Panel>;
}
