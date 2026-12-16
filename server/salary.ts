// Pay per day: effective-dated rates. Port of the salary part of rust/src/model.rs.

import type { AppContext } from "./context.js";
import { auditPut, findStaff, rateInsert, ratesForStaff, setDailyRate, tx } from "./db.js";
import { bail } from "./errors.js";
import { isDate, todayIst } from "./time.js";
import type { SalaryRate } from "./types.js";

/**
 * The pay per day in force on `date`: the latest rate that starts on or before it. A day before the first rate
 * uses the first rate. With no rates at all, `fallback`. `rates` must be oldest first.
 */
export function rateOn(rates: readonly SalaryRate[], date: string, fallback: number): number {
  for (let i = rates.length - 1; i >= 0; i--) {
    const r = rates[i] as SalaryRate;
    if (r.effective_from <= date) return r.daily_rate;
  }
  return rates[0]?.daily_rate ?? fallback;
}

/** What the given present days earn, each at the rate in force on that day. */
export function earnedFor(rates: readonly SalaryRate[], dates: readonly string[], fallback: number): number {
  return dates.reduce((sum, d) => sum + rateOn(rates, d, fallback), 0);
}

/**
 * Changes a person's pay per day from `effectiveFrom`. Earlier days keep the old rate. The change and the
 * reason go to the audit log.
 */
export async function setSalary(
  ctx: AppContext,
  staffId: string,
  effectiveFrom: string,
  rate: number,
  reason: string,
  actor: string,
): Promise<void> {
  const staff = await findStaff(ctx.sql, staffId);
  if (staff.deleted_at !== "") bail("This record is deleted, so its salary cannot be changed.");
  if (!isDate(effectiveFrom)) bail("Enter the date the new salary starts.");
  if (!Number.isInteger(rate) || rate < 0) bail("Salary cannot be negative.");
  const why = reason.trim();
  if (why === "") bail("Give a reason for the change.");
  const today = todayIst();
  await tx(ctx.sql, async (q) => {
    const before = JSON.stringify({ daily_rate: staff.daily_rate });
    await rateInsert(q, {
      staff_id: staffId,
      effective_from: effectiveFrom,
      daily_rate: rate,
      reason: why,
      actor,
      created_at: new Date().toISOString(),
    });
    const current = rateOn(await ratesForStaff(q, staffId), today, rate);
    await setDailyRate(q, staffId, current, new Date().toISOString());
    const after = JSON.stringify({ daily_rate: current, new_rate: rate, effective_from: effectiveFrom });
    await auditPut(q, actor, "salary", staffId, why, before, after);
  });
}
