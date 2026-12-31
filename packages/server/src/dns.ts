// Proves that whoever added a domain controls it, and that it points here. Used by the API and the worker.
import { Resolver } from "node:dns/promises";

const real = () => new Resolver({ timeout: 3000, tries: 2 });
/** Replaced in tests. */
export const lookup = {
  txt: async (name: string) => (await real().resolveTxt(name)).map((parts) => parts.join("")),
  addresses: async (name: string) => {
    const r = real(), got = await Promise.allSettled([r.resolve4(name), r.resolve6(name)]);
    const ok = got.flatMap((g) => (g.status === "fulfilled" ? g.value : []));
    if (!ok.length) throw (got[0] as PromiseRejectedResult).reason;
    return ok;
  },
};
const missing = (e: any) => ["ENOTFOUND", "ENODATA"].includes(e?.code);

export const recordName = (host: string) => `_verify.${host}`;
export const recordValue = (token: string) => `domain-verify=${token}`;

export type DnsResult = { ok: true } | { ok: false; problem: string; /** The DNS service failed, which says nothing about the domain. */ temporary?: boolean };
export async function checkDomain(host: string, token: string, appHost: string): Promise<DnsResult> {
  const temporary = { ok: false as const, temporary: true, problem: "DNS didn't answer. Try again in a few minutes." };
  let txt: string[];
  try { txt = await lookup.txt(recordName(host)); } catch (e) { if (!missing(e)) return temporary; txt = []; }
  if (!txt.includes(recordValue(token))) return { ok: false, problem: `The TXT record at ${recordName(host)} ${txt.length ? "has a different value" : "isn't there yet"}. DNS changes can take a few hours.` };
  let ours: string[], theirs: string[];
  try { ours = await lookup.addresses(appHost); } catch { return temporary; }
  try { theirs = await lookup.addresses(host); } catch (e) { return missing(e) ? { ok: false, problem: `${host} doesn't point anywhere yet. Add the A record.` } : temporary; }
  // Every address must be ours, or some visitors would land on someone else's server.
  if (!theirs.every((a) => ours.includes(a))) return { ok: false, problem: `${host} points to ${theirs.slice(0, 3).join(", ")}, not to this service.` };
  return { ok: true };
}
