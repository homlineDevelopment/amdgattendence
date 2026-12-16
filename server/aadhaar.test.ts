import { describe, expect, it } from "vitest";
import {
  decryptAadhaar,
  encryptAadhaar,
  formatAadhaar,
  hashAadhaar,
  maskAadhaar,
  normalizeAadhaar,
  verhoeffCheckDigit,
  verhoeffValid,
} from "./aadhaar.js";

import { aadhaarFrom } from "./testing.js";

const SECRET = "an-aadhaar-secret-for-tests-0123456789";

describe("Verhoeff checksum", () => {
  it("accepts the textbook example and rejects a changed digit", () => {
    expect(verhoeffValid("2363")).toBe(true); // 236 + check digit 3
    expect(verhoeffCheckDigit("236")).toBe(3);
    expect(verhoeffValid("2364")).toBe(false);
    expect(verhoeffValid("2633")).toBe(false); // two digits swapped
  });

  it("builds numbers that validate", () => {
    for (const p of ["23456789012", "98765432109", "50000000001"]) expect(verhoeffValid(aadhaarFrom(p))).toBe(true);
  });
});

describe("normalizeAadhaar", () => {
  const good = aadhaarFrom("23456789012");

  it("accepts 12 digits, with or without spaces and hyphens", () => {
    expect(normalizeAadhaar(good)).toBe(good);
    expect(normalizeAadhaar(`${good.slice(0, 4)} ${good.slice(4, 8)} ${good.slice(8)}`)).toBe(good);
    expect(normalizeAadhaar(`${good.slice(0, 4)}-${good.slice(4, 8)}-${good.slice(8)}`)).toBe(good);
  });

  it("rejects the wrong length, letters, a leading 0 or 1, and a wrong check digit", () => {
    expect(normalizeAadhaar(good.slice(0, 11))).toBeNull();
    expect(normalizeAadhaar(`${good}1`)).toBeNull();
    expect(normalizeAadhaar(`${good.slice(0, 11)}x`)).toBeNull();
    expect(normalizeAadhaar(aadhaarFrom("03456789012"))).toBeNull();
    expect(normalizeAadhaar(aadhaarFrom("13456789012"))).toBeNull();
    const bad = good.slice(0, 11) + ((Number(good[11]) + 1) % 10);
    expect(normalizeAadhaar(bad)).toBeNull();
    expect(normalizeAadhaar("")).toBeNull();
  });
});

describe("masking and formatting", () => {
  it("shows only the last four digits", () => {
    expect(maskAadhaar("9012")).toBe("XXXX XXXX 9012");
    expect(maskAadhaar("")).toBe("");
    expect(formatAadhaar("234567890123")).toBe("2345 6789 0123");
  });
});

describe("encryption", () => {
  const digits = aadhaarFrom("23456789012");

  it("round-trips, and the stored text does not contain the number", () => {
    const stored = encryptAadhaar(SECRET, digits);
    expect(stored).not.toContain(digits);
    expect(Buffer.from(stored, "base64").toString("utf8")).not.toContain(digits);
    expect(decryptAadhaar(SECRET, stored)).toBe(digits);
  });

  it("gives a different value each time (random IV)", () => {
    expect(encryptAadhaar(SECRET, digits)).not.toBe(encryptAadhaar(SECRET, digits));
  });

  it("cannot be read with another key, or after being changed", () => {
    const stored = encryptAadhaar(SECRET, digits);
    expect(decryptAadhaar("another-secret-another-secret-123456", stored)).toBeNull();
    const raw = Buffer.from(stored, "base64");
    raw[raw.length - 1] = (raw[raw.length - 1] as number) ^ 1;
    expect(decryptAadhaar(SECRET, raw.toString("base64"))).toBeNull();
    expect(decryptAadhaar(SECRET, "")).toBeNull();
    expect(decryptAadhaar(SECRET, "short")).toBeNull();
  });

  it("hashes the same number to the same value, and a different number to a different one", () => {
    const a = hashAadhaar(SECRET, digits);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashAadhaar(SECRET, digits)).toBe(a);
    expect(hashAadhaar(SECRET, aadhaarFrom("23456789013"))).not.toBe(a);
    expect(hashAadhaar("another-secret-another-secret-123456", digits)).not.toBe(a);
  });
});
