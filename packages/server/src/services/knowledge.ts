import type { z } from "zod";
import { asUser, type Tx } from "../db";
import { config } from "../config";
import { ApiError, conflict, notFound } from "../errors";
import { limit } from "../ratelimit";
import { FILE_TYPES } from "../shared";
import type * as S from "../shared";
import { embed, vector, type AiService } from "./ai-client";
import type { User } from "./auth";
import { audit, need, type Ctx } from "./tenants";

export const MAX_FILE = 10_485_760;
const MAX_DOCUMENTS = 500, MAX_BYTES = 300_000_000;

export const service = (): AiService | null => { const c = config(); return c.AI_SERVICE_URL && c.AI_SERVICE_TOKEN ? { url: c.AI_SERVICE_URL.replace(/\/+$/, ""), token: c.AI_SERVICE_TOKEN } : null; };
/** Null when the service is off or slow. Search then matches words only, which beats no answer. */
export async function embedQuery(q: string): Promise<number[] | null> {
  const s = service();
  if (!s) return null;
  try { return (await embed(s, [q], "query", 4000))[0] ?? null; }
  catch (e) { console.error(JSON.stringify({ level: "error", msg: "embedding failed, using word search", error: (e as Error).message })); return null; }
}

export interface Chunk { id: string; title: string; url: string | null; content: string; similarity: number | null }
/**
 * Ranks by meaning and by words, then merges the two lists (reciprocal rank fusion).
 * The customer is a condition in every branch as well as an RLS policy, so neither one alone keeps tenants apart.
 */
export async function search(tx: Tx, orgId: string, kbIds: string[], q: string, vec: number[] | null, topK: number): Promise<Chunk[]> {
  if (!kbIds.length) return [];
  // Any of the question's words may match. Short words are noise in every language we expect.
  const words = [...new Set(q.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? [])].slice(0, 32).join(" | ");
  return tx.q<Chunk>(`
    with v as (select id, row_number() over (order by embedding <=> $4::vector) r from document_chunks where $4::vector is not null and org_id = $1 and kb_id = any($2::uuid[]) order by embedding <=> $4::vector limit 30),
    w as (select id, row_number() over (order by ts_rank_cd(words, query) desc) r from document_chunks, to_tsquery('simple', $3) query where $3 <> '' and org_id = $1 and kb_id = any($2::uuid[]) and words @@ query order by ts_rank_cd(words, query) desc limit 30),
    m as (select id, sum(1.0 / (60 + r)) score from (select * from v union all select * from w) x group by id)
    select c.id, c.title, c.url, c.content, round((1 - (c.embedding <=> $4::vector))::numeric, 3) similarity from m join document_chunks c using (id) where c.org_id = $1 order by m.score desc, c.id limit $5`,
    [orgId, kbIds, words, vec ? vector(vec) : null, topK]);
}

// ---- managing
export async function list(tx: Tx, orgId: string) {
  await need(tx, orgId, "agents.read", "customer");
  return tx.q(`select k.id, k.name, k.created_at, count(d.id) documents, count(*) filter (where d.status = 'ready') ready, count(*) filter (where d.status = 'failed') failed, count(*) filter (where d.status in ('queued','processing')) waiting
    from knowledge_bases k left join knowledge_documents d on d.kb_id = k.id where k.org_id = $1 group by k.id order by k.created_at`, [orgId]);
}
const base = async (tx: Tx, id: string, write = false) => {
  const k = await tx.one<{ id: string; org_id: string; name: string }>("select id, org_id, name from knowledge_bases where id = $1", [id]);
  if (!k) throw notFound("That knowledge base");
  if (write) await need(tx, k.org_id, "agents.write", "customer");
  return k;
};
export async function get(tx: Tx, id: string) {
  const k = await base(tx, id);
  const documents = await tx.q(`select d.id, d.source, d.title, d.url, d.max_pages, d.size_bytes, d.status, d.error, d.note, d.created_at, d.processed_at, (select count(*) from document_chunks c where c.document_id = d.id) chunks
    from knowledge_documents d where d.kb_id = $1 order by d.created_at desc`, [id]);
  return { ...k, documents };
}
export async function create(c: Ctx, orgId: string, i: z.infer<typeof S.NewKnowledge>) {
  await need(c.tx, orgId, "agents.write", "customer");
  const k = await c.tx.one("insert into knowledge_bases (org_id, name) values ($1,$2) returning id", [orgId, i.name]);
  await audit(c, orgId, "knowledge.created", ["knowledge_base", k!.id], { name: i.name });
  return { id: k!.id as string };
}
export async function rename(c: Ctx, id: string, i: z.infer<typeof S.NewKnowledge>) {
  const k = await base(c.tx, id, true);
  await c.tx.q("update knowledge_bases set name = $2 where id = $1", [id, i.name]);
  await audit(c, k.org_id, "knowledge.updated", ["knowledge_base", id], { name: i.name });
}
export async function remove(c: Ctx, id: string) {
  const k = await base(c.tx, id, true);
  await c.tx.q("delete from knowledge_bases where id = $1", [id]);
  await audit(c, k.org_id, "knowledge.deleted", ["knowledge_base", id], { name: k.name });
}

async function add(c: Ctx, kbId: string, d: { source: string; title: string; url?: string; maxPages?: number; bytes?: Buffer }) {
  const k = await base(c.tx, kbId, true), size = d.bytes?.length ?? 0;
  await c.tx.q("select pg_advisory_xact_lock(hashtextextended($1, 4))", [k.org_id]);
  const t = await c.tx.one("select count(*) n, coalesce(sum(size_bytes), 0) b from knowledge_documents where org_id = $1", [k.org_id]);
  if (t!.n >= MAX_DOCUMENTS || t!.b + size > MAX_BYTES) throw conflict("knowledge_limit", "This account's knowledge is full. Delete documents you no longer need.");
  const r = await c.tx.one("insert into knowledge_documents (kb_id, org_id, source, title, url, max_pages, size_bytes) values ($1,$2,$3,$4,$5,$6,$7) returning id", [kbId, k.org_id, d.source, d.title, d.url ?? null, d.maxPages ?? 1, size]);
  if (d.bytes) await c.tx.q("insert into knowledge_files (document_id, kb_id, org_id, bytes) values ($1,$2,$3,$4)", [r!.id, kbId, k.org_id, d.bytes]);
  await audit(c, k.org_id, "document.added", ["knowledge_document", r!.id], { source: d.source, title: d.title });
  return { id: r!.id as string };
}
export const addText = (c: Ctx, kbId: string, i: z.infer<typeof S.NewText>) => add(c, kbId, { source: "text", title: i.title, bytes: Buffer.from(i.text) });
export const addPages = (c: Ctx, kbId: string, i: z.infer<typeof S.NewPages>) => add(c, kbId, { source: i.source, title: i.url.slice(0, 300), url: i.url, maxPages: i.source === "page" ? 1 : i.maxPages });
export const fileType = (n: string) => { const e = n.split(".").at(-1)!.toLowerCase(); return e === "markdown" ? "md" : FILE_TYPES.find((t) => t === e); };
/** The name is only a label. The document service checks that the contents match the type. */
export async function addFile(c: Ctx, kbId: string, fileName: string, bytes: Buffer) {
  const title = fileName.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(-300);
  if (!title || !fileType(title)) throw new ApiError(422, "bad_file", "Upload a PDF, DOCX, XLSX, CSV, TXT or Markdown file.");
  if (!bytes.length) throw new ApiError(422, "bad_file", "That file is empty.");
  return add(c, kbId, { source: "file", title, bytes });
}
const doc = async (tx: Tx, id: string) => { const d = await tx.one("select id, kb_id, org_id, title from knowledge_documents where id = $1", [id]); if (!d) throw notFound("That document"); await need(tx, d.org_id, "agents.write", "customer"); return d; };
export async function reprocess(c: Ctx, id: string) {
  const d = await doc(c.tx, id);
  await c.tx.q("update knowledge_documents set status = 'queued', attempts = 0, claimed_at = null, error = null where id = $1 and status in ('ready', 'failed')", [id]);
  await audit(c, d.org_id, "document.reprocessed", ["knowledge_document", id], { title: d.title });
}
/** The text and its search entries go with it, so an agent can't use a deleted document. */
export async function removeDocument(c: Ctx, id: string) {
  const d = await doc(c.tx, id);
  await c.tx.q("delete from knowledge_documents where id = $1", [id]);
  await audit(c, d.org_id, "document.deleted", ["knowledge_document", id], { title: d.title });
}
export async function test(user: User, kbId: string, q: string) {
  await limit("kb-search", user.id, 120, 3600);
  const k = await asUser(user.id, (tx) => base(tx, kbId));
  const vec = await embedQuery(q);
  return { wordsOnly: !vec, results: await asUser(user.id, (tx) => search(tx, k.org_id, [kbId], q, vec, 6)) };
}
