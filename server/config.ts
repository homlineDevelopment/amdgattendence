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

export function loadConfig(env: Env = process.env): Config {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`Missing environment variable: ${name}`);
    return v;
  };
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
    databaseUrl: need("DATABASE_URL"),
    supabaseUrl: storageDir ? (env.SUPABASE_URL ?? "") : need("SUPABASE_URL"),
    supabaseKey: storageDir ? (env.SUPABASE_SERVICE_ROLE_KEY ?? "") : need("SUPABASE_SERVICE_ROLE_KEY"),
    bucket: env.SUPABASE_BUCKET?.trim() || "amdg-files",
    storageDir,
    sessionSecret,
    aadhaarKey: env.AADHAAR_KEY?.trim() || sessionSecret,
    adminEmail: env.ADMIN_EMAIL?.trim().toLowerCase() || undefined,
    adminPassword,
    publicUrl,
  };
}
