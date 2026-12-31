import { Redis } from "ioredis";
import { createHash } from "node:crypto";
import { config } from "./config";
import { ApiError } from "./errors";

const g = globalThis as unknown as { __redis?: Redis };
export const redis = () => (g.__redis ??= new Redis(config().REDIS_URL, { maxRetriesPerRequest: 1 })
  .on("error", (e: Error) => console.error(JSON.stringify({ level: "error", msg: "redis", error: e.message }))));

// The window opens at the first attempt rather than on a clock boundary, so a burst
// across a boundary can't get twice the allowance. One script, so the expiry is never lost.
const SCRIPT = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`;

export async function limit(name: string, subject: string, max: number, windowSec: number) {
  const key = `rl:${name}:${createHash("sha256").update(subject).digest("hex").slice(0, 32)}`;
  let r: [number, number];
  try { r = (await redis().eval(SCRIPT, 1, key, windowSec * 1000)) as [number, number]; }
  catch { throw new ApiError(503, "unavailable", "The service is briefly unavailable. Try again in a minute."); }
  if (r[0] > max) {
    const mins = Math.max(1, Math.ceil(r[1] / 60000));
    throw new ApiError(429, "rate_limited", `Too many attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
  }
}
export async function closeRedis() { await g.__redis?.quit(); g.__redis = undefined; }
