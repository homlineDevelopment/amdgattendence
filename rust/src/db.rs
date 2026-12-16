//! SQLite database: staff, admins, stored files (photos, ID cards), attendance, payments, the audit log
//! and login throttling. Deleting a staff record is a soft delete: nothing is erased.
//! IDs are never reused.

use crate::model::{AuditRow, Attendance, Bonus, Payment, SalaryRate, Staff};
use std::collections::HashMap;
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS staff (
    id             TEXT PRIMARY KEY,           -- AMDG-0001, AMDG-0002, ...
    photo_id       TEXT NOT NULL DEFAULT '',   -- files.id of the photo
    name           TEXT NOT NULL,
    address        TEXT NOT NULL DEFAULT '',
    mobile         TEXT NOT NULL DEFAULT '',
    email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    join_date      TEXT NOT NULL,              -- YYYY-MM-DD
    position       TEXT NOT NULL,              -- Staff | Internship
    role           TEXT NOT NULL DEFAULT '',
    department     TEXT NOT NULL DEFAULT '',
    exit_date      TEXT NOT NULL DEFAULT '',
    exit_reason    TEXT NOT NULL DEFAULT '',
    notes          TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL,              -- Active | Disabled | Exited
    card_id        TEXT NOT NULL DEFAULT '',   -- files.id of the ID card PDF
    password_hash  TEXT NOT NULL DEFAULT '',   -- Argon2 hash; never the password itself
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    dob            TEXT NOT NULL DEFAULT '',   -- YYYY-MM-DD; used for the automatic password
    daily_rate      INTEGER NOT NULL DEFAULT 0, -- pay per day present (whole units)
    deleted_at      TEXT NOT NULL DEFAULT '',   -- '' = live record; a time = deleted (kept as a company record)
    session_version INTEGER NOT NULL DEFAULT 0  -- bumped to sign out existing sessions
);
CREATE TABLE IF NOT EXISTS admins (
    email           TEXT PRIMARY KEY COLLATE NOCASE,
    password_hash   TEXT NOT NULL,
    session_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS audit_log (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      TEXT NOT NULL,                  -- RFC 3339, UTC
    actor   TEXT NOT NULL,                  -- email of the admin or staff member who made the change
    action  TEXT NOT NULL,                  -- create | update | status | delete | restore | password | payment | payment_correction
    target  TEXT NOT NULL,                  -- staff ID the change is about
    reason  TEXT NOT NULL DEFAULT '',
    before  TEXT NOT NULL DEFAULT '',       -- JSON snapshot before the change (never a password)
    after   TEXT NOT NULL DEFAULT ''        -- JSON snapshot after the change
);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_log (target, id);
CREATE TABLE IF NOT EXISTS login_attempts (
    key           TEXT PRIMARY KEY,         -- email:<address>
    failures      INTEGER NOT NULL,
    locked_until  INTEGER NOT NULL DEFAULT 0 -- unix seconds; 0 = not locked
);
CREATE TABLE IF NOT EXISTS files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mime        TEXT NOT NULL,              -- image/jpeg or application/pdf
    data        BLOB NOT NULL,              -- the file itself
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS counters (
    name        TEXT PRIMARY KEY,
    value       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS attendance (
    staff_id      TEXT NOT NULL,
    date          TEXT NOT NULL,              -- YYYY-MM-DD (server local date)
    in_time       TEXT NOT NULL DEFAULT '',   -- HH:MM:SS; empty = not checked in
    in_lat        REAL NOT NULL DEFAULT 0,
    in_lng        REAL NOT NULL DEFAULT 0,
    in_photo_id   TEXT NOT NULL DEFAULT '',   -- files.id of the ID card photo
    out_time      TEXT NOT NULL DEFAULT '',
    out_lat       REAL NOT NULL DEFAULT 0,
    out_lng       REAL NOT NULL DEFAULT 0,
    out_photo_id  TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (staff_id, date)
);
CREATE TABLE IF NOT EXISTS attendance_sessions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id         TEXT NOT NULL,
    date             TEXT NOT NULL,              -- IST date of the login, YYYY-MM-DD
    login_at         TEXT NOT NULL,              -- RFC 3339, UTC (server clock)
    logout_at        TEXT NOT NULL DEFAULT '',   -- '' while the session is open
    login_photo_id   TEXT NOT NULL DEFAULT '',
    logout_photo_id  TEXT NOT NULL DEFAULT '',
    login_lat        REAL,
    login_lng        REAL,
    logout_lat       REAL,
    logout_lng       REAL
);
CREATE INDEX IF NOT EXISTS idx_sessions_staff_date ON attendance_sessions (staff_id, date);
CREATE INDEX IF NOT EXISTS idx_sessions_open ON attendance_sessions (logout_at);
CREATE TABLE IF NOT EXISTS attendance_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  INTEGER NOT NULL,
    staff_id    TEXT NOT NULL,
    action      TEXT NOT NULL,                   -- login | logout | correction
    at          TEXT NOT NULL,                   -- server time when recorded (RFC 3339, UTC)
    actor       TEXT NOT NULL,                   -- admin email who acted
    reason      TEXT NOT NULL DEFAULT '',
    before      TEXT NOT NULL DEFAULT '',        -- JSON: values before the change
    after       TEXT NOT NULL DEFAULT ''         -- JSON: values after the change
);
CREATE TABLE IF NOT EXISTS payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id    TEXT NOT NULL,
    period      TEXT NOT NULL,              -- YYYY-MM the payment is for
    amount      INTEGER NOT NULL,
    paid_on     TEXT NOT NULL,              -- YYYY-MM-DD
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_staff ON payments (staff_id, period);
CREATE TABLE IF NOT EXISTS salary_rates (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id        TEXT NOT NULL,
    effective_from  TEXT NOT NULL,              -- YYYY-MM-DD: the first day this pay per day applies
    daily_rate      INTEGER NOT NULL,           -- pay per day present (whole units)
    reason          TEXT NOT NULL DEFAULT '',
    actor           TEXT NOT NULL DEFAULT '',   -- who set it
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rates_staff ON salary_rates (staff_id, effective_from);
CREATE TABLE IF NOT EXISTS bonuses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id    TEXT NOT NULL,
    period      TEXT NOT NULL,                  -- YYYY-MM the bonus is for
    amount      INTEGER NOT NULL,
    awarded_on  TEXT NOT NULL,                  -- YYYY-MM-DD
    reason      TEXT NOT NULL DEFAULT '',
    actor       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bonuses_staff ON bonuses (staff_id, period);
";

const COLS: &str = "id, photo_id, name, address, mobile, email, join_date, position, role, \
                    department, exit_date, exit_reason, notes, status, card_id, created_at, updated_at, \
                    password_hash, dob, daily_rate, deleted_at, session_version";

/// Opens (creating if needed) the database file, makes sure the schema exists, and upgrades older files.
pub fn open(path: &str) -> Result<Connection> {
    if let Some(dir) = std::path::Path::new(path).parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).with_context(|| format!("cannot create folder {}", dir.display()))?;
        }
    }
    let conn = Connection::open(path).with_context(|| format!("cannot open database {path}"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    conn.execute_batch(SCHEMA)?;
    add_column_if_missing(&conn, "staff", "dob", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(&conn, "staff", "daily_rate", "INTEGER NOT NULL DEFAULT 0")?;
    add_column_if_missing(&conn, "staff", "deleted_at", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(&conn, "staff", "session_version", "INTEGER NOT NULL DEFAULT 0")?;
    add_column_if_missing(&conn, "admins", "session_version", "INTEGER NOT NULL DEFAULT 0")?;
    crate::attendance::migrate(&conn)?;
    backfill_rates(&conn)?;
    Ok(conn)
}

/// Upgrades a database created by an older version.
fn add_column_if_missing(conn: &Connection, table: &str, column: &str, decl: &str) -> Result<()> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = ?2",
        params![table, column],
        |r| r.get(0),
    )?;
    if found == 0 {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"), [])?;
    }
    Ok(())
}

fn from_row(r: &Row) -> rusqlite::Result<Staff> {
    Ok(Staff {
        id: r.get(0)?,
        photo_id: r.get(1)?,
        name: r.get(2)?,
        address: r.get(3)?,
        mobile: r.get(4)?,
        email: r.get(5)?,
        join_date: r.get(6)?,
        position: r.get(7)?,
        role: r.get(8)?,
        department: r.get(9)?,
        exit_date: r.get(10)?,
        exit_reason: r.get(11)?,
        notes: r.get(12)?,
        status: r.get(13)?,
        card_id: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
        password_hash: r.get(17)?,
        dob: r.get(18)?,
        daily_rate: r.get(19)?,
        deleted_at: r.get(20)?,
        session_version: r.get(21)?,
    })
}

/// The staff record for an email address (case-insensitive). Deleted records are included; callers decide.
pub fn get_by_email(conn: &Connection, email: &str) -> Result<Option<Staff>> {
    Ok(conn
        .query_row(&format!("SELECT {COLS} FROM staff WHERE email = ?1 COLLATE NOCASE"), [email], from_row)
        .optional()?)
}

pub fn all(conn: &Connection) -> Result<Vec<Staff>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM staff ORDER BY id"))?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Staff>> {
    Ok(conn
        .query_row(&format!("SELECT {COLS} FROM staff WHERE id = ?1"), [id], from_row)
        .optional()?)
}

/// Writes a complete record (update of an existing id).
pub fn update(conn: &Connection, s: &Staff) -> Result<()> {
    conn.execute(
        "UPDATE staff SET photo_id=?2, name=?3, address=?4, mobile=?5, email=?6, join_date=?7,
            position=?8, role=?9, department=?10, exit_date=?11, exit_reason=?12, notes=?13,
            status=?14, card_id=?15, created_at=?16, updated_at=?17, password_hash=?18, dob=?19,
            daily_rate=?20, deleted_at=?21, session_version=?22
         WHERE id=?1",
        params![
            s.id, s.photo_id, s.name, s.address, s.mobile, s.email, s.join_date, s.position, s.role,
            s.department, s.exit_date, s.exit_reason, s.notes, s.status, s.card_id, s.created_at, s.updated_at,
            s.password_hash, s.dob, s.daily_rate, s.deleted_at, s.session_version
        ],
    )?;
    Ok(())
}

/// Inserts a new record with the next ID, in one transaction, so two simultaneous
/// saves can never receive the same ID. The counter means a deleted ID is never reused.
pub fn insert_new(conn: &mut Connection, mut s: Staff) -> Result<String> {
    let tx = conn.transaction()?;
    let last: i64 = tx.query_row(
        "SELECT COALESCE((SELECT value FROM counters WHERE name = 'staff_id'), 0)",
        [],
        |r| r.get(0),
    )?;
    let max: i64 = tx.query_row(
        "SELECT COALESCE(MAX(CAST(SUBSTR(id, 6) AS INTEGER)), 0) FROM staff",
        [],
        |r| r.get(0),
    )?;
    let next = last.max(max) + 1;
    tx.execute(
        "INSERT INTO counters (name, value) VALUES ('staff_id', ?1)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        params![next],
    )?;
    s.id = format!("AMDG-{next:04}");
    tx.execute(
        &format!("INSERT INTO staff ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)"),
        params![
            s.id, s.photo_id, s.name, s.address, s.mobile, s.email, s.join_date, s.position, s.role,
            s.department, s.exit_date, s.exit_reason, s.notes, s.status, s.card_id, s.created_at, s.updated_at,
            s.password_hash, s.dob, s.daily_rate, s.deleted_at, s.session_version
        ],
    )?;
    tx.commit()?;
    Ok(s.id)
}

// ---------- admin accounts ----------

/// Returns the password hash for an admin email, if that admin exists.
pub fn admin_hash(conn: &Connection, email: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT password_hash FROM admins WHERE email = ?1", [email], |r| r.get(0))
        .optional()?)
}

/// The session version of an admin account, if the email belongs to an admin.
pub fn admin_version(conn: &Connection, email: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row("SELECT session_version FROM admins WHERE email = ?1", [email], |r| r.get(0))
        .optional()?)
}

// ---------- login throttling ----------

/// Unix time (seconds) until which sign-in for this key is locked. 0 when not locked.
pub fn login_locked_until(conn: &Connection, key: &str) -> Result<i64> {
    Ok(conn
        .query_row("SELECT locked_until FROM login_attempts WHERE key = ?1", [key], |r| r.get(0))
        .optional()?
        .unwrap_or(0))
}

/// Counts a failed sign-in. After `max` failures the key is locked until `now + lock_secs`.
pub fn login_failed(conn: &Connection, key: &str, now: i64, max: i64, lock_secs: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO login_attempts (key, failures, locked_until) VALUES (?1, 1, 0)
         ON CONFLICT(key) DO UPDATE SET
            locked_until = CASE WHEN login_attempts.failures + 1 >= ?2 THEN ?3 ELSE login_attempts.locked_until END,
            failures     = CASE WHEN login_attempts.failures + 1 >= ?2 THEN 0 ELSE login_attempts.failures + 1 END",
        params![key, max, now + lock_secs],
    )?;
    Ok(())
}

/// Forgets failed sign-ins for this key after a successful sign-in.
pub fn login_clear(conn: &Connection, key: &str) -> Result<()> {
    conn.execute("DELETE FROM login_attempts WHERE key = ?1", [key])?;
    Ok(())
}

// ---------- audit log ----------

/// Appends one entry to the audit log. `before` and `after` are JSON text and must never hold a password.
pub fn audit_put(
    conn: &Connection,
    actor: &str,
    action: &str,
    target: &str,
    reason: &str,
    before: &str,
    after: &str,
) -> Result<()> {
    conn.execute(
        "INSERT INTO audit_log (at, actor, action, target, reason, before, after) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![chrono::Utc::now().to_rfc3339(), actor, action, target, reason, before, after],
    )?;
    Ok(())
}

/// Every audit entry about one staff member, oldest first.
pub fn audit_list(conn: &Connection, target: &str) -> Result<Vec<AuditRow>> {
    let mut stmt = conn.prepare(
        "SELECT at, actor, action, reason, before, after FROM audit_log WHERE target = ?1 ORDER BY id",
    )?;
    let rows = stmt
        .query_map([target], |r| {
            Ok(AuditRow {
                at: r.get(0)?,
                actor: r.get(1)?,
                action: r.get(2)?,
                reason: r.get(3)?,
                before: r.get(4)?,
                after: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Creates or replaces an admin account.
pub fn admin_put(conn: &Connection, email: &str, hash: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO admins (email, password_hash) VALUES (?1, ?2)
         ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash",
        params![email, hash],
    )?;
    Ok(())
}

// ---------- files (photos, ID cards, attendance photos) ----------

/// Stores a file and returns its ID, kept as text on the owning record.
pub fn put_file(conn: &Connection, mime: &str, data: &[u8], created_at: &str) -> Result<String> {
    conn.execute(
        "INSERT INTO files (mime, data, created_at) VALUES (?1, ?2, ?3)",
        params![mime, data, created_at],
    )?;
    Ok(conn.last_insert_rowid().to_string())
}

/// Returns a stored file's bytes, or None if it doesn't exist.
pub fn get_file(conn: &Connection, file_id: &str) -> Result<Option<Vec<u8>>> {
    let Ok(id) = file_id.parse::<i64>() else {
        return Ok(None);
    };
    Ok(conn
        .query_row("SELECT data FROM files WHERE id = ?1", [id], |r| r.get::<_, Vec<u8>>(0))
        .optional()?)
}

/// Deletes a stored file. Missing files are ignored.
pub fn delete_file(conn: &Connection, file_id: &str) -> Result<()> {
    if let Ok(id) = file_id.parse::<i64>() {
        conn.execute("DELETE FROM files WHERE id = ?1", [id])?;
    }
    Ok(())
}

// ---------- attendance ----------

const ATT_COLS: &str = "staff_id, date, in_time, in_lat, in_lng, in_photo_id, out_time, out_lat, out_lng, out_photo_id";

fn att_from_row(r: &Row) -> rusqlite::Result<Attendance> {
    Ok(Attendance {
        staff_id: r.get(0)?,
        date: r.get(1)?,
        in_time: r.get(2)?,
        in_lat: r.get(3)?,
        in_lng: r.get(4)?,
        in_photo_id: r.get(5)?,
        out_time: r.get(6)?,
        out_lat: r.get(7)?,
        out_lng: r.get(8)?,
        out_photo_id: r.get(9)?,
    })
}

pub fn attendance_get(conn: &Connection, staff_id: &str, date: &str) -> Result<Option<Attendance>> {
    Ok(conn
        .query_row(
            &format!("SELECT {ATT_COLS} FROM attendance WHERE staff_id = ?1 AND date = ?2"),
            params![staff_id, date],
            att_from_row,
        )
        .optional()?)
}

/// Inserts or replaces the attendance row for one staff member and day.
pub fn attendance_put(conn: &Connection, a: &Attendance) -> Result<()> {
    conn.execute(
        &format!("INSERT OR REPLACE INTO attendance ({ATT_COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"),
        params![
            a.staff_id, a.date, a.in_time, a.in_lat, a.in_lng, a.in_photo_id,
            a.out_time, a.out_lat, a.out_lng, a.out_photo_id
        ],
    )?;
    Ok(())
}

/// All attendance rows whose date is between from and to (inclusive, YYYY-MM-DD strings).
pub fn attendance_range(conn: &Connection, from: &str, to: &str) -> Result<Vec<Attendance>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ATT_COLS} FROM attendance WHERE date BETWEEN ?1 AND ?2 ORDER BY date, staff_id"
    ))?;
    let rows = stmt.query_map(params![from, to], att_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

// ---------- payments ----------

fn pay_from_row(r: &Row) -> rusqlite::Result<Payment> {
    Ok(Payment {
        id: r.get(0)?,
        staff_id: r.get(1)?,
        period: r.get(2)?,
        amount: r.get(3)?,
        paid_on: r.get(4)?,
        note: r.get(5)?,
        created_at: r.get(6)?,
    })
}

pub fn payment_insert(conn: &Connection, p: &Payment) -> Result<()> {
    conn.execute(
        "INSERT INTO payments (staff_id, period, amount, paid_on, note, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
        params![p.staff_id, p.period, p.amount, p.paid_on, p.note, p.created_at],
    )?;
    Ok(())
}

/// Every payment made for one period (YYYY-MM).
pub fn payments_in_period(conn: &Connection, period: &str) -> Result<Vec<Payment>> {
    let mut stmt = conn.prepare(
        "SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments
         WHERE period = ?1 ORDER BY paid_on, id",
    )?;
    let rows = stmt.query_map([period], pay_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Payments for one staff member, newest first.
pub fn payments_for_staff(conn: &Connection, staff_id: &str) -> Result<Vec<Payment>> {
    let mut stmt = conn.prepare(
        "SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments
         WHERE staff_id = ?1 ORDER BY paid_on DESC, id DESC",
    )?;
    let rows = stmt.query_map([staff_id], pay_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One payment by its ID.
pub fn payment_get(conn: &Connection, id: i64) -> Result<Option<Payment>> {
    Ok(conn
        .query_row(
            "SELECT id, staff_id, period, amount, paid_on, note, created_at FROM payments WHERE id = ?1",
            [id],
            pay_from_row,
        )
        .optional()?)
}

/// Corrects the amount, payment date and note of one payment. The period and staff member stay the same.
pub fn payment_update(conn: &Connection, id: i64, amount: i64, paid_on: &str, note: &str) -> Result<()> {
    conn.execute(
        "UPDATE payments SET amount = ?2, paid_on = ?3, note = ?4 WHERE id = ?1",
        params![id, amount, paid_on, note],
    )?;
    Ok(())
}

// ---------- salary rates and bonuses ----------

fn rate_from_row(r: &Row) -> rusqlite::Result<SalaryRate> {
    Ok(SalaryRate {
        id: r.get(0)?,
        staff_id: r.get(1)?,
        effective_from: r.get(2)?,
        daily_rate: r.get(3)?,
        reason: r.get(4)?,
        actor: r.get(5)?,
        created_at: r.get(6)?,
    })
}

const RATE_COLS: &str = "id, staff_id, effective_from, daily_rate, reason, actor, created_at";

pub fn rate_insert(conn: &Connection, r: &SalaryRate) -> Result<()> {
    conn.execute(
        "INSERT INTO salary_rates (staff_id, effective_from, daily_rate, reason, actor, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
        params![r.staff_id, r.effective_from, r.daily_rate, r.reason, r.actor, r.created_at],
    )?;
    Ok(())
}

/// One staff member's pay rates, oldest first (a later entry with the same date wins).
pub fn rates_for_staff(conn: &Connection, staff_id: &str) -> Result<Vec<SalaryRate>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {RATE_COLS} FROM salary_rates WHERE staff_id = ?1 ORDER BY effective_from, id"
    ))?;
    let rows = stmt.query_map([staff_id], rate_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Everyone's pay rates, each list oldest first.
pub fn all_rates(conn: &Connection) -> Result<HashMap<String, Vec<SalaryRate>>> {
    let mut stmt = conn.prepare(&format!("SELECT {RATE_COLS} FROM salary_rates ORDER BY effective_from, id"))?;
    let rows = stmt.query_map([], rate_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut map: HashMap<String, Vec<SalaryRate>> = HashMap::new();
    for r in rows {
        map.entry(r.staff_id.clone()).or_default().push(r);
    }
    Ok(map)
}

/// The cached current pay rate on the staff record.
pub fn set_daily_rate(conn: &Connection, id: &str, rate: i64, updated_at: &str) -> Result<()> {
    conn.execute("UPDATE staff SET daily_rate = ?2, updated_at = ?3 WHERE id = ?1", params![id, rate, updated_at])?;
    Ok(())
}

pub fn bonus_insert(conn: &Connection, b: &Bonus) -> Result<()> {
    conn.execute(
        "INSERT INTO bonuses (staff_id, period, amount, awarded_on, reason, actor, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![b.staff_id, b.period, b.amount, b.awarded_on, b.reason, b.actor, b.created_at],
    )?;
    Ok(())
}

/// One staff member's bonuses, newest first.
pub fn bonuses_for_staff(conn: &Connection, staff_id: &str) -> Result<Vec<Bonus>> {
    let mut stmt = conn.prepare(
        "SELECT id, staff_id, period, amount, awarded_on, reason, actor, created_at FROM bonuses
         WHERE staff_id = ?1 ORDER BY period DESC, id DESC",
    )?;
    let rows = stmt
        .query_map([staff_id], |r| {
            Ok(Bonus {
                id: r.get(0)?,
                staff_id: r.get(1)?,
                period: r.get(2)?,
                amount: r.get(3)?,
                awarded_on: r.get(4)?,
                reason: r.get(5)?,
                actor: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Bonus totals per staff member for a month ("2026-11") or a whole year ("2026").
pub fn bonus_totals(conn: &Connection, period_prefix: &str) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare("SELECT staff_id, SUM(amount) FROM bonuses WHERE period LIKE ?1 || '%' GROUP BY staff_id")?;
    let rows = stmt
        .query_map([period_prefix], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    Ok(rows)
}

/// Once, for databases from before pay rates had a history: one starting rate per person,
/// effective from the day they joined, equal to the rate they have now.
fn backfill_rates(conn: &Connection) -> Result<()> {
    let done: Option<i64> = conn
        .query_row("SELECT value FROM counters WHERE name = 'salary_rates_backfilled'", [], |r| r.get(0))
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO salary_rates (staff_id, effective_from, daily_rate, reason, actor, created_at)
         SELECT id, join_date, daily_rate, 'Starting rate', 'system', ?1 FROM staff
         WHERE id NOT IN (SELECT staff_id FROM salary_rates)",
        [&now],
    )?;
    conn.execute("INSERT INTO counters (name, value) VALUES ('salary_rates_backfilled', 1)", [])?;
    Ok(())
}
