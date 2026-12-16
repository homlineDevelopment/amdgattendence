import postgres from "postgres";
import { bail } from "./errors.js";
import type { AuditRow, Bonus, Payment, SalaryRate, Staff } from "./types.js";

export type Sql = postgres.Sql;

/**
 * Connects to Postgres. Use Supabase's transaction pooler URL on Vercel (port 6543): `prepare` is off because
 * the pooler does not keep prepared statements. A few connections are allowed so a query made outside a
 * transaction while one is open waits for another connection instead of deadlocking.
 */
export function connect(rawUrl: string): Sql {
  const url = cleanUrl(rawUrl);
  const local = /@(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(url);
  return postgres(url, {
    max: 3,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 15,
    ssl: local ? false : "require",
    onnotice: () => {},
  });
}

/** Supabase's pooled URL from the Vercel integration ends in `?supa=base-pooler.x`: a pooler hint that Postgres itself rejects. */
export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!u.searchParams.has("supa")) return url;
    u.searchParams.delete("supa");
    return u.toString();
  } catch {
    return url;
  }
}

/** Runs `f` in one transaction. Use only the `q` it receives inside. */
export async function tx<T>(sql: Sql, f: (q: Sql) => Promise<T>): Promise<T> {
  return (await sql.begin(async (q) => f(q as unknown as Sql))) as T;
}

/** Writes one entry of the audit log. `before` and `after` are JSON text, never a password. */
export async function auditPut(
  q: Sql,
  actor: string,
  action: string,
  target: string,
  reason = "",
  before = "",
  after = "",
): Promise<void> {
  await q`
    INSERT INTO audit_log (at, actor, action, target, reason, "before", "after")
    VALUES (${new Date().toISOString()}, ${actor}, ${action}, ${target}, ${reason}, ${before}, ${after})`;
}

// ---------- admin accounts ----------

export async function adminHash(q: Sql, email: string): Promise<string | null> {
  const rows = await q<{ password_hash: string }[]>`SELECT password_hash FROM admins WHERE email = ${email}`;
  return rows[0]?.password_hash ?? null;
}

export async function adminVersion(q: Sql, email: string): Promise<number | null> {
  const rows = await q<{ session_version: number }[]>`SELECT session_version FROM admins WHERE email = ${email}`;
  return rows[0]?.session_version ?? null;
}

/** Creates an admin account or replaces its password hash. */
export async function adminPut(q: Sql, email: string, hash: string): Promise<void> {
  await q`
    INSERT INTO admins (email, password_hash) VALUES (${email}, ${hash})
    ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`;
}

// ---------- staff (lookup by email; the rest is in model.ts) ----------

export async function staffByEmail(q: Sql, email: string): Promise<Staff | null> {
  const rows = await q<Staff[]>`SELECT * FROM staff WHERE lower(email) = ${email.toLowerCase()}`;
  return rows[0] ?? null;
}

// ---------- sign-in throttling ----------

/** Unix time (seconds) until which sign-in for this key is locked. 0 when not locked. */
export async function loginLockedUntil(q: Sql, key: string): Promise<number> {
  const rows = await q<{ locked_until: number }[]>`SELECT locked_until FROM login_attempts WHERE key = ${key}`;
  return rows[0]?.locked_until ?? 0;
}

/** Counts a failed sign-in. After `max` failures the key is locked until `now + lockSecs`. */
export async function loginFailed(q: Sql, key: string, now: number, max: number, lockSecs: number): Promise<void> {
  const until = now + lockSecs;
  await q`
    INSERT INTO login_attempts (key, failures, locked_until) VALUES (${key}, 1, 0)
    ON CONFLICT (key) DO UPDATE SET
      locked_until = CASE WHEN login_attempts.failures + 1 >= ${max}::int THEN ${until}::int ELSE login_attempts.locked_until END,
      failures     = CASE WHEN login_attempts.failures + 1 >= ${max}::int THEN 0 ELSE login_attempts.failures + 1 END`;
}

/** Forgets failed sign-ins for this key after a successful sign-in. */
export async function loginClear(q: Sql, key: string): Promise<void> {
  await q`DELETE FROM login_attempts WHERE key = ${key}`;
}

// ---------- staff records ----------

export async function staffAll(q: Sql): Promise<Staff[]> {
  return q<Staff[]>`SELECT * FROM staff ORDER BY id`;
}

export async function staffGet(q: Sql, id: string): Promise<Staff | null> {
  const rows = await q<Staff[]>`SELECT * FROM staff WHERE id = ${id}`;
  return rows[0] ?? null;
}

/** Any record by ID, including deleted ones (admins can still open those). */
export async function findStaff(q: Sql, id: string): Promise<Staff> {
  return (await staffGet(q, id)) ?? bail("Staff record not found.");
}

/** Writes a complete record (update of an existing id). */
export async function staffUpdate(q: Sql, s: Staff): Promise<void> {
  const { id, ...rest } = s;
  await q`UPDATE staff SET ${q(rest)} WHERE id = ${id}`;
}

/**
 * Inserts a new record with the next ID, in one transaction, so two simultaneous saves can never receive the
 * same ID. The counter means a deleted ID is never reused. `q` must be a transaction.
 */
export async function staffInsertNew(q: Sql, s: Omit<Staff, "id">): Promise<string> {
  await q`SELECT pg_advisory_xact_lock(hashtext('staff_id'))`;
  const last = (await q<{ value: number }[]>`SELECT value FROM counters WHERE name = 'staff_id'`)[0]?.value ?? 0;
  const max = (await q<{ m: number }[]>`SELECT COALESCE(MAX(substr(id, 6)::int), 0) AS m FROM staff`)[0]?.m ?? 0;
  const next = Math.max(last, max) + 1;
  await q`
    INSERT INTO counters (name, value) VALUES ('staff_id', ${next})
    ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`;
  const id = `AMDG-${String(next).padStart(4, "0")}`;
  await q`INSERT INTO staff ${q({ id, ...s })}`;
  return id;
}

/** Changes only the photo or card key of a record (so a slow card build cannot overwrite other edits). */
export async function staffSetFile(q: Sql, id: string, column: "photo_id" | "card_id", key: string, updatedAt: string): Promise<void> {
  if (column === "photo_id") await q`UPDATE staff SET photo_id = ${key}, updated_at = ${updatedAt} WHERE id = ${id}`;
  else await q`UPDATE staff SET card_id = ${key}, updated_at = ${updatedAt} WHERE id = ${id}`;
}

/** Every audit entry about one staff member, oldest first. */
export async function auditList(q: Sql, target: string): Promise<AuditRow[]> {
  return q<AuditRow[]>`
    SELECT at, actor, action, reason, "before", "after" FROM audit_log WHERE target = ${target} ORDER BY id`;
}

// ---------- pay rates ----------

export async function rateInsert(q: Sql, r: Omit<SalaryRate, "id">): Promise<void> {
  await q`
    INSERT INTO salary_rates (staff_id, effective_from, daily_rate, reason, actor, created_at)
    VALUES (${r.staff_id}, ${r.effective_from}, ${r.daily_rate}, ${r.reason}, ${r.actor}, ${r.created_at})`;
}

/** One staff member's pay rates, oldest first (a later entry with the same date wins). */
export async function ratesForStaff(q: Sql, staffId: string): Promise<SalaryRate[]> {
  return q<SalaryRate[]>`
    SELECT id, staff_id, effective_from, daily_rate, reason, actor, created_at FROM salary_rates
    WHERE staff_id = ${staffId} ORDER BY effective_from, id`;
}

/** Everyone's pay rates, each list oldest first. */
export async function allRates(q: Sql): Promise<Map<string, SalaryRate[]>> {
  const rows = await q<SalaryRate[]>`
    SELECT id, staff_id, effective_from, daily_rate, reason, actor, created_at FROM salary_rates
    ORDER BY effective_from, id`;
  const map = new Map<string, SalaryRate[]>();
  for (const r of rows) map.set(r.staff_id, [...(map.get(r.staff_id) ?? []), r]);
  return map;
}

/** The cached current pay rate on the staff record. */
export async function setDailyRate(q: Sql, id: string, rate: number, updatedAt: string): Promise<void> {
  await q`UPDATE staff SET daily_rate = ${rate}, updated_at = ${updatedAt} WHERE id = ${id}`;
}

// ---------- payments ----------

export async function paymentInsert(q: Sql, p: Omit<Payment, "id">): Promise<void> {
  await q`
    INSERT INTO payments (staff_id, period, amount, paid_on, note, created_at)
    VALUES (${p.staff_id}, ${p.period}, ${p.amount}, ${p.paid_on}, ${p.note}, ${p.created_at})`;
}

/** Every payment made for one period (YYYY-MM). */
export async function paymentsInPeriod(q: Sql, period: string): Promise<Payment[]> {
  return q<Payment[]>`
    SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments
    WHERE period = ${period} ORDER BY paid_on, id`;
}

/** Payments for one staff member, newest first. */
export async function paymentsForStaff(q: Sql, staffId: string): Promise<Payment[]> {
  return q<Payment[]>`
    SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments
    WHERE staff_id = ${staffId} ORDER BY paid_on DESC, id DESC`;
}

export async function paymentGet(q: Sql, id: number): Promise<Payment | null> {
  const rows = await q<Payment[]>`SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments WHERE id = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

/** Corrects the amount, payment date and note of one payment. The period and staff member stay the same. */
export async function paymentUpdate(q: Sql, id: number, amount: number, paidOn: string, note: string): Promise<void> {
  await q`UPDATE payments SET amount = ${amount}, paid_on = ${paidOn}, note = ${note} WHERE id = ${id}`;
}

// ---------- bonuses ----------

export async function bonusInsert(q: Sql, b: Omit<Bonus, "id">): Promise<void> {
  await q`
    INSERT INTO bonuses (staff_id, period, amount, awarded_on, reason, actor, created_at)
    VALUES (${b.staff_id}, ${b.period}, ${b.amount}, ${b.awarded_on}, ${b.reason}, ${b.actor}, ${b.created_at})`;
}

/** One staff member's bonuses, newest first. */
export async function bonusesForStaff(q: Sql, staffId: string): Promise<Bonus[]> {
  return q<Bonus[]>`
    SELECT id, staff_id, period, amount, awarded_on, reason, actor, created_at FROM bonuses
    WHERE staff_id = ${staffId} ORDER BY period DESC, id DESC`;
}

/** Bonus totals per staff member for a month ("2026-11") or a whole year ("2026"). */
export async function bonusTotals(q: Sql, periodPrefix: string): Promise<Map<string, number>> {
  const rows = await q<{ staff_id: string; total: number }[]>`
    SELECT staff_id, SUM(amount)::int AS total FROM bonuses WHERE period LIKE ${`${periodPrefix}%`} GROUP BY staff_id`;
  return new Map(rows.map((r) => [r.staff_id, r.total] as const));
}
