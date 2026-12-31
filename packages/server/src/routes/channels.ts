import { ApiError } from "../errors";
import { limit } from "../ratelimit";
import type { Custom, Open, SignedIn } from "../api";
import * as S from "../shared";
import * as C from "../services/channels";

export function channelRoutes(open: Open, user: SignedIn, custom: Custom, readBody: (req: Request, max: number) => Promise<Buffer>) {
  open("GET", "/webhooks/whatsapp/:id", "Meta checks this address when a number is connected", undefined, (r) => C.verifyWebhook(r.params.id!, r.query));
  open("POST", "/webhooks/whatsapp/:id", "Meta sends messages and delivery updates here. Signed with the app secret", undefined, async (r) => C.receiveWebhook(r.params.id!, r.req.headers.get("x-hub-signature-256"), await readBody(r.req, 3_500_000)));

  user("GET", "/orgs/:id/channels", "A customer's WhatsApp numbers and mailboxes", undefined, (c, r) => C.list(c.tx, r.params.id!));
  custom("POST", "/orgs/:id/channels/whatsapp", "Connect a WhatsApp Business number. The details are checked with Meta first", S.NewWhatsApp, async (r, b, u) => { await limit("channel-connect", u.id, 30, 3600); return C.connectWhatsApp(u, r.meta.ip, r.params.id!, b); });
  custom("POST", "/orgs/:id/channels/email", "Connect a mailbox. Both servers are signed in to first", S.NewMailbox, async (r, b, u) => { await limit("channel-connect", u.id, 30, 3600); return C.connectMailbox(u, r.meta.ip, r.params.id!, b); });
  user("GET", "/channels/:id", "A channel's settings, figures and templates. Secrets are never returned", undefined, (c, r) => C.get(c.tx, r.params.id!));
  user("PATCH", "/channels/:id", "Change a channel's settings", S.EditConnection, (c, r, b) => C.edit(c, r.params.id!, b));
  custom("DELETE", "/channels/:id", "Remove a channel and erase its passwords. Its chats stay", undefined, (r, _b, u) => C.remove(u, r.meta.ip, r.params.id!));
  custom("POST", "/channels/:id/reconnect", "Check the channel again", undefined, async (r, _b, u) => { await limit("channel-connect", u.id, 30, 3600); return C.reconnect(u, r.meta.ip, r.params.id!); });
  custom("PUT", "/channels/:id/secret", "Replace the access token or the mailbox password", S.NewSecret, async (r, b, u) => { await limit("channel-connect", u.id, 30, 3600); return C.reconnect(u, r.meta.ip, r.params.id!, b.secret); });
  custom("POST", "/channels/:id/templates/sync", "Read the message templates from Meta again", undefined, async (r, _b, u) => { await limit("channel-sync", u.id, 60, 3600); return C.syncTemplates(u, r.meta.ip, r.params.id!); });
  custom("POST", "/channels/:id/templates", "Send a new message template to Meta for approval", S.NewTemplate, async (r, b, u) => { await limit("channel-sync", u.id, 60, 3600); return C.newTemplate(u, r.meta.ip, r.params.id!, b); });
  custom("POST", "/channels/:id/chats", "Write to someone on WhatsApp first, with an approved template", S.StartChat, async (r, b, u) => { await limit("channel-start", u.id, 100, 3600); return C.startChat(u, r.meta.ip, r.params.id!, b); });

  user("POST", "/conversations/:id/template", "Send an approved WhatsApp template in a chat", S.SendTemplate, async (c, r, b) => { await limit("channel-start", c.user.id, 100, 3600); return C.sendTemplate(c, r.params.id!, b); });
  user("POST", "/drafts/:id/approve", "Send the AI's draft, with any changes", S.SendDraft, (c, r, b) => C.approveDraft(c, r.params.id!, b.text));
  user("POST", "/drafts/:id/reject", "Drop the AI's draft", undefined, (c, r) => C.rejectDraft(c, r.params.id!));
  user("POST", "/messages/:id/retry", "Try a failed WhatsApp message or email again", undefined, (c, r) => C.retry(c, r.params.id!));

  user("GET", "/orgs/:id/tickets", "Support tickets, by ?status=open or solved", undefined, (c, r) => {
    const s = r.query.get("status") ?? "open";
    if (s !== "open" && s !== "solved") throw new ApiError(422, "invalid", "status must be open or solved.");
    return C.tickets(c.tx, r.params.id!, s);
  });
  user("POST", "/conversations/:id/ticket", "Open a ticket for a chat", S.NewTicket, (c, r, b) => C.newTicket(c, r.params.id!, b));
  user("PATCH", "/tickets/:id", "Change a ticket's status or priority", S.EditTicket, (c, r, b) => C.editTicket(c, r.params.id!, b));
}
