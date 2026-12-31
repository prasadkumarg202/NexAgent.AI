// Validation and choices for the CRM, used by the API and the browser.
import { z } from "zod";

export const STAGES = { new: "New lead", contacted: "Contacted", qualified: "Qualified", appointment: "Appointment", converted: "Converted", lost: "Lost" } as const;
export type Stage = keyof typeof STAGES;
export const LEAD_SOURCES = { manual: "Added by hand", import: "Import", website: "Website chat", whatsapp: "WhatsApp", voice: "Phone call", email: "Email", workflow: "Workflow", api: "API" } as const;
export const APPOINTMENT_STATUS = { booked: "Booked", completed: "Done", cancelled: "Cancelled", no_show: "Didn't come" } as const;
export const stage = z.enum(Object.keys(STAGES) as [Stage, ...Stage[]]);

/** Digits with the country code. A ten-digit Indian mobile number gets +91. */
export function cleanPhone(v: string): string {
  const t = v.trim().replace(/^00/, "+"), d = t.replace(/\D/g, "");
  if (t.startsWith("+")) return "+" + d;
  if (/^0?[6-9]\d{9}$/.test(d)) return "+91" + d.slice(-10);
  return /^91[6-9]\d{9}$/.test(d) ? "+" + d : d;
}
const blank = <T extends z.ZodType>(s: T) => z.union([z.literal("").transform(() => null), z.null(), s]).optional();
const text = (max: number) => blank(z.string().trim().max(max));
const email = blank(z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(254)));
const phone = blank(z.string().trim().max(40).transform(cleanPhone).pipe(z.string().regex(/^\+?\d{6,15}$/, "Enter a full phone number.")));
const id = blank(z.uuid());
const tags = z.union([z.array(z.string()), z.string().transform((s) => s.split(","))]).transform((a) => [...new Set(a.map((t) => t.trim().toLowerCase()).filter(Boolean))]).pipe(z.array(z.string().max(40, "Keep each tag under 40 characters.")).max(30, "Use up to 30 tags.")).optional();
const custom = z.record(z.string(), z.union([z.string().max(500), z.number(), z.null()])).optional();
const local = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Choose a date and time.");
const timezone = z.string().max(60).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }, "That isn't a time zone.").default("Asia/Kolkata");

const contact = { name: text(120), email, phone, company: text(120), tags, custom, ownerId: id };
export const NewContact = z.object(contact).refine((c) => c.name || c.email || c.phone, { path: ["name"], message: "Enter a name, an email address or a phone number." });
export const EditContact = z.object(contact);

const lead = {
  title: z.string().trim().min(1, "Say what they want.").max(160), stage, score: blank(z.int("Use a whole number.").min(0, "Use 0 to 100.").max(100, "Use 0 to 100.")),
  valueMinor: blank(z.int().min(0).max(1_000_000_000_000)), summary: z.string().trim().max(2000), lostReason: text(300), ownerId: id,
};
export const NewLead = z.object({ ...lead, stage: stage.default("new"), summary: lead.summary.default(""), contactId: z.uuid("Choose a contact.") });
export const EditLead = z.object(lead).partial();
export const NewCrmNote = z.object({ body: z.string().trim().min(1, "Write a note.").max(4000) });
export const NewReminder = z.object({ title: z.string().trim().min(1, "Say what to do.").max(200), dueAt: local, timezone, assignedTo: id });
export const EditReminder = z.object({ done: z.boolean() });
export const NewAppointment = z.object({ contactId: z.uuid("Choose a contact."), leadId: id, title: z.string().trim().min(1, "Say what it is for.").max(160), startsAt: local, timezone, minutes: z.coerce.number().pipe(z.int().min(5, "Use at least 5 minutes.").max(1440)), place: z.string().trim().max(300).default(""), notes: z.string().trim().max(2000).default(""), assignedTo: id });
export const EditAppointment = z.object({ startsAt: local, timezone, minutes: z.coerce.number().pipe(z.int().min(5).max(1440)), status: z.enum(["booked", "completed", "cancelled", "no_show"]) }).partial();
export const CrmSettings = z.object({ captureContacts: z.boolean(), aiNotes: z.boolean() });
export const NewCrmField = z.object({
  label: z.string().trim().min(1, "Name the field.").max(60), kind: z.enum(["text", "number", "date", "choice"]),
  choices: z.string().max(3000).optional().default("").transform((s) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))]).pipe(z.array(z.string().max(60)).max(50)),
}).refine((f) => f.kind !== "choice" || f.choices.length > 1, { path: ["choices"], message: "Give at least two choices, with commas between them." });
export const ImportContacts = z.object({ csv: z.string().min(1, "Choose a CSV file.").max(480_000, "Split the file. Each part can be up to 480 KB."), createLeads: z.boolean().default(false) });
