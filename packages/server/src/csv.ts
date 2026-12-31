/** Rows of a CSV file. Handles quotes, line breaks inside quotes, and files that use semicolons or tabs. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, ""), head = s.slice(0, s.search(/\r?\n|$/)), count = (c: string) => head.split(c).length;
  const sep = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0]!, rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
/** A spreadsheet runs a cell that starts with one of these, so it gets a quote in front. A plain phone number is left alone. */
const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) && !/^\+?\d+$/.test(v) ? "'" + v : v);
export const toCsv = (rows: unknown[][]) => "\uFEFF" + rows.map((r) => r.map((v) => { const s = safe(v == null ? "" : String(v)); return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";
