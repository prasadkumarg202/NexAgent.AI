import type pg from "pg";
import { AiServiceError, crawl, embed, extract, vector, type AiService, type Page } from "../../../packages/server/src/services/ai-client";

const MAX_ATTEMPTS = 5, BATCH = 32;
/** Reads one waiting document into searchable pieces. Returns false when nothing is waiting. */
export async function processDocument(db: pg.Pool, ai: AiService): Promise<boolean> {
  // A worker that died leaves its document in "processing". After ten quiet minutes another may take it.
  await db.query("update knowledge_documents set status = 'failed', error = 'This document could not be read. Try again.' where status = 'processing' and attempts >= $1 and claimed_at < now() - interval '10 minutes'", [MAX_ATTEMPTS]);
  const { rows: [d] } = await db.query(`update knowledge_documents set status = 'processing', attempts = attempts + 1, claimed_at = now() where id = (
      select id from knowledge_documents where (status = 'queued' and (claimed_at is null or claimed_at < now() - attempts * interval '30 seconds')) or (status = 'processing' and claimed_at < now() - interval '10 minutes')
      order by created_at limit 1 for update skip locked) returning *`, [], );
  if (!d) return false;
  try {
    let read: { pages: Page[]; skipped: number };
    if (d.url) read = await crawl(ai, d.url, d.source, d.max_pages);
    else {
      const { rows: [f] } = await db.query("select bytes from knowledge_files where document_id = $1", [d.id]);
      if (!f) return true; // deleted meanwhile
      const ext = d.source === "text" ? "txt" : d.title.split(".").at(-1)!.toLowerCase();
      read = await extract(ai, ext === "markdown" ? "md" : ext, d.title, new Uint8Array(f.bytes));
    }
    const all = read.pages.flatMap((p) => p.chunks.map((content) => ({ title: p.title.slice(0, 300) || d.title, url: p.url, content }))), vectors: string[] = [];
    for (let i = 0; i < all.length; i += BATCH) {
      vectors.push(...(await embed(ai, all.slice(i, i + BATCH).map((c) => `${c.title}\n${c.content}`), "passage", 120_000)).map(vector));
      // Shows this worker is alive, and stops early if the document was deleted or claimed again.
      if (!(await db.query("update knowledge_documents set claimed_at = now() where id = $1 and status = 'processing' and attempts = $2", [d.id, d.attempts])).rowCount) return true;
    }
    const c = await db.connect();
    try {
      await c.query("begin");
      const still = await c.query("select 1 from knowledge_documents where id = $1 and status = 'processing' and attempts = $2 for update", [d.id, d.attempts]);
      if (still.rowCount) {
        await c.query("delete from document_chunks where document_id = $1", [d.id]);
        for (let i = 0; i < all.length; i += 500) {
          const s = all.slice(i, i + 500);
          await c.query(`insert into document_chunks (document_id, kb_id, org_id, ordinal, title, url, content, embedding)
            select $1, $2, $3, $4 + n - 1, t, u, x, e::vector from unnest($5::text[], $6::text[], $7::text[], $8::text[]) with ordinality as r(t, u, x, e, n)`, [d.id, d.kb_id, d.org_id, i, s.map((x) => x.title), s.map((x) => x.url), s.map((x) => x.content), vectors.slice(i, i + 500)]);
        }
        const note = d.url && d.source !== "page" ? `${read.pages.length} page${read.pages.length === 1 ? "" : "s"} read${read.skipped ? `, ${read.skipped} skipped` : ""}` : null;
        await c.query("update knowledge_documents set status = 'ready', error = null, note = $2, processed_at = now() where id = $1", [d.id, note]);
      }
      await c.query("commit");
    } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
  } catch (e) {
    const known = e instanceof AiServiceError, dead = (known && e.permanent) || d.attempts >= MAX_ATTEMPTS;
    console.error(JSON.stringify({ level: dead ? "warn" : "error", msg: "document not read", document: d.id, attempt: d.attempts, error: (e as Error).message }));
    // The earlier version of a document stays searchable when reading it again fails.
    await db.query("update knowledge_documents set status = $3, error = $4 where id = $1 and status = 'processing' and attempts = $2", [d.id, d.attempts, dead ? "failed" : "queued", dead ? (known && e.permanent ? e.message : "The reader isn't available. Try again later.") : null]);
  }
  return true;
}
