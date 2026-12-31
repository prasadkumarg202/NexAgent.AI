// Kept apart from crypto.ts so the worker can use it without the password library.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function secretsKey() {
  const k = Buffer.from(process.env.SECRETS_KEY ?? "", "base64");
  if (k.length !== 32) throw new Error("SECRETS_KEY must be 32 bytes in base64");
  return k;
}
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
