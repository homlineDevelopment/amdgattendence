// Time helpers. Timestamps are stored as RFC 3339 in UTC; "days" are calendar days in India (IST, +05:30).

const IST_MS = (5 * 3600 + 30 * 60) * 1000;
const DAY_MS = 86_400_000;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** RFC 3339 in UTC with whole seconds and a fixed format, so the strings sort in time order. */
export function ts(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function parseTs(s: string): Date | null {
  if (!RFC3339.test(s)) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

/** Date (YYYY-MM-DD) in India for an instant. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
}

export function todayIst(): string {
  return istDate(new Date());
}

/** "YYYY-MM-DD HH:MM" in India, or "" for an empty or invalid value. */
export function istStamp(s: string): string {
  const d = parseTs(s);
  return d ? new Date(d.getTime() + IST_MS).toISOString().slice(0, 16).replace("T", " ") : "";
}

/** "HH:MM:SS" in India. */
export function istTime(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(11, 19);
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the week containing this date. */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

/** The 7 dates of the week starting on `start`. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Number of whole days from `a` to `b` (b later gives a positive number). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** The last day of a month as YYYY-MM-DD. */
export function lastDayOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}
