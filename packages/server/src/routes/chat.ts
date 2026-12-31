import { asPublic, asVisitor } from "../db";
import { ApiError, notFound } from "../errors";
import { eventStream, orgChannel, visitorChannel } from "../events";
import { limit } from "../ratelimit";
import type { Open, Req, SignedIn } from "../api";
import * as S from "../shared";
import * as C from "../services/conversations";
import * as W from "../services/widget";
import { need } from "../services/tenants";

const point = (v: string | null) => { if (v === null) return undefined; if (!/^\d{1,15}$/.test(v)) throw new ApiError(422, "invalid", "That position isn't valid."); return Number(v); };
const range = (r: Req): C.Range => ({ after: point(r.query.get("after")), before: point(r.query.get("before")) });
const visit = (r: Req) => W.visit(r.params.id!, r.req.headers.get("authorization"));
const locked = { "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" };
function fileResponse(f: { name: string; mime: string; bytes: Buffer } | undefined) {
  if (!f) throw notFound("That file");
  return new Response(new Uint8Array(f.bytes), { headers: { ...locked, "content-type": f.mime, "cache-control": "private, max-age=3600", "content-disposition": `${f.mime === "application/pdf" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
}

export function chatRoutes(open: Open, user: SignedIn, readBody: (req: Request, max: number) => Promise<Buffer>) {
  // ---- website visitors. The token from "Start a chat" goes in the Authorization header.
  open("GET", "/widget/:id/config", "Public settings of a website chat", undefined, async (r) => {
    // Readable from any site, so the button's script can say why it isn't showing. A refusal holds no settings.
    const origin = r.req.headers.get("origin"), headers = { "access-control-allow-origin": origin ?? "*", vary: "origin" };
    try { return Response.json(await W.configFor(r.params.id!, origin), { headers: { ...headers, "cache-control": "public, max-age=60" } }); }
    catch (e) { if (e instanceof ApiError) return Response.json({ error: { code: e.code, message: e.message } }, { status: e.status, headers }); throw e; }
  });
  open("GET", "/widget/:id/avatar", "Picture shown in a website chat", undefined, async (r) => {
    if (!(await W.liveWidget(r.params.id!))) throw notFound("That image");
    const a = await asPublic((tx) => tx.one("select * from app.public_widget_avatar($1)", [r.params.id]));
    if (!a) throw notFound("That image");
    return new Response(new Uint8Array(a.bytes), { headers: { ...locked, "content-type": a.mime, "cache-control": "public, max-age=86400" } });
  });
  open("POST", "/widget/:id/visitors", "Start a chat as a new visitor", S.NewVisitor, (r, b) => W.startVisitor(r.params.id!, b, r.meta.ip));
  open("GET", "/widget/:id/messages", "The visitor's messages, by ?after or ?before", undefined, async (r) => W.visitorMessages(await visit(r), range(r)));
  open("POST", "/widget/:id/messages", "Send a message as the visitor", S.ChatMessage, async (r, b) => W.visitorSays(await visit(r), b, r.meta.ip));
  open("POST", "/widget/:id/files", "Send a file as the raw request body, with ?name and ?clientId", undefined, async (r) => {
    const v = await visit(r);
    return W.visitorFile(v, r.query.get("name") ?? "", r.query.get("clientId") ?? "", await readBody(r.req, 5242880), r.meta.ip);
  });
  open("GET", "/widget/:id/files/:file", "A file from the visitor's own chat", undefined, async (r) => {
    const v = await visit(r);
    if (!S.TakeOver.safeParse({ from: r.params.file }).success) throw notFound("That file");
    return fileResponse(await asVisitor(W.who(v), (tx) => C.readFile(tx, r.params.file!)));
  });
  open("POST", "/widget/:id/person", "Ask for a person", undefined, async (r) => W.visitorAsksForPerson(await visit(r)));
  open("GET", "/widget/:id/events", "Live updates for the visitor", undefined, async (r) => { const v = await visit(r); await limit("chat-stream", v.id, 60, 300); return eventStream(visitorChannel(v.id), r.req.signal); });

  // ---- website chat settings
  user("GET", "/orgs/:id/widgets", "A customer's agents and whether each is live on a website", undefined, (c, r) => W.widgets(c.tx, r.params.id!));
  user("GET", "/agents/:id/widget", "Website chat settings and install script", undefined, (c, r) => W.settings(c.tx, r.params.id!));
  user("PUT", "/agents/:id/widget", "Save website chat settings", S.WidgetSettings, (c, r, b) => W.saveSettings(c, r.params.id!, b));
  user("PUT", "/agents/:id/widget/avatar", "Upload the chat's picture as the raw request body", undefined, async (c, r) => W.saveAvatar(c, r.params.id!, await readBody(r.req, 524288)));

  // ---- inbox
  user("GET", "/orgs/:id/conversations", "The inbox: ?view, ?q and ?page", undefined, (c, r) => {
    const v = r.query.get("view") ?? "open";
    if (!C.isView(v)) throw new ApiError(422, "invalid", "That view doesn't exist.");
    return C.inbox(c, r.params.id!, v, r.query.get("q") ?? "", Math.min(Math.max(parseInt(r.query.get("page") ?? "1") || 1, 1), 10000));
  });
  user("GET", "/orgs/:id/conversations/events", "Live updates for the inbox", undefined, async (c, r) => { await need(c.tx, r.params.id!, "agents.read", "customer"); return eventStream(orgChannel(r.params.id!), r.req.signal); });
  user("GET", "/conversations/:id", "A chat's details, notes and team", undefined, (c, r) => C.conversation(c, r.params.id!));
  user("PATCH", "/conversations/:id", "Set the priority, or assign the chat to someone", S.EditConversation, (c, r, b) => C.editConversation(c, r.params.id!, b));
  user("DELETE", "/conversations/:id", "Delete a chat for good", undefined, (c, r) => C.removeConversation(c, r.params.id!));
  user("GET", "/conversations/:id/messages", "A chat's messages, by ?after or ?before", undefined, (c, r) => C.messages(c, r.params.id!, range(r)));
  user("POST", "/conversations/:id/messages", "Reply as a person", S.ChatMessage, (c, r, b) => C.sendReply(c, r.params.id!, b));
  user("POST", "/conversations/:id/take-over", "Take the chat over from the AI", S.TakeOver, (c, r, b) => C.takeOver(c, r.params.id!, b.from));
  user("POST", "/conversations/:id/hand-back", "Give the chat back to the AI", undefined, (c, r) => C.handBack(c, r.params.id!));
  user("POST", "/conversations/:id/resolve", "Close the chat", undefined, (c, r) => C.resolve(c, r.params.id!));
  user("POST", "/conversations/:id/notes", "Add a note only the team can see", S.NewNote, (c, r, b) => C.addNote(c, r.params.id!, b.body));
  user("GET", "/conversations/:id/files/:file", "A file from a chat", undefined, async (c, r) => {
    if (!S.TakeOver.safeParse({ from: r.params.file }).success) throw notFound("That file");
    await C.messages(c, r.params.id!, { after: Number.MAX_SAFE_INTEGER });
    return fileResponse(await c.tx.one("select f.name, f.mime, f.bytes from message_files f join messages m on m.id = f.message_id where f.id = $1 and m.conversation_id = $2", [r.params.file, r.params.id]) as any);
  });
}
