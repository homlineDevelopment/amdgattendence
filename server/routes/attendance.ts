import type { Context, Hono } from "hono";
import * as attendance from "../attendance.js";
import { toCsv } from "../csv.js";
import type { AppContext } from "../context.js";
import { ApiError, bail } from "../errors.js";
import { csvResponse, currentUser, personFor, readJson, requireAdmin } from "../http.js";
import * as model from "../model.js";
import { addDays, isDate, istStamp as istStampOf, todayIst, weekStart } from "../time.js";

/** Filters from the query string (position, department, status, q). */
function filtersOf(c: Context): model.Filters {
  const q = c.req.query();
  return { position: q.position ?? "", department: q.department ?? "", status: q.status ?? "", q: q.q ?? "" };
}

function dateOrToday(s: string | undefined): string {
  if (!s) return todayIst();
  if (!isDate(s)) bail("Enter a valid date (YYYY-MM-DD).");
  return s;
}

/** Monday of the week that contains `start` (default: this week). */
function weekStartOrToday(s: string | undefined): string {
  return weekStart(dateOrToday(s));
}

/** The date range of a history or report request. Default: the last 30 days. */
function rangeOrDefault(from: string | undefined, to: string | undefined): [string, string] {
  const toD = to ? (isDate(to) ? to : bail("Enter a valid date (YYYY-MM-DD).")) : todayIst();
  const fromD = from ? (isDate(from) ? from : bail("Enter a valid date (YYYY-MM-DD).")) : addDays(toD, -29);
  if (fromD > toD) bail("The start date must be before the end date.");
  return [fromD, toD];
}

/** The staff ID and check code from a card link: /verify/AMDG-0001?t=CODE. */
export function cardLinkParts(s: string): [string, string] | null {
  const at = s.indexOf("/verify/");
  if (at < 0) return null;
  const rest = s.slice(at + "/verify/".length).split("/verify/")[0] as string;
  const q = rest.indexOf("?");
  const idPart = q < 0 ? rest : rest.slice(0, q);
  const query = q < 0 ? "" : rest.slice(q + 1);
  const id = idPart.trim().toUpperCase();
  if (id.length < 6 || !/^[A-Z0-9-]+$/.test(id)) return null;
  const code = query.split("&").find((kv) => kv.startsWith("t="))?.slice(2);
  return code === undefined ? null : [id, code];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const parseFloatOrNull = (v: FormDataEntryValue | undefined): number | null => {
  if (typeof v !== "string") return null;
  const n = Number(v.trim());
  return v.trim() !== "" && Number.isFinite(n) ? n : null;
};

export function attendanceRoutes(app: Hono, ctx: AppContext): void {
  // ---------- kiosk and personal check-in ----------

  /**
   * Login or logout, decided by the server: a login when no session is open, otherwise a logout.
   * Multipart fields: staff_id (required); action, lat, lng and photo (optional).
   */
  app.post("/api/attendance/mark", async (c) => {
    const me = await currentUser(ctx, c);
    let form: Record<string, FormDataEntryValue>;
    try {
      form = (await c.req.parseBody()) as Record<string, FormDataEntryValue>;
    } catch {
      bail("upload failed");
    }
    const text = (k: string): string => (typeof form[k] === "string" ? (form[k] as string) : "");
    const staffId = text("staff_id").trim().toUpperCase();
    const action = text("action").trim().toLowerCase() || "auto";
    if (staffId === "") bail("Scan the ID card QR code or enter the staff ID.");
    // Staff may mark only their own attendance; admins may mark anyone (kiosk).
    if (!me.is_admin && me.staff?.id !== staffId) throw new ApiError(403, "You can only mark your own attendance.");
    const file = form["photo"];
    const photo = file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
    return c.json(await attendance.toggle(ctx, staffId, action, me.email, photo, parseFloatOrNull(form["lat"]), parseFloatOrNull(form["lng"])));
  });

  /**
   * Public check-in / check-out from the login page. No sign-in needed: the card's signed check code proves
   * the card is genuine. The server decides login or logout from the open session.
   */
  app.post("/api/attendance/scan", async (c) => {
    const b = (await readJson(c)) as { url?: unknown; lat?: unknown; lng?: unknown };
    const parts = cardLinkParts(typeof b.url === "string" ? b.url : "");
    if (!parts) throw new ApiError(400, "This is not an AMDG ID card QR code.");
    const staff = await model.verifyCard(ctx, parts[0], parts[1]);
    if (!staff) throw new ApiError(404, "This ID card could not be verified.");
    return c.json(await attendance.toggle(ctx, staff.id, "auto", "card scan", null, num(b.lat), num(b.lng)));
  });

  /** Looks up the staff member for the kiosk (QR scan or typed ID) and whether they are working. */
  app.post("/api/attendance/identify", async (c) => {
    await requireAdmin(ctx, c);
    const b = (await readJson(c)) as { staff_id?: unknown };
    const id = (typeof b.staff_id === "string" ? b.staff_id : "").trim().toUpperCase();
    if (id === "") bail("Enter the staff ID.");
    return c.json(await attendance.identify(ctx, id));
  });

  // ---------- staff: own day, week and history (admins name a staff member) ----------

  app.get("/api/attendance/my/day", async (c) => {
    const who = await personFor(ctx, c, c.req.query("staff_id") ?? "");
    const rows = await attendance.dayReport(ctx, dateOrToday(c.req.query("date")), who, model.noFilters());
    if (!rows[0]) throw new ApiError(404, "Staff record not found.");
    return c.json(rows[0]);
  });

  app.get("/api/attendance/my/week", async (c) => {
    const who = await personFor(ctx, c, c.req.query("staff_id") ?? "");
    const rows = await attendance.weekReport(ctx, weekStartOrToday(c.req.query("start")), who, model.noFilters());
    if (!rows[0]) throw new ApiError(404, "Staff record not found.");
    return c.json(rows[0]);
  });

  /** Session history. Default range: the last 30 days. */
  app.get("/api/attendance/my/history", async (c) => {
    const who = await personFor(ctx, c, c.req.query("staff_id") ?? "");
    const [from, to] = rangeOrDefault(c.req.query("from"), c.req.query("to"));
    return c.json(await attendance.sessionsReport(ctx, from, to, who, model.noFilters()));
  });

  // ---------- admin: attendance dashboard ----------

  app.get("/api/attendance/working", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await attendance.workingNow(ctx));
  });

  app.get("/api/attendance/daily", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await attendance.dayReport(ctx, dateOrToday(c.req.query("date")), null, filtersOf(c)));
  });

  app.get("/api/attendance/daily.csv", async (c) => {
    await requireAdmin(ctx, c);
    const date = dateOrToday(c.req.query("date"));
    const rows = await attendance.dayReport(ctx, date, null, filtersOf(c));
    const out: string[][] = [
      ["Staff ID", "Name", "Department", "Position", "Date", "Status", "Working hours", "Break minutes", "Sessions", "First login (IST)", "Last logout (IST)", "Missing logouts"],
    ];
    for (const r of rows) {
      out.push([
        r.staff_id,
        r.name,
        r.department,
        r.position,
        r.date,
        r.status,
        (r.completed_minutes / 60).toFixed(2),
        String(r.break_minutes),
        String(r.sessions.length),
        istStampOf(r.first_login),
        istStampOf(r.last_logout),
        String(r.incomplete),
      ]);
    }
    return csvResponse(c, toCsv(out), `attendance-daily-${date}.csv`);
  });

  app.get("/api/attendance/weekly", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await attendance.weekReport(ctx, weekStartOrToday(c.req.query("start")), null, filtersOf(c)));
  });

  app.get("/api/attendance/sessions", async (c) => {
    await requireAdmin(ctx, c);
    const [from, to] = rangeOrDefault(c.req.query("from"), c.req.query("to"));
    const only = c.req.query("staff_id") || null;
    return c.json(await attendance.sessionsReport(ctx, from, to, only, filtersOf(c)));
  });

  app.get("/api/attendance/sessions.csv", async (c) => {
    await requireAdmin(ctx, c);
    const [from, to] = rangeOrDefault(c.req.query("from"), c.req.query("to"));
    const only = c.req.query("staff_id") || null;
    const rows = await attendance.sessionsReport(ctx, from, to, only, filtersOf(c));
    const out: string[][] = [["Staff ID", "Name", "Department", "Date", "Login (IST)", "Logout (IST)", "Minutes", "Open", "Incomplete"]];
    for (const r of rows) {
      out.push([
        r.staff_id,
        r.name,
        r.department,
        r.date,
        istStampOf(r.login_at),
        istStampOf(r.logout_at),
        r.minutes === null ? "" : String(r.minutes),
        r.open ? "yes" : "no",
        r.incomplete ? "yes" : "no",
      ]);
    }
    return csvResponse(c, toCsv(out), `attendance-sessions-${from}-to-${to}.csv`);
  });

  /** Admin correction of one session. Requires a reason; the old values are kept in the audit log. */
  app.put("/api/attendance/sessions/:id", async (c) => {
    const me = await requireAdmin(ctx, c);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) throw new ApiError(400, "Session not found.");
    const b = (await readJson(c)) as { login_at?: unknown; logout_at?: unknown; reason?: unknown };
    const s = (v: unknown): string => (typeof v === "string" ? v : "");
    await attendance.correct(ctx, id, s(b.login_at), s(b.logout_at), s(b.reason), me.email);
    return c.json({ ok: true });
  });

  app.get("/api/attendance/sessions/:id/audit", async (c) => {
    await requireAdmin(ctx, c);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) throw new ApiError(400, "Session not found.");
    return c.json(await attendance.auditLog(ctx, id));
  });

  // ---------- monthly and yearly grid (reports page) ----------

  const summaryParams = (c: Context): { year: number; month: number | null } => {
    const year = Number(c.req.query("year") ?? 0);
    if (!(year >= 2000 && year <= 2100) || !Number.isInteger(year)) bail("Enter a valid year.");
    const m = c.req.query("month");
    return { year, month: m === undefined || m === "" ? null : Number(m) };
  };

  app.get("/api/attendance/summary", async (c) => {
    await requireAdmin(ctx, c);
    const { year, month } = summaryParams(c);
    return c.json(await attendance.summary(ctx, year, month, filtersOf(c)));
  });

  app.get("/api/attendance/export.csv", async (c) => {
    await requireAdmin(ctx, c);
    const { year, month } = summaryParams(c);
    const s = await attendance.summary(ctx, year, month, filtersOf(c));
    const monthly = s.kind === "month";
    const rows: string[][] = [["ID", "Name", "Position", "Department", "Status", ...s.columns, "Total"]];
    for (const r of s.rows) {
      rows.push([r.id, r.name, r.position, r.department, r.status, ...r.counts.map((n) => (monthly ? (n === 1 ? "P" : "") : String(n))), String(r.total)]);
    }
    const name = month === null ? `attendance-${year}.csv` : `attendance-${year}-${String(month).padStart(2, "0")}.csv`;
    return csvResponse(c, toCsv(rows), name);
  });
}
