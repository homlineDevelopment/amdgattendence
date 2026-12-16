// Session cookies: "<base64url(email|expiry|version)>.<hex HMAC-SHA256>", signed with SESSION_SECRET.
// Same format and rules as rust/src/auth.rs.

import { hash, verify } from "@node-rs/argon2";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const COOKIE = "amdg_session";
export const COOKIE_LIFETIME_SECS = 8 * 3600;
const GENERATED_PASSWORD_LEN = 14;

const nowSecs = (): number => Math.floor(Date.now() / 1000);

function sign(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

/**
 * A signed cookie value for `email`. `version` is the account's session version at sign-in: when the
 * account's version changes (disable, delete, password change), old cookies stop working.
 */
export function createCookie(secret: string, email: string, version: number, now: number = nowSecs()): string {
  const payload = `${email}|${now + COOKIE_LIFETIME_SECS}|${version}`;
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${sign(secret, payload).toString("hex")}`;
}

/** The email and session version if the token is genuine and not expired; otherwise null. */
export function verifyCookie(secret: string, token: string, now: number = nowSecs()): { email: string; version: number } | null {
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const encoded = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (!/^[0-9a-f]+$/i.test(sigHex) || sigHex.length % 2 !== 0) return null;
  let payload: string;
  try {
    payload = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const expected = sign(secret, payload);
  const given = Buffer.from(sigHex, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  // payload = email|expiry|version. Split from the right, so the email is whatever is left.
  const last = payload.lastIndexOf("|");
  const prev = payload.lastIndexOf("|", last - 1);
  if (last < 0 || prev < 0) return null;
  const version = Number(payload.slice(last + 1));
  const exp = Number(payload.slice(prev + 1, last));
  const email = payload.slice(0, prev);
  if (!Number.isInteger(version) || !Number.isInteger(exp) || exp < now) return null;
  return { email, version };
}

/**
 * Short check code for the QR link on an ID card. It is derived from the secret, so the verify page
 * cannot be used to look up other staff by guessing IDs.
 */
export function verifyCode(secret: string, staffId: string): string {
  return sign(secret, `verify|${staffId}`).toString("hex").slice(0, 24);
}

/** Pulls the session cookie out of a Cookie header value. */
export function cookieValue(header: string | null | undefined): string | null {
  for (const part of (header ?? "").split(";")) {
    const p = part.trim();
    if (p.startsWith(`${COOKIE}=`)) return p.slice(COOKIE.length + 1);
  }
  return null;
}

/** Set-Cookie header value that signs a browser in. */
export function setCookieHeader(token: string): string {
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_LIFETIME_SECS}`;
}

/** Set-Cookie header value that clears the cookie. */
export function clearCookieHeader(): string {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

// ---------- passwords ----------

/** Argon2id hash of a password (salted, safe to store). Same parameters as the Rust server's default. */
export async function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}

/**
 * A random password for a new account or a reset. Letters without look-alikes (no I, l, O, 0) so it is
 * easy to read and type. Uses the operating system's random source; every symbol is equally likely.
 */
export function randomPassword(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  while (out.length < GENERATED_PASSWORD_LEN) out += alphabet[randomInt(alphabet.length)];
  return out;
}
