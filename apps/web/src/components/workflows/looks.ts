import { createElement } from "react";
import { givesOf, NODES, spec, STAGES, type GraphNode, type NodeType } from "@agentops/server/shared";
import { Bell, BookOpenText, CalendarPlus, CirclePlay, ClipboardCheck, Clock, Globe, Mail, MessageSquareReply, Repeat, Send, Sparkles, Split, UserRoundPen, UserRoundPlus, Users, type LucideIcon } from "lucide-react";
const ICON: Partial<Record<NodeType, LucideIcon>> = { ai: Sparkles, search: BookOpenText, reply: MessageSquareReply, "send.whatsapp": Send, "send.email": Mail, handoff: Users, notify: Bell, "crm.save": UserRoundPlus, "crm.update": UserRoundPen, "crm.appointment": CalendarPlus, "crm.reminder": Bell, if: Split, wait: Clock, each: Repeat, approval: ClipboardCheck, http: Globe };
export const iconOf = (t: string) => ICON[t as NodeType] ?? CirclePlay;
export const StepIcon = ({ type }: { type: string }) => createElement(iconOf(type), { "aria-hidden": true, className: "size-4 shrink-0 text-soft" });
export const TYPES = Object.keys(NODES) as NodeType[];
/** One line under a step's name, so the drawing can be read without opening each step. */
export function gist(n: { type: string; config: Record<string, any> }): string {
  const s = spec(n.type)!, c = n.config, pick = (k: string) => { const f = s.fields.find((x) => x.key === k); return f?.options?.find(([v]) => v === c[k])?.[1] ?? String(c[k] ?? ""); };
  switch (n.type) {
    case "start.message": return `${pick("which")}, ${pick("channel").toLowerCase()}`;
    case "start.schedule": return c.every === "hour" ? "Every hour" : `Every ${c.every === "week" ? pick("weekday") : c.every === "month" ? `month on day ${c.monthday}` : "day"} at ${c.time}`;
    case "if": return (c.rules ?? []).map((r: any) => [r.left, ({ is: "is", is_not: "is not", contains: "contains", lacks: "doesn't contain", more: ">", less: "<", filled: "has a value", empty: "is empty" } as Record<string, string>)[r.op], ["filled", "empty"].includes(r.op) ? "" : r.right].join(" ").trim()).join(c.match === "any" ? " or " : " and ");
    case "wait": return c.mode === "before" ? `Until ${c.amount} ${c.unit} before ${c.date}` : `${c.amount} ${c.unit}`;
    case "crm.update": return c.stage ? `Move to ${STAGES[c.stage as keyof typeof STAGES]}` : c.note || c.tag || "";
    case "http": { try { return `${c.method} ${new URL(c.url).host}`; } catch { return ""; } }
    default: { const first = s.fields[0]; return first?.options ? pick(first.key) : String(c[["prompt", "question", "subject", "title", "text", "reason", "list", "to"].find((k) => c[k]) ?? ""] ?? ""); }
  }
}
export interface Value { path: string; label: string }
/** Everything a step may use, grouped by where it comes from. */
export function valuesFor(id: string, nodes: GraphNode[], above: Set<string>): { title: string; items: Value[] }[] {
  const start = nodes.find((n) => n.type.startsWith("start.")), out: { title: string; items: Value[] }[] = [];
  if (start && start.id !== id) out.push({ title: start.name || spec(start.type)!.label, items: spec(start.type)!.gives.map(([k, label]) => ({ path: `trigger.${k}`, label })) });
  out.push({ title: "The contact", items: [["name", "Name"], ["phone", "Phone"], ["email", "Email"], ["company", "Company"]].map(([k, label]) => ({ path: `contact.${k}`, label: label! })) });
  out.push({ title: "The lead", items: [["title", "What they want"], ["stage", "Stage"], ["score", "Score"], ["summary", "Summary"]].map(([k, label]) => ({ path: `lead.${k}`, label: label! })) });
  for (const n of nodes) if (above.has(n.id) && n !== start) {
    if (n.type === "each") out.push({ title: n.name || spec(n.type)!.label, items: [{ path: "item", label: "The current item" }] });
    else { const g = givesOf(n); if (g.length) out.push({ title: n.name || spec(n.type)!.label, items: g.map(([k, label]) => ({ path: `${n.id}.${k}`, label })) }); }
  }
  return out;
}
