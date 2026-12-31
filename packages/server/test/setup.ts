// Each test file gets its own copy of the migrated database, so files can't disturb each other's counts.
import pg from "pg";
const name = "t_" + Math.random().toString(36).slice(2), url = new URL(process.env.DATABASE_URL_OWNER!), from = url.pathname.slice(1);
url.pathname = "/template1";
const db = new pg.Client({ connectionString: url.href });
await db.connect();
await db.query(`create database ${name} template "${from}"`);
await db.end();
for (const k of ["OWNER", "APP", "AUTH", "WORKER", "RUNTIME"]) { const u = new URL(process.env[`DATABASE_URL_${k}`]!); u.pathname = "/" + name; process.env[`DATABASE_URL_${k}`] = u.href; }
