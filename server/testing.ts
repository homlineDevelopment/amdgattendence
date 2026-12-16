// Helpers for tests: a fresh local Postgres schema per test file, and an in-memory file store.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verhoeffCheckDigit } from "./aadhaar.js";
import { createCookie } from "./auth.js";
import type { Config } from "./config.js";
import type { AppContext } from "./context.js";
import { connect } from "./db.js";
import { MemoryStore } from "./storage.js";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://amdg:amdg@127.0.0.1:5432/amdg_test";
export const TEST_SECRET = "test-secret-test-secret-test-secret-123";

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    databaseUrl: TEST_DB,
    supabaseUrl: "",
    supabaseKey: "",
    bucket: "test",
    storageDir: undefined,
    sessionSecret: TEST_SECRET,
    aadhaarKey: TEST_SECRET,
    adminEmail: "admin@amdg.test",
    adminPassword: "admin-password-1",
    publicUrl: "http://localhost:8080",
    ...over,
  };
}

/** Drops everything in the test database and creates the schema again. */
export async function freshContext(over: Partial<Config> = {}): Promise<AppContext> {
  const sql = connect(TEST_DB);
  await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const schema = readFileSync(fileURLToPath(new URL("../db/schema.sql", import.meta.url)), "utf8");
  await sql.unsafe(schema);
  return { cfg: testConfig(over), sql, files: new MemoryStore() };
}

/** A Cookie header for a signed-in user, made without needing a password. */
export function cookieFor(email: string, version = 0): string {
  return `amdg_session=${createCookie(TEST_SECRET, email, version)}`;
}

/** Inserts a staff row with sensible defaults. */
export async function addStaff(ctx: AppContext, over: Record<string, string | number> = {}): Promise<string> {
  const n = Number((await ctx.sql`SELECT COALESCE(MAX(substr(id, 6)::int), 0) + 1 AS n FROM staff`)[0]?.n ?? 1);
  const row = {
    id: `AMDG-${String(n).padStart(4, "0")}`,
    name: "Test Person",
    email: `person${n}@example.test`,
    join_date: "2026-01-01",
    position: "Staff",
    status: "Active",
    password_hash: "",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  };
  await ctx.sql`INSERT INTO staff ${ctx.sql(row)}`;
  return row.id;
}

/** A syntactically valid Aadhaar number made from 11 digits (the 12th is the check digit). */
export const aadhaarFrom = (payload11: string): string => payload11 + verhoeffCheckDigit(payload11);
