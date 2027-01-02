import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { asAuth, asPublic, asUser } from "./db";
import { config, isSecure, urlOn } from "./config";
import { ApiError, fromDb, notFound } from "./errors";
import { tokenHash } from "./crypto";
import { limit, redis } from "./ratelimit";
import * as S from "./shared";
import * as auth from "./services/auth";
import * as T from "./services/tenants";
import * as U from "./services/signups";
import * as B from "./services/billing";
import { chatRoutes } from "./routes/chat";
import { channelRoutes } from "./routes/channels";
import { voiceRoutes } from "./routes/voice";
import { crmRoutes } from "./routes/crm";
import { workflowRoutes } from "./routes/workflows";
import * as A from "./services/agents";
import * as K from "./services/knowledge";
import * as P from "./services/providers";
import { streamAgent } from "./services/agent-runner";
import * as I from "./services/invoices";
import * as D from "./services/domains";

export const cookieName = () => (isSecure() ? "__Host-aos" : "aos");
const cookie = (value: string, maxAge: number) => `${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure() ? "; Secure" : ""}`;
const signedIn = (token: string) => new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": cookie(token, auth.SESSION_DAYS * 86400) } });

export interface Req { params: Record<string, string>; query: URLSearchParams; meta: auth.Meta; token?: string; req: Request }
interface Route { method: string; path: string; summary: string; public: boolean; /** Called by another server, which proves itself by signature or token. */ external?: boolean; body?: z.ZodType; run(r: Req, body: any, user: auth.User): Promise<unknown> }
const routes: Route[] = [];
type Out<B> = B extends z.ZodType ? z.infer<B> : undefined;

function open<B extends z.ZodType | undefined>(method: string, path: string, summary: string, body: B, run: (r: Req, body: Out<B>) => Promise<unknown>) {
  routes.push({ method, path, summary, public: true, body, run });
}
/** Signed-in route. The handler runs in one transaction, limited by RLS to what the user may reach. */
function user<B extends z.ZodType | undefined>(method: string, path: string, summary: string, body: B, run: (c: T.Ctx, r: Req, body: Out<B>) => Promise<unknown>) {
  routes.push({ method, path, summary, public: false, body, run: (r, b, u) => T.inTx(u, r.meta.ip, (c) => run(c, r, b)) });
}
export type Open = typeof open; export type SignedIn = typeof user;
/** Signed-in route that manages its own transactions, for work that waits on other services. */
function custom<B extends z.ZodType | undefined>(method: string, path: string, summary: string, body: B, run: (r: Req, body: Out<B>, u: auth.User) => Promise<unknown>) {
  routes.push({ method, path, summary, public: false, body, run });
}
export type Custom = typeof custom;

// ---- sign-in
open("POST", "/auth/login", "Sign in", S.Login, async (r, b) => signedIn(await auth.login(b, r.meta)));
open("POST", "/auth/logout", "Sign out", undefined, async (r) => { await auth.logout(r.token); return new Response(null, { status: 204, headers: { "set-cookie": cookie("", 0) } }); });
open("POST", "/auth/forgot", "Email a password reset link", S.Forgot, async (r, b) => {
  const brand = b.slug ? await asPublic((tx) => T.publicBranding(tx, b.slug!)) : undefined;
  const host = await D.hostBrand(r.req.headers.get("host"));
  await auth.forgotPassword(b, r.meta, brand?.display_name, host?.kind === "agency" && host.orgId === brand?.org_id ? urlOn(r.req.headers.get("host")!.replace(/:\d+$/, "")) : undefined);
});
open("POST", "/auth/reset", "Choose a new password with a reset link", S.Reset, (r, b) => auth.resetPassword(b, r.meta));
open("POST", "/auth/accept-invite", "Accept an invitation and sign in", S.AcceptInvite, async (r, b) => signedIn(await auth.acceptInvite(b, r.meta)));
routes.push({ method: "POST", path: "/auth/password", summary: "Change your own password", public: false, body: S.ChangePassword, run: (r, b, u) => auth.changePassword(u, b, r.token!, r.meta) });
user("GET", "/auth/me", "The signed-in user and their accounts", undefined, async (c) => ({ user: c.user, accounts: await T.workspaces(c.tx, c.user.id) }));

// ---- platform and agencies
user("GET", "/platform/dashboard", "Platform totals and revenue", undefined, (c) => B.platformDashboard(c.tx));
user("GET", "/agencies", "List agencies", undefined, (c, r) => T.agencies(c.tx, r.query.get("q") ?? ""));
user("POST", "/agencies", "Create an agency, start its plan and invite its admin", S.NewAgency, (c, _r, b) => T.createAgency(c, b));
user("GET", "/agencies/:id", "Get an agency", undefined, (c, r) => T.agency(c.tx, r.params.id!));
user("PATCH", "/agencies/:id", "Edit, suspend or activate an agency", S.EditAgency, (c, r, b) => T.editAgency(c, r.params.id!, b));
user("GET", "/agencies/:id/dashboard", "Agency totals and revenue", undefined, (c, r) => B.agencyDashboard(c.tx, r.params.id!));

// ---- sign-up requests
open("POST", "/signup-requests", "Ask for an agency account", S.SignUp, (r, b) => U.request(b, r.meta.ip, r.req.headers.get("host")));
user("GET", "/signup-requests", "List sign-up requests, waiting ones first", undefined, (c) => U.list(c.tx));
user("POST", "/signup-requests/:id/approve", "Approve a request: create the agency, start its plan and invite its admin", S.NewAgency, (c, r, b) => U.approve(c, r.params.id!, b));
user("PATCH", "/signup-requests/:id", "Decline a request, or move it back to waiting", S.SignUpStatus, (c, r, b) => U.setStatus(c, r.params.id!, b.status));
user("DELETE", "/signup-requests/:id", "Delete an answered request and the details in it", undefined, (c, r) => U.remove(c, r.params.id!));

// ---- customers
user("GET", "/agencies/:id/customers", "List an agency's customers", undefined, (c, r) => T.customers(c.tx, r.params.id!, r.query.get("q") ?? "", Math.min(Math.max(parseInt(r.query.get("page") ?? "1") || 1, 1), 10000)));
user("POST", "/agencies/:id/customers", "Create a customer", S.NewCustomer, (c, r, b) => T.createCustomer(c, r.params.id!, b));
user("GET", "/customers/:id", "Get a customer", undefined, (c, r) => T.customer(c.tx, r.params.id!));
user("PATCH", "/customers/:id", "Edit, suspend or activate a customer", S.EditCustomer, (c, r, b) => T.editCustomer(c, r.params.id!, b));

// ---- team
user("GET", "/orgs/:id/team", "List members and open invitations", undefined, (c, r) => T.team(c.tx, r.params.id!));
user("POST", "/orgs/:id/invitations", "Invite someone", S.Invite, async (c, r, b) => { await limit("invite", c.user.id, 50, 3600); return T.invite(c, r.params.id!, b); });
user("DELETE", "/invitations/:id", "Withdraw an invitation", undefined, (c, r) => T.revokeInvite(c, r.params.id!));
user("PATCH", "/memberships/:id", "Change a member's role", S.EditMember, (c, r, b) => T.editMember(c, r.params.id!, b));
user("DELETE", "/memberships/:id", "Remove a member", undefined, (c, r) => T.removeMember(c, r.params.id!));

// ---- plans and subscriptions
user("GET", "/orgs/:id/plans", "List the plans an account sells", undefined, (c, r) => B.plans(c.tx, r.params.id!));
user("POST", "/orgs/:id/plans", "Create a plan", S.NewPlan, (c, r, b) => B.createPlan(c, r.params.id!, b));
user("PATCH", "/plans/:id", "Edit or retire a plan. Existing subscribers keep their price", S.EditPlan, (c, r, b) => B.editPlan(c, r.params.id!, b));
user("PUT", "/orgs/:id/subscription", "Start a subscription or change its plan", S.AssignPlan, (c, r, b) => B.assignPlan(c, r.params.id!, b));
user("POST", "/subscriptions/:id/cancel", "Cancel now or at the period end", S.CancelSubscription, (c, r, b) => B.cancelSubscription(c, r.params.id!, b.atPeriodEnd));
user("POST", "/subscriptions/:id/payments", "Record a payment received outside a gateway", S.OfflinePayment, (c, r, b) => B.recordPayment(c, r.params.id!, b));

// ---- invoices, credit and usage
user("GET", "/orgs/:id/invoices", "Invoices an account received, or with ?as=seller the ones it issued", undefined, (c, r) => I.invoices(c.tx, r.params.id!, r.query.get("as") === "seller"));
user("GET", "/invoices/:id", "Get an invoice", undefined, (c, r) => I.invoice(c.tx, r.params.id!));
user("POST", "/invoices/:id/pay", "Get a payment page for an open invoice", undefined, async (c, r) => { await limit("pay", c.user.id, 30, 3600); return I.payOnline(c, r.params.id!); });
user("POST", "/invoices/:id/payments", "Record a payment received outside a gateway", S.InvoicePayment, (c, r, b) => B.payInvoiceOffline(c, r.params.id!, b));
user("POST", "/invoices/:id/void", "Cancel an unpaid usage or credit invoice", S.VoidInvoice, (c, r, b) => I.voidInvoice(c, r.params.id!, b.reason));
user("GET", "/orgs/:id/credit", "Prepaid credit and its history", undefined, (c, r) => I.credit(c.tx, r.params.id!));
user("POST", "/orgs/:id/credit", "Ask to buy prepaid credit. Returns an invoice to pay", S.BuyCredit, (c, r, b) => I.buyCredit(c, r.params.id!, b.amountMinor));
user("PUT", "/orgs/:id/credit", "Set when to warn about low credit", S.CreditSettings, (c, r, b) => I.creditSettings(c, r.params.id!, b.lowBalanceMinor));
user("GET", "/orgs/:id/usage", "Usage and charges for a month (?month=2027-01)", undefined, (c, r) => I.usage(c.tx, r.params.id!, r.query.get("month")));
user("GET", "/orgs/:id/usage.csv", "Daily usage for a month as CSV", undefined, async (c, r) => {
  const u = await I.usage(c.tx, r.params.id!, r.query.get("month"));
  return new Response(I.usageCsv(u), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="usage-${u.month}.csv"` } });
});
user("GET", "/agencies/:id/usage-by-customer", "Each customer's usage, charges and payments for a month", undefined, (c, r) => I.usageByCustomer(c.tx, r.params.id!, r.query.get("month")));
user("GET", "/platform/usage", "Each agency's usage and what it cost the platform", undefined, (c, r) => I.platformUsage(c.tx, r.query.get("month")));
user("GET", "/orgs/:id/billing-profile", "Name, address and tax details for invoices", undefined, (c, r) => I.profile(c.tx, r.params.id!));
user("PUT", "/orgs/:id/billing-profile", "Save invoice details", S.BillingProfile, (c, r, b) => I.saveProfile(c, r.params.id!, b));
user("GET", "/orgs/:id/gateway", "The connected payment gateway, without its secrets", undefined, (c, r) => I.gateway(c.tx, r.params.id!));
user("PUT", "/orgs/:id/gateway", "Connect Razorpay", S.Gateway, async (c, r, b) => { await limit("gateway", c.user.id, 20, 3600); return I.saveGateway(c, r.params.id!, b); });
user("DELETE", "/orgs/:id/gateway", "Disconnect the payment gateway", undefined, (c, r) => I.removeGateway(c, r.params.id!));
open("POST", "/webhooks/razorpay/:id", "Razorpay calls this. Signed with the seller's webhook secret", undefined, async (r) => I.receiveWebhook(r.params.id!, r.req.headers, (await readBody(r.req, 200_000)).toString("utf8")));

// ---- domains
user("GET", "/orgs/:id/domains", "An agency's web addresses and the DNS records they need", undefined, (c, r) => D.domains(c.tx, r.params.id!));
user("POST", "/orgs/:id/domains", "Add a web address", S.NewDomain, (c, r, b) => D.addDomain(c, r.params.id!, b));
user("POST", "/domains/:id/check", "Check the DNS records now", undefined, async (c, r) => { await limit("dns", c.user.id, 60, 3600); return D.verifyDomain(c, r.params.id!); });
user("DELETE", "/domains/:id", "Remove a web address", undefined, (c, r) => D.removeDomain(c, r.params.id!));
open("GET", "/proxy/allowed", "Caddy asks this before it gets a certificate", undefined, async (r) => {
  if ((await D.hostBrand(r.query.get("domain")))?.kind !== "agency") throw notFound("That domain");
});
open("GET", "/proxy/traefik", "Traefik reads agency domains here. Needs the x-config-token header", undefined, async (r) => {
  const want = config().DOMAIN_CONFIG_TOKEN, got = r.req.headers.get("x-config-token") ?? "";
  if (!want || !timingSafeEqual(tokenHash(want), tokenHash(got))) throw notFound("That address");
  return D.traefikConfig();
});
routes.find((r) => r.path === "/webhooks/razorpay/:id")!.external = true;

// ---- branding and audit
user("GET", "/orgs/:id/branding", "Get branding", undefined, (c, r) => T.branding(c.tx, r.params.id!));
user("PUT", "/orgs/:id/branding", "Save branding", S.Branding, (c, r, b) => T.saveBranding(c, r.params.id!, b));
user("PUT", "/orgs/:id/branding/:kind", "Upload a logo or favicon as the raw request body", undefined, async (c, r) => {
  const kind = r.params.kind;
  if (kind !== "logo" && kind !== "favicon") throw notFound();
  await T.saveAsset(c, r.params.id!, kind, await readBody(r.req, 524288));
});
open("GET", "/brand/:id/:kind", "A public logo or favicon", undefined, async (r) => {
  if (!z.uuid().safeParse(r.params.id).success) throw notFound();
  const a = await asPublic((tx) => tx.one("select * from app.public_brand_asset($1,$2)", [r.params.id, r.params.kind]));
  if (!a) throw notFound("That image");
  return new Response(new Uint8Array(a.bytes), { headers: { "content-type": a.mime, "cache-control": "public, max-age=86400", "content-security-policy": "default-src 'none'", "x-content-type-options": "nosniff" } });
});
// ---- AI providers
user("GET", "/orgs/:id/providers", "List an account's AI providers and models. Keys are never returned", undefined, (c, r) => P.list(c.tx, r.params.id!));
custom("POST", "/orgs/:id/providers", "Connect an AI provider. The key is checked first, then stored encrypted", S.NewProvider, (r, b, u) => P.create(u, r.meta.ip, r.params.id!, b));
custom("PATCH", "/providers/:id", "Turn a provider on or off, share it, or replace its key", S.EditProvider, (r, b, u) => P.edit(u, r.meta.ip, r.params.id!, b));
user("DELETE", "/providers/:id", "Remove a provider and its key", undefined, (c, r) => P.remove(c, r.params.id!));
user("POST", "/providers/:id/models", "Add a model", S.NewModel, (c, r, b) => P.addModel(c, r.params.id!, b));
user("PATCH", "/models/:id", "Turn a model on or off, or change its price", S.EditModel, (c, r, b) => P.editModel(c, r.params.id!, b));
user("DELETE", "/models/:id", "Remove a model", undefined, (c, r) => P.removeModel(c, r.params.id!));
user("GET", "/orgs/:id/models", "List the models a customer's agents can use", undefined, (c, r) => P.usable(c.tx, r.params.id!));

// ---- agents
user("GET", "/orgs/:id/agents", "List a customer's agents", undefined, (c, r) => A.list(c.tx, r.params.id!));
user("POST", "/orgs/:id/agents", "Create an agent from a type's starting instructions", S.NewAgent, (c, r, b) => A.create(c, r.params.id!, b));
user("GET", "/agents/:id", "Get an agent's draft and versions", undefined, (c, r) => A.get(c.tx, r.params.id!));
user("PATCH", "/agents/:id", "Save the draft, rename, pause or resume", S.EditAgent, (c, r, b) => A.edit(c, r.params.id!, b));
user("DELETE", "/agents/:id", "Delete an agent", undefined, (c, r) => A.remove(c, r.params.id!));
user("POST", "/agents/:id/publish", "Publish the draft as a new version", undefined, (c, r) => A.publish(c, r.params.id!));
user("POST", "/agents/:id/versions/:version/restore", "Copy a version back into the draft", undefined, (c, r) => A.restore(c, r.params.id!, r.params.version!));
custom("POST", "/agents/:id/test", "Try the draft or a version. Streams server-sent events: text, then done with the full result", S.TestAgent, async (r, b, u) => {
  await limit("playground", u.id, 200, 3600);
  const org = await asUser(u.id, async (tx) => { const a = await A.get(tx, r.params.id!); await T.need(tx, a.org_id, "agents.write"); if (b.versionId && !a.versions.some((v) => v.id === b.versionId)) throw notFound("That version"); return a.org_id; });
  const gone = new AbortController(), enc = new TextEncoder();
  const it = streamAgent({ orgId: org, agentId: r.params.id!, conversationId: null, messageId: crypto.randomUUID(), channel: "playground", history: b.messages, draft: !b.versionId, versionId: b.versionId, trace: true, signal: AbortSignal.any([gone.signal, r.req.signal]) });
  return new Response(new ReadableStream({
    async pull(ctl) {
      const send = (x: object) => ctl.enqueue(enc.encode(`data: ${JSON.stringify(x)}\n\n`));
      try {
        const n = await it.next();
        if (!n.done) return send(n.value);
        // What a reply cost the platform is not the customer's to see.
        const usage = n.value.usage && { ...n.value.usage, costUsdMicros: undefined };
        send({ type: "done", result: { ...n.value, usage } });
      } catch (e) { console.error(JSON.stringify({ level: "error", msg: "playground", error: (e as Error).stack })); send({ type: "error", message: "Something went wrong on our side. Try again." }); }
      ctl.close();
    },
    // Keep reading after an abort, so that the runner can finish its own bookkeeping.
    async cancel() { gone.abort(); try { while (!(await it.next()).done); } catch { /* already logged */ } },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
});

// ---- knowledge
user("GET", "/orgs/:id/knowledge", "List a customer's knowledge bases", undefined, (c, r) => K.list(c.tx, r.params.id!));
user("POST", "/orgs/:id/knowledge", "Create a knowledge base", S.NewKnowledge, (c, r, b) => K.create(c, r.params.id!, b));
user("GET", "/knowledge/:id", "Get a knowledge base and the state of its documents", undefined, (c, r) => K.get(c.tx, r.params.id!));
user("PATCH", "/knowledge/:id", "Rename a knowledge base", S.NewKnowledge, (c, r, b) => K.rename(c, r.params.id!, b));
user("DELETE", "/knowledge/:id", "Delete a knowledge base and its documents", undefined, (c, r) => K.remove(c, r.params.id!));
user("POST", "/knowledge/:id/text", "Add typed text", S.NewText, (c, r, b) => K.addText(c, r.params.id!, b));
user("POST", "/knowledge/:id/pages", "Add a web page, a website or a sitemap", S.NewPages, (c, r, b) => K.addPages(c, r.params.id!, b));
custom("PUT", "/knowledge/:id/files", "Upload a document as the raw request body, up to 10 MB. Give its name in ?name=", undefined, async (r, _b, u) => {
  await limit("upload", u.id, 300, 3600);
  await asUser(u.id, (tx) => K.get(tx, r.params.id!)); // refuse before reading a large body
  const bytes = await readBody(r.req, K.MAX_FILE, "Use a file under 10 MB.");
  return T.inTx(u, r.meta.ip, (c) => K.addFile(c, r.params.id!, r.query.get("name") ?? "", bytes));
});
custom("POST", "/knowledge/:id/search", "See what an agent would find for a question", S.SearchKnowledge, (r, b, u) => K.test(u, r.params.id!, b.q));
user("POST", "/documents/:id/reprocess", "Read a document or website again", undefined, (c, r) => K.reprocess(c, r.params.id!));
user("DELETE", "/documents/:id", "Delete a document. Agents stop using it at once", undefined, (c, r) => K.removeDocument(c, r.params.id!));

user("GET", "/orgs/:id/audit", "Audit log, newest first", undefined, (c, r) => {
  const before = r.query.get("before") ?? undefined;
  if (before && !z.iso.datetime().safeParse(before).success) throw new ApiError(422, "invalid", "before must be a timestamp.");
  return T.auditLog(c.tx, r.params.id!, before);
});
chatRoutes(open, user, readBody);
channelRoutes(open, user, custom, readBody);
routes.find((r) => r.method === "POST" && r.path === "/webhooks/whatsapp/:id")!.external = true;
voiceRoutes(user);
crmRoutes(user);
workflowRoutes(open, user, readBody);
routes.find((r) => r.path === "/hooks/:token")!.external = true;
open("GET", "/health", "Database and Redis check", undefined, async () => {
  try { await Promise.all([asPublic((tx) => tx.q("select 1")), asAuth((tx) => tx.q("select 1")), redis().ping()]); return { ok: true }; }
  catch { throw new ApiError(503, "unhealthy", "A dependency is down."); }
});

const compiled = routes.map((r) => ({ ...r, parts: r.path.slice(1).split("/") }));
function match(method: string, path: string) {
  const parts = path.split("/").filter(Boolean);
  let seen = false;
  // Literal segments win over parameters, whatever order routes were declared in.
  const hits = compiled.filter((r) => r.parts.length === parts.length && r.parts.every((p, i) => p[0] === ":" || p === parts[i]));
  for (const r of hits.sort((a, b) => a.parts.filter((p) => p[0] === ":").length - b.parts.filter((p) => p[0] === ":").length)) {
    seen = true;
    if (r.method === method) return { route: r, params: Object.fromEntries(r.parts.flatMap((p, i) => (p[0] === ":" ? [[p.slice(1), decodeURIComponent(parts[i]!)]] : []))) };
  }
  throw seen ? new ApiError(405, "method", "That method isn't supported here.") : notFound("That address");
}

async function readBody(req: Request, max: number, tooBig = "That is too large."): Promise<Buffer> {
  const chunks: Uint8Array[] = []; let n = 0;
  for await (const c of (req.body ?? []) as unknown as AsyncIterable<Uint8Array>) { if ((n += c.length) > max) throw new ApiError(413, "too_large", tooBig); chunks.push(c); }
  return Buffer.concat(chunks);
}
/** The last hop is the one our own proxy added. Anything before it can be forged. */
export function clientIp(h: Headers) { return h.get(config().CLIENT_IP_HEADER)?.split(",").at(-1)?.trim().slice(0, 45) || "unknown"; }
export function sessionToken(h: Headers) {
  const n = cookieName() + "=";
  return h.get("cookie")?.split(";").map((c) => c.trim()).find((c) => c.startsWith(n))?.slice(n.length);
}
/** Cookies are SameSite=Lax. Changes must also come from a page on this same host. */
function sameOrigin(req: Request) {
  const o = req.headers.get("origin"), host = req.headers.get("host") ?? new URL(req.url).host;
  try { return !!o && new URL(o).host === host; } catch { return false; }
}

/** The whole REST API as one function of Request to Response, so tests can call it without a server. */
export async function handle(req: Request): Promise<Response> {
  const started = Date.now(), url = new URL(req.url), id = crypto.randomUUID();
  const path = url.pathname.replace(/^\/api\/v1/, ""), shown = path.replace(/^\/hooks\/.*/, "/hooks/…"); // that address holds a secret
  let res: Response, userId: string | undefined;
  try {
    // An unknown address is reported the same way as before, so matching first reveals nothing new.
    const found = (() => { try { return match(req.method, path); } catch (e) { return e as ApiError; } })();
    if (req.method !== "GET" && !(!(found instanceof ApiError) && found.route.external) && !sameOrigin(req)) throw new ApiError(403, "bad_origin", "This request didn't come from the app.");
    if (found instanceof ApiError) throw found;
    const { route, params } = found;
    const token = sessionToken(req.headers);
    const r: Req = { params, query: url.searchParams, token, req, meta: { ip: clientIp(req.headers), userAgent: req.headers.get("user-agent") ?? "" } };
    let u: auth.User | null = null;
    if (!route.public) {
      u = await auth.resolveSession(token);
      if (!u) throw new ApiError(401, "signed_out", "Sign in to continue.");
      userId = u.id;
      if (params.id && !z.uuid().safeParse(params.id).success) throw notFound();
    }
    let body: unknown;
    if (route.body) {
      let raw: unknown;
      try { raw = JSON.parse((await readBody(req, 500_000)).toString("utf8")); } catch (e) { throw e instanceof ApiError ? e : new ApiError(400, "bad_json", "The request isn't valid JSON."); }
      const p = route.body.safeParse(raw);
      if (!p.success) throw new ApiError(422, "invalid", p.error.issues[0]!.message, Object.fromEntries(p.error.issues.map((i) => [i.path.join("."), i.message]).reverse()));
      body = p.data;
    }
    const out = await route.run(r, body, u!);
    res = out instanceof Response ? out : Response.json(out ?? { ok: true });
  } catch (e) {
    const err = e instanceof ApiError ? e : fromDb(e);
    if (!err) console.error(JSON.stringify({ level: "error", id, path: shown, error: (e as Error)?.stack ?? String(e) }));
    const x = err ?? new ApiError(500, "internal", "Something went wrong on our side. Try again.");
    res = Response.json({ error: { code: x.code, message: x.message, fields: x.fields, requestId: id } }, { status: x.status });
  }
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "no-store");
  res.headers.set("x-request-id", id);
  if (path !== "/health") console.log(JSON.stringify({ level: "info", id, method: req.method, path: shown, status: res.status, ms: Date.now() - started, userId }));
  return res;
}

/** Generated from the same table that serves requests, so the document can't drift from the API. */
export function openapi() {
  const paths: Record<string, any> = {};
  for (const r of routes) {
    const p = r.path.replace(/:(\w+)/g, "{$1}");
    (paths[p] ??= {})[r.method.toLowerCase()] = {
      summary: r.summary, ...(r.public ? { security: [] } : {}),
      parameters: [...r.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })),
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: z.toJSONSchema(r.body, { io: "input" }) } } } } : {}),
      responses: { 200: { description: "Success" }, default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
    };
  }
  return { openapi: "3.1.0", info: { title: "Platform API", version: "1.0.0" }, servers: [{ url: "/api/v1" }], security: [{ session: [] }], paths,
    components: { securitySchemes: { session: { type: "apiKey", in: "cookie", name: "__Host-aos" } },
      schemas: { Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, fields: { type: "object" }, requestId: { type: "string" } } } } } } } };
}
