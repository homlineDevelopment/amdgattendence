import type { Hono } from "hono";
import { clearCookieHeader, createCookie, setCookieHeader } from "../auth.js";
import type { AppContext } from "../context.js";
import { ApiError, bail } from "../errors.js";
import { bytesResponse, canView, currentUser, readJson, requireAdmin } from "../http.js";
import { account, checkLogin } from "../login.js";
import * as model from "../model.js";
import { normalizePhoto } from "../card.js";
import { formatAadhaar } from "../aadhaar.js";
import { publicStaff } from "../types.js";

const WRONG = "Wrong email or password, or the account is not active.";

export function staffRoutes(app: Hono, ctx: AppContext): void {
  const signedIn = (email: string, version: number): Response => {
    const token = createCookie(ctx.cfg.sessionSecret, email, version);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Set-Cookie": setCookieHeader(token) },
    });
  };

  // ---------- sign-in ----------

  app.post("/api/login", async (c) => {
    const b = (await readJson(c)) as { email?: unknown; password?: unknown };
    const email = typeof b.email === "string" ? b.email : "";
    const password = typeof b.password === "string" ? b.password : "";
    // Too many failed attempts returns its own message from checkLogin (HTTP 400).
    if (!(await checkLogin(ctx, email, password))) throw new ApiError(401, WRONG);
    const clean = email.trim().toLowerCase();
    const acc = await account(ctx, clean);
    if (!acc) throw new ApiError(401, WRONG);
    return signedIn(clean, acc.version);
  });

  app.post("/api/logout", (c) =>
    c.json({ ok: true }, 200, { "Set-Cookie": clearCookieHeader() }),
  );

  app.get("/api/me", async (c) => c.json(await currentUser(ctx, c)));

  /** A staff member changes their own password. Other sessions stop working; this browser gets a fresh cookie. */
  app.post("/api/me/password", async (c) => {
    const me = await currentUser(ctx, c);
    if (!me.staff) bail("No staff record is linked to this account.");
    const b = (await readJson(c)) as { current?: unknown; new?: unknown };
    const version = await model.changeOwnPassword(
      ctx,
      me.staff.id,
      typeof b.current === "string" ? b.current : "",
      typeof b.new === "string" ? b.new : "",
      me.email,
    );
    return signedIn(me.email, version);
  });

  // ---------- staff ----------

  app.get("/api/staff", async (c) => {
    await requireAdmin(ctx, c);
    const rows = await model.list(ctx, c.req.query("filter") ?? "All", c.req.query("q") ?? "");
    return c.json(rows.map(publicStaff));
  });

  app.post("/api/staff", async (c) => {
    const me = await requireAdmin(ctx, c);
    return c.json(await model.save(ctx, model.parseStaffForm(await readJson(c)), me.email));
  });

  app.get("/api/staff/:id", async (c) => {
    const me = await currentUser(ctx, c);
    const id = c.req.param("id");
    if (!canView(me, id)) throw new ApiError(403, "Not allowed.");
    return c.json(publicStaff(await model.find(ctx, id)));
  });

  app.put("/api/staff/:id", async (c) => {
    const me = await requireAdmin(ctx, c);
    const f = model.parseStaffForm(await readJson(c));
    f.id = c.req.param("id"); // the URL decides which record is changed
    return c.json(await model.save(ctx, f, me.email));
  });

  /** "Delete record": a soft delete. The record and its history are kept; the person can no longer sign in. */
  app.delete("/api/staff/:id", async (c) => {
    const me = await requireAdmin(ctx, c);
    await model.deleteStaff(ctx, c.req.param("id"), me.email);
    return c.body(null, 204);
  });

  app.post("/api/staff/:id/restore", async (c) => {
    const me = await requireAdmin(ctx, c);
    return c.json({ card_error: await model.restore(ctx, c.req.param("id"), me.email) });
  });

  app.post("/api/staff/:id/status", async (c) => {
    const me = await requireAdmin(ctx, c);
    const f = model.parseStatusForm(await readJson(c));
    const card_error = await model.setStatus(ctx, c.req.param("id"), f, me.email);
    return c.json({ status: f.status, card_error });
  });

  app.post("/api/staff/:id/password/auto", async (c) => {
    const me = await requireAdmin(ctx, c);
    return c.json({ password: await model.resetPassword(ctx, c.req.param("id"), me.email) });
  });

  /** The full Aadhaar number (admins only). Every viewing is recorded in the person's history. */
  app.get("/api/staff/:id/aadhaar", async (c) => {
    const me = await requireAdmin(ctx, c);
    const digits = await model.revealAadhaar(ctx, c.req.param("id"), me.email);
    return c.json({ aadhaar: digits, formatted: formatAadhaar(digits) }, 200, { "Cache-Control": "no-store" });
  });

  /** The audit history of one staff member (admins only). */
  app.get("/api/staff/:id/history", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await model.auditFor(ctx, c.req.param("id")));
  });

  // ---------- photo and ID card ----------

  app.get("/api/staff/:id/photo", async (c) => {
    const me = await currentUser(ctx, c);
    const id = c.req.param("id");
    if (!canView(me, id)) throw new ApiError(403, "Not allowed.");
    let bytes: Uint8Array;
    try {
      bytes = await model.photoBytes(ctx, id);
    } catch {
      throw new ApiError(404, "No photo.");
    }
    return bytesResponse(bytes, { "Content-Type": "image/jpeg", "Cache-Control": "private, no-cache" });
  });

  app.post("/api/staff/:id/photo", async (c) => {
    await requireAdmin(ctx, c);
    let file: unknown;
    try {
      file = (await c.req.parseBody())["photo"];
    } catch {
      bail("upload failed");
    }
    if (!(file instanceof File) || file.size === 0) bail("Choose a photo first.");
    const jpeg = await normalizePhoto(new Uint8Array(await file.arrayBuffer()));
    return c.json({ card_error: await model.uploadPhoto(ctx, c.req.param("id"), jpeg) });
  });

  app.get("/api/staff/:id/card", async (c) => {
    const me = await currentUser(ctx, c);
    const id = c.req.param("id");
    if (!canView(me, id)) throw new ApiError(403, "Not allowed.");
    return bytesResponse(await model.cardBytes(ctx, id), {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="AMDG-ID-${id}.pdf"`,
      "Cache-Control": "private, no-store",
    });
  });

  app.post("/api/staff/:id/card", async (c) => {
    await requireAdmin(ctx, c);
    await model.issueCard(ctx, c.req.param("id"));
    return c.json({ card_error: null });
  });

  app.post("/api/cards/rebuild", async (c) => {
    await requireAdmin(ctx, c);
    return c.json(await model.rebuildAllCards(ctx));
  });

  // ---------- public card check (the QR code target) ----------

  app.get("/api/verify/:id", async (c) => {
    const s = await model.verifyCard(ctx, c.req.param("id"), c.req.query("t") ?? "");
    if (!s) throw new ApiError(404, "This ID card could not be verified.");
    return c.json({ id: s.id, name: s.name, position: s.position, department: s.department, status: s.status });
  });
}
