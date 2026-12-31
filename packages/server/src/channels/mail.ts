// Reading and sending through a customer's own mailbox. Nothing here touches the database.
import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";

export interface Mailbox { address: string; username: string; password: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }
/** field names the form field to correct, when one is to blame. */
export class MailError extends Error { constructor(public kind: "retry" | "auth" | "refused" | "unknown", message: string, public field?: "password" | "imapHost" | "smtpHost") { super(message); } }

const blocked = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked.addSubnet(a, n, "ipv4");
const global6 = new BlockList(); global6.addSubnet("2000::", 3, "ipv6");
const tunnel6 = new BlockList(); for (const [a, n] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) tunnel6.addSubnet(a, n, "ipv6");
export const isPublic = (ip: string) => (ip.includes(":") ? global6.check(ip, "ipv6") && !tunnel6.check(ip, "ipv6") : !blocked.check(ip, "ipv4"));
/** Replaced in tests. */
export const net = { resolve: async (host: string) => (await lookup(host, { all: true })).map((a) => a.address), allowed: isPublic, tls: {} as { rejectUnauthorized?: boolean }, imapPort: undefined as number | undefined, smtpPort: undefined as number | undefined };
/** Customers name the server, so it may not be one of ours. We connect to the address that was checked, not to the name again. */
async function addressOf(host: string, field: "imapHost" | "smtpHost") {
  let all: string[];
  try { all = await net.resolve(host); } catch (e) { throw (e as any)?.code === "ENOTFOUND" ? new MailError("refused", `There is no server called ${host}.`, field) : new MailError("retry", `${host} can't be looked up right now.`, field); }
  if (!all.length || !all.every(net.allowed)) throw new MailError("refused", `${host} isn't a public mail server.`, field);
  return all.find((a) => !a.includes(":")) ?? all[0]!;
}

const BAD_LOGIN = "The mailbox refused the user name or password. Some providers need an app password.";
async function openInbox(m: Mailbox) {
  const c = new ImapFlow({ host: await addressOf(m.imapHost, "imapHost"), port: net.imapPort ?? m.imapPort, secure: true, servername: m.imapHost, tls: { ...net.tls, servername: m.imapHost }, auth: { user: m.username, pass: m.password }, logger: false, disableAutoIdle: true, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 });
  c.on("error", () => {}); // the call in progress rejects too
  try {
    await c.connect();
    const box = await c.mailboxOpen("INBOX", { readOnly: true });
    return { c, uidValidity: Number(box.uidValidity), uidNext: Number(box.uidNext) };
  } catch (e) {
    c.close();
    throw (e as any)?.authenticationFailed ? new MailError("auth", BAD_LOGIN, "password") : new MailError("retry", `${m.imapHost} didn't answer as a mail server on port ${m.imapPort}.`, "imapHost");
  }
}
async function smtp(m: Mailbox) {
  return nodemailer.createTransport({ host: await addressOf(m.smtpHost, "smtpHost"), port: net.smtpPort ?? m.smtpPort, secure: m.smtpPort === 465, requireTLS: true, auth: { user: m.username, pass: m.password }, tls: { ...net.tls, servername: m.smtpHost }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 45_000, disableFileAccess: true, disableUrlAccess: true });
}

/** Signs in to both servers, and notes where new mail starts. */
export async function checkMailbox(m: Mailbox) {
  const box = await openInbox(m);
  await box.c.logout().catch(() => box.c.close());
  const t = await smtp(m);
  try { await t.verify(); } catch (e) { throw (e as any)?.code === "EAUTH" ? new MailError("auth", BAD_LOGIN, "password") : new MailError("retry", `${m.smtpHost} didn't answer as a mail server on port ${m.smtpPort}.`, "smtpHost"); } finally { t.close(); }
  return { uidValidity: box.uidValidity, lastUid: Math.max(0, box.uidNext - 1) };
}

export interface RawMail { uid: number; at: Date; source: Buffer }
const MAX_SOURCE = 12 * 1024 * 1024, BATCH = 20;
/** New mail since lastUid, oldest first. The mailbox is opened read-only, so nothing is marked as read. */
export async function fetchNew(m: Mailbox, from: { uidValidity: number; lastUid: number; since: Date }): Promise<{ uidValidity: number; mails: RawMail[]; more: boolean; restart: boolean; uidNext: number }> {
  const { c, uidValidity, uidNext } = await openInbox(m);
  try {
    const restart = uidValidity !== from.uidValidity;
    // After a renumbering, look at recent mail again. What was already stored is recognised by its Message-ID.
    const all = restart ? ((await c.search({ since: new Date(Math.max(from.since.getTime(), Date.now() - 3 * 86_400_000)) }, { uid: true })) || []) : uidNext > from.lastUid + 1 ? ((await c.search({ uid: `${from.lastUid + 1}:*` }, { uid: true })) || []) : [];
    const uids = all.filter((u) => restart || u > from.lastUid).sort((a, b) => a - b), now = restart ? uids : uids.slice(0, BATCH), mails: RawMail[] = [];
    if (now.length) for await (const x of c.fetch(now.join(","), { uid: true, internalDate: true, source: { start: 0, maxLength: MAX_SOURCE } }, { uid: true })) if (x.source) mails.push({ uid: x.uid, at: new Date(x.internalDate ?? Date.now()), source: x.source });
    return { uidValidity, mails: mails.sort((a, b) => a.uid - b.uid), more: uids.length > now.length, restart, uidNext };
  } catch (e) { throw e instanceof MailError ? e : new MailError("retry", "Reading the mailbox was interrupted."); }
  finally { await c.logout().catch(() => c.close()); }
}

export interface Mail { messageId: string; from: string; name: string | null; subject: string; text: string; files: { name: string; bytes: Buffer }[]; /** Why nobody should answer it. */ skip: string | null }
/** Removes the earlier messages that mail programs copy below a reply. */
export function newWords(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").split("\n");
  const cut = lines.findIndex((l, i) => i > 0 && (/^\s*-{3,}\s*(original|forwarded) message\s*-{3,}/i.test(l) || /^_{20,}\s*$/.test(l) || (/^\s*(>\s*)?On .{5,200}$/.test(l) && [l, lines[i + 1] ?? ""].some((x) => /wrote:\s*$/.test(x))) || (/^\s*\*?From:\*?\s.+/.test(l) && lines.slice(i + 1, i + 5).some((x) => /^\s*\*?(Sent|Date|To|Subject):/.test(x)))));
  const kept = (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !/^\s*>/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return kept || text.replace(/\n{3,}/g, "\n\n").trim();
}
export async function readMail(source: Buffer, own: string): Promise<Mail | null> {
  const m = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 2_000_000 });
  const from = m.from?.value[0], address = from?.address?.trim().toLowerCase();
  if (!address || address.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+$/.test(address)) return null;
  const h = (n: string) => { const v = m.headers.get(n); return v === undefined ? null : typeof v === "string" ? v.toLowerCase() : JSON.stringify(v).toLowerCase(); };
  const auto = h("auto-submitted");
  // Answering a machine can start an endless exchange, so these are never stored or answered.
  const skip = address === own.toLowerCase() ? "our own" : auto && !auto.startsWith("no") ? "automatic" : m.headers.has("list") || m.headers.has("list-id") || m.headers.has("list-unsubscribe") || ["bulk", "list", "junk", "auto_reply"].includes(h("precedence") ?? "") ? "newsletter or list"
    : m.headers.has("x-autoreply") || m.headers.has("x-autorespond") || h("x-auto-response-suppress")?.includes("all") ? "automatic" : /^(mailer-daemon|postmaster|bounces?([+-].*)?|no-?reply|do-?not-?reply)(\+.*)?@/.test(address) || h("return-path") === "<>" ? "no-reply address" : null;
  const files = m.attachments.filter((a) => !(a.related || a.contentDisposition === "inline")).slice(0, 5).map((a) => ({ name: a.filename ?? "attachment", bytes: a.content }));
  return { messageId: (m.messageId ?? "").replace(/[\r\n]/g, "").trim().slice(0, 998), from: address, name: from!.name?.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 120) || null, subject: (m.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 500), text: newWords(m.text ?? "").replace(/\u0000/g, "").slice(0, 8000), files, skip };
}

/** Markdown reads badly in a plain email. */
export const toPlain = (t: string) => t.replace(/^#{1,6}\s+/gm, "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/!?\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, a: string, u: string) => (a === u ? u : `${a} (${u})`)).replace(/^(\s*)\*\s+/gm, "$1- ");
export const messageIdFor = (id: string, address: string) => `<${id}@${address.split("@")[1]}>`;
/** The Message-ID comes from our own id, so a repeated send is recognisable as the same email. */
export async function sendMail(m: Mailbox, o: { id: string; fromName: string; to: string; subject: string; text: string; inReplyTo: string | null; automatic: boolean }) {
  const t = await smtp(m);
  try {
    await t.sendMail({ from: { name: o.fromName, address: m.address }, to: { name: "", address: o.to }, subject: o.subject, text: toPlain(o.text), messageId: messageIdFor(o.id, m.address), ...(o.inReplyTo ? { inReplyTo: o.inReplyTo, references: o.inReplyTo } : {}), headers: o.automatic ? { "Auto-Submitted": "auto-replied" } : {} });
  } catch (e: any) {
    if (e instanceof MailError) throw e;
    if (e?.code === "EAUTH") throw new MailError("auth", BAD_LOGIN);
    if (e?.responseCode >= 500) throw new MailError("refused", `The mail server refused this email: ${String(e.response ?? "").slice(0, 200)}`);
    if (e?.responseCode >= 400 || ["ECONNREFUSED", "EDNS", "ECONNECTION", "ETLS"].includes(e?.code) || (e?.code === "ETIMEDOUT" && e.command === "CONN")) throw new MailError("retry", "The mail server didn't take this email.");
    throw new MailError("unknown", "The mail server didn't confirm this email, so it may or may not have been sent.");
  } finally { t.close(); }
}
