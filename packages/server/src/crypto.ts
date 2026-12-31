import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { config } from "./config";

const opts = { memoryCost: 19456, timeCost: 2, parallelism: 1 }; // argon2id, OWASP baseline
export const hashPassword = (p: string) => hash(p, opts);
let decoy: Promise<string> | undefined;
/** Always does the same work, so response time doesn't reveal whether an account exists. */
export async function checkPassword(stored: string | undefined, given: string) {
  const ok = await verify(stored ?? (await (decoy ??= hashPassword(randomBytes(16).toString("hex")))), given);
  return ok && stored !== undefined;
}
export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (t: string) => createHash("sha256").update(t).digest();

const secretsKey = () => Buffer.from(config().SECRETS_KEY, "base64");
/** AES-256-GCM. The owning account is bound in, so a secret copied to another account's row won't open. */
export function encryptSecret(orgId: string, plain: string) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", secretsKey(), iv).setAAD(Buffer.from(orgId));
  return "v1:" + Buffer.concat([iv, c.update(plain, "utf8"), c.final(), c.getAuthTag()]).toString("base64");
}
export function decryptSecret(orgId: string, stored: string) {
  if (!stored.startsWith("v1:")) throw new Error("unknown secret format");
  const b = Buffer.from(stored.slice(3), "base64"), d = createDecipheriv("aes-256-gcm", secretsKey(), b.subarray(0, 12)).setAAD(Buffer.from(orgId));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString("utf8");
}
