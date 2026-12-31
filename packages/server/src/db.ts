import pg from "pg";
import { config } from "./config";

pg.types.setTypeParser(20, Number); // bigint: counts and minor-unit money stay far below 2^53
pg.types.setTypeParser(1700, Number);

export type Row = Record<string, any>;
export interface Tx {
  /** All rows. */
  q<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** First row or undefined. */
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
}

const g = globalThis as unknown as { __pools?: Record<string, pg.Pool> };
function pool(name: "app" | "auth" | "runtime"): pg.Pool {
  g.__pools ??= {};
  return (g.__pools[name] ??= new pg.Pool({
    connectionString: { app: config().DATABASE_URL_APP, auth: config().DATABASE_URL_AUTH, runtime: config().DATABASE_URL_RUNTIME }[name],
    max: name === "auth" ? 5 : 15,
    statement_timeout: 15_000,
  }).on("error", (e) => console.error(JSON.stringify({ level: "error", msg: "idle db client", error: e.message }))));
}

async function run<T>(p: pg.Pool, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await p.connect();
  let broken: Error | undefined;
  try {
    await c.query("begin");
    // Transaction-local, so a pooled connection can never carry one user's identity to the next.
    if (userId) await c.query("select set_config('app.user_id', $1, true)", [userId]);
    const tx: Tx = {
      q: async (s, v) => (await c.query(s, v as any[])).rows as any,
      one: async (s, v) => (await c.query(s, v as any[])).rows[0] as any,
    };
    const out = await fn(tx);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch((err) => (broken = err));
    throw e;
  } finally {
    c.release(broken);
  }
}

/** Tenant data. Row Level Security limits every statement to what this user may reach. */
export const asUser = <T>(userId: string, fn: (tx: Tx) => Promise<T>) => run(pool("app"), userId, fn);
/** Public data only: with no user set, RLS returns no tenant rows. */
export const asPublic = <T>(fn: (tx: Tx) => Promise<T>) => run(pool("app"), null, fn);
/** Sign-in, sessions, invitations and resets. Has no access to customer or billing tables. */
export const asAuth = <T>(fn: (tx: Tx) => Promise<T>) => run(pool("auth"), null, fn);

/**
 * One customer's data, for people with no account: widget visitors, callers, WhatsApp users, and jobs for one customer.
 * The caller must have worked out orgId on the server, never taken it from the visitor. Returns no rows while the account is suspended.
 */
export const asTenant = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) =>
  run(pool("runtime"), null, async (tx) => { await tx.q("select set_config('app.tenant_id', $1, true)", [orgId]); return fn(tx); });

/** A website visitor whose token was checked: within one customer, this visitor's own chats only. */
export const asVisitor = <T>(v: { orgId: string; visitorId: string }, fn: (tx: Tx) => Promise<T>) =>
  asTenant(v.orgId, async (tx) => { await tx.q("select set_config('app.visitor_id', $1, true)", [v.visitorId]); return fn(tx); });

export async function closeDb() {
  await Promise.all(Object.values(g.__pools ?? {}).map((p) => p.end()));
  g.__pools = {};
}
