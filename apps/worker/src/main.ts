import { writeFileSync } from "node:fs";
import { clearRuns, closeDb, closeRedis, moveRuns, readChats, remindPeople, runSchedules, startRuns } from "@agentops/server/automation";
import nodemailer from "nodemailer";
import pg from "pg";
import { checkDomains, processWebhooks, reconcile, runBilling, sendNotices } from "./billing";
import { answersIdle, answerWaiting, forgetEvents, processEvents, readMailboxes, sendQueued } from "./channels";
import { processDocument } from "./documents";
import { advanceSubscriptions, cleanUp, closeStaleCalls, sendMail } from "./jobs";

const { DATABASE_URL_WORKER, SMTP_URL, MAIL_FROM, APP_URL, PLATFORM_NAME = "NexAgent AI", SECRETS_KEY, AI_SERVICE_URL, AI_SERVICE_TOKEN } = process.env;
if (!DATABASE_URL_WORKER) throw new Error("DATABASE_URL_WORKER is not set");
if (SMTP_URL && !MAIL_FROM) throw new Error("MAIL_FROM is not set");
if (!APP_URL) throw new Error("APP_URL is not set");
if (!SECRETS_KEY) throw new Error("SECRETS_KEY is not set");
const site = { appUrl: APP_URL, platformName: PLATFORM_NAME };
pg.types.setTypeParser(20, Number);
const db = new pg.Pool({ connectionString: DATABASE_URL_WORKER, max: 10 });
const log = (level: string, msg: string, extra: object = {}) => console.log(JSON.stringify({ level, msg, ...extra }));
db.on("error", (e) => log("error", "idle db client", { error: e.message }));
const smtp = SMTP_URL ? nodemailer.createTransport(SMTP_URL) : null;
if (!smtp) log("warn", "SMTP_URL is not set. Mail stays queued, and invitation links are shown to the inviter.");

let stopping = false;
const timers: NodeJS.Timeout[] = [];
const running = new Set<Promise<void>>(), busy = new Set<Promise<void>>();
function every(name: string, ms: number, job: () => Promise<unknown>) {
  const tick = async () => {
    try { const r = await job(); if (r && Object.values(r).some(Boolean)) log("info", name, { result: r }); writeFileSync("/tmp/worker-alive", String(Date.now())); }
    catch (e) { log("error", name, { error: (e as Error).message }); }
    if (!stopping) timers.push(setTimeout(start, ms));
  };
  const start = () => { const p = tick(); running.add(p); void p.finally(() => running.delete(p)); };
  start();
}
/** The same, but a slow run doesn't hold up the next. For jobs that claim their rows, so one customer's slow mail server can't delay everyone. */
function overlap(name: string, ms: number, most: number, job: () => Promise<unknown>) {
  let busy = 0;
  const t = setInterval(() => {
    if (stopping || busy >= most) return;
    busy++;
    const p = job().then((r) => { if (r && Object.values(r).some(Boolean)) log("info", name, { result: r }); }, (e) => log("error", name, { error: (e as Error).message })).finally(() => { busy--; running.delete(p); });
    running.add(p);
  }, ms);
  timers.push(t);
}
every("subscriptions", 60_000, () => advanceSubscriptions(db));
every("billing", 60_000, () => runBilling(db));
every("notices", 60_000, () => sendNotices(db, site));
every("webhooks", 3_000, () => processWebhooks(db));
every("reconcile", 60_000, () => reconcile(db));
every("domains", 60_000, () => checkDomains(db, site));
if (smtp) every("mail", 5_000, () => sendMail(db, (m) => smtp.sendMail({ from: { name: m.fromName ?? "", address: MAIL_FROM! }, to: m.to, replyTo: m.replyTo ?? undefined, subject: m.subject, text: m.text, headers: { "Auto-Submitted": "auto-generated" } })));
if (AI_SERVICE_URL && AI_SERVICE_TOKEN) every("documents", 3_000, async () => { while (!stopping && await processDocument(db, { url: AI_SERVICE_URL, token: AI_SERVICE_TOKEN })); });
else log("warn", "AI_SERVICE_URL is not set. Uploaded documents stay queued.");
// WhatsApp and email. They answer as the restricted agent role, so they need its database address and Redis too.
const channels = !!(process.env.DATABASE_URL_RUNTIME && process.env.REDIS_URL);
if (channels) {
  overlap("channel events", 1_000, 6, () => processEvents(db));
  every("channel answers", 1_000, () => answerWaiting(db));
  overlap("channel sending", 1_000, 6, () => sendQueued(db));
  overlap("mailboxes", 5_000, 6, () => readMailboxes(db));
} else log("warn", "DATABASE_URL_RUNTIME or REDIS_URL is not set. WhatsApp and email are off.");
every("cleanup", 3_600_000, async () => { await cleanUp(db); await forgetEvents(db); });
// Short waits, because someone may be waiting for a workflow's reply. Each job is one small query when there is nothing to do.
if (process.env.DATABASE_URL_RUNTIME && process.env.REDIS_URL) {
  every("workflow events", 1_000, () => startRuns(db).then((started) => ({ started })));
  every("workflow runs", 500, async () => { if (!stopping) await moveRuns(db, busy); });
  every("workflow schedules", 15_000, () => runSchedules(db).then((due) => ({ due })));
  every("chats to CRM", 30_000, () => readChats(db).then((read) => ({ read })));
  every("reminders", 60_000, () => remindPeople(db, site.appUrl).then((sent) => ({ sent })));
  every("old runs", 3_600_000, () => clearRuns(db).then((removed) => ({ removed })));
} else log("warn", "DATABASE_URL_RUNTIME or REDIS_URL is not set. Workflows don't run, and chats aren't read into the CRM.");
every("calls", 60_000, () => closeStaleCalls(db));

for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, async () => { stopping = true; timers.forEach(clearTimeout); await Promise.allSettled([...running, ...busy]); await Promise.race([answersIdle(), new Promise((r) => setTimeout(r, 8_000))]); await db.end(); await closeDb(); await closeRedis(); process.exit(0); });
