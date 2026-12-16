// Settings come from environment variables (Vercel dashboard, or .env.local for local work).

export interface Config {
  /** Supabase Postgres connection string (use the transaction pooler URL on Vercel). */
  databaseUrl: string;
  supabaseUrl: string;
  /** Service-role key. Server only: it bypasses Supabase's row rules. Never send it to the browser. */
  supabaseKey: string;
  bucket: string;
  /** Set to keep photos and cards in a local folder instead of Supabase Storage (local work and tests). */
  storageDir: string | undefined;
  /** At least 32 characters. Signs session cookies and ID-card check codes. */
  sessionSecret: string;
  /** Encrypts Aadhaar numbers. Set AADHAAR_KEY and never change it, or saved numbers cannot be read. Defaults to SESSION_SECRET. */
  aadhaarKey: string;
  adminEmail: string | undefined;
  adminPassword: string | undefined;
  /** Public address, printed in the ID card QR code (no trailing slash). */
  publicUrl: string;
}

type Env = Record<string, string | undefined>;

function fail(message: string): never {
  throw new Error(message);
}

export function loadConfig(env: Env = process.env): Config {
  /** The first of these settings that has a value (several names are accepted for the same setting). */
  const pick = (...names: string[]): string | undefined => {
    for (const n of names) {
      const v = env[n]?.trim();
      if (v) return v;
    }
    return undefined;
  };
  const need = (...names: string[]): string => pick(...names) ?? fail(`Missing environment variable: ${names[0]}`);
  const sessionSecret = need("SESSION_SECRET");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");

  const adminPassword = env.ADMIN_PASSWORD || undefined;
  if (adminPassword !== undefined && adminPassword.length < 8) {
    throw new Error("ADMIN_PASSWORD must be at least 8 characters");
  }

  const storageDir = env.STORAGE_DIR?.trim() || undefined;
  const vercelHost = env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  const publicUrl = (env.PUBLIC_URL?.trim() || (vercelHost ? `https://${vercelHost}` : "http://localhost:8080")).replace(/\/+$/, "");

  return {
    // The Vercel + Supabase integration names these POSTGRES_URL, NEXT_PUBLIC_SUPABASE_URL and so on (and with a
    // custom prefix, for example DATABASE_POSTGRES_URL), so those are accepted too.
    databaseUrl: need("DATABASE_URL", "POSTGRES_URL", "DATABASE_POSTGRES_URL"),
    supabaseUrl: storageDir ? (pick("SUPABASE_URL") ?? "") : need("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "DATABASE_SUPABASE_URL"),
    supabaseKey: storageDir
      ? (pick("SUPABASE_SERVICE_ROLE_KEY") ?? "")
      : need("SUPABASE_SERVICE_ROLE_KEY", "DATABASE_SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "DATABASE_SUPABASE_SECRET_KEY"),
    bucket: env.SUPABASE_BUCKET?.trim() || "amdg-files",
    storageDir,
    sessionSecret,
    aadhaarKey: env.AADHAAR_KEY?.trim() || sessionSecret,
    // ADMIN_EMAILS (a list, from the earlier version) is accepted too: its first address is the admin.
    adminEmail: (pick("ADMIN_EMAIL") ?? pick("ADMIN_EMAILS")?.split(/[\s,;]+/)[0])?.toLowerCase() || undefined,
    adminPassword,
    publicUrl,
  };
}
