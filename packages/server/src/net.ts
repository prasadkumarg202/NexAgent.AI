// Requests to addresses that customers choose. They must never reach our own network.
import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { ApiError } from "./errors";

const inside = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) inside.addSubnet(a, n, "ipv4");
const global6 = new BlockList(); global6.addSubnet("2000::", 3, "ipv6");
for (const [a, n] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) inside.addSubnet(a, n, "ipv6");
export const isPublic = (ip: string) => (isIP(ip) === 4 ? !inside.check(ip, "ipv4") : isIP(ip) === 6 ? global6.check(ip, "ipv6") && !inside.check(ip, "ipv6") : false);

export interface Reply { status: number; type: string; text: string }
const MAX = 200_000, refuse = () => new ApiError(422, "bad_address", "That address isn't on the public internet.");
/** `trust` is for tests only: the authority and address of a stand-in server. */
export const testing: { trust?: { ca: string; lookup: string } } = {};

/** One HTTPS request. The address is checked at the moment of connecting, so a name can't change its mind in between. Redirects aren't followed. */
export async function callOut(o: { method: string; url: string; headers: Record<string, string>; body?: string; timeoutMs?: number }): Promise<Reply> {
  const u = new URL(o.url), host = u.hostname.replace(/^\[|\]$/g, "");
  if (u.protocol !== "https:" || u.username || u.password) throw new ApiError(422, "bad_address", "The address must start with https:// and hold no password.");
  if (isIP(host) && !isPublic(host)) throw refuse();
  return new Promise((yes, no) => {
    const q = request(u, {
      method: o.method, headers: { "user-agent": "Workflow/1.0", accept: "application/json, text/plain;q=0.9, */*;q=0.5", ...o.headers, ...(o.body === undefined ? {} : { "content-length": Buffer.byteLength(o.body) }) }, agent: false, signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
      ...(testing.trust ? { ca: testing.trust.ca } : {}),
      lookup: (name, opts, done) => {
        if (testing.trust) return opts.all ? (done as any)(null, [{ address: testing.trust.lookup, family: 4 }]) : done(null, testing.trust.lookup, 4);
        dnsLookup(name, { ...opts, all: true }, (e, all) => {
          if (e) return done(e, "", 4);
          if (!all.length || all.some((a) => !isPublic(a.address))) return done(refuse(), "", 4);
          if (opts.all) (done as any)(null, all); else done(null, all[0]!.address, all[0]!.family);
        });
      },
    }, (r) => {
      const parts: Buffer[] = []; let n = 0;
      r.on("data", (d: Buffer) => { n += d.length; if (n > MAX) { r.destroy(); no(new ApiError(502, "too_large", "It answered with more than 200 KB.")); } else parts.push(d); });
      r.on("end", () => yes({ status: r.statusCode ?? 0, type: r.headers["content-type"] ?? "", text: Buffer.concat(parts).toString("utf8") }));
      r.on("error", no);
    });
    q.on("error", (e: any) => no(e instanceof ApiError ? e : new ApiError(502, "unreachable", e?.name === "TimeoutError" || e?.name === "AbortError" ? "It didn't answer within 20 seconds." : e?.code === "ENOTFOUND" ? "That site name doesn't exist." : "It couldn't be reached.")));
    q.end(o.body);
  });
}
