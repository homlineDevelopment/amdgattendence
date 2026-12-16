import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { AppContext } from "./context.js";
import { connect } from "./db.js";
import { SCHEMA_SQL } from "./schema.js";
import { ensureSchema } from "./setup.js";
import { MemoryStore } from "./storage.js";
import { testConfig, TEST_DB } from "./testing.js";

const emptyDatabase = async () => {
  const sql = connect(TEST_DB);
  await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  return sql;
};
const context = (sql: ReturnType<typeof connect>): AppContext => ({ cfg: testConfig(), sql, files: new MemoryStore() });
const tables = async (ctx: AppContext) =>
  (await ctx.sql<{ t: string }[]>`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`).map((r) => r.t);

describe("embedded schema", () => {
  it("is the same as db/schema.sql (run `npm run schema:gen` after changing the SQL)", () => {
    const file = readFileSync(fileURLToPath(new URL("../db/schema.sql", import.meta.url)), "utf8").replaceAll("\r\n", "\n");
    expect(SCHEMA_SQL).toBe(file);
  });
});

describe("first-use setup", () => {
  it("creates every table in an empty database, and can run again", async () => {
    const ctx = context(await emptyDatabase());
    expect(await tables(ctx)).toEqual([]);
    await ensureSchema(ctx);
    expect(await tables(ctx)).toEqual(["admins", "attendance_audit", "attendance_sessions", "audit_log", "bonuses", "counters", "login_attempts", "payments", "salary_rates", "staff"]);
    const again = context(ctx.sql); // a second instance against the same database
    await ensureSchema(again);
    expect((await tables(again)).length).toBe(10);
  });

  it("copes with several instances starting at the same moment", async () => {
    const first = context(await emptyDatabase());
    const others = [context(connect(TEST_DB)), context(connect(TEST_DB))];
    await Promise.all([first, ...others].map((c) => ensureSchema(c)));
    expect((await tables(first)).length).toBe(10);
    await Promise.all(others.map((c) => c.sql.end()));
  });

  it("the first API request on an empty database works and creates the admin", async () => {
    const ctx = context(await emptyDatabase());
    const app = createApp(ctx);
    expect((await app.request("/api/me")).status).toBe(401);
    expect((await ctx.sql`SELECT email FROM admins`).map((r) => r.email)).toEqual(["admin@amdg.test"]);
  });

  it("starts again after a failure, instead of staying broken", async () => {
    const ctx = context(connect("postgres://amdg:wrong-password@127.0.0.1:5432/amdg_test"));
    await expect(ensureSchema(ctx)).rejects.toThrow();
    expect(ctx.schemaReady).toBeUndefined();
    await ctx.sql.end();
  });
});
