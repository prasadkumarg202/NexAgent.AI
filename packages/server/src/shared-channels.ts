// Validation for WhatsApp, email and tickets, used by the API and the browser.
import { z } from "zod";

const name = z.string().trim().min(2, "Enter at least 2 characters.").max(80), agentId = z.uuid("Choose an agent.");
const metaId = (what: string) => z.string().trim().regex(/^\d{5,25}$/, `The ${what} is a long number. Copy it from the Meta dashboard.`);
const token = z.string().trim().min(20, "That is too short. Copy the whole value.").max(1000).regex(/^\S+$/, "Remove the spaces.");
const host = z.string().trim().toLowerCase().max(253).regex(/^(?=.*[a-z])([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, "Enter a server name like imap.example.com.");
const alerts = z.union([z.string().transform((s) => s.split(/[\s,;]+/).filter(Boolean)), z.array(z.string())]).pipe(z.array(z.string().trim().toLowerCase().pipe(z.email("Enter valid email addresses.").max(254))).max(5, "Use up to 5 addresses."))
  .transform((d) => [...new Set(d)]);
/** International form. Spaces, dashes and brackets are removed first. */
export const e164 = z.string().transform((v) => v.replace(/[\s().-]/g, "").replace(/^00/, "+")).pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "Use the full number with its country code, like +919876543210."));

export const NewWhatsApp = z.object({
  name, agentId, phoneNumberId: metaId("phone number ID"), wabaId: metaId("WhatsApp Business account ID"), accessToken: token,
  appSecret: z.string().trim().regex(/^[0-9a-f]{32}$/i, "The app secret is 32 letters and digits."),
  pin: z.union([z.literal("").transform(() => null), z.null(), z.string().regex(/^\d{6}$/, "The PIN is 6 digits.")]).optional().transform((v) => v ?? null),
});
export const MAIL_PRESETS = {
  gmail: { name: "Gmail or Google Workspace", imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com", smtpPort: 465, help: "Turn on 2-Step Verification in your Google account, then create an app password and paste it here. Your normal password won't work." },
  hostinger: { name: "Hostinger Mail", imapHost: "imap.hostinger.com", smtpHost: "smtp.hostinger.com", smtpPort: 465, help: "Use the mailbox's own password." },
  zoho: { name: "Zoho Mail", imapHost: "imap.zoho.com", smtpHost: "smtp.zoho.com", smtpPort: 465, help: "Turn on IMAP access in Zoho, then create an app password. Accounts in India may need imap.zoho.in and smtp.zoho.in." },
  other: { name: "Another provider", imapHost: "", smtpHost: "", smtpPort: 465, help: "Ask your email provider for its IMAP and SMTP server names. Outlook and Microsoft 365 don't work yet, because Microsoft no longer accepts passwords from other apps." },
} as const;
export const NewMailbox = z.object({
  name, agentId, address: z.string().trim().toLowerCase().pipe(z.email("Enter the mailbox's address.").max(254)), username: z.string().trim().max(254).optional().transform((v) => v || null),
  password: z.string().min(1, "Enter the password.").max(500), imapHost: host, smtpHost: host,
  smtpPort: z.coerce.number().refine((p) => p === 465 || p === 587, "Use 465 or 587."),
});
export const EditConnection = z.object({
  name: name.optional(), agentId: agentId.optional(), enabled: z.boolean().optional(), approveReplies: z.boolean().optional(), handoffEnabled: z.boolean().optional(), sortMessages: z.boolean().optional(),
  alertEmails: alerts.optional(),
});
/** A new access token or mailbox password. */
export const NewSecret = z.object({ secret: z.string().trim().min(1, "Paste the new value.").max(1000) });

export const NewTemplate = z.object({
  name: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{1,200}$/, "Use small letters, digits and underscores."),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "Use a code like en, en_US or hi."),
  category: z.enum(["UTILITY", "MARKETING"]),
  body: z.string().trim().min(1, "Write the message.").max(1024, "Keep the message under 1,024 characters."),
  /** One example for each {{1}}, {{2}} in the message. Meta's reviewers need them. */
  examples: z.union([z.string().transform((s) => s.split("\n").map((x) => x.trim()).filter(Boolean)), z.array(z.string().trim().min(1))]).optional().transform((v) => v ?? []),
}).superRefine((t, ctx) => {
  const found = [...t.body.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]!), want = [...new Set(found)];
  if (want.some((v, i) => v !== String(i + 1))) ctx.addIssue({ code: "custom", path: ["body"], message: "Number the blanks in order: {{1}}, then {{2}}." });
  else if (/^\{\{|\}\}$/.test(t.body)) ctx.addIssue({ code: "custom", path: ["body"], message: "A blank can't be the first or last thing in the message." });
  else if (want.length !== t.examples.length) ctx.addIssue({ code: "custom", path: ["examples"], message: `Give ${want.length} example${want.length === 1 ? "" : "s"}, one on each line.` });
});
const params = z.array(z.string().trim().min(1, "Fill in every blank.").max(500).regex(/^[^\n\t]*$/, "Use one line.")).max(20);
export const SendTemplate = z.object({ clientId: z.uuid(), templateId: z.uuid("Choose a template."), params });
export const StartChat = SendTemplate.extend({ to: e164, name: z.string().trim().max(120).optional().transform((v) => v || null), /** The sender confirms that this person agreed to be written to. */ agreed: z.literal(true, "Confirm that this person agreed to get WhatsApp messages from you.") });

export const SendDraft = z.object({ text: z.string().trim().min(1, "Write a reply first.").max(4000, "Keep a reply under 4,000 characters.") });
export const TICKET_CATEGORIES = ["question", "support", "complaint", "sales", "other"] as const;
export const NewTicket = z.object({ subject: z.string().trim().min(3, "Enter a subject.").max(300), category: z.enum(TICKET_CATEGORIES), priority: z.enum(["low", "normal", "high", "urgent"]) });
export const EditTicket = z.object({ status: z.enum(["open", "pending", "solved"]).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).optional() });
