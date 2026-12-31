// What a workflow is made of. The screen builds its forms from this list, and the engine runs the same list.
import { z } from "zod";
import { STAGES } from "./shared-crm";

export interface NodeField {
  key: string; label: string; hint?: string; optional?: boolean;
  /** blanks: one value for each blank in the chosen WhatsApp template. template: one line that may hold {{values}}. long: several lines. pairs: rows of a name and a value. rules: conditions. secret: stored encrypted and never shown again. */
  kind: "template" | "long" | "select" | "number" | "check" | "time" | "people" | "person" | "bases" | "model" | "pairs" | "rules" | "url" | "secret" | "zone" | "template_id" | "mailbox" | "blanks";
  options?: [string, string][]; min?: number; max?: number; maxLength?: number; start?: unknown;
  /** Shown and checked only when another setting has one of these values. */
  when?: [string, string[]];
}
export interface NodeSpec {
  label: string; group: "Start" | "AI" | "Talk" | "CRM" | "Flow" | "Connect"; about: string; fields: NodeField[];
  /** Exits, in order. A step that can fail also has "failed", which is optional to connect. */
  ports: [string, string][];
  /** What later steps can use, with a label for the picker. */
  gives: [string, string][];
  /** Reaches outside, so it can fail for a moment and is worth trying again. */
  outside?: boolean;
  /** For starts: example data for a test. */
  sample?: Record<string, unknown>;
}
const next: [string, string][] = [["next", "Then"]];
const stages = Object.entries(STAGES) as [string, string][];
const units: [string, string][] = [["minutes", "minutes"], ["hours", "hours"], ["days", "days"]];
const chat = { conversationId: "", messageId: "", channel: "widget" };

export const NODES = {
  // ---- starts
  "start.message": { label: "Message arrives", group: "Start", about: "Someone writes in a website, WhatsApp or email chat.", ports: next, gives: [["text", "Their message"], ["channel", "Channel"]], sample: { ...chat, text: "Hi, what does a site visit cost?", first: true },
    fields: [{ key: "channel", label: "Where", kind: "select", start: "any", options: [["any", "Any channel"], ["widget", "Website chat"], ["whatsapp", "WhatsApp"], ["email", "Email"]] }, { key: "which", label: "Which messages", kind: "select", start: "first", options: [["first", "The first in each chat"], ["every", "Every message"]] }] },
  "start.chat_finished": { label: "Chat goes quiet", group: "Start", about: "Ten minutes after the last message, or when someone closes the chat.", ports: next, gives: [["text", "The whole chat"], ["channel", "Channel"]], sample: { ...chat, text: "Visitor: I want a 2-bedroom flat in Pune, about 80 lakh.\nAssistant: When do you plan to move?\nVisitor: In March." },
    fields: [{ key: "channel", label: "Where", kind: "select", start: "any", options: [["any", "Any channel"], ["widget", "Website chat"], ["whatsapp", "WhatsApp"], ["email", "Email"], ["voice", "Phone call"]] }] },
  "start.call": { label: "Call ends", group: "Start", about: "An AI phone call finishes.", ports: next, gives: [["phone", "Their number"], ["direction", "inbound or outbound"], ["outcome", "Outcome"], ["seconds", "Length in seconds"]], sample: { callId: "", conversationId: "", phone: "+919800000000", direction: "inbound", outcome: "answered", seconds: 95 }, fields: [] },
  "start.lead": { label: "Lead is added", group: "Start", about: "A new lead appears, by hand or automatically.", ports: next, gives: [["stage", "Stage"], ["source", "Where it came from"]], sample: { leadId: "", contactId: "", stage: "new", source: "website" }, fields: [] },
  "start.lead_stage": { label: "Lead changes stage", group: "Start", about: "A lead moves in the pipeline.", ports: next, gives: [["stage", "New stage"], ["from", "Stage before"]], sample: { leadId: "", contactId: "", stage: "qualified", from: "new" },
    fields: [{ key: "stage", label: "Moves to", kind: "select", start: "any", options: [["any", "Any stage"], ...stages] }] },
  "start.appointment": { label: "Appointment is booked", group: "Start", about: "An appointment is booked or moved. If it is cancelled, waiting steps stop.", ports: next, gives: [["title", "What it's for"], ["startsAt", "Start time"], ["place", "Place"]], sample: { appointmentId: "", contactId: "", title: "Site visit", startsAt: "2030-01-15T05:30:00Z", place: "Baner office" }, fields: [] },
  "start.schedule": { label: "On a schedule", group: "Start", about: "Every hour, day, week or month.", ports: next, gives: [["at", "Time it ran"]], sample: { at: "2030-01-15T03:30:00Z" },
    fields: [{ key: "every", label: "Every", kind: "select", start: "day", options: [["hour", "Hour"], ["day", "Day"], ["week", "Week"], ["month", "Month"]] }, { key: "weekday", label: "On", kind: "select", start: "Mon", when: ["every", ["week"]], options: [["Mon", "Monday"], ["Tue", "Tuesday"], ["Wed", "Wednesday"], ["Thu", "Thursday"], ["Fri", "Friday"], ["Sat", "Saturday"], ["Sun", "Sunday"]] },
      { key: "monthday", label: "Day of the month", kind: "number", start: 1, min: 1, max: 31, when: ["every", ["month"]] }, { key: "time", label: "At", kind: "time", start: "09:00", when: ["every", ["day", "week", "month"]] }, { key: "timezone", label: "Time zone", kind: "zone", start: "Asia/Kolkata" }] },
  "start.webhook": { label: "Webhook is called", group: "Start", about: "Another system, such as a website form or n8n, sends data to a private address.", ports: next, gives: [["body", "All the data"]], sample: { body: { name: "Asha Rao", phone: "9800000000", message: "Please call me" } }, fields: [] },

  // ---- AI
  ai: { label: "Ask AI", group: "AI", about: "The AI writes, sorts or picks out details. Each run counts as one AI message.", outside: true, ports: next, gives: [["text", "Answer"]],
    fields: [{ key: "prompt", label: "What should it do?", kind: "long", maxLength: 8000, hint: "Say it as you would to a colleague. Put in values from earlier steps." },
      { key: "answer", label: "Answer as", kind: "select", start: "text", options: [["text", "Text"], ["choice", "One of a few choices"], ["details", "Separate details"]] },
      { key: "choices", label: "Choices", kind: "template", when: ["answer", ["choice"]], hint: "With commas between them, like: hot, warm, cold" },
      { key: "details", label: "Details to find", kind: "pairs", when: ["answer", ["details"]], hint: "A short name, and what it means. Leave out what the text doesn't say." },
      { key: "bases", label: "Knowledge it may use", kind: "bases", optional: true, start: [] }, { key: "modelId", label: "AI model", kind: "model", optional: true, start: "" }] },
  search: { label: "Search knowledge", group: "AI", about: "Finds passages in your documents. Uses no AI message.", outside: true, ports: next, gives: [["text", "What was found"], ["found", "How many passages"]],
    fields: [{ key: "question", label: "Look for", kind: "template" }, { key: "bases", label: "Knowledge", kind: "bases", start: [] }] },

  // ---- talk
  reply: { label: "Reply in the chat", group: "Talk", about: "Sends a message in the chat that started this, on the same channel.", ports: next, gives: [["sent", "Whether it was sent"]],
    fields: [{ key: "text", label: "Message", kind: "long", maxLength: 4000 }, { key: "always", label: "Send it even if a person has the chat", kind: "check", start: false }] },
  handoff: { label: "Pass to a person", group: "Talk", about: "Puts the chat in the queue for your team.", ports: next, gives: [], fields: [{ key: "reason", label: "Reason for your team", kind: "template", optional: true }] },
  notify: { label: "Tell the team", group: "Talk", about: "Emails people on your team.", ports: next, gives: [["people", "How many were told"]],
    fields: [{ key: "people", label: "Who", kind: "people", start: [] }, { key: "subject", label: "Subject", kind: "template" }, { key: "text", label: "Message", kind: "long", maxLength: 4000 }] },

  "send.whatsapp": { label: "Send a WhatsApp template", group: "Talk", about: "Writes to someone first, or after 24 hours of silence. Meta charges you for each one. Only write to people who agreed to it.", ports: next, gives: [["sent", "Whether it was sent"]],
    fields: [{ key: "to", label: "Phone number", kind: "template", start: "{{contact.phone}}" }, { key: "templateId", label: "Template", kind: "template_id", start: "", hint: "Templates that Meta has approved. Add them under WhatsApp and email." }, { key: "blanks", label: "Blanks in the template", kind: "blanks", optional: true, start: [] }] },
  "send.email": { label: "Send an email", group: "Talk", about: "Writes to someone from your own mailbox. Their answer arrives in the inbox.", ports: next, gives: [["sent", "Whether it was sent"]],
    fields: [{ key: "mailboxId", label: "From", kind: "mailbox", start: "" }, { key: "to", label: "To", kind: "template", start: "{{contact.email}}" }, { key: "subject", label: "Subject", kind: "template" }, { key: "text", label: "Message", kind: "long", maxLength: 4000 }] },

  // ---- CRM
  "crm.save": { label: "Save a lead", group: "CRM", about: "Finds the contact or adds one, then adds a lead or updates the open one.", ports: next, gives: [["leadId", "Lead"], ["isNew", "Whether the contact is new"]],
    fields: [{ key: "name", label: "Name", kind: "template", optional: true, start: "{{contact.name}}" }, { key: "phone", label: "Phone", kind: "template", optional: true, start: "{{contact.phone}}" }, { key: "email", label: "Email", kind: "template", optional: true, start: "{{contact.email}}" }, { key: "company", label: "Company", kind: "template", optional: true },
      { key: "title", label: "What they want", kind: "template" }, { key: "summary", label: "Summary", kind: "long", optional: true, maxLength: 2000 }, { key: "score", label: "Score, 0 to 100", kind: "template", optional: true }, { key: "tags", label: "Tags", kind: "template", optional: true, hint: "With commas between them." }] },
  "crm.update": { label: "Update the lead", group: "CRM", about: "Changes the lead this run is about.", ports: next, gives: [["changed", "Whether anything changed"]],
    fields: [{ key: "stage", label: "Move to", kind: "select", start: "", optional: true, options: [["", "Leave where it is"], ...stages] }, { key: "score", label: "Score, 0 to 100", kind: "template", optional: true }, { key: "tag", label: "Add tags", kind: "template", optional: true, hint: "With commas between them." }, { key: "note", label: "Add a note", kind: "long", optional: true, maxLength: 4000 }, { key: "ownerId", label: "Give it to", kind: "person", optional: true, start: "" }] },
  "crm.appointment": { label: "Book an appointment", group: "CRM", about: "Books a time with the contact.", ports: next, gives: [["startsAt", "Start time"]],
    fields: [{ key: "title", label: "What it's for", kind: "template" }, { key: "startsAt", label: "When", kind: "template", hint: "A value such as {{trigger.body.when}}, written like 2027-01-15 10:30." }, { key: "timezone", label: "Time zone", kind: "zone", start: "Asia/Kolkata" }, { key: "minutes", label: "Minutes", kind: "number", start: 30, min: 5, max: 1440 }, { key: "place", label: "Place", kind: "template", optional: true }, { key: "personId", label: "With", kind: "person", optional: true, start: "" }] },
  "crm.reminder": { label: "Add a follow-up", group: "CRM", about: "Reminds someone to get back to the contact. They get an email when it is due.", ports: next, gives: [],
    fields: [{ key: "title", label: "What to do", kind: "template" }, { key: "amount", label: "Due in", kind: "number", start: 1, min: 1, max: 365 }, { key: "unit", label: "Unit", kind: "select", start: "days", options: units }, { key: "personId", label: "Who", kind: "person", optional: true, start: "" }] },

  // ---- flow
  if: { label: "Check a condition", group: "Flow", about: "Takes one of two paths.", ports: [["yes", "Yes"], ["no", "No"]], gives: [],
    fields: [{ key: "match", label: "It passes when", kind: "select", start: "all", options: [["all", "All of these are true"], ["any", "Any of these is true"]] }, { key: "rules", label: "Conditions", kind: "rules", start: [{ left: "", op: "is", right: "" }] }] },
  wait: { label: "Wait", group: "Flow", about: "Pauses the run.", ports: next, gives: [],
    fields: [{ key: "mode", label: "Until", kind: "select", start: "for", options: [["for", "Some time has passed"], ["before", "Some time before a date"]] }, { key: "date", label: "Date", kind: "template", start: "{{trigger.startsAt}}", when: ["mode", ["before"]] }, { key: "amount", label: "How long", kind: "number", start: 1, min: 1, max: 365 }, { key: "unit", label: "Unit", kind: "select", start: "hours", options: units }] },
  each: { label: "Repeat for each", group: "Flow", about: "Runs the steps under “Each” once for every item, up to 100, then goes on.", ports: [["each", "Each"], ["done", "When done"]], gives: [["count", "How many items"]],
    fields: [{ key: "list", label: "List", kind: "template", hint: "A list from an earlier step, or text with commas. Use {{item}} in the steps that repeat." }] },
  approval: { label: "Ask for approval", group: "Flow", about: "Stops until someone with permission says yes. Use it before refunds, discounts and promises.", ports: [["approved", "Approved"], ["refused", "Refused or no answer"]], gives: [["decision", "Decision"], ["note", "Their note"]],
    fields: [{ key: "title", label: "What needs approval", kind: "template" }, { key: "details", label: "Details for the person who decides", kind: "long", optional: true, maxLength: 4000 }, { key: "hours", label: "Give up after (hours)", kind: "number", start: 24, min: 1, max: 720 }] },

  // ---- connect
  http: { label: "Call another system", group: "Connect", about: "Sends a request to an API or an n8n webhook.", outside: true, ports: next, gives: [["status", "Status code"], ["body", "What it answered"]],
    fields: [{ key: "method", label: "Method", kind: "select", start: "POST", options: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => [m, m] as [string, string]) }, { key: "url", label: "Address", kind: "url", hint: "It must start with https://. The site's name can't hold {{values}}, but the rest can." },
      { key: "fields", label: "Data to send", kind: "pairs", optional: true, start: [], when: ["method", ["POST", "PUT", "PATCH"]], hint: "Sent as JSON." }, { key: "header", label: "Header for the key", kind: "template", optional: true, hint: "For example Authorization." }, { key: "secret", label: "Key", kind: "secret", optional: true, hint: "Stored encrypted. You can replace it but not read it." }] },
} as const satisfies Record<string, NodeSpec>;
export type NodeType = keyof typeof NODES;
export const spec = (t: string): NodeSpec | undefined => (Object.hasOwn(NODES, t) ? NODES[t as NodeType] : undefined);
export const isStart = (t: string) => t.startsWith("start.");
/** Steps that can fail in a normal day. They have a "failed" exit too. */
export const canFail = (t: string) => !isStart(t) && !["if", "wait", "each", "approval"].includes(t);
export const portsOf = (t: string): [string, string][] => [...(spec(t)?.ports ?? []), ...(canFail(t) ? [["failed", "If it fails"] as [string, string]] : [])];
export const givesOf = (n: { type: string; config: Record<string, unknown> }): [string, string][] =>
  n.type === "ai" && n.config.answer === "details" ? (Array.isArray(n.config.details) ? n.config.details : []).filter((d: any) => d?.name).map((d: any) => [d.name, d.name]) : n.type === "ai" && n.config.answer === "choice" ? [["text", "Choice"]] : spec(n.type)?.gives ?? [];
export const fieldOn = (f: NodeField, config: Record<string, unknown>) => !f.when || f.when[1].includes(String(config[f.when[0]] ?? ""));
export const OPS = { is: "is", is_not: "is not", contains: "contains", lacks: "doesn't contain", more: "is more than", less: "is less than", filled: "has a value", empty: "is empty" } as const;

export const NODE_ID = /^[a-z][a-z0-9_]{0,30}$/;
const reserved = ["trigger", "contact", "item", "lead"];
const pair = z.object({ name: z.string().max(200), value: z.string().max(4000) }), rule = z.object({ left: z.string().max(1000), op: z.enum(Object.keys(OPS) as [keyof typeof OPS, ...(keyof typeof OPS)[]]), right: z.string().max(1000) });
const value = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null(), z.array(z.union([z.string().max(200), pair, rule])).max(50)]);
const node = z.object({ id: z.string().regex(NODE_ID), type: z.enum(Object.keys(NODES) as [NodeType, ...NodeType[]]), name: z.string().trim().max(80).optional(), x: z.number().min(-1e5).max(1e5), y: z.number().min(-1e5).max(1e5), config: z.record(z.string().max(40), value), /** Extra tries after a failure. */ retries: z.int().min(0).max(5).optional() });
/** Any drawing that can be stored, finished or not. */
export const Graph = z.object({ nodes: z.array(node).max(60, "Use up to 60 steps."), edges: z.array(z.object({ from: z.string().max(31), port: z.string().max(20), to: z.string().max(31) })).max(200) })
  .refine((g) => new Set(g.nodes.map((n) => n.id)).size === g.nodes.length && !g.nodes.some((n) => reserved.includes(n.id)), "Two steps have the same id.")
  .refine((g) => g.edges.every((e) => g.nodes.some((n) => n.id === e.from) && g.nodes.some((n) => n.id === e.to)), "A line leads to a step that doesn't exist.")
  .refine((g) => new Set(g.edges.map((e) => `${e.from}.${e.port}`)).size === g.edges.length, "An exit can lead to one step only.");
export type Graph = z.infer<typeof Graph>;
export type GraphNode = Graph["nodes"][number];
export interface Problem { node: string | null; field?: string; message: string }

export const refs = (v: unknown): string[] => (typeof v === "string" ? [...v.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]!) : Array.isArray(v) ? v.flatMap(refs) : v && typeof v === "object" ? Object.values(v).flatMap(refs) : []);
export const nameOf = (n: GraphNode) => n.name || spec(n.type)!.label;

/** Steps that can come before each step. */
export function before(g: Graph) {
  const into = new Map<string, string[]>();
  for (const e of g.edges) into.set(e.to, [...(into.get(e.to) ?? []), e.from]);
  return (id: string) => { const seen = new Set<string>(), todo = [...(into.get(id) ?? [])]; while (todo.length) { const n = todo.pop()!; if (seen.has(n)) continue; seen.add(n); todo.push(...(into.get(n) ?? [])); } return seen; };
}
/** Everything that would stop this workflow from running. Empty means it can be published. */
export function checkGraph(g: Graph): Problem[] {
  const out: Problem[] = [], starts = g.nodes.filter((n) => isStart(n.type)), up = before(g);
  if (starts.length !== 1) out.push({ node: starts[1]?.id ?? null, message: starts.length ? "Keep one starting point." : "Add a starting point." });
  if (starts.length === 1 && g.nodes.length < 2) out.push({ node: starts[0]!.id, message: "Add at least one step after the start." });
  for (const n of g.nodes) {
    const s = spec(n.type)!, add = (message: string, field?: string) => out.push({ node: n.id, field, message: `${nameOf(n)}: ${message}` }), above = up(n.id);
    if (above.has(n.id)) add("the lines lead back to this step. Use “Repeat for each” to repeat steps.");
    if (isStart(n.type) && above.size) add("nothing can lead into the start.");
    if (!isStart(n.type) && starts.length === 1 && !above.has(starts[0]!.id)) add("nothing leads here. Connect it or remove it.");
    for (const e of g.edges) if (e.from === n.id && !portsOf(n.type).some(([p]) => p === e.port)) add("one of its lines starts from an exit that doesn't exist.");
    for (const f of s.fields) {
      if (!fieldOn(f, n.config)) continue;
      const v = n.config[f.key], empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
      if (empty) { if (!f.optional) add(`fill in “${f.label}”.`, f.key); continue; }
      if (f.kind === "number" && (typeof v !== "number" || !Number.isInteger(v) || v < (f.min ?? 0) || v > (f.max ?? 1e9))) add(`“${f.label}” must be ${f.min} to ${f.max}.`, f.key);
      if (f.kind === "select" && !f.options!.some(([o]) => o === v)) add(`choose “${f.label}”.`, f.key);
      if (f.maxLength && typeof v === "string" && v.length > f.maxLength) add(`“${f.label}” is too long.`, f.key);
      if (f.kind === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) add(`enter “${f.label}”.`, f.key);
      if (f.kind === "zone") try { new Intl.DateTimeFormat("en", { timeZone: String(v) }); } catch { add("choose a time zone.", f.key); }
      if (f.kind === "url") { const p = (() => { try { return new URL(String(v)); } catch { return null; } })(); if (!p || p.protocol !== "https:" || p.username || /[{}]|%7b/i.test(p.host) || String(v).split(/[/?#]/)[2]?.includes("{")) add("use an address that starts with https:// and a fixed site name.", f.key); }
      if (f.kind === "rules" && (v as any[]).some((r) => !String(r?.left ?? "").trim() || (!["filled", "empty"].includes(r.op) && !String(r.right ?? "").trim()))) add("complete each condition.", f.key);
      if (f.kind === "pairs" && (v as any[]).some((p) => !String(p?.name ?? "").trim())) add(`give each row of “${f.label}” a name.`, f.key);
      if (n.type === "ai" && f.key === "details" && (v as any[]).some((p) => !/^[a-z][a-z0-9_]{0,30}$/.test(p.name))) add("name each detail in small letters, like budget or move_in_date.", f.key);
      if (n.type === "ai" && f.key === "choices" && String(v).split(",").filter((x) => x.trim()).length < 2) add("give at least two choices.", f.key);
      for (const r of refs(v)) {
        const root = r.split(".")[0]!;
        if (root === "item") { if (![...above].some((a) => g.nodes.find((x) => x.id === a)?.type === "each")) add("{{item}} only works inside “Repeat for each”.", f.key); }
        else if (!["trigger", "contact", "lead"].includes(root) && !above.has(root)) add(`{{${r}}} doesn't come from an earlier step.`, f.key);
      }
    }
    if (n.type === "http" && n.config.header && (!/^[A-Za-z][A-Za-z0-9-]{0,60}$/.test(String(n.config.header)) || /^(host|content-length|content-type|connection|transfer-encoding|idempotency-key)$/i.test(String(n.config.header)))) add("use a header name such as Authorization or X-Api-Key.", "header");
    if (n.type === "http" && !!n.config.secret !== !!n.config.header) add("give both the header and the key, or neither.", "secret");
    const kind = starts[0]?.type;
    if ((n.type === "reply" || n.type === "handoff") && kind && !["start.message", "start.chat_finished"].includes(kind)) add("this needs a start with a chat, such as “Message arrives”.");
  }
  return out;
}

export const NewWorkflow = z.object({ name: z.string().trim().min(2, "Enter at least 2 characters.").max(120), template: z.string().max(40).default("blank") });
export const EditWorkflow = z.object({ name: z.string().trim().min(2, "Enter at least 2 characters.").max(120), graph: Graph, status: z.enum(["active", "paused"]) }).partial();
export const TestWorkflow = z.object({ data: z.record(z.string(), z.json()), contact: z.object({ name: z.string().max(120).default(""), email: z.string().max(254).default(""), phone: z.string().max(30).default("") }).default({ name: "", email: "", phone: "" }) });
export const Decide = z.object({ approve: z.boolean(), note: z.string().trim().max(1000).default("") });

/** Starting drawings. Each one runs as soon as its empty fields are filled in. */
const T = (nodes: [string, NodeType, number, number, Record<string, unknown>?][], edges: [string, string, string][]): Graph => ({ nodes: nodes.map(([id, type, x, y, config]) => ({ id, type, x, y, config: { ...defaults(type), ...config } as GraphNode["config"] })), edges: edges.map(([from, port, to]) => ({ from, port, to })) });
export const defaults = (t: NodeType): GraphNode["config"] => Object.fromEntries(spec(t)!.fields.flatMap((f) => (f.start === undefined ? [] : [[f.key, structuredClone(f.start)]]))) as GraphNode["config"];
export const WORKFLOW_TEMPLATES: Record<string, { name: string; about: string; graph: Graph }> = {
  blank: { name: "Start from nothing", about: "An empty canvas with one starting point.", graph: T([["start", "start.message", 0, 0]], []) },
  tell_team: { name: "Tell the team about a new lead", about: "Emails your team and sets a follow-up for tomorrow.", graph: T([["start", "start.lead", 0, 0], ["notify1", "notify", 0, 170, { subject: "New lead: {{contact.name}}", text: "{{contact.name}} is a new lead.\n\nPhone: {{contact.phone}}\nEmail: {{contact.email}}\nWhat they want: {{lead.title}}" }], ["reminder1", "crm.reminder", 0, 340, { title: "Call {{contact.name}}" }]], [["start", "next", "notify1"], ["notify1", "next", "reminder1"]]) },
  qualify: { name: "Qualify each chat", about: "The AI reads a finished chat, saves the lead with a score, and moves strong ones forward.", graph: T([["start", "start.chat_finished", 0, 0], ["ai1", "ai", 0, 170, { prompt: "Read this chat with a possible customer.\n\n{{trigger.text}}", answer: "details", details: [{ name: "wants", value: "What they want, in under 12 words" }, { name: "score", value: "0 to 100: how likely they are to buy soon" }, { name: "summary", value: "Two sentences for the sales team" }] }],
    ["save1", "crm.save", 0, 340, { title: "{{ai1.wants}}", summary: "{{ai1.summary}}", score: "{{ai1.score}}" }], ["if1", "if", 0, 510, { rules: [{ left: "{{ai1.score}}", op: "more", right: "69" }] }], ["update1", "crm.update", -150, 690, { stage: "qualified" }]], [["start", "next", "ai1"], ["ai1", "next", "save1"], ["save1", "next", "if1"], ["if1", "yes", "update1"]]) },
  approve: { name: "Approve before replying", about: "When someone asks for a refund, a person decides before the reply goes out.", graph: T([["start", "start.message", 0, 0, { which: "every" }], ["if1", "if", 0, 170, { rules: [{ left: "{{trigger.text}}", op: "contains", right: "refund" }] }], ["approval1", "approval", -150, 350, { title: "Refund for {{contact.name}}", details: "They wrote: {{trigger.text}}" }], ["reply1", "reply", -310, 540, { always: true, text: "Your refund is approved. Our team will send the details soon." }], ["handoff1", "handoff", 20, 540, { reason: "Refund was not approved" }]],
    [["start", "next", "if1"], ["if1", "yes", "approval1"], ["approval1", "approved", "reply1"], ["approval1", "refused", "handoff1"]]) },
};
