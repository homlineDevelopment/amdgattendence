# AMDG Staff & Intern Portal

A Rust (axum) JSON API with SQLite storage, and a React (TypeScript, Vite) frontend. The server serves the built app, so the whole portal runs on one address.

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

Requires Rust (stable) and Node.js 22.

1. Build the frontend once: `cd frontend && npm install && npm run build`.
2. In `rust/`, set the environment variables below, then run `cargo run`.
3. Open http://localhost:8080.

### Windows shortcut (no Docker)

Copy `rust/.env.example` to `rust/.env` and fill it in, then run `.\run-local.ps1` from the repository root. It loads `rust/.env` (the server does not read `.env` files itself), builds the frontend if `frontend/dist` is missing, and starts the server. Add `-Rebuild` to force a frontend rebuild, or `-Dev` to also start the Vite dev server.

For frontend development, run `npm run dev` in `frontend/` (port 5173). It proxies `/api` to the Rust server on port 8080.

### Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `SESSION_SECRET` | yes | At least 32 characters. Signs cookies and ID-card check codes (`openssl rand -hex 32`). |
| `ADMIN_EMAIL` | first run | Admin account to create or update at start-up. |
| `ADMIN_PASSWORD` | first run | At least 8 characters. Applied at start-up. |
| `PUBLIC_URL` | yes, in production | Public address, printed in the ID card QR code. |
| `DB_PATH` | no | SQLite file. Default `data/amdg.db`. |
| `FRONTEND_DIR` | no | Built frontend. Default `../frontend/dist`. |
| `PORT` | no | Default `8080`. |

## Deploy

The `Dockerfile` is at the repository root. It builds the frontend and the server into one image. On Render, use the repository root and the `Dockerfile`, add a **Disk** mounted at `/data`, and set `DB_PATH=/data/amdg.db` and `PUBLIC_URL` to the Render address.

## Backup and restore

The database is one SQLite file (`DB_PATH`). To back it up while the server runs, use SQLite's online backup:

```sh
sqlite3 /data/amdg.db ".backup '/data/backups/amdg-$(date +%F).db'"
```

To restore, stop the server, replace the database file with the backup, and start the server again. Test a restore on a copy before you need one.

## Layout

| Path | What it does |
|---|---|
| `rust/src/main.rs` | Configuration, admin account, routes, serves the frontend |
| `rust/src/api.rs` | JSON endpoints and the access rules for each one |
| `rust/src/model.rs` | Staff records, passwords, sign-in, payments, audit log |
| `rust/src/attendance.rs` | Check-in and check-out, the 50 m rule, reports |
| `rust/src/db.rs` | SQLite schema and queries |
| `rust/src/card.rs` | ID card PDF |
| `rust/src/auth.rs` | Signed session cookies and ID-card check codes |
| `frontend/src/pages/` | React pages |

See `rust/README.md` for more detail.
