-- AMDG staff portal: Postgres schema (Supabase). Safe to run again.
-- Dates are TEXT 'YYYY-MM-DD' and timestamps are TEXT RFC 3339 in UTC, exactly as in the SQLite version,
-- so comparisons and the IST (Asia/Kolkata) handling in the code behave the same.
-- Photos and ID cards live in Supabase Storage; photo_id / card_id hold the object key ('' = none).

CREATE TABLE IF NOT EXISTS staff (
    id              TEXT PRIMARY KEY,                -- AMDG-0001, AMDG-0002, ...
    photo_id        TEXT NOT NULL DEFAULT '',
    name            TEXT NOT NULL,
    address         TEXT NOT NULL DEFAULT '',
    mobile          TEXT NOT NULL DEFAULT '',
    email           TEXT NOT NULL,
    join_date       TEXT NOT NULL,
    position        TEXT NOT NULL,                   -- Staff | Internship
    role            TEXT NOT NULL DEFAULT '',
    department      TEXT NOT NULL DEFAULT '',
    exit_date       TEXT NOT NULL DEFAULT '',
    exit_reason     TEXT NOT NULL DEFAULT '',
    notes           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL,                   -- Active | Disabled | Exited
    card_id         TEXT NOT NULL DEFAULT '',
    password_hash   TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    dob             TEXT NOT NULL DEFAULT '',
    daily_rate      INTEGER NOT NULL DEFAULT 0,      -- pay per day present, whole units (the rate now)
    deleted_at      TEXT NOT NULL DEFAULT '',        -- '' = live; a time = deleted (kept as a company record)
    session_version INTEGER NOT NULL DEFAULT 0,      -- bumped to sign out existing sessions
    aadhaar_enc     TEXT NOT NULL DEFAULT '',        -- Aadhaar number, AES-256-GCM encrypted (never plain text)
    aadhaar_last4   TEXT NOT NULL DEFAULT '',        -- last 4 digits, for showing it masked
    aadhaar_hash    TEXT NOT NULL DEFAULT ''         -- keyed hash, to spot the same number on two records
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_email_ci ON staff (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS staff_aadhaar_hash ON staff (aadhaar_hash) WHERE aadhaar_hash <> '';
-- For a database created before the Aadhaar field existed:
ALTER TABLE staff ADD COLUMN IF NOT EXISTS aadhaar_enc   TEXT NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS aadhaar_last4 TEXT NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS aadhaar_hash  TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS admins (
    email           TEXT PRIMARY KEY,                -- always lower case
    password_hash   TEXT NOT NULL,
    session_version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_log (
    id      SERIAL PRIMARY KEY,
    at      TEXT NOT NULL,
    actor   TEXT NOT NULL,
    action  TEXT NOT NULL,   -- create | update | status | delete | restore | password | payment | payment_correction | salary | bonus | department
    target  TEXT NOT NULL,
    reason  TEXT NOT NULL DEFAULT '',
    "before" TEXT NOT NULL DEFAULT '',
    "after"  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_log (target, id);

CREATE TABLE IF NOT EXISTS login_attempts (
    key           TEXT PRIMARY KEY,                  -- email:<address>
    failures      INTEGER NOT NULL,
    locked_until  INTEGER NOT NULL DEFAULT 0         -- unix seconds; 0 = not locked
);

CREATE TABLE IF NOT EXISTS counters (
    name   TEXT PRIMARY KEY,
    value  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_sessions (
    id               SERIAL PRIMARY KEY,
    staff_id         TEXT NOT NULL,
    date             TEXT NOT NULL,                  -- IST date of the login
    login_at         TEXT NOT NULL,                  -- RFC 3339, UTC
    logout_at        TEXT NOT NULL DEFAULT '',       -- '' while the session is open
    login_photo_id   TEXT NOT NULL DEFAULT '',
    logout_photo_id  TEXT NOT NULL DEFAULT '',
    login_lat        DOUBLE PRECISION,
    login_lng        DOUBLE PRECISION,
    logout_lat       DOUBLE PRECISION,
    logout_lng       DOUBLE PRECISION
);
CREATE INDEX IF NOT EXISTS idx_sessions_staff_date ON attendance_sessions (staff_id, date);
CREATE INDEX IF NOT EXISTS idx_sessions_open ON attendance_sessions (logout_at);

CREATE TABLE IF NOT EXISTS attendance_audit (
    id          SERIAL PRIMARY KEY,
    session_id  INTEGER NOT NULL,
    staff_id    TEXT NOT NULL,
    action      TEXT NOT NULL,                       -- login | logout | correction
    at          TEXT NOT NULL,
    actor       TEXT NOT NULL,
    reason      TEXT NOT NULL DEFAULT '',
    "before"    TEXT NOT NULL DEFAULT '',
    "after"     TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS payments (
    id          SERIAL PRIMARY KEY,
    staff_id    TEXT NOT NULL,
    period      TEXT NOT NULL,                       -- YYYY-MM the payment is for
    amount      INTEGER NOT NULL,
    paid_on     TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_staff ON payments (staff_id, period);

CREATE TABLE IF NOT EXISTS salary_rates (
    id              SERIAL PRIMARY KEY,
    staff_id        TEXT NOT NULL,
    effective_from  TEXT NOT NULL,                   -- first day this pay per day applies
    daily_rate      INTEGER NOT NULL,
    reason          TEXT NOT NULL DEFAULT '',
    actor           TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rates_staff ON salary_rates (staff_id, effective_from);

CREATE TABLE IF NOT EXISTS bonuses (
    id          SERIAL PRIMARY KEY,
    staff_id    TEXT NOT NULL,
    period      TEXT NOT NULL,                       -- YYYY-MM the bonus is for
    amount      INTEGER NOT NULL,
    awarded_on  TEXT NOT NULL,
    reason      TEXT NOT NULL DEFAULT '',
    actor       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bonuses_staff ON bonuses (staff_id, period);
