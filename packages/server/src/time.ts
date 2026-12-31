// Times in a named time zone. No library: Intl already knows every zone's rules.
const parts = (d: Date, tz: string) => Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(d).map((p) => [p.type, p.value])) as Record<string, string>;
const offset = (d: Date, tz: string) => { const p = parts(d, tz); return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - Math.floor(d.getTime() / 1000) * 1000; };

/** "2027-01-05T10:00" on a clock in that zone, as an instant. */
export function fromLocal(local: string, tz: string): Date {
  const wall = new Date(local.replace(" ", "T").slice(0, 16) + ":00Z");
  if (Number.isNaN(wall.getTime())) return wall;
  const first = new Date(wall.getTime() - offset(wall, tz));
  return new Date(wall.getTime() - offset(first, tz)); // a second look, for the hours around a clock change
}
export const toLocal = (d: Date, tz: string) => { const p = parts(d, tz); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
/** A date with a zone or offset is used as it is. One without is read in the given zone. */
export function parseWhen(text: string, tz: string): Date | null {
  const t = text.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return null;
  const d = /(Z|[+-]\d{2}:?\d{2})$/i.test(t.slice(10)) ? new Date(t) : fromLocal(t.length <= 10 ? `${t}T09:00` : t, tz);
  return Number.isNaN(d.getTime()) ? null : d;
}

const DAY = 86_400_000, WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** The first scheduled moment after `after`. */
export function nextRun(c: Record<string, unknown>, after: Date): Date {
  const every = String(c.every), tz = String(c.timezone);
  if (every === "hour") return new Date((Math.floor(after.getTime() / 3_600_000) + 1) * 3_600_000);
  for (let i = 0; i < 70; i++) {
    const at = fromLocal(`${toLocal(new Date(after.getTime() + i * DAY), tz).slice(0, 10)}T${c.time}`, tz);
    if (at <= after) continue;
    const p = parts(at, tz), last = new Date(Date.UTC(+p.year!, +p.month!, 0)).getUTCDate();
    // A month without a 31st runs on its last day.
    if (every === "day" || (every === "week" && p.weekday === c.weekday) || (every === "month" && +p.day! === Math.min(Number(c.monthday), last))) return at;
  }
  throw new Error("That schedule never runs.");
}
export { WEEK };
