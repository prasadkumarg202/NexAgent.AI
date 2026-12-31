import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Open, SignedIn } from "../api";
import { decryptSecret } from "../crypto";
import { ApiError, notFound } from "../errors";
import { limit } from "../ratelimit";
import * as S from "../shared";
import * as W from "../services/workflows";

const NewHook = z.object({ signed: z.boolean() });
/** A signed call carries X-Signature: sha256=<hex HMAC of "timestamp.body"> and X-Timestamp in seconds. */
export const hookSignature = (secret: string, timestamp: string, body: string | Buffer) => "sha256=" + createHmac("sha256", secret).update(timestamp + ".").update(body).digest("hex");
function verify(secret: string, h: Headers, body: Buffer) {
  const t = h.get("x-timestamp") ?? "", got = Buffer.from(h.get("x-signature") ?? ""), want = Buffer.from(hookSignature(secret, t, body));
  if (!/^\d{10}$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300 || got.length !== want.length || !timingSafeEqual(got, want)) throw new ApiError(401, "bad_signature", "The signature is missing, wrong or older than five minutes.");
}
const uuid = (v: string | null) => (v && z.uuid().safeParse(v).success ? v : undefined);

export function workflowRoutes(open: Open, user: SignedIn, readBody: (req: Request, max: number) => Promise<Buffer>) {
  user("GET", "/orgs/:id/workflows", "A customer's workflows", undefined, (c, r) => W.list(c.tx, r.params.id!));
  user("POST", "/orgs/:id/workflows", "Create a workflow, empty or from a template", S.NewWorkflow, (c, r, b) => W.create(c, r.params.id!, b));
  user("GET", "/workflows/:id", "A workflow's drawing, its problems and versions", undefined, (c, r) => W.get(c.tx, r.params.id!));
  user("PATCH", "/workflows/:id", "Save the drawing, rename, pause or resume", S.EditWorkflow, (c, r, b) => W.edit(c, r.params.id!, b));
  user("DELETE", "/workflows/:id", "Delete a workflow. Runs that have started will finish", undefined, (c, r) => W.remove(c, r.params.id!));
  user("POST", "/workflows/:id/publish", "Publish the drawing as a new version and switch it on", undefined, (c, r) => W.publish(c, r.params.id!));
  user("POST", "/workflows/:id/versions/:version/restore", "Copy a version back into the drawing", undefined, (c, r) => W.restore(c, r.params.id!, r.params.version!));
  user("POST", "/workflows/:id/test", "Run the drawing with example data. Nobody is contacted and nothing is changed", S.TestWorkflow, (c, r, b) => W.test(c, r.params.id!, b));
  user("POST", "/workflows/:id/hook", "Make a new webhook address. The old one stops working. Shown once", NewHook, (c, r, b) => W.newHook(c, r.params.id!, b.signed));

  user("GET", "/orgs/:id/workflow-runs", "What workflows did, newest first. Filter with ?workflow=, ?status= and ?before=", undefined, (c, r) => {
    const before = r.query.get("before") ?? undefined;
    if (before && !z.iso.datetime().safeParse(before).success) throw new ApiError(422, "invalid", "before must be a timestamp.");
    return W.runs(c.tx, r.params.id!, { workflow: uuid(r.query.get("workflow")), status: r.query.get("status") || undefined, before });
  });
  user("GET", "/workflow-runs/:id", "One run, step by step", undefined, (c, r) => W.run(c.tx, r.params.id!));
  user("POST", "/workflow-runs/:id/stop", "Stop a run", undefined, (c, r) => W.stop(c, r.params.id!));
  user("POST", "/workflow-runs/:id/replay", "Run it again with the same data. Its steps really happen", undefined, (c, r) => W.replay(c, r.params.id!));
  user("GET", "/orgs/:id/approvals", "What workflows are asking to do", undefined, (c, r) => W.approvals(c.tx, r.params.id!));
  user("POST", "/approvals/:id", "Approve or refuse", S.Decide, (c, r, b) => W.decide(c, r.params.id!, b));

  open("POST", "/hooks/:token", "Start a workflow from another system. The address holds the secret. A repeated Idempotency-Key starts nothing", undefined, async (r) => {
    const token = r.params.token!;
    await limit("hook-ip", r.meta.ip, 600, 60);
    const h = /^[\w-]{43}$/.test(token) ? await W.hookFor(token) : undefined;
    if (!h) throw notFound("That address");
    await limit("hook", h.workflow_id, 120, 60);
    const raw = await readBody(r.req, 100_000);
    if (h.secret_encrypted) verify(decryptSecret(h.org_id, h.secret_encrypted), r.req.headers, raw);
    const type = r.req.headers.get("content-type") ?? "", text = raw.toString("utf8");
    let body: unknown;
    if (type.includes("application/x-www-form-urlencoded")) body = Object.fromEntries(new URLSearchParams(text));
    else try { body = text.trim() ? JSON.parse(text) : {}; } catch { throw new ApiError(400, "bad_json", "Send JSON or a web form."); }
    // PostgreSQL can't store this character.
    if (JSON.stringify(body).includes("\\u0000")) throw new ApiError(400, "bad_json", "The data holds a character that can't be stored.");
    const given = r.req.headers.get("idempotency-key"), signed = h.secret_encrypted ? r.req.headers.get("x-signature")! : null;
    // A signed call that is sent again as it was, by its sender or by someone who copied it, counts once.
    const key = given ? "k:" + createHash("sha256").update(given).digest("hex") : signed ? "s:" + signed : crypto.randomUUID();
    return { ok: true, repeated: !(await W.storeHook(token, key, body)) };
  });
}
