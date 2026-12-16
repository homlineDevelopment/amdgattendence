// The Vercel function, driven through a real Node HTTP server (the same (req, res) handler Vercel calls).
import { mkdtempSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshContext, TEST_DB, TEST_SECRET } from "./testing.js";

let server: Server;
let base = "";
let storageDir = "";

beforeAll(async () => {
  const ctx = await freshContext();
  await ctx.sql.end();
  storageDir = mkdtempSync(join(tmpdir(), "amdg-files-"));
  Object.assign(process.env, {
    DATABASE_URL: TEST_DB,
    SESSION_SECRET: TEST_SECRET,
    STORAGE_DIR: storageDir,
    ADMIN_EMAIL: "admin@amdg.test",
    ADMIN_PASSWORD: "admin-password-1",
    PUBLIC_URL: "https://portal.example.test",
  });
  const handler = (await import("../api/[...route].js")).default;
  server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("Vercel entry", () => {
  let cookie = "";

  it("answers JSON, including errors and unknown paths", async () => {
    const me = await fetch(`${base}/api/me`);
    expect(me.status).toBe(401);
    expect(await me.json()).toEqual({ error: "Not signed in." });
    expect((await fetch(`${base}/api/nothing`)).status).toBe(404);
  });

  it("signs in with the admin from the environment and sets a Secure cookie", async () => {
    const bad = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@amdg.test", password: "nope" }) });
    expect(bad.status).toBe(401);
    const ok = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@amdg.test", password: "admin-password-1" }) });
    expect(ok.status).toBe(200);
    const set = ok.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/^amdg_session=.+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=28800$/);
    cookie = set.split(";")[0] as string;
    expect(await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()).toMatchObject({ email: "admin@amdg.test", is_admin: true });
  });

  it("creates a person, takes a multipart photo upload, and serves the photo and the ID card", async () => {
    const created = await fetch(`${base}/api/staff`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Asha Menon", email: "asha@example.test", join_date: "2026-01-05", position: "Staff", daily_rate: 1800 }),
    });
    const { id, card_error, generated_password } = (await created.json()) as { id: string; card_error: unknown; generated_password: string };
    expect([id, card_error, generated_password.length]).toEqual(["AMDG-0001", null, 14]);

    const png = await sharp({ create: { width: 900, height: 700, channels: 3, background: "#f9a61a" } }).png().toBuffer();
    const form = new FormData();
    form.append("photo", new File([new Uint8Array(png)], "me.png", { type: "image/png" }));
    const up = await fetch(`${base}/api/staff/${id}/photo`, { method: "POST", headers: { cookie }, body: form });
    expect(await up.json()).toEqual({ card_error: null });

    const photo = await fetch(`${base}/api/staff/${id}/photo`, { headers: { cookie } });
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    const meta = await sharp(Buffer.from(await photo.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([300, 400]);

    const card = await fetch(`${base}/api/staff/${id}/card`, { headers: { cookie } });
    expect(card.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await card.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    expect(readdirSync(join(storageDir, "photos")).length).toBe(1);
  });

  it("sends a CSV with the byte-order mark intact", async () => {
    const res = await fetch(`${base}/api/payments/report.csv?period=2026-11`, { headers: { cookie } });
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});
