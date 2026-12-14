//! SQLite database: staff records, admin accounts, and stored files (photos, ID cards).
//! Records are never deleted; exits and disables only change `status`.

use crate::model::Staff;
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
    updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admins (
    email          TEXT PRIMARY KEY COLLATE NOCASE,
    password_hash  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mime        TEXT NOT NULL,              -- image/jpeg or application/pdf
    data        BLOB NOT NULL,              -- the file itself (photo or ID card)
    created_at  TEXT NOT NULL
);
";

const COLS: &str = "id, photo_id, name, address, mobile, email, join_date, position, role, \
                    department, exit_date, exit_reason, notes, status, card_id, created_at, updated_at, password_hash";

/// Opens (creating if needed) the database file and makes sure the schema exists.
pub fn open(path: &str) -> Result<Connection> {
    if let Some(dir) = std::path::Path::new(path).parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).with_context(|| format!("cannot create folder {}", dir.display()))?;
        }
    }
    let conn = Connection::open(path).with_context(|| format!("cannot open database {path}"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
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
    })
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
            status=?14, card_id=?15, created_at=?16, updated_at=?17, password_hash=?18
         WHERE id=?1",
        params![
            s.id, s.photo_id, s.name, s.address, s.mobile, s.email, s.join_date, s.position, s.role,
            s.department, s.exit_date, s.exit_reason, s.notes, s.status, s.card_id, s.created_at, s.updated_at,
            s.password_hash
        ],
    )?;
    Ok(())
}

/// Inserts a new record with the next free ID, in one transaction, so two
/// simultaneous saves can never receive the same ID. Returns the new ID.
pub fn insert_new(conn: &mut Connection, mut s: Staff) -> Result<String> {
    let tx = conn.transaction()?;
    let max: i64 = tx.query_row(
        "SELECT COALESCE(MAX(CAST(SUBSTR(id, 6) AS INTEGER)), 0) FROM staff",
        [],
        |r| r.get(0),
    )?;
    s.id = format!("AMDG-{:04}", max + 1);
    tx.execute(
        &format!("INSERT INTO staff ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)"),
        params![
            s.id, s.photo_id, s.name, s.address, s.mobile, s.email, s.join_date, s.position, s.role,
            s.department, s.exit_date, s.exit_reason, s.notes, s.status, s.card_id, s.created_at, s.updated_at,
            s.password_hash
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

/// Creates or replaces an admin account.
pub fn admin_put(conn: &Connection, email: &str, hash: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO admins (email, password_hash) VALUES (?1, ?2)
         ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash",
        params![email, hash],
    )?;
    Ok(())
}

// ---------- files (photos and ID cards) ----------

/// Stores a file and returns its ID, kept as text on the staff record.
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

/// Deletes an old file (replaced photo or card). Missing files are ignored.
pub fn delete_file(conn: &Connection, file_id: &str) -> Result<()> {
    if let Ok(id) = file_id.parse::<i64>() {
        conn.execute("DELETE FROM files WHERE id = ?1", [id])?;
    }
    Ok(())
}
