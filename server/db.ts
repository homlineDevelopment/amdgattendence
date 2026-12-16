import postgres from "postgres";
import type { Staff } from "./types.js";

export type Sql = postgres.Sql;

/**
 * Connects to Postgres. Use Supabase's transaction pooler URL on Vercel (port 6543): `prepare` is off because
 * the pooler does not keep prepared statements. A few connections are allowed so a query made outside a
 * transaction while one is open waits for another connection instead of deadlocking.
 */
export function connect(url: string): Sql {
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
