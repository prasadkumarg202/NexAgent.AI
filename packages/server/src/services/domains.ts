import type { z } from "zod";
import { config } from "../config";
import { asPublic, type Tx } from "../db";
import { newToken } from "../crypto";
import { checkDomain, lookup, recordName, recordValue } from "../dns";
import { ApiError, notFound } from "../errors";
import type * as S from "../shared";
import { audit, need, type Ctx } from "./tenants";

const appHost = () => new URL(config().APP_URL).hostname;

export async function domains(tx: Tx, orgId: string) {
  await need(tx, orgId, "branding.write", "agency");
  const rows = await tx.q("select id, hostname, kind, status, token, verified_at, checked_at, problem from custom_domains where org_id = $1 order by created_at", [orgId]);
  const address = rows.length ? await lookup.addresses(appHost()).catch(() => [] as string[]) : [];
  // An address, not the platform's name, so an agency's DNS doesn't reveal who runs the service.
  return rows.map(({ token, ...r }) => ({ ...r, records: [{ type: "TXT", name: recordName(r.hostname), value: recordValue(token) }, ...address.map((a) => ({ type: a.includes(":") ? "AAAA" : "A", name: r.hostname as string, value: a }))] }));
}
export async function addDomain(c: Ctx, orgId: string, i: z.infer<typeof S.NewDomain>) {
  await need(c.tx, orgId, "branding.write", "agency");
  const app = appHost();
  if (i.hostname === app || i.hostname.endsWith("." + app) || app.endsWith("." + i.hostname)) throw new ApiError(422, "invalid", "That address belongs to this service.", { hostname: "Use a domain that you own." });
  if ((await c.tx.one("select count(*) n from custom_domains where org_id = $1", [orgId]))!.n >= 10) throw new ApiError(409, "too_many", "Remove an address before adding another.");
  const r = await c.tx.one("insert into custom_domains (org_id, hostname, kind, token) values ($1,$2,$3,$4) returning id", [orgId, i.hostname, i.kind, newToken()]);
  await audit(c, orgId, "domain.added", ["domain", r!.id], { hostname: i.hostname });
  return { id: r!.id as string };
}
export async function verifyDomain(c: Ctx, id: string) {
  const d = await c.tx.one("select * from custom_domains where id = $1", [id]);
  if (!d) throw notFound("That domain");
  await need(c.tx, d.org_id, "branding.write", "agency");
  const r = await checkDomain(d.hostname, d.token, appHost());
  if (r.ok) {
    await c.tx.q("update custom_domains set status = 'verified', verified_at = coalesce(verified_at, now()), checked_at = now(), failing_since = null, problem = null where id = $1", [id]);
    if (d.status !== "verified") await audit(c, d.org_id, "domain.verified", ["domain", id], { hostname: d.hostname });
    return { status: "verified", problem: null };
  }
  await c.tx.q("update custom_domains set checked_at = now(), problem = $2 where id = $1", [id, r.problem]);
  return { status: d.status as string, problem: r.problem };
}
export async function removeDomain(c: Ctx, id: string) {
  const d = await c.tx.one("delete from custom_domains where id = $1 returning org_id, hostname", [id]);
  if (!d) throw notFound("That domain");
  await audit(c, d.org_id, "domain.removed", ["domain", id], { hostname: d.hostname });
}

export type HostBrand = { kind: "platform" } | { kind: "agency"; orgId: string; slug: string; use: "portal" | "chat" } | null;
/** Which brand a host name belongs to. Null means nobody's, and nothing should be shown. */
export async function hostBrand(host: string | null): Promise<HostBrand> {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "");
  if (h === appHost() || h === "localhost" || h === "127.0.0.1") return { kind: "platform" };
  const r = await asPublic((tx) => tx.one("select * from app.domain_brand($1)", [h]));
  return r ? { kind: "agency", orgId: r.org_id, slug: r.slug, use: r.kind } : null;
}

/** Traefik's dynamic configuration: routers with their own certificate for each verified domain. Calls go to the voice service. */
export async function traefikConfig() {
  const hosts = (await asPublic((tx) => tx.q<{ h: string }>("select h from app.live_hosts() h"))).map((r) => r.h), c = config();
  if (!hosts.length) return {};
  return { http: {
    // Traefik prefers the longer rule, so /voice/ wins over the whole host.
    routers: Object.fromEntries(hosts.flatMap((h) => ([["domain", "", "nexagent-domains"], ["voice", " && PathPrefix(`/voice/`)", "nexagent-voice"]] as const).map(([name, path, service]) =>
      [`${name}-${h.replaceAll("-", "--").replaceAll(".", "-")}`, { rule: `Host(\`${h}\`)${path}`, entryPoints: [c.TRAEFIK_ENTRYPOINT], service, tls: { certResolver: c.TRAEFIK_RESOLVER } }]))),
    services: { "nexagent-domains": { loadBalancer: { servers: [{ url: "http://nexagent-web:3000" }] } }, "nexagent-voice": { loadBalancer: { servers: [{ url: "http://nexagent-voice:3001" }] } } },
  } };
}
