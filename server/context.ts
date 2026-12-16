import type { Config } from "./config.js";
import { connect, type Sql } from "./db.js";
import { LocalDirStore, SupabaseStore, type FileStore } from "./storage.js";

/** Everything a request needs, created once per function instance. */
export interface AppContext {
  cfg: Config;
  sql: Sql;
  files: FileStore;
  /** Set once the admin account from the environment has been written to the database. */
  adminReady?: Promise<void>;
  /** Set once the tables and the Storage bucket exist. */
  schemaReady?: Promise<void>;
}

export function createContext(cfg: Config, overrides: Partial<Pick<AppContext, "sql" | "files">> = {}): AppContext {
  const files =
    overrides.files ??
    (cfg.storageDir ? new LocalDirStore(cfg.storageDir) : new SupabaseStore(cfg.supabaseUrl, cfg.supabaseKey, cfg.bucket));
  return { cfg, sql: overrides.sql ?? connect(cfg.databaseUrl), files };
}
