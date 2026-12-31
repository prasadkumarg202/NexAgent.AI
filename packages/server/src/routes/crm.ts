import { z } from "zod";
import type { SignedIn } from "../api";
import { ApiError } from "../errors";
import { limit } from "../ratelimit";
import * as S from "../shared";
import * as C from "../services/crm";

export function crmRoutes(user: SignedIn) {
  user("GET", "/orgs/:id/contacts", "Contacts, most recently changed first. Filter with ?q= and ?tag=", undefined, (c, r) => C.contacts(c.tx, r.params.id!, { q: r.query.get("q") ?? "", tag: r.query.get("tag") ?? "", page: parseInt(r.query.get("page") ?? "1") }));
  user("POST", "/orgs/:id/contacts", "Add a contact", S.NewContact, (c, r, b) => C.createContact(c, r.params.id!, b));
  user("POST", "/orgs/:id/contacts/import", "Add contacts from CSV text", S.ImportContacts, async (c, r, b) => { await limit("import", r.params.id!, 60, 3600); return C.importCsv(c, r.params.id!, b); });
  user("GET", "/orgs/:id/contacts.csv", "All contacts as CSV", undefined, async (c, r) => {
    await limit("export", c.user.id, 20, 3600);
    return new Response(await C.exportCsv(c, r.params.id!), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="contacts.csv"' } });
  });
  user("GET", "/contacts/:id", "One contact with leads, appointments, follow-ups and chats", undefined, (c, r) => C.contact(c.tx, r.params.id!));
  user("PATCH", "/contacts/:id", "Edit a contact. Automation won't overwrite what you set here", S.EditContact, (c, r, b) => C.editContact(c, r.params.id!, b));
  user("DELETE", "/contacts/:id", "Erase a contact with their leads and history", undefined, (c, r) => C.deleteContact(c, r.params.id!));
  user("GET", "/contacts/:id/activity", "A contact's history, newest first, by ?before=", undefined, (c, r) => {
    const b = r.query.get("before");
    if (b !== null && !/^\d{1,15}$/.test(b)) throw new ApiError(422, "invalid", "That position isn't valid.");
    return C.activity(c.tx, r.params.id!, b === null ? undefined : Number(b));
  });
  user("POST", "/contacts/:id/notes", "Add a note", S.NewCrmNote, (c, r, b) => C.addNote(c, r.params.id!, b));
  user("POST", "/contacts/:id/reminders", "Add a follow-up", S.NewReminder, (c, r, b) => C.addReminder(c, r.params.id!, b));
  user("PATCH", "/reminders/:id", "Mark a follow-up as done or open", S.EditReminder, (c, r, b) => C.finishReminder(c, r.params.id!, b.done));
  user("GET", "/orgs/:id/reminders", "Open follow-ups", undefined, (c, r) => C.openReminders(c.tx, r.params.id!));

  user("GET", "/orgs/:id/leads", "Leads by stage, up to 50 for each. Filter with ?q= and ?owner=", undefined, (c, r) => { const o = r.query.get("owner"); return C.board(c.tx, r.params.id!, { q: r.query.get("q") ?? "", owner: o && z.uuid().safeParse(o).success ? o : undefined }); });
  user("POST", "/orgs/:id/leads", "Add a lead", S.NewLead, (c, r, b) => C.createLead(c, r.params.id!, b));
  user("PATCH", "/leads/:id", "Edit a lead or move it to another stage", S.EditLead, (c, r, b) => C.editLead(c, r.params.id!, b));
  user("DELETE", "/leads/:id", "Delete a lead", undefined, (c, r) => C.deleteLead(c, r.params.id!));

  user("GET", "/orgs/:id/appointments", "Coming appointments, or with ?past=1 earlier ones", undefined, (c, r) => C.appointments(c.tx, r.params.id!, r.query.get("past") === "1"));
  user("POST", "/orgs/:id/appointments", "Book an appointment", S.NewAppointment, (c, r, b) => C.addAppointment(c, r.params.id!, b));
  user("PATCH", "/appointments/:id", "Move an appointment or change its status", S.EditAppointment, (c, r, b) => C.editAppointment(c, r.params.id!, b));

  user("GET", "/orgs/:id/crm-settings", "CRM settings and your own fields", undefined, (c, r) => C.settings(c.tx, r.params.id!));
  user("PUT", "/orgs/:id/crm-settings", "Save CRM settings", S.CrmSettings, (c, r, b) => C.saveSettings(c, r.params.id!, b));
  user("POST", "/orgs/:id/crm-fields", "Add your own contact field", S.NewCrmField, (c, r, b) => C.addField(c, r.params.id!, b));
  user("DELETE", "/crm-fields/:id", "Remove your own contact field", undefined, (c, r) => C.removeField(c, r.params.id!));
}
