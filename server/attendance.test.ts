import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { dayStats, distanceM, statusLabel, type Session } from "./attendance.js";
import { hashPassword } from "./auth.js";
import { cardLinkParts } from "./routes/attendance.js";
import type { AppContext } from "./context.js";
import { verifyUrl } from "./model.js";
import { MemoryStore } from "./storage.js";
import { addStaff, cookieFor, freshContext } from "./testing.js";

const s = (id: number, date: string, login: string, logout: string): Session => ({ id, staff_id: "AMDG-0001", date, login_at: login, logout_at: logout });

describe("pure rules", () => {
  it("totals three sessions and the breaks between them", () => {
    // 09:00-11:00, 11:30-13:00, 13:45-17:30 Asia/Kolkata (UTC+05:30)
    const v = [
      s(1, "2026-12-15", "2026-12-15T03:30:00Z", "2026-12-15T05:30:00Z"),
      s(2, "2026-12-15", "2026-12-15T06:00:00Z", "2026-12-15T07:30:00Z"),
      s(3, "2026-12-15", "2026-12-15T08:15:00Z", "2026-12-15T12:00:00Z"),
    ];
    expect(dayStats(v)).toEqual({
      completed_minutes: 120 + 90 + 225,
      break_minutes: 30 + 45,
      open_count: 0,
      first_login: "2026-12-15T03:30:00Z",
      last_logout: "2026-12-15T12:00:00Z",
    });
  });

  it("does not count an open session as work", () => {
    const v = [s(1, "2026-12-15", "2026-12-15T03:30:00Z", "2026-12-15T05:30:00Z"), s(2, "2026-12-15", "2026-12-15T06:00:00Z", "")];
    const st = dayStats(v);
    expect([st.completed_minutes, st.open_count]).toEqual([120, 1]);
    expect(statusLabel(st.open_count, "2026-12-15", "2026-12-15", true)).toBe("Working");
    expect(statusLabel(st.open_count, "2026-12-14", "2026-12-15", true)).toBe("Missing logout");
  });

  it("labels a day with no open session", () => {
    expect(statusLabel(0, "2026-12-15", "2026-12-15", false)).toBe("Not in");
    expect(statusLabel(0, "2026-12-15", "2026-12-15", true)).toBe("Checked out");
  });

  it("measures distance in metres", () => {
    expect(distanceM(10, 76, 10, 76)).toBe(0);
    expect(Math.round(distanceM(10, 76, 10.001, 76))).toBe(111); // 0.001 degree of latitude
    expect(distanceM(0, 0, 0, 180)).toBeGreaterThan(20_000_000);
  });

  it("reads a card link", () => {
    expect(cardLinkParts("http://x.test/verify/amdg-0001?t=abc123")).toEqual(["AMDG-0001", "abc123"]);
    expect(cardLinkParts("https://x.test/verify/AMDG-0001?a=1&t=zz")).toEqual(["AMDG-0001", "zz"]);
    expect(cardLinkParts("https://x.test/other")).toBeNull();
    expect(cardLinkParts("https://x.test/verify/AMDG-0001")).toBeNull();
    expect(cardLinkParts("https://x.test/verify/a?t=1")).toBeNull();
    expect(cardLinkParts("https://x.test/verify/AMD G-1?t=1")).toBeNull();
  });
});

let ctx: AppContext;
let app: ReturnType<typeof createApp>;
const ADMIN = cookieFor("admin@amdg.test");
let asha = "";
let ben = "";

async function call(method: string, path: string, opts: { cookie?: string; json?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  return app.request(path, { method, headers, body });
}
const json = async (r: Response) => (await r.json()) as any;
const mark = (cookie: string, fields: Record<string, string>, photo?: Uint8Array) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (photo) form.append("photo", new File([photo as unknown as BlobPart], "p.jpg", { type: "image/jpeg" }));
  return call("POST", "/api/attendance/mark", { cookie, form });
};
/** Moves a person's last attendance event back in time, so the 5-second debounce does not get in the way. */
const age = (id: string) => ctx.sql`UPDATE attendance_audit SET at = '2020-01-01T00:00:00Z' WHERE staff_id = ${id}`;

beforeAll(async () => {
  ctx = await freshContext();
  app = createApp(ctx);
  const hash = await hashPassword("pw-pw-pw-pw");
  asha = await addStaff(ctx, { name: "Asha Menon", email: "asha@example.test", department: "Ops", password_hash: hash });
  ben = await addStaff(ctx, { name: "Ben Rao", email: "ben@example.test", department: "Finance", position: "Internship" });
});

describe("recording a check-in and check-out", () => {
  it("logs in with a location, refuses a quick second scan, then needs a close-by location to log out", async () => {
    const login = await json(await mark(ADMIN, { staff_id: asha.toLowerCase(), lat: "10.0", lng: "76.0" }));
    expect(login).toMatchObject({ action: "Login", staff_id: asha, name: "Asha Menon" });
    expect(login.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(login.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    const quick = await mark(ADMIN, { staff_id: asha, lat: "10.0", lng: "76.0" });
    expect(quick.status).toBe(400);
    expect((await json(quick)).error).toBe("Please wait a few seconds before scanning again.");

    await age(asha);
    expect((await json(await mark(ADMIN, { staff_id: asha, action: "login", lat: "10", lng: "76" }))).error).toMatch(/is already logged in since \d{4}-\d{2}-\d{2} \d{2}:\d{2}\. Log out first\./);
    expect((await json(await mark(ADMIN, { staff_id: asha }))).error).toBe("Check-out needs your location. Allow location access and scan again.");
    const far = await json(await mark(ADMIN, { staff_id: asha, lat: "10.002", lng: "76.0" }));
    expect(far.error).toMatch(/^Check-out must be within 50 m of where you checked in\. You are about 2\d\d m away\.$/);

    const out = await json(await mark(ADMIN, { staff_id: asha, lat: "10.0001", lng: "76.0" })); // about 11 m
    expect(out.action).toBe("Logout");
    const rows = await ctx.sql`SELECT logout_at, logout_lat FROM attendance_sessions WHERE staff_id = ${asha}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.logout_at).toMatch(/Z$/);
    expect(rows[0]?.logout_lat).toBe(10.0001);

    await age(asha);
    expect((await json(await mark(ADMIN, { staff_id: asha, action: "logout", lat: "10", lng: "76" }))).error).toBe("Asha Menon has no open session to log out of.");
    const audit = await ctx.sql`SELECT action FROM attendance_audit WHERE staff_id = ${asha} ORDER BY id`;
    expect(audit.map((a) => a.action)).toEqual(["login", "logout"]);
  });

  it("cannot verify a check-out when the check-in had no location", async () => {
    await mark(ADMIN, { staff_id: ben });
    await age(ben);
    expect((await json(await mark(ADMIN, { staff_id: ben, lat: "10", lng: "76" }))).error).toBe(
      "This check-in has no location recorded, so check-out cannot be verified. Ask an admin to correct it.",
    );
    await ctx.sql`UPDATE attendance_sessions SET logout_at = '2026-01-01T10:00:00Z' WHERE staff_id = ${ben}`;
  });

  it("rejects bad input and people who cannot check in", async () => {
    expect((await json(await mark(ADMIN, { staff_id: asha, lat: "95", lng: "0" }))).error).toBe("Location is not valid.");
    expect((await json(await mark(ADMIN, { staff_id: asha, action: "dance" }))).error).toBe("Action must be login or logout.");
    expect((await json(await mark(ADMIN, { staff_id: "" }))).error).toBe("Scan the ID card QR code or enter the staff ID.");
    expect((await json(await mark(ADMIN, { staff_id: "AMDG-9999" }))).error).toBe("Staff record not found.");

    const off = await addStaff(ctx, { name: "Off", email: "off@example.test", status: "Disabled" });
    expect((await json(await mark(ADMIN, { staff_id: off }))).error).toBe(`${off} is not active, so attendance cannot be recorded.`);
    const gone = await addStaff(ctx, { name: "Gone", email: "gone@example.test", deleted_at: "2026-02-01T00:00:00Z" });
    expect((await json(await mark(ADMIN, { staff_id: gone }))).error).toBe(`${gone} is deleted, so attendance cannot be recorded.`);
  });

  it("staff can mark only themselves", async () => {
    const cookie = cookieFor("asha@example.test");
    const other = await mark(cookie, { staff_id: ben, lat: "10", lng: "76" });
    expect(other.status).toBe(403);
    expect((await json(other)).error).toBe("You can only mark your own attendance.");
    await age(asha);
    expect((await json(await mark(cookie, { staff_id: asha, lat: "10", lng: "76" }))).action).toBe("Login");
    await age(asha);
    await mark(cookie, { staff_id: asha, lat: "10", lng: "76" }); // log out again
  });

  it("keeps a check-in photo as a 3:4 JPEG, and drops it when nothing is recorded", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: "#999" } }).png().toBuffer());
    await age(asha);
    expect((await json(await mark(ADMIN, { staff_id: asha, lat: "10", lng: "76" }, png))).action).toBe("Login");
    const row = (await ctx.sql`SELECT login_photo_id FROM attendance_sessions WHERE staff_id = ${asha} ORDER BY id DESC LIMIT 1`)[0];
    const key = row?.login_photo_id as string;
    expect(key).toMatch(/^attendance\//);
    const stored = (ctx.files as MemoryStore).files.get(key);
    const meta = await sharp(Buffer.from(stored!.data)).metadata();
    expect([meta.width, meta.height]).toEqual([300, 400]);

    const before = (ctx.files as MemoryStore).files.size;
    expect((await mark(ADMIN, { staff_id: asha, lat: "10", lng: "76" }, png)).status).toBe(400); // too quick: nothing recorded
    expect((ctx.files as MemoryStore).files.size).toBe(before);
    await age(asha);
    await mark(ADMIN, { staff_id: asha, lat: "10", lng: "76" }); // log out
  });
});

describe("check-in by scanning an ID card (no sign-in)", () => {
  it("toggles from the QR link and rejects wrong links", async () => {
    const link = verifyUrl(ctx, ben);
    await age(ben);
    const res = await call("POST", "/api/attendance/scan", { json: { url: link, lat: 9, lng: 76 } });
    expect(await json(res)).toMatchObject({ action: "Login", staff_id: ben });
    await age(ben);
    expect((await json(await call("POST", "/api/attendance/scan", { json: { url: link, lat: 9, lng: 76 } }))).action).toBe("Logout");

    const bad = await call("POST", "/api/attendance/scan", { json: { url: "https://example.test/hello" } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe("This is not an AMDG ID card QR code.");
    const forged = await call("POST", "/api/attendance/scan", { json: { url: `http://x/verify/${ben}?t=forged` } });
    expect(forged.status).toBe(404);
    expect((await json(forged)).error).toBe("This ID card could not be verified.");
    const audit = await ctx.sql`SELECT actor FROM attendance_audit WHERE staff_id = ${ben} ORDER BY id DESC LIMIT 1`;
    expect(audit[0]?.actor).toBe("card scan");
  });

  it("identify is for admins and says whether someone is working", async () => {
    expect((await call("POST", "/api/attendance/identify", { json: { staff_id: asha } })).status).toBe(401);
    expect((await call("POST", "/api/attendance/identify", { cookie: cookieFor("asha@example.test"), json: { staff_id: asha } })).status).toBe(403);
    const r = await json(await call("POST", "/api/attendance/identify", { cookie: ADMIN, json: { staff_id: asha.toLowerCase() } }));
    expect(r).toMatchObject({ id: asha, name: "Asha Menon", working: false, since: "" });
    expect((await json(await call("POST", "/api/attendance/identify", { cookie: ADMIN, json: { staff_id: " " } }))).error).toBe("Enter the staff ID.");
  });
});

describe("reports, corrections and exports", () => {
  let clean = "";
  beforeAll(async () => {
    clean = await addStaff(ctx, { name: "Cara Das", email: "cara@example.test", department: "Ops" });
    // Three sessions on Monday 2026-11-02 and one on Tuesday 2026-11-03, plus an open one on a past day.
    const rows: [string, string, string, string][] = [
      [clean, "2026-11-02", "2026-11-02T03:30:00Z", "2026-11-02T05:30:00Z"],
      [clean, "2026-11-02", "2026-11-02T06:00:00Z", "2026-11-02T07:30:00Z"],
      [clean, "2026-11-02", "2026-11-02T08:15:00Z", "2026-11-02T12:00:00Z"],
      [clean, "2026-11-03", "2026-11-03T03:30:00Z", "2026-11-03T11:30:00Z"],
      [clean, "2026-11-05", "2026-11-05T03:30:00Z", ""],
    ];
    for (const [staff_id, date, login_at, logout_at] of rows) {
      await ctx.sql`INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at) VALUES (${staff_id}, ${date}, ${login_at}, ${logout_at})`;
    }
  });

  it("day report: totals, breaks and status", async () => {
    const day = (await json(await call("GET", "/api/attendance/daily?date=2026-11-02&q=cara", { cookie: ADMIN }))) as any[];
    expect(day).toHaveLength(1);
    expect(day[0]).toMatchObject({ staff_id: clean, status: "Checked out", completed_minutes: 435, break_minutes: 75, incomplete: 0 });
    expect(day[0].sessions).toHaveLength(3);
    const open = (await json(await call("GET", "/api/attendance/daily?date=2026-11-05&q=cara", { cookie: ADMIN }))) as any[];
    expect(open[0]).toMatchObject({ status: "Missing logout", completed_minutes: 0, incomplete: 1 });
    const none = (await json(await call("GET", "/api/attendance/daily?date=2026-11-04&q=cara", { cookie: ADMIN }))) as any[];
    expect(none[0].status).toBe("Not in");
    expect((await json(await call("GET", "/api/attendance/daily?date=nope", { cookie: ADMIN }))).error).toBe("Enter a valid date (YYYY-MM-DD).");
  });

  it("week report: Monday to Sunday", async () => {
    const wk = (await json(await call("GET", "/api/attendance/weekly?start=2026-11-04&q=cara", { cookie: ADMIN }))) as any[];
    expect(wk[0].days[0]).toBe("2026-11-02");
    expect(wk[0].days[6]).toBe("2026-11-08");
    expect(wk[0]).toMatchObject({ minutes_per_day: [435, 480, 0, 0, 0, 0, 0], sessions_per_day: [3, 1, 0, 1, 0, 0, 0], total_minutes: 915, days_attended: 3, average_minutes: 305, incomplete: 1 });
  });

  it("sessions report: a range, one person, and a bad range", async () => {
    const all = (await json(await call("GET", `/api/attendance/sessions?from=2026-11-01&to=2026-11-30&staff_id=${clean}`, { cookie: ADMIN }))) as any[];
    expect(all).toHaveLength(5);
    expect(all.map((r) => r.minutes)).toEqual([120, 90, 225, 480, null]);
    expect(all[4]).toMatchObject({ open: true, incomplete: true });
    expect((await json(await call("GET", "/api/attendance/sessions?from=2026-12-01&to=2026-11-01", { cookie: ADMIN }))).error).toBe("The start date must be before the end date.");
    const def = await call("GET", "/api/attendance/sessions", { cookie: ADMIN }); // the last 30 days
    expect(def.status).toBe(200);
  });

  it("the monthly and yearly grids", async () => {
    const m = await json(await call("GET", "/api/attendance/summary?year=2026&month=11&q=cara", { cookie: ADMIN }));
    expect(m.kind).toBe("month");
    expect(m.columns).toHaveLength(30);
    expect(m.rows[0].counts.slice(0, 6)).toEqual([0, 1, 1, 0, 1, 0]);
    expect(m.rows[0].total).toBe(3);
    const y = await json(await call("GET", "/api/attendance/summary?year=2026&q=cara", { cookie: ADMIN }));
    expect(y.kind).toBe("year");
    expect(y.columns[0]).toBe("Jan");
    expect(y.rows[0].counts[10]).toBe(3);
    expect((await json(await call("GET", "/api/attendance/summary?year=1999", { cookie: ADMIN }))).error).toBe("Enter a valid year.");
    expect((await json(await call("GET", "/api/attendance/summary?year=2026&month=13", { cookie: ADMIN }))).error).toBe("Invalid month.");
  });

  it("CSV exports have a byte-order mark and the right columns", async () => {
    const sessions = await call("GET", `/api/attendance/sessions.csv?from=2026-11-01&to=2026-11-30&staff_id=${clean}`, { cookie: ADMIN });
    expect(sessions.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(sessions.headers.get("content-disposition")).toBe('attachment; filename="attendance-sessions-2026-11-01-to-2026-11-30.csv"');
    const bytes = Buffer.from(await sessions.arrayBuffer()); // Response.text() would hide the byte-order mark
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8").slice(1);
    expect(text.startsWith("Staff ID,Name,Department,Date,Login (IST),Logout (IST),Minutes,Open,Incomplete\r\n")).toBe(true);
    expect(text).toContain(`${clean},Cara Das,Ops,2026-11-02,2026-11-02 09:00,2026-11-02 11:00,120,no,no`);
    expect(text).toContain(`${clean},Cara Das,Ops,2026-11-05,2026-11-05 09:00,,,yes,yes`);

    const grid = await (await call("GET", "/api/attendance/export.csv?year=2026&month=11&q=cara", { cookie: ADMIN })).text();
    expect(grid).toContain("ID,Name,Position,Department,Status,1,2,3");
    expect(grid).toContain(`${clean},Cara Das,Staff,Ops,Active,,P,P,,P,`);
    const daily = await (await call("GET", "/api/attendance/daily.csv?date=2026-11-02&q=cara", { cookie: ADMIN })).text();
    expect(daily).toContain(`${clean},Cara Das,Ops,Staff,2026-11-02,Checked out,7.25,75,3,2026-11-02 09:00,2026-11-02 17:30,0`);
  });

  it("staff see their own day, week and history; admins must name someone", async () => {
    const cookie = cookieFor("asha@example.test");
    const day = await json(await call("GET", "/api/attendance/my/day", { cookie }));
    expect(day.staff_id).toBe(asha);
    expect((await call("GET", `/api/attendance/my/day?staff_id=${ben}`, { cookie })).status).toBe(403);
    expect((await call("GET", "/api/attendance/my/week", { cookie })).status).toBe(200);
    expect(((await json(await call("GET", "/api/attendance/my/history", { cookie }))) as any[]).every((r) => r.staff_id === asha)).toBe(true);
    expect((await json(await call("GET", "/api/attendance/my/day", { cookie: ADMIN }))).error).toBe("Choose a staff member.");
    expect((await json(await call("GET", `/api/attendance/my/day?staff_id=${clean}&date=2026-11-02`, { cookie: ADMIN }))).completed_minutes).toBe(435);
    expect((await call("GET", "/api/attendance/my/day?staff_id=AMDG-9999", { cookie: ADMIN })).status).toBe(404);
    expect((await call("GET", "/api/attendance/daily", { cookie })).status).toBe(403);
  });

  it("lists who is working now", async () => {
    const working = (await json(await call("GET", "/api/attendance/working", { cookie: ADMIN }))) as any[];
    expect(working.some((r) => r.staff_id === clean && r.incomplete)).toBe(true);
  });

  it("an admin correction needs a reason and a sensible time, and is audited", async () => {
    const id = Number((await ctx.sql`SELECT id FROM attendance_sessions WHERE staff_id = ${clean} AND logout_at = ''`)[0]?.id);
    const put = (body: object) => call("PUT", `/api/attendance/sessions/${id}`, { cookie: ADMIN, json: body });
    expect((await json(await put({ login_at: "2026-11-05T03:30:00Z", logout_at: "2026-11-05T11:00:00Z", reason: "no" }))).error).toBe("Enter a reason for the correction (at least 5 characters).");
    expect((await json(await put({ login_at: "nope", logout_at: "2026-11-05T11:00:00Z", reason: "forgot to scan out" }))).error).toBe("Enter a valid login time.");
    expect((await json(await put({ login_at: "2026-11-05T03:30:00Z", logout_at: "x", reason: "forgot to scan out" }))).error).toBe("Enter a valid logout time.");
    expect((await json(await put({ login_at: "2026-11-05T11:00:00Z", logout_at: "2026-11-05T03:30:00Z", reason: "forgot to scan out" }))).error).toBe("Logout must be after login.");
    expect((await json(await call("PUT", "/api/attendance/sessions/999999", { cookie: ADMIN, json: { login_at: "2026-11-05T03:30:00Z", logout_at: "2026-11-05T11:00:00Z", reason: "forgot to scan out" } }))).error).toBe("Session not found.");

    expect(await json(await put({ login_at: "2026-11-05T03:30:00Z", logout_at: "2026-11-05T11:00:00Z", reason: "forgot to scan out" }))).toEqual({ ok: true });
    const row = (await ctx.sql`SELECT date, logout_at FROM attendance_sessions WHERE id = ${id}`)[0];
    expect(row).toMatchObject({ date: "2026-11-05", logout_at: "2026-11-05T11:00:00Z" });
    const audit = (await json(await call("GET", `/api/attendance/sessions/${id}/audit`, { cookie: ADMIN }))) as any[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "correction", actor: "admin@amdg.test", reason: "forgot to scan out" });
    expect(JSON.parse(audit[0].before).logout_at).toBe("");
    expect(JSON.parse(audit[0].after).logout_at).toBe("2026-11-05T11:00:00Z");
  });
});
