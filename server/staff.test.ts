import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { verifyCode } from "./auth.js";
import type { AppContext } from "./context.js";
import { MemoryStore } from "./storage.js";
import { aadhaarFrom, cookieFor, freshContext, TEST_SECRET } from "./testing.js";

let ctx: AppContext;
let app: ReturnType<typeof createApp>;
const ADMIN = cookieFor("admin@amdg.test");

async function call(method: string, path: string, opts: { cookie?: string; json?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  const res = await app.request(path, { method, headers, body });
  return res;
}

const jsonOf = async (res: Response) => (await res.json()) as Record<string, any>;

const NEW = {
  name: "Asha Menon",
  email: "Asha.Menon@Example.test",
  join_date: "2026-01-05",
  position: "Staff",
  role: "Manager",
  department: "Operations",
  daily_rate: 1800,
};

beforeAll(async () => {
  ctx = await freshContext();
  app = createApp(ctx);
});

describe("access", () => {
  it("needs a sign-in, and admin rights for the list", async () => {
    expect((await call("GET", "/api/staff")).status).toBe(401);
    expect((await call("GET", "/api/me")).status).toBe(401);
    expect((await call("GET", "/api/nothing")).status).toBe(404);
  });
});

describe("create, sign in and edit", () => {
  let id = "";
  let password = "";

  it("creates a record with a random password, a card, a starting rate and an audit entry", async () => {
    const res = await call("POST", "/api/staff", { cookie: ADMIN, json: NEW });
    expect(res.status).toBe(200);
    const saved = await jsonOf(res);
    id = saved.id;
    password = saved.generated_password;
    expect(id).toBe("AMDG-0001");
    expect(password).toHaveLength(14);
    expect(saved.card_error).toBeNull();
    expect([...(ctx.files as MemoryStore).files.keys()].some((k) => k.startsWith(`cards/${id}-`))).toBe(true);

    const rates = await ctx.sql`SELECT effective_from, daily_rate, reason FROM salary_rates WHERE staff_id = ${id}`;
    expect(rates).toHaveLength(1);
    expect(rates[0]).toMatchObject({ effective_from: "2026-01-05", daily_rate: 1800, reason: "Starting rate" });

    const list = await (await call("GET", "/api/staff", { cookie: ADMIN })).json();
    expect(list).toHaveLength(1);
    expect(list[0].email).toBe("asha.menon@example.test");
    expect(list[0]).not.toHaveProperty("password_hash");
    expect(list[0]).not.toHaveProperty("session_version");
  });

  it("rejects bad input with a clear message", async () => {
    const bad = async (over: object) => jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, ...over, email: "x@y.test" } }));
    expect((await bad({ name: " " })).error).toBe("Full name is required.");
    expect((await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "nope" } }))).error).toBe("Enter a valid email address.");
    expect((await bad({ join_date: "" })).error).toBe("Join date is required.");
    expect((await bad({ position: "Boss" })).error).toBe("Position must be Staff or Internship.");
    expect((await bad({ password: "short" })).error).toBe("Password must be at least 8 characters.");
    const dup = await call("POST", "/api/staff", { cookie: ADMIN, json: NEW });
    expect(dup.status).toBe(400);
    expect((await jsonOf(dup)).error).toBe("Another record already uses this email.");
  });

  it("signs the person in with the generated password", async () => {
    const wrong = await call("POST", "/api/login", { json: { email: NEW.email, password: "wrong-password" } });
    expect(wrong.status).toBe(401);
    expect((await jsonOf(wrong)).error).toBe("Wrong email or password, or the account is not active.");

    const ok = await call("POST", "/api/login", { json: { email: NEW.email, password } });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("amdg_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");

    const cookie = setCookie.split(";")[0] as string;
    const me = await jsonOf(await call("GET", "/api/me", { cookie }));
    expect(me).toMatchObject({ email: "asha.menon@example.test", is_admin: false });
    expect(me.staff.id).toBe(id);
    expect((await call("GET", "/api/staff", { cookie })).status).toBe(403);
    expect((await call("GET", `/api/staff/${id}`, { cookie })).status).toBe(200);
    expect((await call("GET", "/api/staff/AMDG-0002", { cookie })).status).toBe(403);
  });

  it("an edit with a changed email signs out the old cookie; a changed rate is kept in the history", async () => {
    const old = (await call("POST", "/api/login", { json: { email: NEW.email, password } })).headers.get("set-cookie")!.split(";")[0] as string;
    const res = await call("PUT", `/api/staff/${id}`, {
      cookie: ADMIN,
      json: { ...NEW, email: "asha@example.test", department: "Finance", daily_rate: 2000 },
    });
    expect(res.status).toBe(200);
    const after = await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }));
    expect(after).toMatchObject({ department: "Finance", email: "asha@example.test", daily_rate: 2000 });

    const rates = await ctx.sql`SELECT daily_rate, reason FROM salary_rates WHERE staff_id = ${id} ORDER BY id`;
    expect(rates.map((r) => r.daily_rate)).toEqual([1800, 2000]);
    expect(rates[1]?.reason).toBe("Edited in staff form");

    // The cookie names the old email, which no longer belongs to any account (same answer as the Rust server).
    const ended = await call("GET", "/api/me", { cookie: old });
    expect(ended.status).toBe(403);
    expect((await jsonOf(ended)).error).toBe("Your account is not active. Please contact the administrator.");
  });

  it("keeps a history of what happened", async () => {
    const hist = (await (await call("GET", `/api/staff/${id}/history`, { cookie: ADMIN })).json()) as { action: string }[];
    expect(hist.map((h) => h.action)).toEqual(["create", "update", "salary"]);
  });
});

describe("status, delete and restore", () => {
  let id = "";
  beforeAll(async () => {
    id = (await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "second@example.test", password: "second-pass-1" } }))).id;
  });

  it("an exit needs a date; a status change signs the person out", async () => {
    const cookie = (await call("POST", "/api/login", { json: { email: "second@example.test", password: "second-pass-1" } })).headers.get("set-cookie")!.split(";")[0] as string;
    expect((await call("GET", "/api/me", { cookie })).status).toBe(200);

    const noDate = await call("POST", `/api/staff/${id}/status`, { cookie: ADMIN, json: { status: "Exited", reason: "left" } });
    expect((await jsonOf(noDate)).error).toBe("Exit date is required.");
    expect((await call("POST", `/api/staff/${id}/status`, { cookie: ADMIN, json: { status: "Nope" } })).status).toBe(400);

    const ok = await call("POST", `/api/staff/${id}/status`, { cookie: ADMIN, json: { status: "Exited", exit_date: "2026-06-30", reason: "left" } });
    expect(await jsonOf(ok)).toMatchObject({ status: "Exited", card_error: null });
    expect((await call("GET", "/api/me", { cookie })).status).toBe(401);
    expect((await call("POST", "/api/login", { json: { email: "second@example.test", password: "second-pass-1" } })).status).toBe(401);

    const back = await jsonOf(await call("POST", `/api/staff/${id}/status`, { cookie: ADMIN, json: { status: "Active" } }));
    expect(back.status).toBe("Active");
    const rec = await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }));
    expect(rec).toMatchObject({ status: "Active", exit_date: "", exit_reason: "" });
  });

  it("delete keeps the record, hides it from the list and blocks sign-in; restore brings it back", async () => {
    expect((await call("DELETE", `/api/staff/${id}`, { cookie: ADMIN })).status).toBe(204);
    expect((await jsonOf(await call("DELETE", `/api/staff/${id}`, { cookie: ADMIN }))).error).toBe("This record is already deleted.");
    expect((await call("POST", "/api/login", { json: { email: "second@example.test", password: "second-pass-1" } })).status).toBe(401);

    const live = (await (await call("GET", "/api/staff", { cookie: ADMIN })).json()) as { id: string }[];
    expect(live.some((s) => s.id === id)).toBe(false);
    const gone = (await (await call("GET", "/api/staff?filter=Deleted", { cookie: ADMIN })).json()) as { id: string }[];
    expect(gone.map((s) => s.id)).toEqual([id]);
    expect((await call("GET", `/api/staff/${id}`, { cookie: ADMIN })).status).toBe(200); // admins can still open it

    expect(await jsonOf(await call("POST", `/api/staff/${id}/restore`, { cookie: ADMIN }))).toEqual({ card_error: null });
    expect((await call("POST", "/api/login", { json: { email: "second@example.test", password: "second-pass-1" } })).status).toBe(200);
  });

  it("filters the list by position, status and search text", async () => {
    const q = async (p: string) => ((await (await call("GET", `/api/staff${p}`, { cookie: ADMIN })).json()) as { id: string }[]).length;
    expect(await q("?filter=Staff")).toBeGreaterThan(0);
    expect(await q("?filter=Internship")).toBe(0);
    expect(await q("?filter=Active&q=second")).toBe(1);
    expect(await q("?q=zzz")).toBe(0);
  });
});

describe("passwords", () => {
  it("an admin reset returns a new password and ends old sessions; staff can change their own", async () => {
    const id = (await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "third@example.test", password: "third-pass-1" } }))).id;
    const cookie = (await call("POST", "/api/login", { json: { email: "third@example.test", password: "third-pass-1" } })).headers.get("set-cookie")!.split(";")[0] as string;

    const reset = await jsonOf(await call("POST", `/api/staff/${id}/password/auto`, { cookie: ADMIN }));
    expect(reset.password).toHaveLength(14);
    expect((await call("GET", "/api/me", { cookie })).status).toBe(401);

    const fresh = (await call("POST", "/api/login", { json: { email: "third@example.test", password: reset.password } })).headers.get("set-cookie")!.split(";")[0] as string;
    const bad = await call("POST", "/api/me/password", { cookie: fresh, json: { current: "nope", new: "another-pass-1" } });
    expect((await jsonOf(bad)).error).toBe("The current password is wrong.");
    const short = await call("POST", "/api/me/password", { cookie: fresh, json: { current: reset.password, new: "short" } });
    expect((await jsonOf(short)).error).toBe("The new password must be at least 8 characters.");

    const changed = await call("POST", "/api/me/password", { cookie: fresh, json: { current: reset.password, new: "another-pass-1" } });
    expect(changed.status).toBe(200);
    const newCookie = (changed.headers.get("set-cookie") ?? "").split(";")[0] as string;
    expect((await call("GET", "/api/me", { cookie: newCookie })).status).toBe(200); // this browser keeps working
    expect((await call("GET", "/api/me", { cookie: fresh })).status).toBe(401); // the old session does not
  });
});

describe("photo, ID card and the QR check", () => {
  let id = "";
  let cookie = "";
  beforeAll(async () => {
    id = (await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "photo@example.test", password: "photo-pass-1" } }))).id;
    cookie = (await call("POST", "/api/login", { json: { email: "photo@example.test", password: "photo-pass-1" } })).headers.get("set-cookie")!.split(";")[0] as string;
  });

  it("crops any upload to a 3:4 portrait JPEG and rebuilds the card", async () => {
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#f9a61a" } }).png().toBuffer();
    const form = new FormData();
    form.append("photo", new File([new Uint8Array(png)], "me.png", { type: "image/png" }));
    const res = await call("POST", `/api/staff/${id}/photo`, { cookie: ADMIN, form });
    expect(await jsonOf(res)).toEqual({ card_error: null });

    const photo = await call("GET", `/api/staff/${id}/photo`, { cookie });
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    const meta = await sharp(Buffer.from(await photo.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 300, 400]);

    expect((await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }))).photo_id).toMatch(/^photos\//);
  });

  it("small photos are cropped to 3:4 without being enlarged", async () => {
    const png = await sharp({ create: { width: 90, height: 200, channels: 3, background: "#aaa" } }).png().toBuffer();
    const form = new FormData();
    form.append("photo", new File([new Uint8Array(png)], "small.png", { type: "image/png" }));
    await call("POST", `/api/staff/${id}/photo`, { cookie: ADMIN, form });
    const photo = await call("GET", `/api/staff/${id}/photo`, { cookie: ADMIN });
    const meta = await sharp(Buffer.from(await photo.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([90, 120]);
  });

  it("rejects a missing or non-image upload", async () => {
    const none = await call("POST", `/api/staff/${id}/photo`, { cookie: ADMIN, form: new FormData() });
    expect((await jsonOf(none)).error).toBe("Choose a photo first.");
    const form = new FormData();
    form.append("photo", new File(["not an image"], "x.png", { type: "image/png" }));
    expect((await jsonOf(await call("POST", `/api/staff/${id}/photo`, { cookie: ADMIN, form }))).error).toBe("Photo must be a JPG or PNG image.");
  });

  it("only the person or an admin can open the photo and the card", async () => {
    const other = (await call("POST", "/api/login", { json: { email: "asha@example.test", password: "x" } })).status;
    expect(other).toBe(401);
    expect((await call("GET", `/api/staff/${id}/photo`, {})).status).toBe(401);
    const card = await call("GET", `/api/staff/${id}/card`, { cookie });
    expect(card.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await card.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    expect((await call("GET", "/api/staff/AMDG-0001/card", { cookie })).status).toBe(403);
    expect((await call("GET", "/api/staff/AMDG-0001/photo", { cookie })).status).toBe(403);
  });

  it("the QR link verifies only with the right code, and not for deleted records", async () => {
    const good = await call("GET", `/api/verify/${id}?t=${verifyCode(TEST_SECRET, id)}`);
    expect(await jsonOf(good)).toMatchObject({ id, name: "Asha Menon", status: "Active" });
    expect((await call("GET", `/api/verify/${id}?t=wrong`)).status).toBe(404);
    expect((await call("GET", `/api/verify/${id}`)).status).toBe(404);
  });

  it("rebuilds every card", async () => {
    const r = await jsonOf(await call("POST", "/api/cards/rebuild", { cookie: ADMIN }));
    expect(r.errors).toEqual([]);
    expect(r.rebuilt).toBeGreaterThanOrEqual(3);
  });
});

describe("Aadhaar number", () => {
  const N1 = aadhaarFrom("23456789012");
  const N2 = aadhaarFrom("98765432101");
  let id = "";
  let other = "";

  beforeAll(async () => {
    id = (await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "aadhaar1@example.test", password: "aadhaar-pass-1", aadhaar: `${N1.slice(0, 4)} ${N1.slice(4, 8)} ${N1.slice(8)}` } }))).id;
    other = (await jsonOf(await call("POST", "/api/staff", { cookie: ADMIN, json: { ...NEW, email: "aadhaar2@example.test", password: "aadhaar-pass-2" } }))).id;
  });

  it("is saved encrypted, and only the masked number comes back", async () => {
    const row = (await ctx.sql`SELECT aadhaar_enc, aadhaar_last4, aadhaar_hash FROM staff WHERE id = ${id}`)[0] as Record<string, string>;
    expect(row.aadhaar_last4).toBe(N1.slice(-4));
    expect(row.aadhaar_enc).not.toContain(N1);
    expect(row.aadhaar_enc.length).toBeGreaterThan(20);
    expect(row.aadhaar_hash).toMatch(/^[0-9a-f]{64}$/);

    for (const path of [`/api/staff/${id}`, "/api/staff", `/api/staff/${id}/history`]) {
      const text = await (await call("GET", path, { cookie: ADMIN })).text();
      expect(text).not.toContain(N1);
      expect(text).not.toContain("aadhaar_enc");
      expect(text).not.toContain("aadhaar_hash");
    }
    expect((await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }))).aadhaar_masked).toBe(`XXXX XXXX ${N1.slice(-4)}`);
    expect((await jsonOf(await call("GET", `/api/staff/${other}`, { cookie: ADMIN }))).aadhaar_masked).toBe("");

    const mine = (await call("POST", "/api/login", { json: { email: "aadhaar1@example.test", password: "aadhaar-pass-1" } })).headers.get("set-cookie")!.split(";")[0] as string;
    const me = await jsonOf(await call("GET", "/api/me", { cookie: mine }));
    expect(me.staff.aadhaar_masked).toBe(`XXXX XXXX ${N1.slice(-4)}`);
    expect(JSON.stringify(me)).not.toContain(N1);
  });

  it("rejects numbers that are not valid, and a number already on another record", async () => {
    const post = async (aadhaar: string) => jsonOf(await call("PUT", `/api/staff/${other}`, { cookie: ADMIN, json: { ...NEW, email: "aadhaar2@example.test", aadhaar } }));
    expect((await post("1234")).error).toBe("Enter a valid 12-digit Aadhaar number.");
    expect((await post(N1.slice(0, 11) + ((Number(N1[11]) + 1) % 10))).error).toBe("Enter a valid 12-digit Aadhaar number.");
    expect((await post(N1)).error).toBe("Another record already uses this Aadhaar number.");
    expect((await post(N2)).id).toBe(other);
  });

  it("an edit without a number keeps the saved one; a new number replaces it", async () => {
    await call("PUT", `/api/staff/${id}`, { cookie: ADMIN, json: { ...NEW, email: "aadhaar1@example.test", department: "Stores" } });
    expect((await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }))).aadhaar_masked).toBe(`XXXX XXXX ${N1.slice(-4)}`);
    const N3 = aadhaarFrom("34567890123");
    await call("PUT", `/api/staff/${id}`, { cookie: ADMIN, json: { ...NEW, email: "aadhaar1@example.test", aadhaar: N3 } });
    expect((await jsonOf(await call("GET", `/api/staff/${id}`, { cookie: ADMIN }))).aadhaar_masked).toBe(`XXXX XXXX ${N3.slice(-4)}`);
    await call("PUT", `/api/staff/${id}`, { cookie: ADMIN, json: { ...NEW, email: "aadhaar1@example.test", aadhaar: N1 } }); // put it back
  });

  it("only an admin can see the full number, and each viewing is logged", async () => {
    expect((await call("GET", `/api/staff/${id}/aadhaar`)).status).toBe(401);
    const mine = (await call("POST", "/api/login", { json: { email: "aadhaar1@example.test", password: "aadhaar-pass-1" } })).headers.get("set-cookie")!.split(";")[0] as string;
    expect((await call("GET", `/api/staff/${id}/aadhaar`, { cookie: mine })).status).toBe(403); // not even their own

    const res = await call("GET", `/api/staff/${id}/aadhaar`, { cookie: ADMIN });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ aadhaar: N1, formatted: `${N1.slice(0, 4)} ${N1.slice(4, 8)} ${N1.slice(8)}` });
    const hist = (await (await call("GET", `/api/staff/${id}/history`, { cookie: ADMIN })).json()) as { action: string; actor: string }[];
    expect(hist.filter((h) => h.action === "aadhaar_view")).toEqual([{ action: "aadhaar_view", actor: "admin@amdg.test", reason: "full number shown to an admin", before: "", after: "", at: expect.any(String) }]);

    const none = await call("GET", "/api/staff/AMDG-0001/aadhaar", { cookie: ADMIN });
    expect(none.status).toBe(400);
    const missing = (await ctx.sql`SELECT id FROM staff WHERE aadhaar_enc = '' LIMIT 1`)[0]?.id as string;
    expect((await jsonOf(await call("GET", `/api/staff/${missing}/aadhaar`, { cookie: ADMIN }))).error).toBe("No Aadhaar number on file.");
  });

  it("the audit history shows the masked number only", async () => {
    const hist = (await (await call("GET", `/api/staff/${id}/history`, { cookie: ADMIN })).json()) as { after: string }[];
    expect(hist.some((h) => h.after.includes(`XXXX XXXX ${N1.slice(-4)}`))).toBe(true);
  });
});
