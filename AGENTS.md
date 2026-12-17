# AGENTS.md

Guidance for AI coding agents working in this repository. See `README.md` for product behaviour, settings and deployment details.

## Project

AMDG Staff & Intern Portal: a TypeScript Hono JSON API (Supabase Postgres + Storage) with a React/Vite frontend, deployed on Vercel.

`Code.gs`, `Index.html` and `appsscript.json` are the retired Google Apps Script version. Do not edit them.

## Layout

- `server/` – API code (Hono app in `app.ts`, routes in `routes/`, auth, attendance, payments, ID cards, DB access). Tests sit beside the code as `*.test.ts`.
- `api/index.ts` – the single Vercel function. `vercel.json` rewrites `/api/(.*)` to it and everything else to `/index.html`.
- `frontend/` – React + Vite app (`src/pages`, `src/api.ts`, `src/types.ts`). It has its own `package.json`.
- `db/schema.sql` – generated schema. Regenerate with `npm run schema:gen`; do not hand-edit.
- `scripts/` – DB push, SQLite-to-Postgres migration and data checks.
- `web/`, `sample-data/`, `seed-sample-*` – sample and seed material.

## Commands

- `npm run typecheck` – `tsc --noEmit`
- `npm test` – vitest. It needs a local Postgres (`TEST_DATABASE_URL`) and **erases that database**. Never point it at a real one.
- `npm run dev` – API and built frontend at http://localhost:8081
- `npm --prefix frontend run dev` – Vite dev server on port 5173
- `npm run build` – builds the frontend (what Vercel runs)
- `npm run db:push` – create tables and the Storage bucket by hand

## Conventions and gotchas

- Node >= 20 (README recommends 22). On Windows with Smart App Control, native modules (`@node-rs/argon2`, `sharp`) are blocked. Run the server and tests in WSL.
- Deletes are soft deletes. Keep the record, attendance, payments, photo, ID card and history. Never hard-delete staff data.
- Every staff change, status change, delete, restore, password change and payment correction must write an audit-log entry (with old values and a reason for corrections).
- Account changes (disable, delete, password reset or change) must invalidate old sessions.
- Keep the sign-in lockout (5 failures, 15 minutes) and the 50 m check-out radius intact.
- Staff may only see their own records. Check authorization on every new route.
- Never commit `.env.local`, secrets, or real staff data. Environment variable names, including the Vercel/Supabase aliases, are documented in `README.md`.
- Add or update tests next to the code you change, and run `npm run typecheck` and `npm test` before finishing.
