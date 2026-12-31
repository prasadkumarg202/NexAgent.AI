// Contacts, leads, follow-ups and appointments. Every change is written to the contact's history.
import type { z } from "zod";
import { parseCsv, toCsv } from "../csv";
import type { Row, Tx } from "../db";
import { ApiError, notFound } from "../errors";
import { cleanPhone, EditContact, STAGES, type LEAD_SOURCES, type Stage } from "../shared";
import type * as S from "../shared";
import { fromLocal } from "../time";
import { audit, need, type Ctx } from "./tenants";

/** Who is making a change. Automation runs without a user and never overwrites what a person typed. */
export interface By { tx: Tx; orgId: string; actor: "person" | "visitor" | "ai" | "workflow" | "import"; userId: string | null }
export const person = (c: Ctx, orgId: string): By => ({ tx: c.tx, orgId, actor: "person", userId: c.user.id });
type Source = keyof typeof LEAD_SOURCES;
type Changes = Record<string, [unknown, unknown]>;

export const log = (by: By, contactId: string, kind: "created" | "changed" | "stage" | "note" | "reminder" | "appointment" | "chat", x: { leadId?: string | null; body?: string; changes?: Changes; conversationId?: string | null } = {}) =>
  by.tx.q("insert into crm_activities (org_id, contact_id, lead_id, kind, actor, actor_user_id, body, changes, conversation_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [by.orgId, contactId, x.leadId ?? null, kind, by.actor, by.actor === "person" ? by.userId : null, (x.body ?? "").slice(0, 4000), JSON.stringify(x.changes ?? {}), x.conversationId ?? null]);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Columns to change. A person's edit is remembered, and automation leaves those columns alone. */
function diff(by: By, old: Row, next: Record<string, unknown>, onlyBlanks: boolean) {
  const changes: Changes = {}, auto = by.actor !== "person";
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined || same(old[k], v)) continue;
    if (auto && old.edited_fields.includes(k)) continue;
    if (auto && (v === null || v === "" || (onlyBlanks && old[k] !== null && old[k] !== ""))) continue;
    changes[k] = [old[k] ?? null, v];
  }
  return changes;
}
async function apply(by: By, table: "crm_contacts" | "crm_leads", old: Row, changes: Changes) {
  const keys = Object.keys(changes);
  if (!keys.length) return;
  const edited = by.actor === "person" ? [...new Set([...old.edited_fields, ...keys])] : old.edited_fields;
  await by.tx.q(`update ${table} set ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")}, edited_fields = $2 where id = $1`,
    [old.id, edited, ...keys.map((k) => (k === "custom" ? JSON.stringify(changes[k]![1]) : changes[k]![1]))]);
}

// ---- contacts
const like = (s: string) => s.trim().slice(0, 100).replace(/[\\%_]/g, "\\$&");
export async function contacts(tx: Tx, orgId: string, o: { q?: string; tag?: string; page?: number }) {
  await need(tx, orgId, "crm.read", "customer");
  const page = Math.min(Math.max(o.page || 1, 1), 10_000), digits = (o.q ?? "").replace(/\D/g, "");
  const rows = await tx.q(`select c.id, c.name, c.email, c.phone, c.company, c.tags, c.source, c.created_at, c.updated_at, u.full_name owner, l.stage, l.score, count(*) over () total
    from crm_contacts c left join users u on u.id = c.owner_user_id left join lateral (select stage, score from crm_leads where contact_id = c.id order by created_at desc limit 1) l on true
    where c.org_id = $1 and ($2 = '' or c.name ilike '%' || $2 || '%' or c.email ilike '%' || $2 || '%' or c.company ilike '%' || $2 || '%' or (length($3) > 2 and c.phone like '%' || $3 || '%')) and ($4 = '' or c.tags @> array[$4])
    order by c.updated_at desc, c.id limit 50 offset $5`, [orgId, like(o.q ?? ""), digits, (o.tag ?? "").toLowerCase(), (page - 1) * 50]);
  const tags = await tx.q<{ tag: string; n: number }>("select t tag, count(*) n from crm_contacts c, unnest(c.tags) t where c.org_id = $1 group by t order by n desc, t limit 50", [orgId]);
  return { total: (rows[0]?.total as number) ?? 0, page, items: rows.map(({ total: _, ...r }) => r), tags };
}
async function contactRow(tx: Tx, id: string, perm: string, lock = false) {
  const r = await tx.one("select * from crm_contacts where id = $1", [id]);
  if (!r) throw notFound("That contact");
  await need(tx, r.org_id, perm, "customer");
  return lock ? (await tx.one("select * from crm_contacts where id = $1 for update", [id])) ?? (() => { throw notFound("That contact"); })() : r;
}
export async function contact(tx: Tx, id: string) {
  const r = await contactRow(tx, id, "crm.read");
  const owner = r.owner_user_id ? await tx.one("select full_name from users where id = $1", [r.owner_user_id]) : null;
  return {
    ...r, owner: owner?.full_name ?? null,
    leads: await tx.q("select l.id, l.title, l.stage, l.score, l.value_minor, l.currency, l.summary, l.lost_reason, l.source, l.owner_user_id, u.full_name owner, l.created_at, l.stage_changed_at from crm_leads l left join users u on u.id = l.owner_user_id where l.contact_id = $1 order by l.created_at desc limit 100", [id]),
    appointments: await tx.q("select a.*, a.starts_at < now() begun, u.full_name assignee from crm_appointments a left join users u on u.id = a.assigned_to where a.contact_id = $1 order by a.starts_at desc limit 100", [id]),
    reminders: await tx.q("select r.*, r.done_at is null and r.due_at < now() late, u.full_name assignee from crm_reminders r left join users u on u.id = r.assigned_to where r.contact_id = $1 order by r.done_at nulls first, r.due_at limit 100", [id]),
    chats: await tx.q("select c.id, c.channel, c.status, c.last_message_at, c.last_message_preview from conversations c join crm_contact_visitors v on v.visitor_id = c.visitor_id where v.contact_id = $1 order by c.last_message_at desc limit 20", [id]),
    fields: await fields(tx, r.org_id), people: await people(tx, r.org_id),
  };
}
export async function activity(tx: Tx, id: string, before?: number) {
  await contactRow(tx, id, "crm.read");
  return tx.q(`select a.id, a.kind, a.actor, a.body, a.changes, a.conversation_id, a.lead_id, l.title lead, a.created_at, u.full_name who
    from crm_activities a left join users u on u.id = a.actor_user_id left join crm_leads l on l.id = a.lead_id where a.contact_id = $1 and ($2::bigint is null or a.id < $2) order by a.id desc limit 50`, [id, before ?? null]);
}
/** People who may be given work in this account: its own team and its agency's. */
export const people = (tx: Tx, orgId: string) => tx.q<{ id: string; name: string }>(`select distinct u.id, u.full_name name from memberships m join users u on u.id = m.user_id
  join role_permissions rp on rp.role_key = m.role_key and rp.permission_key = 'crm.write' join organizations o on o.id = $1 where m.org_id in (o.id, o.parent_id) order by 2`, [orgId]);

async function checkCustom(tx: Tx, orgId: string, custom: Record<string, string | number | null>) {
  const known = new Map((await fields(tx, orgId)).map((f) => [f.key as string, f])), out: Record<string, string | number> = {};
  for (const [k, raw] of Object.entries(custom)) {
    const f = known.get(k), v = typeof raw === "string" ? raw.trim() : raw;
    if (!f || v === null || v === "") continue;
    const bad = (m: string) => new ApiError(422, "invalid", `${f.label}: ${m}`, { [`custom.${k}`]: m });
    if (f.kind === "number") { const n = Number(v); if (!Number.isFinite(n)) throw bad("Enter a number."); out[k] = n; }
    else if (f.kind === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad("Enter a date.");
    else if (f.kind === "choice" && !f.choices.includes(v)) throw bad("Pick one of the choices.");
    else out[k] = String(v);
  }
  return out;
}
const taken = (e: any): never => {
  if (e?.constraint === "crm_contacts_email_key") throw new ApiError(409, "duplicate", "Another contact has this email address.", { email: "Another contact has this email address." });
  if (e?.constraint === "crm_contacts_phone_key") throw new ApiError(409, "duplicate", "Another contact has this phone number.", { phone: "Another contact has this phone number." });
  throw e;
};
const columns = (i: z.infer<typeof S.EditContact>) => ({ name: i.name, email: i.email, phone: i.phone, company: i.company, tags: i.tags, owner_user_id: i.ownerId });

export async function createContact(c: Ctx, orgId: string, i: z.infer<typeof S.NewContact>) {
  await need(c.tx, orgId, "crm.write", "customer");
  const given = Object.entries(columns(i)).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)).map(([k]) => k);
  const r = await c.tx.one("insert into crm_contacts (org_id, name, email, phone, company, tags, custom, owner_user_id, edited_fields) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
    [orgId, i.name ?? null, i.email ?? null, i.phone ?? null, i.company ?? null, i.tags ?? [], JSON.stringify(await checkCustom(c.tx, orgId, i.custom ?? {})), i.ownerId ?? null, given]).catch(taken);
  await log(person(c, orgId), r!.id, "created");
  return { id: r!.id as string };
}
export async function editContact(c: Ctx, id: string, i: z.infer<typeof S.EditContact>) {
  const old = await contactRow(c.tx, id, "crm.write", true), by = person(c, old.org_id);
  // Fields that aren't sent stay as they are. An empty one is cleared.
  const custom = i.custom && await checkCustom(c.tx, old.org_id, { ...old.custom, ...i.custom });
  const changes = diff(by, old, { ...columns(i), custom }, false);
  if (!Object.keys(changes).length) return;
  const after = (k: string) => (changes[k] ? changes[k]![1] : old[k]);
  if (!after("name") && !after("email") && !after("phone")) throw new ApiError(422, "invalid", "Keep a name, an email address or a phone number.");
  await apply(by, "crm_contacts", old, changes).catch(taken);
  await log(by, id, "changed", { changes });
}
/** Erases the person: contact, leads, appointments, follow-ups and history. Their chats are deleted from the inbox. */
export async function deleteContact(c: Ctx, id: string) {
  const r = await contactRow(c.tx, id, "crm.delete");
  await c.tx.q("delete from crm_contacts where id = $1", [id]);
  await audit(c, r.org_id, "contact.deleted", ["crm_contact", id]); // without the name, which was just erased
}

export interface Known { name?: string | null; email?: string | null; phone?: string | null; company?: string | null; tags?: string[] }
/** For automation: finds the person by email, phone or earlier chat, fills in blanks, or adds a new contact. */
export async function recognise(by: By, k: Known, source: Source, visitorId?: string | null): Promise<{ id: string; isNew: boolean } | null> {
  const raw = EditContact.safeParse({ name: k.name?.slice(0, 120) || undefined, email: k.email || undefined, phone: k.phone || undefined, company: k.company?.slice(0, 120) || undefined, tags: k.tags });
  const bad = raw.success ? [] : raw.error.issues.map((i) => i.path[0]);
  const i = raw.success ? raw.data : EditContact.parse({ name: k.name?.slice(0, 120) || undefined, email: bad.includes("email") ? undefined : k.email || undefined, phone: bad.includes("phone") ? undefined : k.phone || undefined, company: k.company?.slice(0, 120) || undefined });
  // One at a time for each customer, so two events about one new person make one contact.
  await by.tx.q("select pg_advisory_xact_lock(hashtextextended($1, 40))", [by.orgId]);
  const find = async (where: string, v: unknown) => (v ? by.tx.one(`select * from crm_contacts where org_id = $1 and ${where} for update`, [by.orgId, v]) : undefined);
  const byEmail = await find("email = $2", i.email), byPhone = await find("phone = $2", i.phone);
  let r = byEmail ?? byPhone;
  // An earlier chat identifies the person only if nothing they gave now contradicts it.
  if (!r) { const v = await find("id = (select contact_id from crm_contact_visitors where visitor_id = $2)", visitorId); if (v && !(i.email && v.email) && !(i.phone && v.phone && !i.email)) r = v; }
  let isNew = false;
  if (!r) {
    if (!i.email && !i.phone && !i.name) return null;
    r = (await by.tx.one("insert into crm_contacts (org_id, name, email, phone, company, tags, source) values ($1,$2,$3,$4,$5,$6,$7) returning *", [by.orgId, i.name ?? null, i.email ?? null, i.phone ?? null, i.company ?? null, i.tags ?? [], source]))!;
    isNew = true;
    await log(by, r.id, "created");
  } else {
    const changes = diff(by, r, { name: i.name, company: i.company, email: byEmail ? undefined : i.email, phone: byPhone ? undefined : i.phone }, true);
    const tags = [...new Set([...r.tags, ...(i.tags ?? [])])].slice(0, 30);
    if (tags.length > r.tags.length) changes.tags = [r.tags, tags];
    if (Object.keys(changes).length) { await apply(by, "crm_contacts", r, changes); await log(by, r.id, "changed", { changes }); }
  }
  if (visitorId) await by.tx.q("insert into crm_contact_visitors (visitor_id, contact_id, org_id) values ($1,$2,$3) on conflict do nothing", [visitorId, r.id, by.orgId]);
  return { id: r.id as string, isNew };
}

// ---- leads
export async function board(tx: Tx, orgId: string, o: { q?: string; owner?: string } = {}) {
  await need(tx, orgId, "crm.read", "customer");
  const rows = await tx.q(`select * from (select l.id, l.title, l.stage, l.score, l.value_minor, l.currency, l.source, l.summary, l.contact_id, coalesce(c.name, c.email, c.phone) contact, l.owner_user_id, u.full_name owner, l.created_at, l.stage_changed_at,
        row_number() over (partition by l.stage order by l.stage_changed_at desc, l.id) place, count(*) over (partition by l.stage) in_stage, sum(l.value_minor) over (partition by l.stage) stage_value
      from crm_leads l join crm_contacts c on c.id = l.contact_id left join users u on u.id = l.owner_user_id
      where l.org_id = $1 and ($2 = '' or l.title ilike '%' || $2 || '%' or c.name ilike '%' || $2 || '%' or c.email ilike '%' || $2 || '%') and ($3::uuid is null or l.owner_user_id = $3)) x where place <= 50 order by place`, [orgId, like(o.q ?? ""), o.owner ?? null]);
  return Object.keys(STAGES).map((stage) => { const items = rows.filter((r) => r.stage === stage); return { stage: stage as Stage, count: (items[0]?.in_stage as number) ?? 0, valueMinor: (items[0]?.stage_value as number) ?? 0, items: items.map(({ place: _p, in_stage: _n, stage_value: _v, ...r }) => r) }; });
}
const leadColumns = (i: z.infer<typeof S.EditLead>) => ({ title: i.title, stage: i.stage, score: i.score, value_minor: i.valueMinor, summary: i.summary, lost_reason: i.lostReason, owner_user_id: i.ownerId });
/** The caller has checked access. */
export async function addLead(by: By, contactId: string, i: Omit<z.infer<typeof S.EditLead>, "title"> & { title: string }, source: Source, conversationId?: string | null) {
  const given = by.actor === "person" ? Object.entries(leadColumns(i)).filter(([k, v]) => v != null && v !== "" && !(k === "stage" && v === "new")).map(([k]) => k) : [];
  const r = await by.tx.one("insert into crm_leads (org_id, contact_id, title, stage, score, value_minor, summary, lost_reason, owner_user_id, source, conversation_id, edited_fields) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id",
    [by.orgId, contactId, i.title, i.stage ?? "new", i.score ?? null, i.valueMinor ?? null, i.summary ?? "", i.lostReason ?? null, i.ownerId ?? null, source, conversationId ?? null, given]);
  await log(by, contactId, "created", { leadId: r!.id, body: i.title, conversationId });
  return r!.id as string;
}
export async function createLead(c: Ctx, orgId: string, i: z.infer<typeof S.NewLead>) {
  await need(c.tx, orgId, "crm.write", "customer");
  if (!await c.tx.one("select 1 from crm_contacts where id = $1 and org_id = $2", [i.contactId, orgId])) throw new ApiError(422, "invalid", "Choose a contact.", { contactId: "Choose a contact." });
  return { id: await addLead(person(c, orgId), i.contactId, i, "manual") };
}
/** Changes a lead and writes its history. Returns false when nothing changed. */
export async function changeLead(by: By, id: string, i: z.infer<typeof S.EditLead>) {
  const old = await by.tx.one("select * from crm_leads where id = $1 and org_id = $2 for update", [id, by.orgId]);
  if (!old) throw notFound("That lead");
  const { stage, ...rest } = diff(by, old, leadColumns(i), false);
  // A stage a person chose can still be moved on by a workflow. Workflows are built by people for exactly that.
  const move: Changes = i.stage && i.stage !== old.stage ? { stage: [old.stage, i.stage] } : stage ? { stage } : {};
  await apply(by, "crm_leads", old, { ...rest, ...move });
  if (Object.keys(rest).length) await log(by, old.contact_id, "changed", { leadId: id, changes: rest });
  if (move.stage) await log(by, old.contact_id, "stage", { leadId: id, changes: move });
  return !!(Object.keys(rest).length || move.stage);
}
const leadOrg = async (tx: Tx, id: string, perm: string) => { const l = await tx.one("select org_id, contact_id, title from crm_leads where id = $1", [id]); if (!l) throw notFound("That lead"); await need(tx, l.org_id, perm, "customer"); return l; };
export async function editLead(c: Ctx, id: string, i: z.infer<typeof S.EditLead>) { const l = await leadOrg(c.tx, id, "crm.write"); await changeLead(person(c, l.org_id), id, i); }
export async function deleteLead(c: Ctx, id: string) {
  const l = await leadOrg(c.tx, id, "crm.delete");
  await c.tx.q("delete from crm_leads where id = $1", [id]);
  await log(person(c, l.org_id), l.contact_id, "changed", { body: `Deleted the lead “${l.title}”` });
}

// ---- notes, follow-ups, appointments
export async function addNote(c: Ctx, contactId: string, i: z.infer<typeof S.NewCrmNote>) { const r = await contactRow(c.tx, contactId, "crm.write"); await log(person(c, r.org_id), contactId, "note", { body: i.body }); }

export async function remind(by: By, contactId: string, i: { title: string; dueAt: Date; assignedTo?: string | null }) {
  const r = await by.tx.one("insert into crm_reminders (org_id, contact_id, title, due_at, assigned_to) values ($1,$2,$3,$4,$5) returning id", [by.orgId, contactId, i.title.slice(0, 200), i.dueAt, i.assignedTo ?? null]);
  await log(by, contactId, "reminder", { body: i.title });
  return r!.id as string;
}
export async function addReminder(c: Ctx, contactId: string, i: z.infer<typeof S.NewReminder>) {
  const r = await contactRow(c.tx, contactId, "crm.write");
  return { id: await remind(person(c, r.org_id), contactId, { title: i.title, dueAt: fromLocal(i.dueAt, i.timezone), assignedTo: i.assignedTo }) };
}
export async function finishReminder(c: Ctx, id: string, done: boolean) {
  const r = await c.tx.one("select org_id from crm_reminders where id = $1", [id]);
  if (!r) throw notFound("That follow-up");
  await need(c.tx, r.org_id, "crm.write", "customer");
  await c.tx.q("update crm_reminders set done_at = case when $2 then now() end, done_by = case when $2 then $3::uuid end where id = $1", [id, done, c.user.id]);
}
const clash = (e: any): never => { if (e?.constraint === "crm_appointments_overlap") throw new ApiError(409, "busy", "That person already has an appointment then.", { startsAt: "That person already has an appointment then." }); throw e; };
export async function book(by: By, contactId: string, i: { title: string; startsAt: Date; minutes: number; place?: string; notes?: string; assignedTo?: string | null; leadId?: string | null }) {
  if (i.startsAt.getTime() < Date.now() - 86_400_000) throw new ApiError(422, "invalid", "That time has passed.", { startsAt: "That time has passed." });
  const r = await by.tx.one("insert into crm_appointments (org_id, contact_id, lead_id, title, starts_at, ends_at, place, notes, assigned_to) values ($1,$2,$3,$4,$5,$5::timestamptz + make_interval(mins => $6),$7,$8,$9) returning id",
    [by.orgId, contactId, i.leadId ?? null, i.title.slice(0, 160), i.startsAt, i.minutes, (i.place ?? "").slice(0, 300), i.notes ?? "", i.assignedTo ?? null]).catch(clash);
  await log(by, contactId, "appointment", { leadId: i.leadId, body: i.title, changes: { starts_at: [null, i.startsAt.toISOString()] } });
  if (i.leadId && ["new", "contacted", "qualified"].includes((await by.tx.one("select stage from crm_leads where id = $1", [i.leadId]))?.stage)) await changeLead(by, i.leadId, { stage: "appointment" });
  return r!.id as string;
}
export async function addAppointment(c: Ctx, orgId: string, i: z.infer<typeof S.NewAppointment>) {
  await need(c.tx, orgId, "crm.write", "customer");
  if (!await c.tx.one("select 1 from crm_contacts where id = $1 and org_id = $2", [i.contactId, orgId])) throw new ApiError(422, "invalid", "Choose a contact.", { contactId: "Choose a contact." });
  if (i.leadId && !await c.tx.one("select 1 from crm_leads where id = $1 and contact_id = $2", [i.leadId, i.contactId])) throw new ApiError(422, "invalid", "That lead belongs to someone else.", { leadId: "That lead belongs to someone else." });
  return { id: await book(person(c, orgId), i.contactId, { ...i, startsAt: fromLocal(i.startsAt, i.timezone) }) };
}
export async function editAppointment(c: Ctx, id: string, i: z.infer<typeof S.EditAppointment>) {
  const a = await c.tx.one("select * from crm_appointments where id = $1", [id]);
  if (!a) throw notFound("That appointment");
  await need(c.tx, a.org_id, "crm.write", "customer");
  const starts = i.startsAt ? fromLocal(i.startsAt, i.timezone ?? "Asia/Kolkata") : a.starts_at as Date, ends = new Date(starts.getTime() + (i.minutes ? i.minutes * 60_000 : a.ends_at.getTime() - a.starts_at.getTime()));
  await c.tx.q("update crm_appointments set starts_at = $2, ends_at = $3, status = coalesce($4, status) where id = $1", [id, starts, ends, i.status ?? null]).catch(clash);
  const changes: Changes = {};
  if (starts.getTime() !== a.starts_at.getTime()) changes.starts_at = [a.starts_at.toISOString(), starts.toISOString()];
  if (i.status && i.status !== a.status) changes.status = [a.status, i.status];
  if (Object.keys(changes).length) await log(person(c, a.org_id), a.contact_id, "appointment", { leadId: a.lead_id, body: a.title, changes });
}
export async function appointments(tx: Tx, orgId: string, past: boolean) {
  await need(tx, orgId, "crm.read", "customer");
  return tx.q(`select a.id, a.title, a.starts_at, a.ends_at, a.status, a.place, a.notes, a.contact_id, coalesce(c.name, c.email, c.phone) contact, u.full_name assignee
    from crm_appointments a join crm_contacts c on c.id = a.contact_id left join users u on u.id = a.assigned_to where a.org_id = $1 and ${past ? "a.ends_at < now() order by a.starts_at desc" : "a.ends_at >= now() order by a.starts_at"} limit 200`, [orgId]);
}
export async function openReminders(tx: Tx, orgId: string) {
  await need(tx, orgId, "crm.read", "customer");
  return tx.q("select r.id, r.title, r.due_at, r.due_at < now() late, r.contact_id, coalesce(c.name, c.email, c.phone) contact, u.full_name assignee from crm_reminders r join crm_contacts c on c.id = r.contact_id left join users u on u.id = r.assigned_to where r.org_id = $1 and r.done_at is null order by r.due_at limit 100", [orgId]);
}

// ---- settings
export const fields = (tx: Tx, orgId: string) => tx.q("select id, key, label, kind, choices from crm_fields where org_id = $1 order by created_at", [orgId]);
export async function settings(tx: Tx, orgId: string) {
  await need(tx, orgId, "crm.read", "customer");
  const s = await tx.one("select capture_contacts, ai_notes from crm_settings where org_id = $1", [orgId]);
  return { captureContacts: (s?.capture_contacts ?? true) as boolean, aiNotes: (s?.ai_notes ?? false) as boolean, fields: await fields(tx, orgId) };
}
export async function saveSettings(c: Ctx, orgId: string, i: z.infer<typeof S.CrmSettings>) {
  await need(c.tx, orgId, "crm.delete", "customer");
  await c.tx.q("insert into crm_settings (org_id, capture_contacts, ai_notes) values ($1,$2,$3) on conflict (org_id) do update set capture_contacts = excluded.capture_contacts, ai_notes = excluded.ai_notes", [orgId, i.captureContacts, i.aiNotes]);
  await audit(c, orgId, "crm.settings_saved", ["organization", orgId], i);
}
export async function addField(c: Ctx, orgId: string, i: z.infer<typeof S.NewCrmField>) {
  await need(c.tx, orgId, "crm.delete", "customer");
  const taken = new Set((await fields(c.tx, orgId)).map((f) => f.key));
  if (taken.size >= 50) throw new ApiError(409, "limit", "An account can have up to 50 of its own fields.");
  const stem = (i.label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "") || "field").slice(0, 34);
  let key = stem; for (let n = 2; taken.has(key); n++) key = `${stem}_${n}`;
  await c.tx.q("insert into crm_fields (org_id, key, label, kind, choices) values ($1,$2,$3,$4,$5)", [orgId, key, i.label, i.kind, i.kind === "choice" ? i.choices : []]);
  return { key };
}
export async function removeField(c: Ctx, id: string) {
  const f = await c.tx.one("select org_id from crm_fields where id = $1", [id]);
  if (!f) throw notFound("That field");
  await need(c.tx, f.org_id, "crm.delete", "customer");
  await c.tx.q("delete from crm_fields where id = $1", [id]);
}

// ---- CSV
const HEADS: Record<string, string> = { name: "name", "full name": "name", "contact name": "name", email: "email", "email address": "email", "e-mail": "email", phone: "phone", "phone number": "phone", mobile: "phone", "mobile number": "phone", whatsapp: "phone", company: "company", organisation: "company", organization: "company", tags: "tags", tag: "tags", stage: "stage", note: "note", notes: "note" };
/** Adds new people and fills in blanks for known ones. Nothing a person typed is overwritten. Workflows don't start. */
export async function importCsv(c: Ctx, orgId: string, i: z.infer<typeof S.ImportContacts>) {
  await need(c.tx, orgId, "crm.delete", "customer");
  const [head, ...rows] = parseCsv(i.csv), own = await fields(c.tx, orgId);
  const keys = (head ?? []).map((h) => { const t = h.trim().toLowerCase(), f = own.find((x) => x.label.toLowerCase() === t || x.key === t); return HEADS[t] ?? (f ? `custom.${f.key}` : null); });
  if (!keys.some((k) => k === "name" || k === "email" || k === "phone")) throw new ApiError(422, "bad_csv", "The first row must name the columns. Include Name, Email or Phone.", { csv: "Include a Name, Email or Phone column." });
  if (rows.length > 2000) throw new ApiError(422, "bad_csv", "Import up to 2,000 rows at a time.", { csv: "Import up to 2,000 rows at a time." });
  await c.tx.q("select set_config('app.quiet', 'on', true)");
  const by: By = { tx: c.tx, orgId, actor: "import", userId: null }, out = { added: 0, updated: 0, skipped: [] as { row: number; reason: string }[] };
  for (const [n, cells] of rows.entries()) {
    const v: Record<string, string> = {}; keys.forEach((k, j) => { const x = cells[j]?.trim(); if (k && x && !v[k]) v[k] = x; });
    const skip = (reason: string) => out.skipped.push({ row: n + 2, reason });
    const email = v.email?.toLowerCase(), phone = v.phone ? cleanPhone(v.phone) : undefined;
    const p = EditContact.safeParse({ name: v.name, email, phone, company: v.company, tags: v.tags?.replaceAll(";", ",") });
    if (!p.success) { skip(p.error.issues[0]!.message); continue; }
    if (!v.name && !email && !phone) { skip("It has no name, email or phone."); continue; }
    let custom: Record<string, string | number>;
    try { custom = await checkCustom(c.tx, orgId, Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (k.startsWith("custom.") ? [[k.slice(7), x]] : [])))); } catch (e) { skip((e as Error).message); continue; }
    const r = (await recognise(by, { name: v.name, email, phone, company: v.company, tags: p.data.tags }, "import"))!;
    if (r.isNew) out.added++; else out.updated++;
    if (Object.keys(custom).length) await c.tx.q("update crm_contacts set custom = $2::jsonb || custom where id = $1", [r.id, JSON.stringify(custom)]);
    if (v.note) await log(by, r.id, "note", { body: v.note });
    const stage = (Object.entries(STAGES).find(([k, l]) => k === v.stage?.toLowerCase() || l.toLowerCase() === v.stage?.toLowerCase())?.[0] ?? "new") as Stage;
    if (i.createLeads && r.isNew) await addLead(by, r.id, { title: `Imported: ${v.name ?? email ?? phone}`.slice(0, 160), stage }, "import");
  }
  await audit(c, orgId, "contacts.imported", ["organization", orgId], { added: out.added, updated: out.updated, skipped: out.skipped.length });
  return { ...out, skippedCount: out.skipped.length, skipped: out.skipped.slice(0, 50) };
}
export async function exportCsv(c: Ctx, orgId: string) {
  await need(c.tx, orgId, "crm.delete", "customer");
  const own = await fields(c.tx, orgId), rows = await c.tx.q(`select c.*, u.full_name owner, l.stage, l.score from crm_contacts c left join users u on u.id = c.owner_user_id
    left join lateral (select stage, score from crm_leads where contact_id = c.id order by created_at desc limit 1) l on true where c.org_id = $1 order by c.created_at limit 50000`, [orgId]);
  await audit(c, orgId, "contacts.exported", ["organization", orgId], { rows: rows.length });
  return toCsv([["Name", "Email", "Phone", "Company", "Tags", "Stage", "Score", "Owner", "Source", "Added", ...own.map((f) => f.label)],
    ...rows.map((r) => [r.name, r.email, r.phone, r.company, r.tags.join("; "), r.stage ? STAGES[r.stage as Stage] : "", r.score, r.owner, r.source, r.created_at.toISOString().slice(0, 10), ...own.map((f) => r.custom[f.key])])]);
}
