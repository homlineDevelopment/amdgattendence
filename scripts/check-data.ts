// Prints a summary of what is in the database, through the API (read-only). Use it after `npm run migrate`.
//   npm run check
import { createApp } from "../server/app.js";
import { createCookie } from "../server/auth.js";
import { loadConfig } from "../server/config.js";
import { createContext } from "../server/context.js";

try {
  process.loadEnvFile(".env.local");
} catch {
  // use the environment as it is
}
const cfg = loadConfig();
if (!cfg.adminEmail) throw new Error("Set ADMIN_EMAIL so a session can be made.");
const ctx = createContext(cfg);
const app = createApp(ctx);
const cookie = `amdg_session=${createCookie(cfg.sessionSecret, cfg.adminEmail, 0)}`;
const get = async (path: string) => (await app.request(path, { headers: { cookie } })).json() as Promise<any>;

const first = await get("/api/staff?filter=All");
if (!Array.isArray(first)) {
  throw new Error(`The API said: ${first.error ?? JSON.stringify(first)} (set ADMIN_EMAIL and ADMIN_PASSWORD so the admin account exists).`);
}
const staff = first as any[];
console.log(`Staff: ${staff.length}`);
for (const s of staff) console.log(`  ${s.id}  ${s.name}  ${s.department}  rate ${s.daily_rate}  photo ${s.photo_id ? "yes" : "no"}`);
for (const period of process.argv.slice(2)) {
  console.log(`Payments report ${period}:`);
  for (const r of (await get(`/api/payments/report?period=${period}`)) as any[]) {
    console.log(`  ${r.id}  days ${r.days_present}  earned ${r.earned}  bonus ${r.bonus}  paid ${r.paid}  balance ${r.balance}`);
  }
}
const sessions = (await get("/api/attendance/sessions?from=2000-01-01&to=2099-12-31")) as any[];
console.log(`Sessions: ${sessions.length} (missing check-out: ${sessions.filter((x) => x.incomplete).length})`);
await ctx.sql.end();
