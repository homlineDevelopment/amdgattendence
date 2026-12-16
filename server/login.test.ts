import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "./auth.js";
import type { AppContext } from "./context.js";
import { account, checkLogin, ensureAdmin, LOGIN_LOCK_SECS } from "./login.js";
import { addStaff, freshContext } from "./testing.js";

let ctx: AppContext;
const NOW = 1_800_000_000;

beforeAll(async () => {
  ctx = await freshContext();
  await ensureAdmin(ctx);
  const hash = await hashPassword("staff-password-1");
  await addStaff(ctx, { email: "active@example.test", password_hash: hash });
  await addStaff(ctx, { email: "off@example.test", password_hash: hash, status: "Disabled" });
  await addStaff(ctx, { email: "gone@example.test", password_hash: hash, deleted_at: "2026-02-01T00:00:00Z" });
});

describe("sign-in", () => {
  it("accepts the admin from the environment and rejects a wrong password", async () => {
    expect(await checkLogin(ctx, "ADMIN@amdg.test", "admin-password-1", NOW)).toBe(true);
    expect(await checkLogin(ctx, "admin@amdg.test", "nope", NOW)).toBe(false);
  });

  it("accepts an Active staff member only", async () => {
    expect(await checkLogin(ctx, "active@example.test", "staff-password-1", NOW)).toBe(true);
    expect(await checkLogin(ctx, "off@example.test", "staff-password-1", NOW)).toBe(false);
    expect(await checkLogin(ctx, "gone@example.test", "staff-password-1", NOW)).toBe(false);
  });

  it("returns false for blank input", async () => {
    expect(await checkLogin(ctx, "", "x", NOW)).toBe(false);
    expect(await checkLogin(ctx, "active@example.test", "", NOW)).toBe(false);
  });

  it("locks an email after 5 failures, even one that does not exist, and a success clears the count", async () => {
    for (let i = 0; i < 5; i++) expect(await checkLogin(ctx, "nobody@example.test", "x", NOW)).toBe(false);
    await expect(checkLogin(ctx, "nobody@example.test", "x", NOW)).rejects.toThrow(/Too many failed sign-in attempts/);
    await expect(checkLogin(ctx, "nobody@example.test", "x", NOW)).rejects.toThrow(/15 minute/);
    // the lock ends
    expect(await checkLogin(ctx, "nobody@example.test", "x", NOW + LOGIN_LOCK_SECS + 1)).toBe(false);

    for (let i = 0; i < 4; i++) await checkLogin(ctx, "active@example.test", "bad", NOW);
    expect(await checkLogin(ctx, "active@example.test", "staff-password-1", NOW)).toBe(true);
    for (let i = 0; i < 4; i++) expect(await checkLogin(ctx, "active@example.test", "bad", NOW)).toBe(false); // count started over
  });
});

describe("account", () => {
  it("tells admins, live staff and strangers apart", async () => {
    expect((await account(ctx, "admin@amdg.test"))?.is_admin).toBe(true);
    const staff = await account(ctx, "active@example.test");
    expect(staff?.is_admin).toBe(false);
    expect(staff?.staff?.email).toBe("active@example.test");
    expect(await account(ctx, "gone@example.test")).toBeNull();
    expect(await account(ctx, "nobody@example.test")).toBeNull();
  });
});
