import type { Context, Hono } from "hono";
import { toCsv } from "../csv.js";
import type { AppContext } from "../context.js";
import { ApiError } from "../errors.js";
import { canView, csvResponse, currentUser, readJson, requireAdmin } from "../http.js";
import type { Filters } from "../model.js";
import * as pay from "../pay.js";
import { setSalary } from "../salary.js";

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const int = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

function filtersOf(c: Context): Filters {
  const q = c.req.query();
  return { position: q.position ?? "", department: q.department ?? "", status: q.status ?? "", q: q.q ?? "" };
}

export function payRoutes(app: Hono, ctx: AppContext): void {
  // ---------- payments ----------

  app.post("/api/payments", async (c) => {
    const me = await requireAdmin(ctx, c);
    const b = obj(await readJson(c));
    await pay.recordPayment(ctx, str(b.staff_id), str(b.period), int(b.amount), str(b.paid_on), str(b.note), me.email);
    return c.json({ ok: true });
  });

  /** Corrects a recorded payment. A reason is required; the old values stay in the history. */
  app.put("/api/payments/item/:id", async (c) => {
    const me = await requireAdmin(ctx, c);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) throw new ApiError(400, "Payment not found.");
    const b = obj(await readJson(c));
    await pay.correctPayment(ctx, id, int(b.amount), str(b.paid_on), str(b.note), str(b.reason), me.email);
    return c.json({ ok: true });
  });

  app.get("/api/payments/report", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await pay.paymentReport(ctx, c.req.query("period") ?? "", filtersOf(c)));
  });

  app.get("/api/payments/report.csv", async (c) => {
    await requireAdmin(ctx, c);
    const period = c.req.query("period") ?? "";
    const rows = await pay.paymentReport(ctx, period, filtersOf(c));
    const out: string[][] = [["ID", "Name", "Position", "Department", "Status", "Daily rate", "Days present", "Earned", "Bonus", "Paid", "Balance"]];
    for (const r of rows) {
      out.push([r.id, r.name, r.position, r.department, r.status, String(r.daily_rate), String(r.days_present), String(r.earned), String(r.bonus), String(r.paid), String(r.balance)]);
    }
    return csvResponse(c, toCsv(out), `payments-${period}.csv`);
  });

  app.get("/api/payments/staff/:id", async (c) => {
    const me = await currentUser(ctx, c);
    const id = c.req.param("id");
    if (!canView(me, id)) throw new ApiError(403, "Not allowed.");
    return c.json(await pay.paymentsOf(ctx, id));
  });

  // ---------- salary and bonus ----------

  app.get("/api/staff/:id/salary", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await pay.salaryDetail(ctx, c.req.param("id")));
  });

  /** A new pay per day from a date. Earlier days keep the old rate. */
  app.post("/api/staff/:id/salary", async (c) => {
    const me = await requireAdmin(ctx, c);
    const b = obj(await readJson(c));
    await setSalary(ctx, c.req.param("id"), str(b.effective_from), int(b.daily_rate), str(b.reason), me.email);
    return c.json({ ok: true });
  });

  app.post("/api/staff/:id/bonus", async (c) => {
    const me = await requireAdmin(ctx, c);
    const b = obj(await readJson(c));
    await pay.addBonus(ctx, c.req.param("id"), str(b.period), int(b.amount), str(b.awarded_on), str(b.reason), me.email);
    return c.json({ ok: true });
  });

  app.get("/api/salary/overview", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await pay.salaryOverview(ctx));
  });

  // ---------- departments ----------

  app.get("/api/departments", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await pay.departments(ctx));
  });

  app.post("/api/departments/rename", async (c) => {
    const me = await requireAdmin(ctx, c);
    const b = obj(await readJson(c));
    return c.json({ changed: await pay.renameDepartment(ctx, str(b.from), str(b.to), me.email) });
  });

  app.post("/api/departments/move", async (c) => {
    const me = await requireAdmin(ctx, c);
    const b = obj(await readJson(c));
    const ids = Array.isArray(b.staff_ids) ? b.staff_ids.filter((x): x is string => typeof x === "string") : [];
    return c.json({ changed: await pay.moveStaff(ctx, ids, str(b.department), me.email) });
  });
}
