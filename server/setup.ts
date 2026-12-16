// First-use setup: the tables and the Storage bucket, created by the app itself so nothing has to be run by hand.

import type { AppContext } from "./context.js";
import { tx } from "./db.js";
import { SCHEMA_SQL } from "./schema.js";

/**
 * Creates any missing tables and columns (db/schema.sql is written to be run again) and the Storage bucket.
 * Done once per function instance. A lock makes two instances starting together take turns.
 */
export function ensureSchema(ctx: AppContext): Promise<void> {
  ctx.schemaReady ??= (async () => {
    await tx(ctx.sql, async (q) => {
      await q`SELECT pg_advisory_xact_lock(hashtext('amdg_schema'))`;
      await q.unsafe(SCHEMA_SQL);
    });
    await ctx.files.init?.();
  })().catch((e) => {
    ctx.schemaReady = undefined; // try again on the next request
    throw e;
  });
  return ctx.schemaReady;
}
