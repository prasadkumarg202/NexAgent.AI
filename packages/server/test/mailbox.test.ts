// Reads a mailbox on a real mail server (Dovecot), started here and removed afterwards. CI always runs it; without Dovecot on your computer it is left out.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as mail from "../src/channels/mail";

const has = !!process.env.CI || (() => { try { execFileSync("which", ["dovecot"]); return true; } catch { return false; } })();
const PORT = 59993, dir = mkdtempSync("/tmp/box-"), root = userInfo().uid === 0, user = root ? "postgres" : userInfo().username, inbox = join(dir, "mail/new");
const as = (cmd: string, args: string[]): [string, string[]] => (root ? ["runuser", ["-u", user, "--", cmd, ...args]] : [cmd, args]);
let dovecot: ChildProcess, n = 0;
const drop = (subject: string, body = "Hello") => writeFileSync(join(inbox, `${1_767_000_000 + ++n}.M${n}.host`), `From: Ravi <ravi@buyer.test>\r\nTo: help@shop.test\r\nSubject: ${subject}\r\nMessage-ID: <${n}@buyer.test>\r\nDate: ${new Date().toUTCString()}\r\n\r\n${body}\r\n`, { mode: 0o666 });
const box = (password = "right"): mail.Mailbox => ({ address: "help@shop.test", username: "help@shop.test", password, imapHost: "imap.shop.test", imapPort: 993, smtpHost: "smtp.shop.test", smtpPort: 465 });
const old = { ...mail.net };

describe.skipIf(!has)("a real mailbox", () => {
  beforeAll(async () => {
    for (const d of ["mail/new", "mail/cur", "mail/tmp", "run", "state"]) mkdirSync(join(dir, d), { recursive: true });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=imap.shop.test", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    const group = execFileSync("id", ["-gn", user]).toString().trim();
    writeFileSync(join(dir, "conf"), `protocols = imap
base_dir = ${dir}/run
state_dir = ${dir}/state
log_path = ${dir}/log
listen = 127.0.0.1
default_internal_user = ${user}
default_internal_group = ${group}
default_login_user = ${user}
first_valid_uid = 1
ssl = required
ssl_cert = <${dir}/cert.pem
ssl_key = <${dir}/key.pem
mail_location = maildir:${dir}/mail
passdb {
  driver = static
  args = password=right
}
userdb {
  driver = static
  args = uid=${execFileSync("id", ["-u", user]).toString().trim()} gid=${execFileSync("id", ["-g", user]).toString().trim()} home=${dir}
}
service anvil {
  chroot =
}
service imap-login {
  chroot =
  inet_listener imap {
    port = 0
  }
  inet_listener imaps {
    port = ${PORT}
  }
}
`);
    if (root) execFileSync("chown", ["-R", user, dir]); chmodSync(dir, 0o755);
    dovecot = spawn(...as("dovecot", ["-F", "-c", join(dir, "conf")]), { stdio: "ignore" });
    for (let i = 0; ; i++) { if (await new Promise((r) => { const s = connect(PORT, "127.0.0.1", () => { s.destroy(); r(true); }).on("error", () => r(false)); })) break; if (i > 40) throw new Error("Dovecot did not start"); await new Promise((r) => setTimeout(r, 100)); }
    Object.assign(mail.net, { resolve: async () => ["127.0.0.1"], allowed: () => true, tls: { rejectUnauthorized: false }, imapPort: PORT });
  }, 20_000);
  afterAll(async () => { Object.assign(mail.net, old, { imapPort: undefined }); if (dovecot) { const gone = new Promise((r) => dovecot.on("exit", r)); dovecot.kill(); await gone; } rmSync(dir, { recursive: true, force: true }); });

  it("reads only what is new, in order, and changes nothing", async () => {
    const start = await mail.fetchNew(box(), { uidValidity: 0, lastUid: 0, since: new Date() });
    drop("before"); const seen = await mail.fetchNew(box(), { uidValidity: start.uidValidity, lastUid: 0, since: new Date() }), last = seen.mails.at(-1)!.uid; expect(seen).toMatchObject({ restart: false, more: false }); expect(seen.mails).toHaveLength(1);
    const next = (lastUid: number, uidValidity = start.uidValidity) => mail.fetchNew(box(), { uidValidity, lastUid, since: new Date(Date.now() - 60_000) }); expect((await next(last)).mails).toEqual([]);
    for (let i = 0; i < 22; i++) drop(`mail ${i}`, "x".repeat(50_000)); const a = await next(last); expect(a.mails).toHaveLength(20); expect(a.more).toBe(true); const b = await next(a.mails.at(-1)!.uid); expect(b.mails).toHaveLength(2); expect(b.more).toBe(false);
    const subjects = await Promise.all([...a.mails, ...b.mails].map(async (m) => (await mail.readMail(m.source, "help@shop.test"))!.subject)); expect(subjects).toEqual([...Array(22).keys()].map((i) => `mail ${i}`));
    expect(await next(999, start.uidValidity + 1)).toMatchObject({ restart: true, uidNext: b.uidNext });
    // Dovecot marks a read message with an S in its file name.
    expect([...readdirSync(inbox), ...readdirSync(join(dir, "mail/cur"))].filter((f) => /:2,.*S/.test(f))).toEqual([]);
  });
  it("says when the password is wrong", async () => { await expect(mail.fetchNew(box("wrong"), { uidValidity: 1, lastUid: 0, since: new Date() })).rejects.toMatchObject({ kind: "auth", field: "password" }); });
});
