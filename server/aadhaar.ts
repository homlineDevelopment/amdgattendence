// Aadhaar numbers: validation, encryption at rest, a keyed hash for duplicate checks, and masking.
// The number is never stored in plain text and never sent in a list: see model.ts and routes/staff.ts.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { bail } from "./errors.js";

// Verhoeff checksum tables (the check Aadhaar numbers are built with).
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

/** True when the digits, check digit included, pass the Verhoeff checksum. */
export function verhoeffValid(digits: string): boolean {
  let c = 0;
  const rev = [...digits].reverse();
  for (let i = 0; i < rev.length; i++) c = (D[c] as number[])[(P[i % 8] as number[])[Number(rev[i])] as number] as number;
  return c === 0;
}

/** The check digit to append to `payload` (digits only) so the whole passes `verhoeffValid`. */
export function verhoeffCheckDigit(payload: string): number {
  let c = 0;
  const rev = [...payload].reverse();
  for (let i = 0; i < rev.length; i++) c = (D[c] as number[])[(P[(i + 1) % 8] as number[])[Number(rev[i])] as number] as number;
  return INV[c] as number;
}

/**
 * The 12 digits of an Aadhaar number typed with or without spaces or hyphens, or null if it is not valid:
 * exactly 12 digits, not starting with 0 or 1, with a correct check digit.
 */
export function normalizeAadhaar(input: string): string | null {
  const digits = input.replace(/[\s-]/g, "");
  if (!/^[2-9]\d{11}$/.test(digits)) return null;
  return verhoeffValid(digits) ? digits : null;
}

/** Throws a 400 unless the input is a valid Aadhaar number; returns its 12 digits. */
export function requireAadhaar(input: string): string {
  return normalizeAadhaar(input) ?? bail("Enter a valid 12-digit Aadhaar number.");
}

/** "XXXX XXXX 1234" for the last four digits, or "" when there is no number. */
export function maskAadhaar(last4: string): string {
  return last4 === "" ? "" : `XXXX XXXX ${last4}`;
}

/** "1234 5678 9012". */
export function formatAadhaar(digits: string): string {
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

const keyOf = (secret: string, purpose: string): Buffer => createHash("sha256").update(`${purpose}|${secret}`).digest();

/** AES-256-GCM. The result is base64 of iv (12 bytes) + auth tag (16 bytes) + ciphertext. */
export function encryptAadhaar(secret: string, digits: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOf(secret, "aadhaar-encrypt"), iv);
  const body = Buffer.concat([cipher.update(digits, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** The digits, or null when the stored value was not made with this key or has been changed. */
export function decryptAadhaar(secret: string, stored: string): string | null {
  try {
    const raw = Buffer.from(stored, "base64");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyOf(secret, "aadhaar-encrypt"), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** A keyed hash of the digits: the same number always gives the same value, so duplicates can be found without decrypting. */
export function hashAadhaar(secret: string, digits: string): string {
  return createHmac("sha256", keyOf(secret, "aadhaar-hash")).update(digits).digest("hex");
}
