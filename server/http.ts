// Shared request helpers: who is signed in, access rules, and response builders.

import type { Context } from "hono";
import { cookieValue, verifyCookie } from "./auth.js";
import type { AppContext } from "./context.js";
import { ApiError, bail } from "./errors.js";
import { account } from "./login.js";
import { publicStaff, type PublicStaff } from "./types.js";

/** The signed-in user. Admins may use everything; staff may only see their own record. */
export interface Me {
  email: string;
  is_admin: boolean;
  staff: PublicStaff | null;
}

const NOT_ACTIVE = "Your account is not active. Please contact the administrator.";

export async function currentUser(ctx: AppContext, c: Context): Promise<Me> {
  const token = cookieValue(c.req.header("cookie"));
  const parsed = token ? verifyCookie(ctx.cfg.sessionSecret, token) : null;
  if (!parsed) throw new ApiError(401, "Not signed in.");
  const acc = await account(ctx, parsed.email);
  if (!acc) throw new ApiError(403, NOT_ACTIVE);
  // The account changed since sign-in (password changed, disabled or deleted): the cookie no longer counts.
  if (acc.version !== parsed.version) throw new ApiError(401, "Your session has ended. Please sign in again.");
  const active = acc.staff?.status === "Active";
  if (!acc.is_admin && !active) throw new ApiError(403, NOT_ACTIVE);
  return { email: parsed.email.toLowerCase(), is_admin: acc.is_admin, staff: acc.staff ? publicStaff(acc.staff) : null };
}

export async function requireAdmin(ctx: AppContext, c: Context): Promise<Me> {
  const me = await currentUser(ctx, c);
  if (!me.is_admin) throw new ApiError(403, "Admins only.");
  return me;
}

/** Admins can view anyone; staff can view only themselves. */
export function canView(me: Me, id: string): boolean {
  return me.is_admin || me.staff?.id === id;
}

/** The staff member a personal attendance request is about. Staff always get themselves; admins must name one. */
export async function personFor(ctx: AppContext, c: Context, requested: string): Promise<string> {
  const me = await currentUser(ctx, c);
  if (me.is_admin) {
    if (requested === "") bail("Choose a staff member.");
    return requested;
  }
  const own = me.staff?.id ?? "";
  if (requested !== "" && requested !== own) throw new ApiError(403, "Not allowed.");
  return own;
}

/** The JSON body of a request, or an empty object when there is none. */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export function csvResponse(c: Context, body: string, filename: string): Response {
  return c.body(body, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
  });
}

export function bytesResponse(bytes: Uint8Array, headers: Record<string, string>): Response {
  return new Response(bytes as unknown as BodyInit, { status: 200, headers });
}
