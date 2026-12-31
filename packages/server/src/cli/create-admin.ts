// First run: creates the platform, its starter plans and the first Super Admin.
// ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD come from the environment, so none lands in shell history.
import pg from "pg";
import { hashPassword } from "../crypto";

const { ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD, PLATFORM_NAME = "AgentOps AI", DATABASE_URL_OWNER } = process.env;
if (!ADMIN_EMAIL || !ADMIN_NAME || (ADMIN_PASSWORD?.length ?? 0) < 12) throw new Error("Set ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD (12 characters or more).");
const db = new pg.Client({ connectionString: DATABASE_URL_OWNER });
await db.connect();
await db.query("begin");
let org = (await db.query("select id from organizations where type = 'platform'")).rows[0];
if (!org) {
  org = (await db.query("insert into organizations (type, name, slug) values ('platform', $1, 'platform') returning id", [PLATFORM_NAME])).rows[0];
  // Example prices from the product brief. Edit them under Plans.
  const plans: [string, string, number, object][] = [
    ["Starter", "For a new agency with its first customers", 199900, { customers: 5, seats: 2, agents: 10, messagesPerMonth: 10000 }],
    ["Growth", "For an agency adding customers every month", 499900, { customers: 25, seats: 5, agents: 50, messagesPerMonth: 50000 }],
    ["Agency", "For an established agency", 999900, { customers: 100, seats: 20, agents: 250, messagesPerMonth: 200000 }],
  ];
  for (const [n, d, m, l] of plans)
    await db.query("insert into pricing_plans (owner_org_id, name, description, monthly_minor, annual_minor, limits) values ($1,$2,$3,$4,$5,$6)", [org.id, n, d, m, m * 10, l]);
}
const u = (await db.query("insert into users (email, full_name, password_hash) values (lower($1),$2,$3) on conflict (email) do nothing returning id", [ADMIN_EMAIL, ADMIN_NAME, await hashPassword(ADMIN_PASSWORD!)])).rows[0];
if (!u) throw new Error("A user with that email already exists.");
await db.query("insert into memberships (org_id, user_id, role_key) values ($1,$2,'super_admin')", [org.id, u.id]);
await db.query("insert into audit_logs (org_id, actor_user_id, action) values ($1,$2,'platform.admin_created')", [org.id, u.id]);
await db.query("commit");
await db.end();
console.log("Super Admin created:", ADMIN_EMAIL);
