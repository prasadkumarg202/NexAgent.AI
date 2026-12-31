import { LEAD_SOURCES, STAGES, type Stage } from "@agentops/server/shared";
import type { Field, FormSpec } from "../form";
type Person = { id: string; name: string };
export type OwnField = { key: string; label: string; kind: string; choices: string[] };
export const who = (people: Person[], empty = "Nobody yet"): [string, string][] => [["", empty], ...people.map((p) => [p.id, p.name] as [string, string])];

export const contactFields = (people: Person[], own: OwnField[], v?: any): Field[] => [
  { name: "name", label: "Name", value: v?.name }, { name: "phone", label: "Phone", type: "tel", value: v?.phone, half: true, optional: true }, { name: "email", label: "Email", type: "email", value: v?.email, half: true, optional: true },
  { name: "company", label: "Company", value: v?.company, half: true, optional: true }, { name: "ownerId", label: "Looked after by", type: "select", options: who(people), value: v?.owner_user_id, half: true },
  { name: "tags", label: "Tags", value: v?.tags?.join(", "), optional: true, hint: "Put commas between them." },
  ...own.map((f): Field => ({ name: `custom.${f.key}`, label: f.label, optional: true, half: true, value: v?.custom?.[f.key], type: f.kind === "choice" ? "select" : f.kind === "text" ? "text" : f.kind as "number" | "date", options: f.kind === "choice" ? [["", "Not set"], ...f.choices.map((c) => [c, c] as [string, string])] : undefined })),
];
export const leadFields = (people: Person[], v?: any): Field[] => [
  { name: "title", label: "What they want", value: v?.title }, { name: "stage", label: "Stage", type: "select", options: Object.entries(STAGES), value: v?.stage ?? "new", half: true }, { name: "ownerId", label: "Looked after by", type: "select", options: who(people), value: v?.owner_user_id, half: true },
  { name: "valueMinor", label: "Value in rupees", type: "money", value: v?.value_minor, half: true, optional: true }, { name: "score", label: "Score, 0 to 100", type: "number", value: v?.score, half: true, optional: true },
  { name: "summary", label: "Summary", type: "textarea", value: v?.summary, optional: true }, ...(v ? [{ name: "lostReason", label: "Why it was lost", value: v.lost_reason, optional: true } as Field] : []),
];
export const appointmentSpec = (orgId: string, people: Person[], x: { contactId?: string; leads?: { id: string; title: string }[] } = {}): FormSpec => ({
  schema: "NewAppointment", method: "POST", url: `/orgs/${orgId}/appointments`, submit: "Book it", done: "Appointment booked", fields: [
    x.contactId ? { name: "contactId", label: "", type: "hidden", value: x.contactId } : { name: "contactId", label: "Contact", type: "contact", orgId },
    { name: "title", label: "What it is for" }, { name: "startsAt", label: "Starts", type: "datetime", half: true, hint: "India time." }, { name: "minutes", label: "Minutes", type: "number", value: 30, half: true },
    { name: "assignedTo", label: "With", type: "select", options: who(people), half: true }, ...(x.leads?.length ? [{ name: "leadId", label: "Lead", type: "select", options: [["", "None"], ...x.leads.map((l) => [l.id, l.title])], half: true } as Field] : []),
    { name: "place", label: "Place or link", optional: true }, { name: "notes", label: "Notes", type: "textarea", optional: true }],
});
/** A database time as the form's own India time. */
export const localInput = (d: Date | string) => new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 16);
export const sourceName = (s: string) => LEAD_SOURCES[s as keyof typeof LEAD_SOURCES] ?? s;
export const stageName = (s: string) => STAGES[s as Stage] ?? s;
