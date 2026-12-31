import type { z } from "zod";
import type { Tx } from "../db";
import { ApiError, conflict, notFound } from "../errors";
import { AgentConfig, starterConfig } from "../shared";
import type * as S from "../shared";
import { audit, need, type Ctx } from "./tenants";

export async function list(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  return tx.q(`select a.id, a.name, a.type, a.status, a.updated_at, v.number published_number from ai_agents a left join agent_versions v on v.id = a.published_version_id where a.org_id = $1 and a.deleted_at is null order by a.created_at desc`, [orgId]);
}
interface Agent { id: string; org_id: string; name: string; type: string; status: "draft" | "published" | "paused"; draft: AgentConfig; published_version_id: string | null; updated_at: Date }
export async function get(tx: Tx, id: string) {
  const a = await tx.one<Agent>("select id, org_id, name, type, status, draft, published_version_id, updated_at from ai_agents where id = $1 and deleted_at is null", [id]);
  if (!a) throw notFound("That agent");
  const versions = await tx.q<{ id: string; number: number; config: AgentConfig; created_at: Date; author: string | null }>("select v.id, v.number, v.config, v.created_at, u.full_name author from agent_versions v left join users u on u.id = v.created_by where v.agent_id = $1 order by v.number desc limit 50", [id]);
  return { ...a, draft: AgentConfig.parse(a.draft), versions };
}
async function forWrite(tx: Tx, id: string) { const a = await get(tx, id); await need(tx, a.org_id, "agents.write", "customer"); return a; }

/** Models and knowledge come from the browser, so check that this customer may use each one. */
async function checkRefs(tx: Tx, orgId: string, c: AgentConfig) {
  const models = [c.modelId, ...c.fallbackModelIds].filter((m): m is string => !!m);
  if (models.length) {
    const ok = new Set((await tx.q("select model_id from app.usable_models($1)", [orgId])).map((m) => m.model_id));
    if (models.some((m) => !ok.has(m))) throw new ApiError(422, "invalid", "A chosen AI model isn't available any more. Choose another.", { "config.modelId": "Choose another model." });
  }
  const ids = [...new Set(c.knowledge.baseIds)];
  if (ids.length && (await tx.q("select 1 from knowledge_bases where org_id = $1 and id = any($2::uuid[])", [orgId, ids])).length !== ids.length)
    throw new ApiError(422, "invalid", "A chosen knowledge base doesn't exist any more. Remove it and save again.");
}

export async function create(c: Ctx, orgId: string, i: z.infer<typeof S.NewAgent>) {
  await need(c.tx, orgId, "agents.write", "customer");
  const a = await c.tx.one("insert into ai_agents (org_id, name, type, draft) values ($1,$2,$3,$4) returning id", [orgId, i.name, i.type, starterConfig(i.type)]);
  await audit(c, orgId, "agent.created", ["ai_agent", a!.id], { name: i.name, type: i.type });
  return { id: a!.id as string };
}
export async function edit(c: Ctx, id: string, i: z.infer<typeof S.EditAgent>) {
  const a = await forWrite(c.tx, id);
  if (i.config) await checkRefs(c.tx, a.org_id, i.config);
  if (i.status === "published" && !a.published_version_id) throw conflict("not_published", "Publish this agent first.");
  await c.tx.q("update ai_agents set name = coalesce($2, name), draft = coalesce($3::jsonb, draft), status = coalesce($4, status) where id = $1", [id, i.name ?? null, i.config ?? null, i.status ?? null]);
  await audit(c, a.org_id, i.status ? `agent.${i.status === "paused" ? "paused" : "resumed"}` : "agent.updated", ["ai_agent", id], { name: i.name ?? a.name });
}
/** Freezes the draft as a new version. Visitors only ever get a published version. */
export async function publish(c: Ctx, id: string) {
  await c.tx.q("select pg_advisory_xact_lock(hashtextextended($1, 5))", [id]);
  const a = await forWrite(c.tx, id);
  await checkRefs(c.tx, a.org_id, a.draft);
  if (!(await c.tx.one("select 1 from app.usable_models($1)", [a.org_id]))) throw conflict("no_model", "Connect an AI provider before publishing.");
  const live = a.versions.find((v) => v.id === a.published_version_id);
  if (live && a.status === "published" && JSON.stringify(AgentConfig.parse(live.config)) === JSON.stringify(a.draft)) throw conflict("no_changes", "These settings are already live.");
  const n = (a.versions[0]?.number ?? 0) + 1;
  const v = await c.tx.one("insert into agent_versions (agent_id, org_id, number, config, created_by) values ($1,$2,$3,$4,$5) returning id", [id, a.org_id, n, a.draft, c.user.id]);
  await c.tx.q("update ai_agents set published_version_id = $2, status = 'published' where id = $1", [id, v!.id]);
  await audit(c, a.org_id, "agent.published", ["ai_agent", id], { name: a.name, version: n });
  return { version: n };
}
/** Copies an old version into the draft. Nothing changes for visitors until it is published. */
export async function restore(c: Ctx, id: string, versionId: string) {
  const a = await forWrite(c.tx, id), v = a.versions.find((x) => x.id === versionId);
  if (!v) throw notFound("That version");
  await c.tx.q("update ai_agents set draft = $2 where id = $1", [id, v.config]);
  await audit(c, a.org_id, "agent.version_restored", ["ai_agent", id], { version: v.number });
}
export async function remove(c: Ctx, id: string) {
  const a = await forWrite(c.tx, id);
  await c.tx.q("update ai_agents set deleted_at = now(), status = case when status = 'published' then 'paused' else status end where id = $1", [id]);
  await audit(c, a.org_id, "agent.deleted", ["ai_agent", id], { name: a.name });
}
