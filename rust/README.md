# AMDG Staff & Intern Portal (Rust + SQLite)

A single Rust server (axum). Everything is stored in one SQLite file:

- **Records:** table `staff`
- **Photos and ID cards:** table `files` (the PDF and JPEG bytes are stored in the database)
- **Sign-in:** Google Workspace accounts only (OAuth; domain enforced). Google is used for sign-in only.

Status: **written but not yet compiled** on this machine. Windows Application Control blocks `cargo.exe`.

## Layout

| Path | What it does |
|---|---|
| `src/main.rs` | Routes, page handlers, sign-in callback, config |
| `src/db.rs` | SQLite schema and queries (staff and files) |
| `src/model.rs` | Business rules: IDs, validation, card rebuilds, photos |
| `src/card.rs` | ID card PDF (54 × 85.6 mm) and photo normalising |
| `src/auth.rs` | Signed session cookies (HMAC-SHA256) |
| `src/google.rs` | Google sign-in code exchange |
| `src/html.rs` | Server-rendered pages (plain HTML forms) |
| `assets/amdg-logo.png` | Logo printed on the card |
| `Dockerfile` | Container build for hosting |

## Behaviour

- Admins: list, search, filter, add/edit, photo upload, disable/reactivate, record exit.
- Staff: see only their own profile and download their ID card.
- IDs (`AMDG-0001`, …) are assigned inside a database transaction, so they are always unique.
- ID card rebuilt automatically on create, on detail or photo change, and on reactivation. The previous card is deleted from the database.
- Photos are converted to JPEG (max 400 px) on upload.
- Records are never deleted; exits and disables only change status.

## Setup

1. **Google Cloud (sign-in only):** create a project, the OAuth consent screen (Internal), and a Web OAuth client. Add the redirect URI `{PUBLIC_URL}/auth/callback`. No Sheets, Drive or service account is needed.
2. **Configure:** copy `.env.example` to `.env` (or set the variables on your host). `SESSION_SECRET` can be made with `openssl rand -hex 32`.

## Build and run locally

```
cd rust
cargo build --release
cargo run
```

Then open http://localhost:8080. The database file is created at `DB_PATH` on first start.

## Deploy

Use a container host with a **persistent disk**, because the database file must survive restarts and redeploys:

**Render:** New > Web Service > Docker, root directory `rust`. Add a **Disk** mounted at `/data`, set `DB_PATH=/data/amdg.db` and `PUBLIC_URL` to the Render URL. Add `https://YOUR-RENDER-URL/auth/callback` to the OAuth client.

Back up the database by copying the `.db` file (stop the server first, or use the SQLite `.backup` command).

## Known limitations

- The Google ID token's signature is not re-checked. It is read directly from Google's token endpoint over HTTPS. A stricter setup would verify it against Google's published keys.
- The PDF uses built-in Helvetica, so names in non-Latin scripts won't render.
- Stored photos and cards grow the database. At a few hundred people with small JPEGs and PDFs, this stays small.
