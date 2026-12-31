// The worker's side of workflows: finds what is due across customers, then hands each piece to code that runs as one customer.
import type pg from "pg";
import type { Graph } from "../shared";
import { nextRun } from "../time";
import { readChat } from "./crm-capture";
import { advanceRun, LEASE_SECONDS, startState } from "./workflow-engine";

const MAX_DEPTH = 5, log = (level: string, msg: string, x: object) => console.log(JSON.stringify({ level, msg, ...x }));

/** Does this event start this workflow? The kind of event already matches. */
export function wants(c: Record<string, any>, type: string, d: Record<string, any>) {
  if ((type === "message" || type === "chat_finished") && c.channel !== "any" && c.channel !== d.channel) return false;
  if (type === "message" && c.which === "first" && !d.first) return false;
  return !(type === "lead_stage" && c.stage !== "any" && c.stage !== d.stage);
}
/** Turns new events into runs. An event and its runs are settled in one transaction, so none is lost or doubled. */
export async function startRuns(db: pg.Pool): Promise<number> {
  const c = await db.connect(); let made = 0;
  try {
    await c.query("begin");
    const { rows } = await c.query("select * from workflow_events where processed_at is null order by id limit 100 for update skip locked");
    for (const e of rows) {
      if (e.depth >= MAX_DEPTH) log("warn", "workflows set each other off too often", { orgId: e.org_id, type: e.type });
      else {
        const { rows: hits } = await c.query(`select w.id, w.trigger_config, w.published_version_id, v.graph from workflows w join workflow_versions v on v.id = w.published_version_id
          where w.org_id = $1 and w.trigger_type = $2 and w.status = 'active' and w.deleted_at is null and ($3::uuid is null or w.id = $3)`, [e.org_id, e.type, e.workflow_id]);
        for (const w of hits) if (wants(w.trigger_config, e.type, e.data)) made += (await c.query("insert into workflow_runs (org_id, workflow_id, version_id, event_id, trigger_type, subject_id, depth, state) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing",
          [e.org_id, w.id, w.published_version_id, e.id, e.type, e.subject_id, e.depth, JSON.stringify(startState(w.graph as Graph, e.data))])).rowCount ?? 0;
      }
      await c.query("update workflow_events set processed_at = now() where id = $1", [e.id]);
    }
    await c.query("commit");
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
  return made;
}
/** Stores an event for each schedule that is due. After a stop it runs once, not once for every time it missed. */
export async function runSchedules(db: pg.Pool, now = new Date()): Promise<number> {
  const c = await db.connect();
  try {
    await c.query("begin");
    const { rows } = await c.query("select id, org_id, trigger_config, next_run_at from workflows where status = 'active' and deleted_at is null and next_run_at <= $1 order by next_run_at limit 100 for update skip locked", [now]);
    for (const w of rows) {
      if ((await c.query("select app.can_automate($1) ok", [w.org_id])).rows[0].ok) await c.query("insert into workflow_events (org_id, type, key, workflow_id, data) values ($1,'schedule',$2,$3,$4) on conflict do nothing", [w.org_id, w.next_run_at.toISOString(), w.id, JSON.stringify({ at: w.next_run_at.toISOString() })]);
      await c.query("update workflows set next_run_at = $2 where id = $1", [w.id, nextRun(w.trigger_config, now)]);
    }
    await c.query("commit");
    return rows.length;
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}
/** Takes due runs while fewer than `atOnce` are in hand, and starts them. One slow AI answer never holds up the rest. */
export async function moveRuns(db: pg.Pool, busy: Set<Promise<void>> = new Set(), atOnce = 8): Promise<number> {
  const free = atOnce - busy.size;
  if (free < 1) return 0;
  const { rows } = await db.query("select * from app.claim_runs($1, $2)", [free, LEASE_SECONDS]);
  for (const r of rows) {
    // A run that throws keeps its lease and is tried again when that ends.
    const p: Promise<void> = advanceRun(r.org_id, r.id, r.claim).then((status) => { if (status === "failed") log("info", "workflow run failed", { orgId: r.org_id, runId: r.id }); }, (e) => log("error", "workflow run", { orgId: r.org_id, runId: r.id, error: (e as Error).stack })).finally(() => busy.delete(p));
    busy.add(p);
  }
  return rows.length;
}
export async function readChats(db: pg.Pool): Promise<number> {
  const { rows } = await db.query("select * from app.chats_to_read(20)"); let n = 0;
  for (const r of rows) try { if (await readChat(r.org_id, r.conversation_id)) n++; } catch (e) { log("error", "reading a chat into the CRM", { orgId: r.org_id, conversationId: r.conversation_id, error: (e as Error).stack }); }
  return n;
}
export const remindPeople = async (db: pg.Pool, appUrl: string) => (await db.query("select app.send_due_reminders($1) n", [appUrl.replace(/\/$/, "")])).rows[0].n as number;
/** Runs hold copies of people's messages, so they are kept for 90 days only. */
export async function clearRuns(db: pg.Pool) {
  await db.query("delete from workflow_events where processed_at < now() - interval '7 days'");
  return (await db.query("delete from workflow_runs where status in ('completed', 'failed', 'cancelled') and finished_at < now() - interval '90 days'")).rowCount ?? 0;
}
