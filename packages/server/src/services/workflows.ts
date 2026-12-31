// Building, publishing and watching workflows, for signed-in people.
import type { z } from "zod";
import { asPublic, type Row, type Tx } from "../db";
import { encryptSecret, newToken, tokenHash } from "../crypto";
import { ApiError, conflict, notFound } from "../errors";
import { limit } from "../ratelimit";
import { checkGraph, isStart, WORKFLOW_TEMPLATES, type Graph, type Problem } from "../shared";
import type * as S from "../shared";
import { nextRun } from "../time";
import { people as crmPeople } from "./crm";
import { audit, need, siteUrl, type Ctx } from "./tenants";
import { startState } from "./workflow-engine";

const MAX_WORKFLOWS = 100, KEPT = "kept"; // what a screen shows and sends back in place of a stored key
const host = (v: unknown) => { try { return new URL(String(v)).host; } catch { return ""; } };
/** Stored keys never leave the server. */
export const hide = (g: Graph): Graph => ({ ...g, nodes: g.nodes.map((n) => (n.type === "http" && n.config.secret ? { ...n, config: { ...n.config, secret: KEPT } } : n)) });
/** Encrypts new keys. A kept key stays with its own step and site, so it can't be sent somewhere else. */
function seal(orgId: string, g: Graph, old: Graph): Graph {
  return { ...g, nodes: g.nodes.map((n) => {
    if (n.type !== "http" || !n.config.secret) return n;
    if (n.config.secret !== KEPT) return { ...n, config: { ...n.config, secret: encryptSecret(orgId, String(n.config.secret).trim().replace(/[\r\n]/g, "")) } };
    const was = old.nodes.find((o) => o.id === n.id && o.type === "http")?.config;
    if (!was?.secret) return { ...n, config: { ...n.config, secret: "" } };
    if (host(was.url) !== host(n.config.url)) throw new ApiError(422, "key_moved", "You changed the address of a step that has a key. Enter the key again.");
    return { ...n, config: { ...n.config, secret: was.secret } };
  }) };
}
async function reach(tx: Tx, id: string, perm: "workflows.read" | "workflows.write", lock = false) {
  const w = await tx.one(`select id, org_id, name, status, draft, published_version_id, trigger_type, trigger_config, next_run_at, updated_at from workflows where id = $1 and deleted_at is null`, [id]);
  if (!w) throw notFound("That workflow");
  await need(tx, w.org_id, perm, "customer");
  if (lock) return (await tx.one("select id, org_id, name, status, draft, published_version_id, trigger_type, trigger_config, next_run_at from workflows where id = $1 and deleted_at is null for update", [id])) ?? (() => { throw notFound("That workflow"); })();
  return w;
}
/** Mailboxes and approved templates that a workflow can write with. */
async function senders(tx: Tx, orgId: string) {
  return {
    mailboxes: await tx.q<{ id: string; name: string }>("select id, name || ', ' || address name from channel_connections where org_id = $1 and kind = 'email' and enabled and deleted_at is null order by name", [orgId]),
    templates: await tx.q<{ id: string; name: string; body: string; variables: string[] }>(`select t.id, t.name || ' (' || t.language || '), from ' || k.name name, t.body, t.variables from whatsapp_templates t join channel_connections k on k.id = t.connection_id
      where t.org_id = $1 and t.status = 'APPROVED' and t.unsupported is null and k.enabled and k.deleted_at is null order by t.name, t.language`, [orgId]),
  };
}
/** Everything named in the drawing must belong to this customer. */
async function checkOwners(tx: Tx, orgId: string, g: Graph): Promise<Problem[]> {
  const out: Problem[] = [], team = new Set((await crmPeople(tx, orgId)).map((p) => p.id)), bases = new Set((await tx.q("select id from knowledge_bases where org_id = $1", [orgId])).map((b) => b.id)), models = new Set((await tx.q("select model_id from app.usable_models($1)", [orgId])).map((m) => m.model_id));
  const from = await senders(tx, orgId);
  for (const n of g.nodes) {
    const add = (field: string, message: string) => out.push({ node: n.id, field, message: `${n.name || n.type}: ${message}` }), c = n.config;
    for (const k of ["ownerId", "personId"]) if (c[k] && !team.has(String(c[k]))) add(k, "the chosen person isn't on the team any more.");
    if (Array.isArray(c.people) && c.people.some((p) => !team.has(String(p)))) add("people", "someone chosen isn't on the team any more.");
    if (Array.isArray(c.bases) && c.bases.some((b) => !bases.has(String(b)))) add("bases", "some chosen knowledge doesn't exist any more.");
    if (c.mailboxId && !from.mailboxes.some((m) => m.id === c.mailboxId)) add("mailboxId", "the chosen mailbox is off or was removed.");
    if (n.type === "send.whatsapp" && c.templateId) {
      const t = from.templates.find((x) => x.id === c.templateId), given = new Map((Array.isArray(c.blanks) ? c.blanks : []).map((b: any) => [b.name, b.value]));
      if (!t) add("templateId", "the chosen template isn't approved, or was removed."); else if (t.variables.some((v) => !String(given.get(v) ?? "").trim())) add("blanks", "fill in every blank in the template.");
    }
    if (c.modelId && !models.has(String(c.modelId))) add("modelId", "the chosen AI model isn't available any more.");
  }
  return out;
}

export async function list(tx: Tx, orgId: string) {
  await need(tx, orgId, "workflows.read", "customer");
  return tx.q(`select w.id, w.name, w.status, w.trigger_type, w.next_run_at, w.updated_at, r.runs, r.failed, r.last_run_at from workflows w
    left join lateral (select count(*) filter (where created_at > now() - interval '7 days') runs, count(*) filter (where status = 'failed' and created_at > now() - interval '7 days') failed, max(created_at) last_run_at from workflow_runs where workflow_id = w.id and not test) r on true
    where w.org_id = $1 and w.deleted_at is null order by w.created_at desc`, [orgId]);
}
export async function get(tx: Tx, id: string) {
  const w = await reach(tx, id, "workflows.read");
  const versions = await tx.q("select v.id, v.number, v.created_at, u.full_name who from workflow_versions v left join users u on u.id = v.created_by where v.workflow_id = $1 order by v.number desc limit 50", [id]);
  const live = w.published_version_id ? (await tx.one("select graph from workflow_versions where id = $1", [w.published_version_id]))?.graph as Graph : null;
  const { draft, trigger_config: _c, ...rest } = w;
  return { ...(rest as Row), graph: hide(draft), changed: JSON.stringify(live) !== JSON.stringify(draft), problems: [...checkGraph(draft), ...await checkOwners(tx, w.org_id, draft)], versions, people: await crmPeople(tx, w.org_id),
    ...await senders(tx, w.org_id), bases: await tx.q("select id, name from knowledge_bases where org_id = $1 order by name", [w.org_id]), models: (await tx.q("select model_id id, label, provider_name from app.usable_models($1)", [w.org_id])).map((m) => ({ id: m.id, name: `${m.label}, ${m.provider_name}` })) };
}
export async function create(c: Ctx, orgId: string, i: z.infer<typeof S.NewWorkflow>) {
  await need(c.tx, orgId, "workflows.write", "customer");
  if ((await c.tx.one("select count(*) n from workflows where org_id = $1 and deleted_at is null", [orgId]))!.n >= MAX_WORKFLOWS) throw conflict("limit", `An account can have up to ${MAX_WORKFLOWS} workflows.`);
  const t = Object.hasOwn(WORKFLOW_TEMPLATES, i.template) ? WORKFLOW_TEMPLATES[i.template]! : WORKFLOW_TEMPLATES.blank!;
  const w = await c.tx.one("insert into workflows (org_id, name, draft, created_by) values ($1,$2,$3,$4) returning id", [orgId, i.name, JSON.stringify(t.graph), c.user.id]);
  await audit(c, orgId, "workflow.created", ["workflow", w!.id], { name: i.name });
  return { id: w!.id as string };
}
export async function edit(c: Ctx, id: string, i: z.infer<typeof S.EditWorkflow>) {
  const w = await reach(c.tx, id, "workflows.write", true);
  if (i.status && w.status === "draft") throw conflict("not_published", "Publish this workflow first.");
  await c.tx.q("update workflows set name = coalesce($2, name), draft = coalesce($3::jsonb, draft), status = coalesce($4, status), next_run_at = case when $4 = 'active' then $5::timestamptz when $4 = 'paused' then null else next_run_at end where id = $1",
    [id, i.name ?? null, i.graph ? JSON.stringify(seal(w.org_id, i.graph, w.draft)) : null, i.status ?? null, i.status === "active" && w.trigger_type === "schedule" ? nextRun(w.trigger_config, new Date()) : null]);
  if (i.status && i.status !== w.status) await audit(c, w.org_id, i.status === "active" ? "workflow.resumed" : "workflow.paused", ["workflow", id], { name: w.name });
}
export async function publish(c: Ctx, id: string) {
  const w = await reach(c.tx, id, "workflows.write", true), g = w.draft as Graph, problems = [...checkGraph(g), ...await checkOwners(c.tx, w.org_id, g)];
  if (problems.length) throw new ApiError(422, "not_ready", problems[0]!.message);
  const start = g.nodes.find((n) => isStart(n.type))!, type = start.type.slice(6);
  const v = (await c.tx.one("insert into workflow_versions (org_id, workflow_id, number, graph, created_by) select $1, $2, coalesce(max(number), 0) + 1, $3, $4 from workflow_versions where workflow_id = $2 returning id, number", [w.org_id, id, JSON.stringify(g), c.user.id]))!;
  await c.tx.q("update workflows set status = 'active', published_version_id = $2, trigger_type = $3, trigger_config = $4, next_run_at = $5 where id = $1", [id, v.id, type, JSON.stringify(start.config), type === "schedule" ? nextRun(start.config, new Date()) : null]);
  await audit(c, w.org_id, "workflow.published", ["workflow", id], { name: w.name, version: v.number });
  return { version: v.number as number };
}
export async function restore(c: Ctx, id: string, number: string) {
  const w = await reach(c.tx, id, "workflows.write", true), v = /^\d{1,6}$/.test(number) ? await c.tx.one("select graph from workflow_versions where workflow_id = $1 and number = $2", [id, Number(number)]) : undefined;
  if (!v) throw notFound("That version");
  await c.tx.q("update workflows set draft = $2 where id = $1", [id, JSON.stringify(v.graph)]);
  await audit(c, w.org_id, "workflow.restored", ["workflow", id], { name: w.name, version: Number(number) });
}
/** Runs that have started finish. Nothing new starts. */
export async function remove(c: Ctx, id: string) {
  const w = await reach(c.tx, id, "workflows.write", true);
  await c.tx.q("update workflows set deleted_at = now(), status = case when status = 'draft' then 'draft' else 'paused' end, next_run_at = null, hook_hash = null, hook_secret_encrypted = null where id = $1", [id]);
  await audit(c, w.org_id, "workflow.deleted", ["workflow", id], { name: w.name });
}
/** A new private address. The old one stops working at once. */
export async function newHook(c: Ctx, id: string, signed: boolean) {
  const w = await reach(c.tx, id, "workflows.write", true), token = newToken(), secret = signed ? newToken() : null;
  await c.tx.q("update workflows set hook_hash = $2, hook_secret_encrypted = $3 where id = $1", [id, tokenHash(token), secret ? encryptSecret(w.org_id, secret) : null]);
  await audit(c, w.org_id, "workflow.hook_created", ["workflow", id], { name: w.name, signed });
  return { url: `${await siteUrl(c.tx, w.org_id)}/api/v1/hooks/${token}`, secret };
}

// ---- runs
export async function test(c: Ctx, id: string, i: z.infer<typeof S.TestWorkflow>) {
  await limit("workflow-test", c.user.id, 100, 3600);
  const w = await reach(c.tx, id, "workflows.write"), g = w.draft as Graph, p = [...checkGraph(g), ...await checkOwners(c.tx, w.org_id, g)];
  if (p.length) throw new ApiError(422, "not_ready", p[0]!.message);
  if (JSON.stringify(i.data).length > 50_000) throw new ApiError(413, "too_large", "Use less example data.");
  // Real ids are dropped, so a test can't read or touch a real chat or contact.
  const data = { ...i.data, conversationId: "", messageId: "", contactId: "", leadId: "", appointmentId: "" };
  const r = await c.tx.one("insert into workflow_runs (org_id, workflow_id, test, graph, trigger_type, state, created_by) values ($1,$2,true,$3,$4,$5,$6) returning id",
    [w.org_id, id, JSON.stringify(g), g.nodes.find((n) => isStart(n.type))!.type.slice(6), JSON.stringify(startState(g, data, { id: null, ...i.contact })), c.user.id]);
  return { id: r!.id as string };
}
export async function runs(tx: Tx, orgId: string, o: { workflow?: string; status?: string; before?: string }) {
  await need(tx, orgId, "workflows.read", "customer");
  return tx.q(`select r.id, r.workflow_id, w.name workflow, r.status, r.test, r.trigger_type, r.error, r.steps_done, r.replay_of, r.created_at, r.finished_at, r.resume_at, v.number version
    from workflow_runs r join workflows w on w.id = r.workflow_id left join workflow_versions v on v.id = r.version_id
    where r.org_id = $1 and ($2::uuid is null or r.workflow_id = $2) and ($3::text is null or r.status = $3) and ($4::timestamptz is null or r.created_at < $4) order by r.created_at desc limit 50`, [orgId, o.workflow ?? null, o.status ?? null, o.before ?? null]);
}
export async function run(tx: Tx, id: string) {
  const r = await tx.one(`select r.id, r.org_id, r.workflow_id, w.name workflow, r.status, r.test, r.trigger_type, r.error, r.state->'vars'->'trigger' trigger, r.replay_of, r.created_at, r.started_at, r.finished_at, r.resume_at, coalesce(r.graph, v.graph) graph, v.number version
    from workflow_runs r join workflows w on w.id = r.workflow_id left join workflow_versions v on v.id = r.version_id where r.id = $1`, [id]);
  if (!r) throw notFound("That run");
  await need(tx, r.org_id, "workflows.read", "customer");
  const names = new Map((r.graph as Graph).nodes.map((n) => [n.id, n.name || null])), steps = await tx.q("select position, node_id, node_type, status, attempts, output, error, started_at, finished_at from workflow_steps where run_id = $1 order by position limit 500", [id]);
  const { graph: _g, ...rest } = r;
  return { ...(rest as Row), steps: steps.map((s): Row => ({ ...s, name: names.get(s.node_id) ?? null })), approval: (await tx.one("select id, title, status from workflow_approvals where run_id = $1 and status = 'pending'", [id])) ?? null };
}
export async function stop(c: Ctx, id: string) {
  const org = (await c.tx.one("select app.cancel_run($1) org", [id]))!.org;
  if (!org) { await run(c.tx, id); throw conflict("finished", "This run has already finished, or you can't stop it."); }
  await audit(c, org, "workflow.run_stopped", ["workflow_run", id]);
}
/** Runs the same version again with the same starting data. Its steps really happen. */
export async function replay(c: Ctx, id: string) {
  const r = await c.tx.one("select org_id, workflow_id, version_id, trigger_type, subject_id, status, state->'vars'->'trigger' trigger, test from workflow_runs where id = $1", [id]);
  if (!r) throw notFound("That run");
  await need(c.tx, r.org_id, "workflows.write", "customer");
  await limit("workflow-replay", c.user.id, 100, 3600);
  if (r.test) throw conflict("test", "Tests can't be replayed. Run the test again from the workflow.");
  if (!["completed", "failed", "cancelled"].includes(r.status)) throw conflict("running", "Wait until this run has finished.");
  const v = await c.tx.one("select graph from workflow_versions where id = $1", [r.version_id]);
  const n = await c.tx.one("insert into workflow_runs (org_id, workflow_id, version_id, trigger_type, subject_id, replay_of, state, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id", [r.org_id, r.workflow_id, r.version_id, r.trigger_type, r.subject_id, id, JSON.stringify(startState(v!.graph, r.trigger)), c.user.id]);
  await audit(c, r.org_id, "workflow.run_replayed", ["workflow_run", id]);
  return { id: n!.id as string };
}

// ---- approvals
export async function approvals(tx: Tx, orgId: string) {
  await need(tx, orgId, "workflows.read", "customer");
  return tx.q(`select a.id, a.title, a.details, case when a.status = 'pending' and a.expires_at <= now() then 'expired' else a.status end status, a.expires_at, a.decided_at, a.note, a.created_at, a.run_id, w.name workflow, u.full_name who
    from workflow_approvals a join workflow_runs r on r.id = a.run_id join workflows w on w.id = r.workflow_id left join users u on u.id = a.decided_by where a.org_id = $1 order by (a.status = 'pending' and a.expires_at > now()) desc, a.created_at desc limit 100`, [orgId]);
}
export async function decide(c: Ctx, id: string, i: z.infer<typeof S.Decide>) {
  const a = await c.tx.one("select org_id, title from workflow_approvals where id = $1", [id]);
  if (!a) throw notFound("That request");
  await need(c.tx, a.org_id, "approvals.decide", "customer");
  if (!(await c.tx.one("select app.decide_approval($1,$2,$3) org", [id, i.approve, i.note]))!.org) throw conflict("decided", "Someone has already decided this, or its time ran out.");
  await audit(c, a.org_id, i.approve ? "approval.approved" : "approval.refused", ["workflow_approval", id], { title: a.title, ...(i.note ? { note: i.note } : {}) });
}

// ---- webhooks
export const hookFor = (token: string) => asPublic((tx) => tx.one<{ workflow_id: string; org_id: string; secret_encrypted: string | null }>("select * from app.workflow_hook($1)", [tokenHash(token)]));
export const storeHook = (token: string, key: string, body: unknown) => asPublic(async (tx) => (await tx.one("select app.store_hook($1,$2,$3) ok", [tokenHash(token), key, JSON.stringify({ body })]))!.ok as boolean);
