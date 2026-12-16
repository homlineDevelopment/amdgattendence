import { hashPassword, verifyPassword } from "./auth.js";
import type { AppContext } from "./context.js";
import { adminHash, adminPut, adminVersion, loginClear, loginFailed, loginLockedUntil, staffByEmail } from "./db.js";
import { bail } from "./errors.js";
import type { Account } from "./types.js";

/** Failed sign-ins allowed before an email is locked, and how long the lock lasts. */
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_SECS = 15 * 60;

/**
 * Creates or updates the admin account from ADMIN_EMAIL and ADMIN_PASSWORD. Done once per function instance
 * (the Rust server did it at start-up). The password is only re-hashed when it no longer matches.
 */
export function ensureAdmin(ctx: AppContext): Promise<void> {
  const { adminEmail, adminPassword } = ctx.cfg;
  if (!adminEmail || !adminPassword) return Promise.resolve();
  ctx.adminReady ??= (async () => {
    const current = await adminHash(ctx.sql, adminEmail);
    if (current === null || !(await verifyPassword(adminPassword, current))) {
      await adminPut(ctx.sql, adminEmail, await hashPassword(adminPassword));
    }
  })().catch((e) => {
    ctx.adminReady = undefined; // try again on the next request
    throw e;
  });
  return ctx.adminReady;
}

/**
 * Sign-in check. Admins are checked first, then Active staff who are not deleted. Failed attempts are counted
 * per email. After LOGIN_MAX_FAILURES the email is locked for LOGIN_LOCK_SECS. The lock applies to any email,
 * known or not, so it does not reveal which accounts exist.
 */
export async function checkLogin(
  ctx: AppContext,
  emailIn: string,
  password: string,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const email = emailIn.trim().toLowerCase();
  if (email === "" || password === "") return false;
  await ensureAdmin(ctx);

  const key = `email:${email}`;
  const lockedUntil = await loginLockedUntil(ctx.sql, key);
  if (lockedUntil > nowS) {
    const minutes = Math.floor((lockedUntil - nowS + 59) / 60);
    bail(`Too many failed sign-in attempts. Try again in ${minutes} minute(s).`);
  }

  let hash = await adminHash(ctx.sql, email);
  if (hash === null) {
    const s = await staffByEmail(ctx.sql, email);
    hash = s && s.deleted_at === "" && s.status === "Active" ? s.password_hash : null;
  }
  const ok = hash !== null && (await verifyPassword(password, hash));
  if (ok) await loginClear(ctx.sql, key);
  else await loginFailed(ctx.sql, key, nowS, LOGIN_MAX_FAILURES, LOGIN_LOCK_SECS);
  return ok;
}

/** Who an email is: an admin and/or a live staff record, with the session version their cookie must carry. */
export async function account(ctx: AppContext, emailIn: string): Promise<Account | null> {
  const email = emailIn.trim().toLowerCase();
  const found = await staffByEmail(ctx.sql, email);
  const staff = found && found.deleted_at === "" ? found : null;
  const version = await adminVersion(ctx.sql, email);
  if (version !== null) return { is_admin: true, staff, version };
  return staff ? { is_admin: false, staff, version: staff.session_version } : null;
}
