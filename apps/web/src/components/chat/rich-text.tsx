import type { ReactNode } from "react";
/** The few bits of Markdown that models use, as React elements. No HTML is ever interpreted, and links are http(s) only. */
const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
function inline(s: string): ReactNode[] {
  const out: ReactNode[] = []; let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    const k = m.index, url = m[4] ?? m[5];
    out.push(m[1] ? <strong key={k}>{m[1]}</strong> : m[2] ? <code key={k} className="rounded bg-ink/8 px-1 text-[0.92em]">{m[2]}</code>
      : <a key={k} href={url} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline underline-offset-2">{m[3] ?? url}</a>);
    at = k + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
export function RichText({ text }: { text: string }) {
  const blocks: ReactNode[] = []; let list: { ordered: boolean; items: string[] } | null = null, para: string[] = [];
  const flush = () => {
    const k = blocks.length;
    if (para.length) { blocks.push(<p key={k} className="whitespace-pre-wrap">{inline(para.join("\n"))}</p>); para = []; }
    if (list) { const L = list.ordered ? "ol" : "ul"; blocks.push(<L key={k + "l"} className={list.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>{list.items.map((i, n) => <li key={n}>{inline(i)}</li>)}</L>); list = null; }
  };
  for (const line of text.split("\n")) {
    const b = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/), h = line.match(/^#{1,6}\s+(.*)$/);
    if (b) { const ordered = !!b[1]; if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; } list.items.push(b[2]!); }
    else if (h) { flush(); blocks.push(<p key={blocks.length} className="font-semibold">{inline(h[1]!)}</p>); }
    else if (!line.trim()) flush();
    else { if (list) flush(); para.push(line); }
  }
  flush();
  return <div className="space-y-2 break-words">{blocks}</div>;
}
