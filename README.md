# AMDG Staff & Intern Portal

A TypeScript (Hono) JSON API for Vercel with Supabase Postgres and Storage, and a React (TypeScript, Vite) frontend.

The older Google Apps Script version (`Code.gs`, `Index.html`, `appsscript.json`) is no longer used.

## What it does

- **Admin:** add, edit, search and filter staff and interns; upload photos; generate PDF ID cards; disable or reactivate access; record exits; **delete a record** (kept as a company record, see below); restore deleted records; reset passwords; view each record's history; take attendance; view attendance and check-in/check-out details; record and correct payments.
- **Staff:** sign in to see their own profile, ID card, attendance history (every check-in and check-out), and payments; change their own password. They cannot see anyone else's records.
- **Check in and out:** scan the QR code on an ID card, from the sign-in page or the attendance page. Check-out must be within 50 m of the check-in location.

## Security and records

- **Passwords:** a new account gets a random password, shown to the admin once. Admins can reset it. Staff can change their own.
- **Sign-in lockout:** after 5 failed sign-ins for an email, sign-in for that email is locked for 15 minutes.
- **Sessions end when the account changes:** disabling, deleting, resetting or changing a password signs out the old sessions at once.
- **Delete is a soft delete:** the record, its attendance, payments, photo, ID card and history are kept. The person cannot sign in. Admins find deleted records under the "Deleted records" filter and can restore them.
- **Audit log:** every staff change, status change, delete, restore, password change and payment (including corrections, with the old values and a reason) is recorded per staff member.

## Run locally

Needs Node.js 22 and a Postgres database (a free Supabase project, or Postgres installed on your computer). On Windows with Smart App Control on, run it inside WSL: the native modules (`@node-rs/argon2`, `sharp`) are unsigned and Windows blocks them.

1. `npm install` and `npm --prefix frontend install`, then `npm --prefix frontend run build`.
2. Copy the settings below into a file named `.env.local` (it is git-ignored).
3. The tables and the Storage bucket are created automatically on the first request. `npm run db:push` does the same by hand if you prefer.
4. `npm run dev` serves the API and the built frontend at http://localhost:8081.

To keep photos and ID cards in a local folder instead of Supabase Storage, set `STORAGE_DIR=./data/files`.

For frontend development run `npm --prefix frontend run dev` (port 5173) next to `npm run dev`.

`npm test` runs the tests. They need a local Postgres and use the `TEST_DATABASE_URL` variable (default `postgres://amdg:amdg@127.0.0.1:5432/amdg_test`). They erase that database each run.

### Settings (`.env.local`, and Vercel's Environment Variables)

The Vercel + Supabase integration creates variables with other names, and those work too: `POSTGRES_URL` (or `DATABASE_POSTGRES_URL`) for `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` for `SUPABASE_URL`, and `DATABASE_SUPABASE_SERVICE_ROLE_KEY` for `SUPABASE_SERVICE_ROLE_KEY`. `ADMIN_EMAILS` (a list) works for `ADMIN_EMAIL`: its first address is the admin. The names in the table win when both are set.

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string. On Vercel use Supabase's **transaction pooler** URL (port 6543). |
| `SUPABASE_URL` | yes, unless `STORAGE_DIR` | The project URL, `https://<ref>.supabase.co`. |
| `SUPABASE_SERVICE_ROLE_KEY` | yes, unless `STORAGE_DIR` | Server-only key for Storage. Never put it in the frontend. |
| `SUPABASE_BUCKET` | no | Storage bucket for photos and cards. Default `amdg-files` (private). |
| `SESSION_SECRET` | yes | At least 32 random characters. Signs session cookies and ID-card check codes. |
| `ADMIN_EMAIL` | yes, first run | Admin account, created or updated on the first request. |
| `ADMIN_PASSWORD` | yes, first run | At least 8 characters. |
| `AADHAAR_KEY` | recommended | Encrypts Aadhaar numbers. Set it once and **never change it**, or saved numbers cannot be read. Defaults to `SESSION_SECRET`. |
| `PUBLIC_URL` | recommended | Public address, printed in the ID card QR code. Defaults to the Vercel URL. |
| `STORAGE_DIR` | no | A local folder for photos and cards instead of Supabase Storage. |

## Deploy on Vercel with Supabase (free plans)

1. **Supabase:** create a project. In *Project Settings, Database* copy the **Transaction pooler** connection string (port 6543). In *Project Settings, API* copy the project URL and the `service_role` key.
2. **Tables and bucket:** nothing to run. The first request creates any missing tables and the private `amdg-files` bucket. (`npm run db:push` does it by hand.)
3. **Vercel:** import the repository (or run `vercel`). The build settings come from `vercel.json`. Add the settings above under *Settings, Environment Variables*, with `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SESSION_SECRET` and `AADHAAR_KEY` too.
4. Open the site, sign in as the admin, and press **Rebuild all ID cards** if you moved existing data.

Free-plan limits worth knowing:

- **Vercel Hobby** is for non-commercial use. A request body is at most 4.5 MB, so very large phone photos can fail to upload; photos are cut to 300 x 400 after they arrive.
- **Supabase free** has 500 MB of database and 1 GB of Storage, and **pauses the project after about a week without activity** (unpause it in the dashboard).

### Moving data from the earlier Rust/SQLite version

```sh
npm run migrate -- path/to/amdg.db   # the target database must be empty
npm run check -- 2026-11             # prints counts and a payments report to compare
```

Staff, photos, attendance, payments, salary history, bonuses and the audit log are copied. The admin account comes from `ADMIN_EMAIL`/`ADMIN_PASSWORD`. ID cards are not copied; rebuild them so the QR codes point at the new address. The Rust server itself was removed from this repository: it is in the git history (before the commit that removed `rust/`).

### Sample data

`seed-sample-data.ps1` adds clearly fake people, photos, pay changes and bonuses through the API (`-BaseUrl http://localhost:8081`). `seed-sample-attendance.sh` and `sample-data/seed_attendance.py` write backdated check-ins straight into an SQLite file and have not been ported to Postgres.

## Backup and restore

Use Supabase's backups (*Database, Backups*) or `pg_dump "$DATABASE_URL" > backup.sql`. Photos and cards are in the Storage bucket; they can be rebuilt (cards) or must be copied from the bucket (photos).

## Layout

| Path | What it does |
|---|---|
| `api/index.ts` | The Vercel function: every `/api/*` request (rewritten here by `vercel.json`) |
| `server/app.ts`, `server/routes/` | Routes and the access rules for each one |
| `server/model.ts` | Staff records, passwords, photos, ID cards, audit log |
| `server/attendance.ts` | Check-in and check-out, the 50 m rule, reports |
| `server/pay.ts`, `server/salary.ts` | Payments, bonuses, effective-dated pay rates, departments |
| `server/aadhaar.ts` | Aadhaar validation, encryption and masking |
| `server/auth.ts`, `server/login.ts` | Session cookies, passwords, sign-in lockout |
| `server/card.ts` | 3:4 photo cropping and the ID card PDF |
| `server/db.ts`, `db/schema.sql` | Postgres queries and schema |
| `server/storage.ts` | Supabase Storage, local folder and in-memory file stores |
| `scripts/` | `db-push`, `migrate-sqlite-to-postgres`, `check-data` |
| `frontend/src/pages/` | React pages |
