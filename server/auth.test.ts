import { describe, expect, it } from "vitest";
import {
  cookieValue,
  createCookie,
  hashPassword,
  randomPassword,
  verifyCode,
  verifyCookie,
  verifyPassword,
} from "./auth.js";

const SECRET = "a-secret-that-is-long-enough-for-tests-1234";

describe("session cookie", () => {
  it("round-trips the email and version", () => {
    const t = createCookie(SECRET, "ann@example.com", 3, 1000);
    expect(verifyCookie(SECRET, t, 1001)).toEqual({ email: "ann@example.com", version: 3 });
  });

  it("keeps an email that contains the separator", () => {
    const t = createCookie(SECRET, "we|ird@example.com", 0, 1000);
    expect(verifyCookie(SECRET, t, 1001)?.email).toBe("we|ird@example.com");
  });

  it("expires after 8 hours", () => {
    const t = createCookie(SECRET, "a@b.co", 0, 1000);
    expect(verifyCookie(SECRET, t, 1000 + 8 * 3600)).not.toBeNull();
    expect(verifyCookie(SECRET, t, 1000 + 8 * 3600 + 1)).toBeNull();
  });

  it("rejects a tampered payload, a wrong secret and junk", () => {
    const t = createCookie(SECRET, "a@b.co", 0, 1000);
    const [enc, sig] = t.split(".");
    const forged = `${Buffer.from("admin@b.co|9999999999|0").toString("base64url")}.${sig}`;
    expect(verifyCookie(SECRET, forged, 1001)).toBeNull();
    expect(verifyCookie("another-secret-another-secret-another-1", t, 1001)).toBeNull();
    expect(verifyCookie(SECRET, `${enc}.zz`, 1001)).toBeNull();
    expect(verifyCookie(SECRET, "nodot", 1001)).toBeNull();
    expect(verifyCookie(SECRET, "", 1001)).toBeNull();
  });

  it("reads its cookie out of a Cookie header", () => {
    expect(cookieValue("a=1; amdg_session=abc.def; b=2")).toBe("abc.def");
    expect(cookieValue("a=1")).toBeNull();
    expect(cookieValue(undefined)).toBeNull();
  });
});

describe("ID card check code", () => {
  it("is 24 hex characters, stable, and different per person", () => {
    const a = verifyCode(SECRET, "AMDG-0001");
    expect(a).toMatch(/^[0-9a-f]{24}$/);
    expect(verifyCode(SECRET, "AMDG-0001")).toBe(a);
    expect(verifyCode(SECRET, "AMDG-0002")).not.toBe(a);
  });
});

describe("passwords", () => {
  it("hashes and verifies", async () => {
    const h = await hashPassword("correct horse");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword("correct horse", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
  });

  it("generates readable random passwords of the right length", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const p = randomPassword();
      expect(p).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789]{14}$/);
      seen.add(p);
    }
    expect(seen.size).toBe(20);
  });
});
