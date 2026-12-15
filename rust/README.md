# AMDG Staff & Intern Portal (Rust API + React)

- **Backend:** Rust (axum) JSON API in `rust/`, with SQLite storage (one `.db` file).
- **Frontend:** React + TypeScript (Vite) in `frontend/`. The Rust server serves the built app, so everything runs on one address.

## Layout

| Path | What it does |
|---|---|
| `rust/src/main.rs` | Config, admin account, routes, serves the React build |
| `rust/src/api.rs` | JSON endpoints (sign-in, staff, photos, ID cards, attendance, payments, reports) |
| `rust/src/model.rs` | Business rules: IDs, automatic password, attendance, payments, summaries, CSV |
| `rust/src/db.rs` | SQLite schema and queries |
| `rust/src/card.rs` | ID card PDF (54 × 85.6 mm) with photo and QR code |
| `rust/src/auth.rs` | Signed session cookies and ID-card check codes |
| `frontend/src/pages/` | React pages: staff list and forms, take attendance, attendance reports, payments, card check |

## Features

- **Staff (admin):** add, edit, search, filter; photo upload; disable, reactivate, record exit; **delete permanently** (type the ID to confirm).
- **Automatic password:** when a new staff member is saved without a password, the password is the last 4 digits of the mobile number followed by the date of birth as DDMMYYYY (e.g. `321015031990`). It is shown once after saving. "Reset password to automatic" on the detail page applies it to existing records.
- **ID card:** photo and a QR code. The QR code opens `PUBLIC_URL/verify/<ID>?t=<code>`, which shows the person's name, position and status. The code stops anyone guessing other IDs.
- **Take attendance (admin):** photograph the ID card with the phone camera. The QR code gives the staff ID. The current location is recorded with the photo. The first scan of the day is the check-in, and the second is the check-out.
- **Attendance reports (admin):** monthly (day by day, ✓ = present) or yearly (days present per month) for all staff, filtered by position, status, department and search. Export to CSV (opens in Excel).
- **Payments (admin):** for a month, each person's days present × daily pay rate = earned. Record payments (amount, date, note). Balance = earned − paid. Filters and CSV export. Each detail page lists that person's payments.
- **Staff:** see their own profile and download their ID card.

## Setup

1. Copy `.env.example` to `.env` in `rust/` and fill in `ADMIN_PASSWORD` and `SESSION_SECRET` (`openssl rand -hex 32`).
2. Build the frontend once: `cd frontend && npm install && npm run build`.
3. Run the server: `cd rust && cargo run`, then open http://localhost:8080.

For frontend development, run `npm run dev` in `frontend/` (port 5173). It proxies `/api` to the Rust server on port 8080.

## Deploy

The `Dockerfile` is at the **repository root** (it builds both the frontend and the server). On Render, use the repository root as the root directory, and set the Dockerfile path to `Dockerfile`. Add a **Disk** mounted at `/data`, and set `DB_PATH=/data/amdg.db` and `PUBLIC_URL` to the Render URL.

Back up the database by copying the `.db` file (stop the server first, or use SQLite's `.backup`).

## Notes and limits

- Attendance can only be taken by an admin. The attendance photo and the location are stored as evidence.
- The automatic password is built from data that can be guessed (mobile digits and birth date). Staff should change it, or you can set a stronger password for sensitive accounts.
- Deleting a staff member removes their attendance and payment rows, but not the attendance photos already stored.
- The PDF uses built-in Helvetica, so names in non-Latin scripts will not render.
- Attendance dates use the server's local time zone. Set `TZ` on the host if it differs from the office.
