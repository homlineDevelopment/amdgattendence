// Check-in / check-out: sessions, the rules for recording them, corrections and reports.
// Port of rust/src/attendance.rs. A "session" is one login and its logout; a day can have several.

import { normalizePhoto } from "./card.js";
import type { AppContext } from "./context.js";
import { findStaff, staffAll, tx, type Sql } from "./db.js";
import { bail } from "./errors.js";
import { matches, MAX_PHOTO_BYTES, type Filters } from "./model.js";
import { istDate, istStamp, istTime, lastDayOfMonth, parseTs, todayIst, ts, weekDays } from "./time.js";
import type { Staff } from "./types.js";

/** Ignore a second scan of the same person within this many seconds (accidental double submit). */
const DEBOUNCE_SECS = 5;
/** A check-out must be this close (metres) to the location recorded at check-in. */
export const MAX_CHECKOUT_METERS = 50;

/** One login/logout pair. `logout_at` is "" while the session is open. */
export interface Session {
  id: number;
  staff_id: string;
  date: string;
  login_at: string;
  logout_at: string;
}

const isOpen = (s: Session): boolean => s.logout_at === "";

/** Length of a completed session in whole minutes. null while the session is open. */
function minutesOf(s: Session): number | null {
  const a = parseTs(s.login_at);
  const b = parseTs(s.logout_at);
  return a && b ? Math.trunc((b.getTime() - a.getTime()) / 60_000) : null;
}

export interface DayStats {
  completed_minutes: number;
  break_minutes: number;
  open_count: number;
  first_login: string;
  last_logout: string;
}

/**
 * Totals for one day. Only completed sessions count as working time. Break time is the gap between a
 * completed session's logout and the next login.
 */
export function dayStats(sessions: readonly Session[]): DayStats {
  const v = [...sessions].sort((a, b) => (a.login_at < b.login_at ? -1 : a.login_at > b.login_at ? 1 : 0));
  let completed = 0;
  for (const s of v) completed += minutesOf(s) ?? 0;
  let breaks = 0;
  for (let i = 0; i + 1 < v.length; i++) {
    const out = parseTs((v[i] as Session).logout_at);
    const next = parseTs((v[i + 1] as Session).login_at);
    if (out && next) {
      const gap = Math.trunc((next.getTime() - out.getTime()) / 60_000);
      if (gap > 0) breaks += gap;
    }
  }
  const lastDone = [...v].reverse().find((s) => !isOpen(s));
  return {
    completed_minutes: completed,
    break_minutes: breaks,
    open_count: v.filter(isOpen).length,
    first_login: v[0]?.login_at ?? "",
    last_logout: lastDone?.logout_at ?? "",
  };
}

/** Status shown for a day. An open session on a past day means the logout is missing. */
export function statusLabel(open: number, date: string, today: string, hasSessions: boolean): string {
  if (open > 0) return date === today ? "Working" : "Missing logout";
  return hasSessions ? "Checked out" : "Not in";
}

/** Great-circle distance in metres between two latitude/longitude points (haversine). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dp = rad(lat2 - lat1);
  const dl = rad(lng2 - lng1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ---------- database access ----------

async function openSession(q: Sql, staffId: string): Promise<Session | null> {
  const rows = await q<Session[]>`
    SELECT id, staff_id, date, login_at, logout_at FROM attendance_sessions
    WHERE staff_id = ${staffId} AND logout_at = '' ORDER BY id DESC LIMIT 1`;
  return rows[0] ?? null;
}

async function sessionsBetween(q: Sql, from: string, to: string): Promise<Session[]> {
  return q<Session[]>`
    SELECT id, staff_id, date, login_at, logout_at FROM attendance_sessions
    WHERE date BETWEEN ${from} AND ${to} ORDER BY login_at, id`;
}

async function lastEventAt(q: Sql, staffId: string): Promise<Date | null> {
  const rows = await q<{ at: string }[]>`SELECT at FROM attendance_audit WHERE staff_id = ${staffId} ORDER BY id DESC LIMIT 1`;
  return rows[0] ? parseTs(rows[0].at) : null;
}

async function audit(
  q: Sql,
  sessionId: number,
  staffId: string,
  action: string,
  actor: string,
  reason: string,
  before: string,
  after: string,
): Promise<void> {
  await q`
    INSERT INTO attendance_audit (session_id, staff_id, action, at, actor, reason, "before", "after")
    VALUES (${sessionId}, ${staffId}, ${action}, ${ts(new Date())}, ${actor}, ${reason}, ${before}, ${after})`;
}

export interface AuditEntry {
  at: string;
  action: string;
  actor: string;
  reason: string;
  before: string;
  after: string;
}

export function auditLog(ctx: AppContext, sessionId: number): Promise<AuditEntry[]> {
  return ctx.sql<AuditEntry[]>`
    SELECT at, action, actor, reason, "before", "after" FROM attendance_audit WHERE session_id = ${sessionId} ORDER BY id`;
}

/** The distinct days each staff member was present in a date range, oldest first. */
export async function presentDates(q: Sql, from: string, to: string): Promise<Map<string, string[]>> {
  const rows = await q<{ staff_id: string; date: string }[]>`
    SELECT DISTINCT staff_id, date FROM attendance_sessions WHERE date BETWEEN ${from} AND ${to} ORDER BY date`;
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(r.staff_id, [...(map.get(r.staff_id) ?? []), r.date]);
  return map;
}

// ---------- recording a login or logout ----------

export interface Marked {
  action: string; // "Login" or "Logout"
  staff_id: string;
  name: string;
  date: string; // Asia/Kolkata
  time: string; // Asia/Kolkata, HH:MM:SS
}

/**
 * Records a login or logout for an Active staff member. `intent` is "login", "logout" or "auto". "login" fails if a
 * session is already open; "logout" fails if none is open; "auto" picks the one that makes sense. The server clock
 * sets the time. Photo and location are optional.
 */
export async function toggle(
  ctx: AppContext,
  staffId: string,
  intent: string,
  actor: string,
  photo: Uint8Array | null,
  lat: number | null,
  lng: number | null,
): Promise<Marked> {
  if (!["login", "logout", "auto"].includes(intent)) bail("Action must be login or logout.");
  const s = await findStaff(ctx.sql, staffId);
  if (s.deleted_at !== "") bail(`${s.id} is deleted, so attendance cannot be recorded.`);
  if (s.status !== "Active") bail(`${s.id} is not active, so attendance cannot be recorded.`);
  if ((lat !== null && !(lat >= -90 && lat <= 90)) || (lng !== null && !(lng >= -180 && lng <= 180))) bail("Location is not valid.");

  let photoKey = "";
  if (photo && photo.length > 0) {
    if (photo.length > MAX_PHOTO_BYTES) bail("Photo is larger than 3 MB.");
    const jpeg = await normalizePhoto(photo);
    photoKey = `attendance/${s.id}-${Date.now()}.jpg`;
    await ctx.files.put(photoKey, jpeg, "image/jpeg");
  }

  const now = new Date();
  const at = ts(now);
  try {
    const action = await tx(ctx.sql, async (q) => {
      // One person at a time: keeps "one open session" and the debounce true when two scans arrive together.
      await q`SELECT pg_advisory_xact_lock(hashtext(${s.id}))`;
      const last = await lastEventAt(q, s.id);
      if (last && (now.getTime() - last.getTime()) / 1000 < DEBOUNCE_SECS) bail("Please wait a few seconds before scanning again.");

      const open = await openSession(q, s.id);
      if (intent === "login" && open) bail(`${s.name} is already logged in since ${istStamp(open.login_at)}. Log out first.`);
      if (intent === "logout" && !open) bail(`${s.name} has no open session to log out of.`);

      if (open) {
        // Check-out must happen near the place of check-in (both locations are required).
        const loc = (
          await q<{ login_lat: number | null; login_lng: number | null }[]>`
            SELECT login_lat, login_lng FROM attendance_sessions WHERE id = ${open.id}`
        )[0];
        const inLat = loc?.login_lat ?? null;
        const inLng = loc?.login_lng ?? null;
        if (inLat === null || inLng === null) {
          bail("This check-in has no location recorded, so check-out cannot be verified. Ask an admin to correct it.");
        }
        if (lat === null || lng === null) bail("Check-out needs your location. Allow location access and scan again.");
        const meters = distanceM(inLat, inLng, lat, lng);
        if (meters > MAX_CHECKOUT_METERS) {
          bail(`Check-out must be within ${MAX_CHECKOUT_METERS} m of where you checked in. You are about ${Math.round(meters)} m away.`);
        }
        await q`
          UPDATE attendance_sessions SET logout_at = ${at}, logout_photo_id = ${photoKey}, logout_lat = ${lat}, logout_lng = ${lng}
          WHERE id = ${open.id}`;
        await audit(q, open.id, s.id, "logout", actor, "", JSON.stringify({ logout_at: "" }), JSON.stringify({ logout_at: at }));
        return "Logout";
      }
      const made = await q<{ id: number }[]>`
        INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at, login_photo_id, login_lat, login_lng)
        VALUES (${s.id}, ${istDate(now)}, ${at}, '', ${photoKey}, ${lat}, ${lng}) RETURNING id`;
      await audit(q, (made[0] as { id: number }).id, s.id, "login", actor, "", "{}", JSON.stringify({ login_at: at }));
      return "Login";
    });
    return { action, staff_id: s.id, name: s.name, date: istDate(now), time: istTime(now) };
  } catch (e) {
    if (photoKey !== "") await ctx.files.remove(photoKey).catch(() => undefined); // nothing recorded: drop the photo
    throw e;
  }
}

export interface Identified {
  id: string;
  name: string;
  department: string;
  position: string;
  status: string;
  photo_id: string;
  working: boolean;
  since: string;
}

/** Who is at the kiosk: the staff record and whether they are currently working. */
export async function identify(ctx: AppContext, staffId: string): Promise<Identified> {
  const s = await findStaff(ctx.sql, staffId);
  const open = await openSession(ctx.sql, s.id);
  return {
    id: s.id,
    name: s.name,
    department: s.department,
    position: s.position,
    status: s.status,
    photo_id: s.photo_id,
    working: open !== null,
    since: open?.login_at ?? "",
  };
}

// ---------- corrections (admin only, with reason and audit) ----------

/** Changes a session's times. The original values stay in the audit log with the reason. */
export async function correct(
  ctx: AppContext,
  sessionId: number,
  loginAt: string,
  logoutAt: string,
  reason: string,
  actor: string,
): Promise<void> {
  const why = reason.trim();
  if ([...why].length < 5) bail("Enter a reason for the correction (at least 5 characters).");
  const login = parseTs(loginAt) ?? bail("Enter a valid login time.");
  const logout = parseTs(logoutAt) ?? bail("Enter a valid logout time.");
  if (logout.getTime() <= login.getTime()) bail("Logout must be after login.");
  await tx(ctx.sql, async (q) => {
    const cur = (await q<Session[]>`SELECT id, staff_id, date, login_at, logout_at FROM attendance_sessions WHERE id = ${sessionId} FOR UPDATE`)[0];
    if (!cur) bail("Session not found.");
    const before = JSON.stringify({ date: cur.date, login_at: cur.login_at, logout_at: cur.logout_at });
    const date = istDate(login);
    const [l, o] = [ts(login), ts(logout)];
    await q`UPDATE attendance_sessions SET date = ${date}, login_at = ${l}, logout_at = ${o} WHERE id = ${sessionId}`;
    await audit(q, sessionId, cur.staff_id, "correction", actor, why, before, JSON.stringify({ date, login_at: l, logout_at: o }));
  });
}

// ---------- reports ----------

/** One session, with the staff member's name and department. */
export interface SessionRow {
  id: number;
  staff_id: string;
  name: string;
  department: string;
  date: string;
  login_at: string;
  logout_at: string;
  minutes: number | null;
  open: boolean;
  /** Still open on a day that is already over: the logout is missing. */
  incomplete: boolean;
}

function row(s: Session, staff: Staff, today: string): SessionRow {
  return {
    id: s.id,
    staff_id: s.staff_id,
    name: staff.name,
    department: staff.department,
    date: s.date,
    login_at: s.login_at,
    logout_at: s.logout_at,
    minutes: minutesOf(s),
    open: isOpen(s),
    incomplete: isOpen(s) && s.date !== today,
  };
}

export interface DayRow {
  staff_id: string;
  name: string;
  department: string;
  position: string;
  date: string;
  status: string;
  completed_minutes: number;
  break_minutes: number;
  first_login: string;
  last_logout: string;
  incomplete: number;
  sessions: SessionRow[];
}

export interface WeekRow {
  staff_id: string;
  name: string;
  department: string;
  position: string;
  days: string[];
  minutes_per_day: number[];
  sessions_per_day: number[];
  total_minutes: number;
  days_attended: number;
  average_minutes: number;
  incomplete: number;
}

function group(v: Session[]): Map<string, Session[]> {
  const m = new Map<string, Session[]>();
  for (const s of v) m.set(s.staff_id, [...(m.get(s.staff_id) ?? []), s]);
  return m;
}

function selectStaff(all: Staff[], only: string | null, f: Filters): Staff[] {
  return all.filter((s) => (only === null || s.id === only) && matches(s, f));
}

/** Every matching staff member's sessions and totals for one day. */
export async function dayReport(ctx: AppContext, date: string, only: string | null, f: Filters): Promise<DayRow[]> {
  const today = todayIst();
  const by = group(await sessionsBetween(ctx.sql, date, date));
  const out: DayRow[] = [];
  for (const s of selectStaff(await staffAll(ctx.sql), only, f)) {
    const list = by.get(s.id) ?? [];
    const stats = dayStats(list);
    const sessions = list.map((x) => row(x, s, today)).sort((a, b) => (a.login_at < b.login_at ? -1 : a.login_at > b.login_at ? 1 : 0));
    out.push({
      staff_id: s.id,
      name: s.name,
      department: s.department,
      position: s.position,
      date,
      status: statusLabel(stats.open_count, date, today, list.length > 0),
      completed_minutes: stats.completed_minutes,
      break_minutes: stats.break_minutes,
      first_login: stats.first_login,
      last_logout: stats.last_logout,
      incomplete: sessions.filter((r) => r.incomplete).length,
      sessions,
    });
  }
  return out;
}

/** Monday to Sunday totals for each matching staff member. */
export async function weekReport(ctx: AppContext, start: string, only: string | null, f: Filters): Promise<WeekRow[]> {
  const days = weekDays(start);
  const today = todayIst();
  const by = group(await sessionsBetween(ctx.sql, days[0] as string, days[6] as string));
  const out: WeekRow[] = [];
  for (const s of selectStaff(await staffAll(ctx.sql), only, f)) {
    const list = by.get(s.id) ?? [];
    const minutesPerDay: number[] = [];
    const sessionsPerDay: number[] = [];
    for (const d of days) {
      const day = list.filter((x) => x.date === d);
      minutesPerDay.push(dayStats(day).completed_minutes);
      sessionsPerDay.push(day.length);
    }
    const total = minutesPerDay.reduce((a, b) => a + b, 0);
    const attended = sessionsPerDay.filter((n) => n > 0).length;
    out.push({
      staff_id: s.id,
      name: s.name,
      department: s.department,
      position: s.position,
      days,
      minutes_per_day: minutesPerDay,
      sessions_per_day: sessionsPerDay,
      total_minutes: total,
      days_attended: attended,
      average_minutes: attended > 0 ? Math.trunc(total / attended) : 0,
      incomplete: list.filter((x) => isOpen(x) && x.date !== today).length,
    });
  }
  return out;
}

/** Sessions in a date range (inclusive), in login order. */
export async function sessionsReport(ctx: AppContext, from: string, to: string, only: string | null, f: Filters): Promise<SessionRow[]> {
  const today = todayIst();
  const sessions = await sessionsBetween(ctx.sql, from, to);
  const staff = new Map(selectStaff(await staffAll(ctx.sql), only, f).map((s) => [s.id, s] as const));
  return sessions.flatMap((x) => {
    const s = staff.get(x.staff_id);
    return s ? [row(x, s, today)] : [];
  });
}

/** Everyone who is logged in right now (open sessions). */
export async function workingNow(ctx: AppContext): Promise<SessionRow[]> {
  const today = todayIst();
  const open = await ctx.sql<Session[]>`
    SELECT id, staff_id, date, login_at, logout_at FROM attendance_sessions WHERE logout_at = '' ORDER BY login_at, id`;
  const staff = new Map((await staffAll(ctx.sql)).map((s) => [s.id, s] as const));
  return open.flatMap((x) => {
    const s = staff.get(x.staff_id);
    return s ? [row(x, s, today)] : [];
  });
}

// ---------- monthly and yearly grid ----------

export interface SummaryRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  counts: number[];
  total: number;
}

/** Monthly (one column per day, 1 = present) or yearly (one column per month, days present). */
export interface Summary {
  kind: "month" | "year";
  columns: string[];
  rows: SummaryRow[];
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function summary(ctx: AppContext, year: number, month: number | null, f: Filters): Promise<Summary> {
  if (month !== null && !(Number.isInteger(month) && month >= 1 && month <= 12)) bail("Invalid month.");
  const yyyy = String(year).padStart(4, "0");
  const first = month === null ? `${yyyy}-01-01` : `${yyyy}-${String(month).padStart(2, "0")}-01`;
  const last = month === null ? `${yyyy}-12-31` : lastDayOfMonth(year, month);
  const columns = month === null ? MONTH_NAMES : Array.from({ length: Number(last.slice(8, 10)) }, (_, i) => String(i + 1));

  const dates = new Map<string, Set<string>>();
  for (const r of await sessionsBetween(ctx.sql, first, last)) {
    const set = dates.get(r.staff_id) ?? new Set<string>();
    set.add(r.date);
    dates.set(r.staff_id, set);
  }
  const rows: SummaryRow[] = [];
  for (const s of (await staffAll(ctx.sql)).filter((x) => matches(x, f))) {
    const set = dates.get(s.id) ?? new Set<string>();
    const counts =
      month === null
        ? Array.from({ length: 12 }, (_, i) => [...set].filter((d) => d.slice(5, 7) === String(i + 1).padStart(2, "0")).length)
        : columns.map((_, i) => (set.has(`${yyyy}-${String(month).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`) ? 1 : 0));
    rows.push({
      id: s.id,
      name: s.name,
      position: s.position,
      department: s.department,
      status: s.status,
      counts,
      total: counts.reduce((a, b) => a + b, 0),
    });
  }
  return { kind: month === null ? "year" : "month", columns, rows };
}

