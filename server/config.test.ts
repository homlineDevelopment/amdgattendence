import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { cleanUrl } from "./db.js";

const SECRET = "a-session-secret-that-is-long-enough-123";
const base = { SESSION_SECRET: SECRET };

describe("loadConfig", () => {
  it("reads the names this app documents", () => {
    const c = loadConfig({ ...base, DATABASE_URL: "postgres://a", SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", ADMIN_EMAIL: "Admin@X.com", ADMIN_PASSWORD: "password-1" });
    expect(c).toMatchObject({ databaseUrl: "postgres://a", supabaseUrl: "https://x.supabase.co", supabaseKey: "k", adminEmail: "admin@x.com", bucket: "amdg-files", aadhaarKey: SECRET });
  });

  it("accepts the names the Vercel and Supabase integration creates", () => {
    const c = loadConfig({
      ...base,
      POSTGRES_URL: "postgres://pooled",
      NEXT_PUBLIC_SUPABASE_URL: "https://y.supabase.co",
      DATABASE_SUPABASE_SERVICE_ROLE_KEY: "svc",
      ADMIN_EMAILS: "First@X.com, second@x.com",
    });
    expect(c).toMatchObject({ databaseUrl: "postgres://pooled", supabaseUrl: "https://y.supabase.co", supabaseKey: "svc", adminEmail: "first@x.com" });
  });

  it("prefers this app's own names when both are set", () => {
    const c = loadConfig({ ...base, DATABASE_URL: "own", POSTGRES_URL: "integration", SUPABASE_URL: "u", SUPABASE_SERVICE_ROLE_KEY: "k", ADMIN_EMAIL: "me@x.com", ADMIN_EMAILS: "other@x.com" });
    expect([c.databaseUrl, c.adminEmail]).toEqual(["own", "me@x.com"]);
  });

  it("says which setting is missing, in the order they are checked", () => {
    expect(() => loadConfig({})).toThrow("Missing environment variable: SESSION_SECRET");
    expect(() => loadConfig(base)).toThrow("Missing environment variable: DATABASE_URL");
    expect(() => loadConfig({ ...base, DATABASE_URL: "x" })).toThrow("Missing environment variable: SUPABASE_URL");
    expect(() => loadConfig({ ...base, DATABASE_URL: "x", SUPABASE_URL: "u" })).toThrow("Missing environment variable: SUPABASE_SERVICE_ROLE_KEY");
    expect(() => loadConfig({ SESSION_SECRET: "   " })).toThrow("Missing environment variable: SESSION_SECRET");
  });

  it("checks lengths", () => {
    expect(() => loadConfig({ SESSION_SECRET: "short" })).toThrow("SESSION_SECRET must be at least 32 characters");
    expect(() => loadConfig({ ...base, DATABASE_URL: "x", STORAGE_DIR: "/tmp/f", ADMIN_PASSWORD: "short" })).toThrow("ADMIN_PASSWORD must be at least 8 characters");
  });

  it("needs no Supabase settings when files are kept in a local folder", () => {
    const c = loadConfig({ ...base, DATABASE_URL: "x", STORAGE_DIR: "/tmp/f" });
    expect([c.storageDir, c.supabaseUrl, c.supabaseKey]).toEqual(["/tmp/f", "", ""]);
  });

  it("uses a separate Aadhaar key when given, and the Vercel address for ID card links", () => {
    const c = loadConfig({ ...base, DATABASE_URL: "x", STORAGE_DIR: "/t", AADHAAR_KEY: "another-key", VERCEL_PROJECT_PRODUCTION_URL: "app.vercel.app" });
    expect([c.aadhaarKey, c.publicUrl]).toEqual(["another-key", "https://app.vercel.app"]);
    expect(loadConfig({ ...base, DATABASE_URL: "x", STORAGE_DIR: "/t", PUBLIC_URL: "https://portal.test/" }).publicUrl).toBe("https://portal.test");
  });
});

describe("cleanUrl", () => {
  it("drops the pooler's supa parameter and keeps the rest", () => {
    const out = cleanUrl("postgres://postgres.abc:pw@aws-0-x.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x");
    expect(out).toContain("sslmode=require");
    expect(out).not.toContain("supa=");
    expect(out).toContain("aws-0-x.pooler.supabase.com:6543");
  });

  it("leaves other URLs as they are", () => {
    expect(cleanUrl("postgres://u:p@localhost:5432/db")).toBe("postgres://u:p@localhost:5432/db");
    expect(cleanUrl("not a url")).toBe("not a url");
  });
});
