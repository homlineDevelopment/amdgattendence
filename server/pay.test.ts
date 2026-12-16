import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { AppContext } from "./context.js";
import { groupDepartments } from "./pay.js";
import { earnedFor, rateOn } from "./salary.js";
import { MemoryStore } from "./storage.js";
import type { SalaryRate, Staff } from "./types.js";
import { addStaff, cookieFor, freshContext } from "./testing.js";

const rate = (id: number, from: string, daily: number): SalaryRate => ({ id, staff_id: "AMDG-0001", effective_from: from, daily_rate: daily, reason: "", actor: "", created_at: "" });
const person = (id: string, dept: string, status: string, deleted = false) =>
  ({ id, department: dept, status, deleted_at: deleted ? "2026-01-01" : "" }) as Staff;

describe("pure rules", () => {
  it("rateOn uses the latest rate that has started", () => {
    const rates = [rate(1, "2026-01-01", 1000), rate(2, "2026-11-15", 1200)];
    expect(rateOn(rates, "2026-11-14", 0)).toBe(1000);
    expect(rateOn(rates, "2026-11-15", 0)).toBe(1200);
    expect(rateOn(rates, "2027-01-01", 0)).toBe(1200);
  });

  it("rateOn before the first rate uses the first; no rates use the fallback; a later entry for the same date wins", () => {
    expect(rateOn([rate(1, "2026-03-01", 900)], "2026-01-01", 5)).toBe(900);
    expect(rateOn([], "2026-01-01", 5)).toBe(5);
    expect(rateOn([rate(1, "2026-02-01", 800), rate(2, "2026-02-01", 850)], "2026-02-10", 0)).toBe(850);
  });

  it("earnedFor uses the rate of each day, so old months do not change", () => {
    const rates = [rate(1, "2026-01-01", 1000), rate(2, "2026-11-15", 1200)];
    expect(earnedFor(rates, ["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16"], 0)).toBe(1000 + 1000 + 1200 + 1200);
    expect(earnedFor(rates, ["2026-10-01", "2026-10-02"], 0)).toBe(2000);
  });

  it("groups departments ignoring case and skipping deleted records", () => {
    const staff = [person("1", "Finance", "Active"), person("2", "finance", "Exited"), person("3", "Operations", "Active"), person("4", "Operations", "Active", true), person("5", "", "Active")];
    expect(groupDepartments(staff)).toEqual([
      { name: "", active: 1, total: 1 },
      { name: "Finance", active: 1, total: 2 },
      { name: "Operations", active: 1, total: 1 },
    ]);
  });
});

let ctx: AppContext;
let app: ReturnType<typeof createApp>;
const ADMIN = cookieFor("admin@amdg.test");
let asha = "";
let ben = "";

async function call(method: string, path: string, json?: unknown, cookie: string | undefined = ADMIN) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (json !== undefined) headers["content-type"] = "application/json";
  return app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
}
const j = async (r: Response) => (await r.json()) as any;

/** Adds a present day (one completed session) for a person. */
async function present(id: string, date: string) {
  await ctx.sql`INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at) VALUES (${id}, ${date}, ${date + "T04:00:00Z"}, ${date + "T12:00:00Z"})`;
}

beforeAll(async () => {
  ctx = await freshContext();
  app = createApp(ctx);
  asha = (await j(await call("POST", "/api/staff", { name: "Asha Menon", email: "asha@example.test", join_date: "2024-04-01", position: "Staff", department: "Operations", daily_rate: 1800, password: "asha-pass-123" }))).id;
  ben = (await j(await call("POST", "/api/staff", { name: "Ben Rao", email: "ben@example.test", join_date: "2025-01-01", position: "Internship", department: "Finance", daily_rate: 500, password: "ben-pass-1234" }))).id;
});

describe("salary changes are effective-dated", () => {
  it("rejects bad input", async () => {
    const post = async (body: object) => j(await call("POST", `/api/staff/${asha}/salary`, body));
    expect((await post({ effective_from: "", daily_rate: 2000, reason: "x" })).error).toBe("Enter the date the new salary starts.");
    expect((await post({ effective_from: "2026-11-15", daily_rate: -5, reason: "x" })).error).toBe("Salary cannot be negative.");
    expect((await post({ effective_from: "2026-11-15", daily_rate: 2000, reason: " " })).error).toBe("Give a reason for the change.");
    expect((await j(await call("POST", "/api/staff/AMDG-9999/salary", { effective_from: "2026-11-15", daily_rate: 1, reason: "x" }))).error).toBe("Staff record not found.");
  });

  it("keeps history, caches the rate in force today, and audits the change", async () => {
    expect(await j(await call("POST", `/api/staff/${asha}/salary`, { effective_from: "2026-11-15", daily_rate: 2000, reason: "Annual review" }))).toEqual({ ok: true });
    const d = await j(await call("GET", `/api/staff/${asha}/salary`));
    expect(d.current_rate).toBe(2000);
    expect(d.rates.map((r: any) => [r.effective_from, r.daily_rate])).toEqual([["2026-11-15", 2000], ["2024-04-01", 1800]]); // newest first
    expect((await j(await call("GET", `/api/staff/${asha}`))).daily_rate).toBe(2000);
    const hist = (await j(await call("GET", `/api/staff/${asha}/history`))) as any[];
    const salary = hist.find((h) => h.action === "salary");
    expect(salary).toMatchObject({ reason: "Annual review", actor: "admin@amdg.test" });
    expect(JSON.parse(salary.before)).toEqual({ daily_rate: 1800 });
    expect(JSON.parse(salary.after)).toMatchObject({ daily_rate: 2000, new_rate: 2000, effective_from: "2026-11-15" });
  });

  it("a change dated in the future does not change the rate until then", async () => {
    await call("POST", `/api/staff/${ben}/salary`, { effective_from: "2099-01-01", daily_rate: 900, reason: "Planned raise" });
    expect((await j(await call("GET", `/api/staff/${ben}`))).daily_rate).toBe(500);
    expect((await j(await call("GET", `/api/staff/${ben}/salary`))).rates).toHaveLength(2);
  });

  it("is admin only", async () => {
    const staff = cookieFor("asha@example.test");
    expect((await call("GET", `/api/staff/${asha}/salary`, undefined, staff)).status).toBe(403);
    expect((await call("POST", `/api/staff/${asha}/salary`, { effective_from: "2026-11-15", daily_rate: 1, reason: "x" }, staff)).status).toBe(403);
    expect((await call("GET", "/api/salary/overview", undefined, staff)).status).toBe(403);
  });
});

describe("bonuses", () => {
  it("rejects bad input", async () => {
    const post = async (body: object) => j(await call("POST", `/api/staff/${asha}/bonus`, body));
    const ok = { period: "2026-11", amount: 5000, awarded_on: "2026-12-05", reason: "Festival bonus" };
    expect((await post({ ...ok, period: "2026-13" })).error).toBe("Period must be a month like 2026-12.");
    expect((await post({ ...ok, amount: 0 })).error).toBe("Amount must be more than zero.");
    expect((await post({ ...ok, awarded_on: "" })).error).toBe("Enter the date the bonus is given.");
    expect((await post({ ...ok, reason: "" })).error).toBe("Give a reason for the bonus.");
  });

  it("is listed, audited and included in the salary overview", async () => {
    expect(await j(await call("POST", `/api/staff/${asha}/bonus`, { period: "2026-11", amount: 5000, awarded_on: "2026-12-05", reason: "Festival bonus" }))).toEqual({ ok: true });
    const d = await j(await call("GET", `/api/staff/${asha}/salary`));
    expect(d.bonuses).toHaveLength(1);
    expect(d.bonuses[0]).toMatchObject({ period: "2026-11", amount: 5000, reason: "Festival bonus", actor: "admin@amdg.test" });
    const thisYear = new Date().getFullYear();
    await call("POST", `/api/staff/${ben}/bonus`, { period: `${thisYear}-03`, amount: 700, awarded_on: `${thisYear}-03-31`, reason: "Spot award" });
    const ov = (await j(await call("GET", "/api/salary/overview"))) as any[];
    expect(ov.find((r) => r.id === ben)).toMatchObject({ daily_rate: 500, bonus_year: 700 });
    expect(ov.find((r) => r.id === asha)).toMatchObject({ daily_rate: 2000, bonus_year: 2026 === thisYear ? 5000 : 0 });
    expect(((await j(await call("GET", `/api/staff/${ben}/history`))) as any[]).some((h) => h.action === "bonus")).toBe(true);
  });
});

describe("payments and the monthly report", () => {
  beforeAll(async () => {
    for (const d of ["2026-10-01", "2026-10-02", "2026-10-05"]) await present(asha, d);
    for (const d of ["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16"]) await present(asha, d);
    await present(ben, "2026-11-02");
  });

  it("earns each day at the rate in force, adds the bonus, and subtracts payments", async () => {
    const find = (rows: any[], id: string) => rows.find((r) => r.id === id);
    const oct = find(await j(await call("GET", "/api/payments/report?period=2026-10")), asha);
    expect(oct).toMatchObject({ days_present: 3, earned: 3 * 1800, bonus: 0, paid: 0, balance: 5400 }); // before the raise: unchanged
    const nov = find(await j(await call("GET", "/api/payments/report?period=2026-11")), asha);
    expect(nov).toMatchObject({ days_present: 4, earned: 1800 + 1800 + 2000 + 2000, bonus: 5000, paid: 0, balance: 7600 + 5000, daily_rate: 2000 });

    await call("POST", "/api/payments", { staff_id: asha, period: "2026-11", amount: 10000, paid_on: "2026-12-02", note: "Bank transfer" });
    const after = find(await j(await call("GET", "/api/payments/report?period=2026-11")), asha);
    expect(after).toMatchObject({ paid: 10000, balance: 12600 - 10000 });
  });

  it("filters the report and leaves out deleted records", async () => {
    const q = async (qs: string) => ((await j(await call("GET", `/api/payments/report?period=2026-11${qs}`))) as any[]).map((r) => r.id);
    expect(await q("&position=Internship")).toEqual([ben]);
    expect(await q("&department=operations")).toEqual([asha]);
    expect(await q("&q=zzz")).toEqual([]);
    const gone = await addStaff(ctx, { name: "Gone", email: "gone@example.test", deleted_at: "2026-02-01T00:00:00Z" });
    expect(await q("")).not.toContain(gone);
    expect((await j(await call("GET", "/api/payments/report?period=2026-1"))).error).toBe("Period must be a month like 2026-12.");
    expect((await j(await call("GET", "/api/payments/report"))).error).toBe("Period must be a month like 2026-12.");
  });

  it("validates a payment", async () => {
    const post = async (body: object) => j(await call("POST", "/api/payments", { staff_id: asha, period: "2026-11", amount: 100, paid_on: "2026-12-02", ...body }));
    expect((await post({ period: "nope" })).error).toBe("Period must be a month like 2026-12.");
    expect((await post({ amount: 0 })).error).toBe("Amount must be more than zero.");
    expect((await post({ paid_on: "" })).error).toBe("Enter the payment date.");
    expect((await post({ staff_id: "AMDG-9999" })).error).toBe("Staff record not found.");
    const gone = (await ctx.sql`SELECT id FROM staff WHERE deleted_at <> '' LIMIT 1`)[0]?.id as string;
    expect((await post({ staff_id: gone })).error).toBe("This record is deleted, so no payment can be recorded.");
  });

  it("a correction needs a reason and keeps the old values in the history", async () => {
    const id = Number((await ctx.sql`SELECT id FROM payments WHERE staff_id = ${asha}`)[0]?.id);
    const put = async (body: object) => j(await call("PUT", `/api/payments/item/${id}`, { amount: 9000, paid_on: "2026-12-03", note: "Corrected", ...body }));
    expect((await put({ reason: "" })).error).toBe("Give a reason for the correction.");
    expect((await put({ reason: "typo", amount: 0 })).error).toBe("Amount must be more than zero.");
    expect((await j(await call("PUT", "/api/payments/item/99999", { amount: 1, paid_on: "2026-12-03", note: "", reason: "typo" }))).error).toBe("Payment not found.");
    expect(await put({ reason: "Typed the wrong amount" })).toEqual({ ok: true });

    const list = (await j(await call("GET", `/api/payments/staff/${asha}`))) as any[];
    expect(list[0]).toMatchObject({ amount: 9000, paid_on: "2026-12-03", note: "Corrected", period: "2026-11" });
    const corr = ((await j(await call("GET", `/api/staff/${asha}/history`))) as any[]).find((h) => h.action === "payment_correction");
    expect(corr.reason).toBe("Typed the wrong amount");
    expect(JSON.parse(corr.before)).toMatchObject({ amount: 10000 });
    expect(JSON.parse(corr.after)).toMatchObject({ amount: 9000 });
  });

  it("staff see only their own payments", async () => {
    const mine = cookieFor("asha@example.test");
    expect(((await j(await call("GET", `/api/payments/staff/${asha}`, undefined, mine))) as any[]).length).toBe(1);
    expect((await call("GET", `/api/payments/staff/${ben}`, undefined, mine)).status).toBe(403);
    expect((await call("GET", "/api/payments/report?period=2026-11", undefined, mine)).status).toBe(403);
    expect((await call("POST", "/api/payments", { staff_id: asha, period: "2026-11", amount: 1, paid_on: "2026-12-02" }, mine)).status).toBe(403);
  });

  it("exports the report as CSV with a Bonus column", async () => {
    const res = await call("GET", "/api/payments/report.csv?period=2026-11&q=asha");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="payments-2026-11.csv"');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    expect(text).toContain("ID,Name,Position,Department,Status,Daily rate,Days present,Earned,Bonus,Paid,Balance");
    expect(text).toContain(`${asha},Asha Menon,Staff,Operations,Active,2000,4,7600,5000,9000,3600`);
  });
});

describe("departments", () => {
  it("lists them with headcounts", async () => {
    expect(await j(await call("GET", "/api/departments"))).toEqual([
      { name: "Finance", active: 1, total: 1 },
      { name: "Operations", active: 1, total: 1 },
    ]);
  });

  it("renames one for everyone in it, audits each change and refreshes ID cards", async () => {
    const files = ctx.files as MemoryStore;
    const oldCard = (await ctx.sql`SELECT card_id FROM staff WHERE id = ${asha}`)[0]?.card_id as string;
    expect(files.files.has(oldCard)).toBe(true);

    expect((await j(await call("POST", "/api/departments/rename", { from: "Operations", to: " " }))).error).toBe("Enter the new department name.");
    expect((await j(await call("POST", "/api/departments/rename", { from: "Nowhere", to: "X" }))).error).toBe("Nobody is in that department.");
    expect(await j(await call("POST", "/api/departments/rename", { from: "operations", to: "Site Operations" }))).toEqual({ changed: 1 });

    expect((await j(await call("GET", `/api/staff/${asha}`))).department).toBe("Site Operations");
    const newCard = (await ctx.sql`SELECT card_id FROM staff WHERE id = ${asha}`)[0]?.card_id as string;
    expect(newCard).not.toBe(oldCard);
    expect(files.files.has(newCard)).toBe(true);
    expect(files.files.has(oldCard)).toBe(false);
    const dept = ((await j(await call("GET", `/api/staff/${asha}/history`))) as any[]).find((h) => h.action === "department");
    expect(dept.reason).toBe("department renamed");
    expect(JSON.parse(dept.before).department).toBe("Operations");
    expect(JSON.parse(dept.after).department).toBe("Site Operations");
  });

  it("moves chosen people, skips those already there, and refuses empty or deleted choices", async () => {
    expect((await j(await call("POST", "/api/departments/move", { staff_ids: [], department: "Finance" }))).error).toBe("Choose at least one person.");
    expect((await j(await call("POST", "/api/departments/move", { staff_ids: [asha], department: " " }))).error).toBe("Choose or enter a department.");
    const gone = (await ctx.sql`SELECT id FROM staff WHERE deleted_at <> '' LIMIT 1`)[0]?.id as string;
    expect((await j(await call("POST", "/api/departments/move", { staff_ids: [gone], department: "Finance" }))).error).toMatch(/is deleted, so cannot be moved\.$/);

    expect(await j(await call("POST", "/api/departments/move", { staff_ids: [asha, ben], department: "Finance" }))).toEqual({ changed: 1 }); // Ben was already there
    expect((await j(await call("GET", "/api/departments"))).map((d: any) => [d.name, d.total])).toEqual([["Finance", 2]]);
  });

  it("is admin only", async () => {
    const mine = cookieFor("asha@example.test");
    expect((await call("GET", "/api/departments", undefined, mine)).status).toBe(403);
    expect((await call("POST", "/api/departments/move", { staff_ids: [asha], department: "X" }, mine)).status).toBe(403);
  });
});
