// Creates the tables (db/schema.sql) and the private Storage bucket. Safe to run again.
//   npm run db:push        reads DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { connect } from "../server/db.js";

try {
  process.loadEnvFile(".env.local");
} catch {
  // use the environment as it is
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Missing DATABASE_URL (put it in .env.local).");

const sql = connect(url);
await sql.unsafe(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
const tables = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`;
console.log(`Database ready (${tables[0]?.n} tables).`);
await sql.end();

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY && !process.env.STORAGE_DIR) {
  const bucket = process.env.SUPABASE_BUCKET || "amdg-files";
  const client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { error } = await client.storage.createBucket(bucket, { public: false });
  if (error && !/already exists/i.test(error.message)) throw new Error(`Could not create the "${bucket}" bucket: ${error.message}`);
  console.log(error ? `Storage bucket "${bucket}" already exists.` : `Storage bucket "${bucket}" created (private).`);
}
