// Payments, bonuses, the salary overview and departments. Port of the pay parts of rust/src/model.rs.

import { presentDates } from "./attendance.js";
import type { AppContext } from "./context.js";
import {
  allRates,
  auditPut,
  bonusesForStaff,
  bonusInsert,
  bonusTotals,
  findStaff,
  paymentGet,
  paymentInsert,
  paymentsForStaff,
  paymentsInPeriod,
  ratesForStaff,
  staffUpdate,
  tx,
} from "./db.js";
import { bail } from "./errors.js";
import { all, issueCard, matches, snapshot, type Filters } from "./model.js";
import { earnedFor } from "./salary.js";
import { isDate, lastDayOfMonth, todayIst } from "./time.js";
import type { Bonus, Payment, SalaryRate, Staff } from "./types.js";

/** True for a month written YYYY-MM. */
export const validPeriod = (period: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(period);

// ---------- payments ----------

/** One row of the payments report for a month. */
export interface PayRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  daily_rate: number;
  days_present: number;
  earned: number;
  bonus: number;
  paid: number;
  balance: number; // earned + bonus - paid
}

/**
 * Payment report for one month: days present, earned (each day at the pay rate in force that day), bonus, paid,
 * and balance (earned + bonus - paid). Days present are the distinct days with at least one attendance session.
 * Deleted records are left out.
 */
export async function paymentReport(ctx: AppContext, period: string, f: Filters): Promise<PayRow[]> {
  if (!validPeriod(period)) bail("Period must be a month like 2026-12.");
  const [y, m] = [Number(period.slice(0, 4)), Number(period.slice(5, 7))];
  const dates = await presentDates(ctx.sql, `${period}-01`, lastDayOfMonth(y, m));
  const rates = await allRates(ctx.sql);
  const bonuses = await bonusTotals(ctx.sql, period);

  const paid = new Map<string, number>();
  for (const p of await paymentsInPeriod(ctx.sql, period)) paid.set(p.staff_id, (paid.get(p.staff_id) ?? 0) + p.amount);

  const out: PayRow[] = [];
  for (const s of (await all(ctx)).filter((x) => x.deleted_at === "" && matches(x, f))) {
    const days = dates.get(s.id) ?? [];
    const earned = earnedFor(rates.get(s.id) ?? [], days, s.daily_rate);
    const bonus = bonuses.get(s.id) ?? 0;
    const paidAmount = paid.get(s.id) ?? 0;
    out.push({
      id: s.id,
      name: s.name,
      position: s.position,
      department: s.department,
      status: s.status,
      daily_rate: s.daily_rate,
      days_present: days.length,
      earned,
      bonus,
      paid: paidAmount,
      balance: earned + bonus - paidAmount,
    });
  }
  return out;
}

/** Records a payment made to one staff member for one month. */
export async function recordPayment(
  ctx: AppContext,
  staffId: string,
  period: string,
  amount: number,
  paidOn: string,
  note: string,
  actor: string,
): Promise<void> {
  const staff = await findStaff(ctx.sql, staffId);
  if (staff.deleted_at !== "") bail("This record is deleted, so no payment can be recorded.");
  if (!validPeriod(period)) bail("Period must be a month like 2026-12.");
  if (!Number.isInteger(amount) || amount <= 0) bail("Amount must be more than zero.");
  if (!isDate(paidOn)) bail("Enter the payment date.");
  const clean = note.trim();
  await tx(ctx.sql, async (q) => {
    await paymentInsert(q, { staff_id: staffId, period, amount, paid_on: paidOn, note: clean, created_at: new Date().toISOString() });
    await auditPut(q, actor, "payment", staffId, "", "", JSON.stringify({ period, amount, paid_on: paidOn, note: clean }));
  });
}

/** Corrects a recorded payment. The old and new values and the reason go to the audit log, so nothing is lost. */
export async function correctPayment(
  ctx: AppContext,
  id: number,
  amount: number,
  paidOn: string,
  note: string,
  reason: string,
  actor: string,
): Promise<void> {
  const why = reason.trim();
  if (why === "") bail("Give a reason for the correction.");
  if (!Number.isInteger(amount) || amount <= 0) bail("Amount must be more than zero.");
  if (!isDate(paidOn)) bail("Enter the payment date.");
  const clean = note.trim();
  await tx(ctx.sql, async (q) => {
    const old = (await paymentGet(q, id)) ?? bail("Payment not found.");
    const before = JSON.stringify({ amount: old.amount, paid_on: old.paid_on, note: old.note });
    const after = JSON.stringify({ amount, paid_on: paidOn, note: clean });
    await q`UPDATE payments SET amount = ${amount}, paid_on = ${paidOn}, note = ${clean} WHERE id = ${id}`;
    await auditPut(q, actor, "payment_correction", old.staff_id, why, before, after);
  });
}

export const paymentsOf = (ctx: AppContext, staffId: string): Promise<Payment[]> => paymentsForStaff(ctx.sql, staffId);

// ---------- bonuses and the salary pages ----------

/** Records a bonus for one month. It is added to what the person is owed in that month's payment report. */
export async function addBonus(
  ctx: AppContext,
  staffId: string,
  period: string,
  amount: number,
  awardedOn: string,
  reason: string,
  actor: string,
): Promise<void> {
  const staff = await findStaff(ctx.sql, staffId);
  if (staff.deleted_at !== "") bail("This record is deleted, so no bonus can be added.");
  if (!validPeriod(period)) bail("Period must be a month like 2026-12.");
  if (!Number.isInteger(amount) || amount <= 0) bail("Amount must be more than zero.");
  if (!isDate(awardedOn)) bail("Enter the date the bonus is given.");
  const why = reason.trim();
  if (why === "") bail("Give a reason for the bonus.");
  await tx(ctx.sql, async (q) => {
    await bonusInsert(q, { staff_id: staffId, period, amount, awarded_on: awardedOn, reason: why, actor, created_at: new Date().toISOString() });
    await auditPut(q, actor, "bonus", staffId, why, "", JSON.stringify({ period, amount, awarded_on: awardedOn }));
  });
}

/** Everything about one person's pay: the rate now, every rate (newest first) and every bonus. */
export interface SalaryDetail {
  staff_id: string;
  current_rate: number;
  rates: SalaryRate[];
  bonuses: Bonus[];
}

export async function salaryDetail(ctx: AppContext, staffId: string): Promise<SalaryDetail> {
  const staff = await findStaff(ctx.sql, staffId);
  const [rates, bonuses] = await Promise.all([ratesForStaff(ctx.sql, staffId), bonusesForStaff(ctx.sql, staffId)]);
  return { staff_id: staff.id, current_rate: staff.daily_rate, rates: rates.reverse(), bonuses };
}

/** One line of the salary overview page. */
export interface SalaryRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  daily_rate: number;
  bonus_year: number; // bonuses for the current year
}

/** Every live record with its pay rate and this year's bonuses. */
export async function salaryOverview(ctx: AppContext): Promise<SalaryRow[]> {
  const bonus = await bonusTotals(ctx.sql, todayIst().slice(0, 4));
  return (await all(ctx))
    .filter((s) => s.deleted_at === "")
    .map((s) => ({
      id: s.id,
      name: s.name,
      position: s.position,
      department: s.department,
      status: s.status,
      daily_rate: s.daily_rate,
      bonus_year: bonus.get(s.id) ?? 0,
    }));
}

// ---------- departments ----------

/** One department with its headcount (deleted records are not counted). */
export interface DepartmentRow {
  name: string; // "" = no department
  active: number;
  total: number;
}

/** Departments with headcounts. Names that differ only in capital letters count as one. */
export function groupDepartments(staff: readonly Staff[]): DepartmentRow[] {
  const out: DepartmentRow[] = [];
  for (const s of staff.filter((x) => x.deleted_at === "")) {
    const name = s.department.trim();
    const found = out.find((d) => d.name.toLowerCase() === name.toLowerCase());
    if (found) {
      found.total += 1;
      found.active += s.status === "Active" ? 1 : 0;
    } else out.push({ name, active: s.status === "Active" ? 1 : 0, total: 1 });
  }
  return out.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
}

export async function departments(ctx: AppContext): Promise<DepartmentRow[]> {
  return groupDepartments(await all(ctx));
}

/** Gives these people a department, logs each change, and refreshes their ID cards (the card shows the department). */
async function changeDepartment(ctx: AppContext, targets: Staff[], dept: string, actor: string, reason: string): Promise<number> {
  const changed = await tx(ctx.sql, async (q) => {
    const ids: string[] = [];
    for (const s of targets) {
      if (s.department === dept) continue;
      const before = snapshot(s);
      s.department = dept;
      s.updated_at = new Date().toISOString();
      await staffUpdate(q, s);
      await auditPut(q, actor, "department", s.id, reason, before, snapshot(s));
      ids.push(s.id);
    }
    return ids;
  });
  for (const id of changed) await issueCard(ctx, id).catch(() => undefined); // a card problem must not undo the change
  return changed.length;
}

/** Renames a department for everyone in it. Returns how many people changed. */
export async function renameDepartment(ctx: AppContext, from: string, to: string, actor: string): Promise<number> {
  const name = to.trim();
  if (name === "") bail("Enter the new department name.");
  const old = from.trim().toLowerCase();
  const targets = (await all(ctx)).filter((s) => s.deleted_at === "" && s.department.trim().toLowerCase() === old);
  if (targets.length === 0) bail("Nobody is in that department.");
  return changeDepartment(ctx, targets, name, actor, "department renamed");
}

/** Moves the chosen people to a department. Returns how many people changed. */
export async function moveStaff(ctx: AppContext, ids: readonly string[], department: string, actor: string): Promise<number> {
  const dept = department.trim();
  if (dept === "") bail("Choose or enter a department.");
  if (ids.length === 0) bail("Choose at least one person.");
  const targets: Staff[] = [];
  for (const id of ids) {
    const s = await findStaff(ctx.sql, id);
    if (s.deleted_at !== "") bail(`${s.name} is deleted, so cannot be moved.`);
    targets.push(s);
  }
  return changeDepartment(ctx, targets, dept, actor, "moved to another department");
}
