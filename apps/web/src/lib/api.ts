export class CallError extends Error { constructor(message: string, public fields?: Record<string, string>) { super(message); } }
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch("/api/v1" + path, { method, body: body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new CallError("Can't reach the server. Check your connection and try again."); }
  const j = r.headers.get("content-type")?.includes("json") ? await r.json() : null;
  if (!r.ok) throw new CallError(j?.error?.message ?? "Something went wrong. Try again.", j?.error?.fields);
  return j;
}
