import type { z } from "zod";
import { asUser, type Tx } from "../db";
import { encryptSecret } from "../crypto";
import { ApiError, notFound } from "../errors";
import { limit } from "../ratelimit";
import { PROVIDERS, type ProviderKind } from "../shared";
import type * as S from "../shared";
import type { User } from "./auth";
import { checkProvider, ModelError } from "./llm";
import { audit, inTx, need, type Ctx } from "./tenants";

const hint = (k: string) => (k ? `…${k.slice(-4)}` : null);
async function check(kind: ProviderKind, baseUrl: string, key: string, field: string) {
  try { return await checkProvider(kind, baseUrl, key || null); }
  catch (e) { if (e instanceof ModelError) throw new ApiError(422, "provider_check", e.message, { [e.reason === "key" ? "key" : field]: e.message }); throw e; }
}

export async function list(tx: Tx, orgId: string) {
  await need(tx, orgId, "providers.write");
  return tx.q(`select p.id, p.kind, p.name, p.key_hint, p.enabled, p.shared, p.created_at,
      coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'model', m.model, 'label', m.label, 'inputUsdMicros', m.input_usd_micros, 'outputUsdMicros', m.output_usd_micros, 'enabled', m.enabled) order by m.created_at, m.label) from ai_models m where m.provider_id = p.id), '[]') models
    from ai_providers p where p.org_id = $1 and p.deleted_at is null order by p.created_at`, [orgId]);
}
/** Models a customer's agents may use, without prices or keys. */
export async function usable(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  return tx.q<{ model_id: string; owner_type: string; provider_name: string; model: string; label: string; free: boolean }>("select * from app.usable_models($1)", [orgId]);
}

/** Checks the key with the provider first, outside any transaction, so a bad key is never saved. */
export async function create(user: User, ip: string, orgId: string, i: z.infer<typeof S.NewProvider>) {
  await limit("provider-check", user.id, 20, 3600);
  const org = await asUser(user.id, (tx) => need(tx, orgId, "providers.write"));
  const preset = PROVIDERS[i.kind];
  // Only the platform may name an address. Otherwise a customer could aim this server at its own private network.
  if (preset.baseUrl === null && org.type !== "platform") throw new ApiError(422, "invalid", "Only the platform owner can add this provider.", { kind: "Choose another provider." });
  if (i.shared && org.type === "customer") throw new ApiError(422, "invalid", "A customer's provider can't be shared.");
  const baseUrl = preset.baseUrl ?? i.baseUrl;
  const available = await check(i.kind, baseUrl, i.key, "baseUrl");
  const models = i.kind === "ollama" ? available.filter((m) => !/embed/i.test(m)).slice(0, 30).map((m) => [m, m.slice(0, 120), 0, 0] as const) : preset.models.filter(([m]) => available.includes(m));
  return inTx(user, ip, async (c) => {
    const { tx } = c;
    const p = await tx.one("insert into ai_providers (org_id, kind, name, base_url, key_encrypted, key_hint, shared) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [orgId, i.kind, i.name.length >= 2 ? i.name : preset.name, baseUrl, i.key ? encryptSecret(orgId, i.key) : null, hint(i.key), i.shared]);
    for (const [model, label, inp, out] of models) await tx.q("insert into ai_models (provider_id, org_id, model, label, input_usd_micros, output_usd_micros) values ($1,$2,$3,$4,$5,$6)", [p!.id, orgId, model, label, inp, out]);
    await audit(c, orgId, "provider.created", ["ai_provider", p!.id], { kind: i.kind, shared: i.shared });
    return { id: p!.id as string, models: models.length, available: available.slice(0, 500) };
  });
}
const one = async (tx: Tx, id: string) => { const p = await tx.one("select id, org_id, kind, base_url from ai_providers where id = $1 and deleted_at is null", [id]); if (!p) throw notFound("That provider"); return p; };
export async function edit(user: User, ip: string, id: string, i: z.infer<typeof S.EditProvider>) {
  const p = await asUser(user.id, async (tx) => { const p = await one(tx, id); return { ...p, org: await need(tx, p.org_id, "providers.write") }; }) as any;
  if (i.shared && p.org.type === "customer") throw new ApiError(422, "invalid", "A customer's provider can't be shared.");
  if (i.key) { await limit("provider-check", user.id, 20, 3600); await check(p.kind, p.base_url, i.key, "key"); }
  await inTx(user, ip, async (c) => {
    const { tx } = c;
    await tx.q("update ai_providers set enabled = coalesce($2, enabled), shared = coalesce($3, shared) where id = $1", [id, i.enabled ?? null, i.shared ?? null]);
    if (i.key) await tx.q("update ai_providers set key_encrypted = $2, key_hint = $3 where id = $1", [id, encryptSecret(p.org_id, i.key), hint(i.key)]);
    await audit(c, p.org_id, "provider.updated", ["ai_provider", id], { enabled: i.enabled, shared: i.shared, keyChanged: !!i.key });
  });
}
export async function remove(c: Ctx, id: string) {
  const p = await one(c.tx, id);
  await c.tx.q("update ai_providers set deleted_at = now(), enabled = false, key_encrypted = null, key_hint = null where id = $1", [id]);
  await audit(c, p.org_id, "provider.deleted", ["ai_provider", id], { kind: p.kind });
}
export async function addModel(c: Ctx, id: string, i: z.infer<typeof S.NewModel>) {
  const p = await one(c.tx, id);
  const m = await c.tx.one("insert into ai_models (provider_id, org_id, model, label, input_usd_micros, output_usd_micros) values ($1,$2,$3,$4,$5,$6) returning id", [id, p.org_id, i.model, i.label || i.model.slice(0, 120), i.inputUsdMicros, i.outputUsdMicros]);
  await audit(c, p.org_id, "model.added", ["ai_model", m!.id], { model: i.model });
  return { id: m!.id as string };
}
export async function editModel(c: Ctx, id: string, i: z.infer<typeof S.EditModel>) {
  const m = await c.tx.one("update ai_models set enabled = coalesce($2, enabled), input_usd_micros = coalesce($3, input_usd_micros), output_usd_micros = coalesce($4, output_usd_micros) where id = $1 returning org_id, model", [id, i.enabled ?? null, i.inputUsdMicros ?? null, i.outputUsdMicros ?? null]);
  if (!m) throw notFound("That model");
  await audit(c, m.org_id, "model.updated", ["ai_model", id], { model: m.model, ...i });
}
export async function removeModel(c: Ctx, id: string) {
  const m = await c.tx.one("delete from ai_models where id = $1 returning org_id, model", [id]);
  if (!m) throw notFound("That model");
  await audit(c, m.org_id, "model.deleted", ["ai_model", id], { model: m.model });
}
