// Copies an AMDG SQLite database (from the earlier Rust version) into Postgres and Storage.
//   npm run migrate -- path/to/amdg.db
// Reads DATABASE_URL etc. from .env.local. The target must be empty. The admin account is not copied (it comes
// from ADMIN_EMAIL / ADMIN_PASSWORD). ID cards are not copied: use "Rebuild all ID cards" afterwards, so their QR
// codes point at the new address.

import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../server/config.js";
import { createContext } from "../server/context.js";
import { tx, type Sql } from "../server/db.js";

try {
  process.loadEnvFile(".env.local");
} catch {
  // use the environment as it is
}

const path = process.argv[2];
if (!path) throw new Error("Usage: npm run migrate -- path/to/amdg.db");

const lite = new DatabaseSync(path, { readOnly: true });
const rows = (sql: string): Record<string, any>[] => lite.prepare(sql).all() as Record<string, any>[];
const ctx = createContext(loadConfig());

const existing = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM staff`)[0]?.n ?? 0;
if (existing > 0) throw new Error(`The target database already has ${existing} staff records. Migrate into an empty database.`);

/** The bytes of a file stored in the old `files` table, or null. */
const fileBytes = (id: unknown): Uint8Array | null => {
  if (id === "" || id === null || id === undefined) return null;
  const r = lite.prepare("SELECT data FROM files WHERE id = ?").get(Number(id)) as { data: Uint8Array } | undefined;
  return r ? new Uint8Array(r.data) : null;
};

async function insertAll(q: Sql, table: string, data: Record<string, unknown>[]): Promise<void> {
  for (let i = 0; i < data.length; i += 200) await q`INSERT INTO ${q(table)} ${q(data.slice(i, i + 200))}`;
}

// Photos first (outside the transaction): staff photos and check-in/out photos.
const staff = rows("SELECT * FROM staff ORDER BY id");
let photos = 0;
for (const s of staff) {
  const bytes = fileBytes(s.photo_id);
  if (bytes) {
    const key = `photos/${s.id}-migrated.jpg`;
    await ctx.files.put(key, bytes, "image/jpeg");
    s.photo_id = key;
    photos++;
  } else s.photo_id = "";
  s.card_id = ""; // rebuilt after the move
}

const sessions = rows("SELECT * FROM attendance_sessions ORDER BY id");
for (const s of sessions) {
  for (const [col, suffix] of [["login_photo_id", "in"], ["logout_photo_id", "out"]] as const) {
    const bytes = fileBytes(s[col]);
    if (bytes) {
      const key = `attendance/${s.staff_id}-${s.id}-${suffix}.jpg`;
      await ctx.files.put(key, bytes, "image/jpeg");
      s[col] = key;
      photos++;
    } else s[col] = "";
  }
}

const counts: Record<string, number> = {};
await tx(ctx.sql, async (q) => {
  const copy = async (name: string, data: Record<string, unknown>[]): Promise<void> => {
    await insertAll(q, name, data);
    counts[name] = data.length;
  };
  await copy("staff", staff);
  await copy("salary_rates", rows("SELECT * FROM salary_rates ORDER BY id"));
  await copy("bonuses", rows("SELECT * FROM bonuses ORDER BY id"));
  await copy("payments", rows("SELECT * FROM payments ORDER BY id"));
  await copy("audit_log", rows("SELECT * FROM audit_log ORDER BY id"));
  await copy("attendance_sessions", sessions);
  await copy("attendance_audit", rows("SELECT * FROM attendance_audit ORDER BY id"));
  const counters = rows("SELECT name, value FROM counters WHERE name = 'staff_id'");
  if (counters.length > 0) await insertAll(q, "counters", counters);
  // The ids were copied, so move each id counter past the largest one.
  for (const t of ["audit_log", "attendance_sessions", "attendance_audit", "payments", "salary_rates", "bonuses"]) {
    await q`SELECT setval(pg_get_serial_sequence(${t}, 'id'), COALESCE((SELECT MAX(id) FROM ${q(t)}), 1), (SELECT MAX(id) FROM ${q(t)}) IS NOT NULL)`;
  }
});

console.log("Copied:", counts, `and ${photos} photos.`);
console.log('Next: sign in as the admin and press "Rebuild all ID cards".');
await ctx.sql.end();
