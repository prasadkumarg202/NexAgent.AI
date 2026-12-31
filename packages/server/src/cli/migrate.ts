// Applies db/migrations in order as the database owner, then sets the login passwords of the app roles.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const dir = process.env.MIGRATIONS_DIR ?? join(process.cwd(), "db/migrations");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
await db.connect();
await db.query("select pg_advisory_lock(727001)");
await db.query("create table if not exists schema_migrations (name text primary key, sha256 text not null, applied_at timestamptz not null default now())");
const done = new Map((await db.query("select name, sha256 from schema_migrations")).rows.map((r) => [r.name, r.sha256]));
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(join(dir, f), "utf8"), sum = createHash("sha256").update(sql).digest("hex");
  if (done.has(f)) { if (done.get(f) !== sum) throw new Error(`${f} was changed after it was applied. Add a new migration instead.`); continue; }
  await db.query("begin");
  try { await db.query(sql); await db.query("insert into schema_migrations (name, sha256) values ($1,$2)", [f, sum]); await db.query("commit"); }
  catch (e) { await db.query("rollback"); throw new Error(`${f}: ${(e as Error).message}`); }
  console.log("applied", f);
}
for (const [role, key] of [["agentops_app", "DB_APP_PASSWORD"], ["agentops_auth", "DB_AUTH_PASSWORD"], ["agentops_worker", "DB_WORKER_PASSWORD"], ["agentops_runtime", "DB_RUNTIME_PASSWORD"]] as const) {
  const pw = process.env[key];
  if (!pw) throw new Error(`${key} is not set`);
  await db.query(`alter role ${role} login password ${db.escapeLiteral(pw)}`);
}
await db.end();
