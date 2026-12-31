// Validation for website chat and the inbox, used by the API and the browser.
import { z } from "zod";

/** "https://www.Example.com/shop" becomes "example.com". Returns null when it isn't a host. */
export function toHost(input: string): string | null {
  const s = input.trim();
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : "http://" + s);
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    return /^https?:$/.test(u.protocol) && (h === "localhost" || /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(h)) ? h : null;
  } catch { return null; }
}
const host = z.string().max(300).transform((v, ctx) => toHost(v) ?? (ctx.addIssue({ code: "custom", message: `"${v.slice(0, 60)}" isn't a website address. Use one like example.com.` }), z.NEVER));
const ask = z.enum(["off", "optional", "required"]);
const text = z.string().trim().min(1, "Write a message first.").max(4000, "Keep a message under 4,000 characters.");
const blankToNull = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

export const WidgetSettings = z.object({
  enabled: z.boolean(),
  allowedDomains: z.array(host).max(20, "Use up to 20 websites.").transform((d) => [...new Set(d)]),
  title: z.string().trim().min(1, "Enter a title.").max(60),
  welcomeMessage: z.string().trim().min(1, "Enter a welcome message.").max(500),
  color: z.union([z.literal("").transform(() => null), z.null(), z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/, "Use a colour like #1f5fd6.")]),
  position: z.enum(["left", "right"]),
  language: z.enum(["auto", "en", "hi", "te", "ta"]),
  askName: ask, askEmail: ask, askPhone: ask,
  privacyUrl: z.union([z.literal("").transform(() => null), z.null(), z.url({ protocol: /^https?$/, message: "Use a full link that starts with https://." }).max(500)]),
  handoffEnabled: z.boolean(), filesEnabled: z.boolean(),
  alertEmails: z.array(z.string().trim().toLowerCase().pipe(z.email("Enter valid email addresses.").max(254))).max(5, "Use up to 5 addresses.").transform((d) => [...new Set(d)]),
}).refine((s) => !s.enabled || s.allowedDomains.length > 0, { path: ["allowedDomains"], message: "Add the website that will show the chat before you turn it on." });

export const NewVisitor = z.object({
  name: blankToNull(120), phone: blankToNull(30), language: blankToNull(10), pageUrl: blankToNull(1000),
  email: z.union([z.literal("").transform(() => null), z.null(), z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(254))]).optional().transform((v) => v ?? null),
});
export const ChatMessage = z.object({ clientId: z.uuid(), text });
export const TakeOver = z.object({ /** Who had the chat on the screen that sent this, so two people can't take it at once. */ from: z.uuid().nullable() });
export const EditConversation = z.object({ priority: z.enum(["low", "normal", "high", "urgent"]).optional(), assignedTo: z.uuid().optional() });
export const NewNote = z.object({ body: z.string().trim().min(1, "Write a note first.").max(4000) });

export type ConversationStatus = "ai" | "waiting" | "human" | "resolved";
export interface ChatItem {
  id: string; seq: number; role: "visitor" | "agent" | "staff" | "system"; content: string; author: string | null;
  sources: { title: string; url?: string }[]; clientId: string | null; file: { id: string; name: string; mime: string; size: number } | null; createdAt: string;
}
