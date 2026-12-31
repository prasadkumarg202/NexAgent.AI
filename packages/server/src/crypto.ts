import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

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
export { encryptSecret, decryptSecret } from "./secrets";
