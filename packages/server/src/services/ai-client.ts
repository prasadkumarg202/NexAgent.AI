// Calls the internal Python service. Also used by the worker, so it takes its settings as arguments.
export class AiServiceError extends Error { constructor(public permanent: boolean, message: string) { super(message); } }
export interface Page { title: string; url: string | null; chunks: string[] }
export interface AiService { url: string; token: string }

async function call<T>(s: AiService, path: string, body: Uint8Array<ArrayBuffer> | object, ms: number): Promise<T> {
  let r: Response;
  const raw = body instanceof Uint8Array;
  try { r = await fetch(s.url + path, { method: "POST", signal: AbortSignal.timeout(ms), headers: { authorization: `Bearer ${s.token}`, "content-type": raw ? "application/octet-stream" : "application/json" }, body: raw ? body : JSON.stringify(body) }); }
  catch { throw new AiServiceError(false, "The document service didn't respond."); }
  if (r.ok) return (await r.json()) as T;
  const d = ((await r.json().catch(() => null)) as any)?.detail;
  // 413 and 422 describe the document itself, so trying again won't help.
  throw new AiServiceError((r.status === 422 || r.status === 413) && typeof d === "string", typeof d === "string" ? d : `The document service answered with error ${r.status}.`);
}
export const embed = async (s: AiService, texts: string[], kind: "query" | "passage", ms: number) => (await call<{ vectors: number[][] }>(s, "/embed", { texts, kind }, ms)).vectors;
export const extract = (s: AiService, kind: string, title: string, bytes: Uint8Array<ArrayBuffer>) => call<{ pages: Page[]; skipped: number }>(s, `/extract?${new URLSearchParams({ kind, title })}`, bytes, 120_000);
export const crawl = (s: AiService, url: string, mode: string, maxPages: number) => call<{ pages: Page[]; skipped: number }>(s, "/crawl", { url, mode, max_pages: maxPages }, 300_000);
export const vector = (v: number[]) => `[${v.join(",")}]`;
