//! Staff records, photos and ID cards, all stored in SQLite, plus the business rules.

use crate::{card, db, AppState};
use anyhow::{anyhow, bail, Result};
use chrono::Utc;
use serde::Serialize;

pub const POSITIONS: [&str; 2] = ["Staff", "Internship"];
pub const STATUSES: [&str; 3] = ["Active", "Disabled", "Exited"];
pub const ORG: &str = "AMDG";

/// One staff member or intern.
#[derive(Clone, Default, Serialize)]
pub struct Staff {
    pub id: String,
    pub photo_id: String,   // row ID in the files table ("" = no photo)
    pub name: String,
    pub address: String,
    pub mobile: String,
    pub email: String,
    pub join_date: String,
    pub position: String,
    pub role: String,
    pub department: String,
    pub exit_date: String,
    pub exit_reason: String,
    pub notes: String,
    pub status: String,
    pub card_id: String,    // row ID in the files table ("" = no card yet)
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip)]
    pub password_hash: String, // never sent to the browser
}

/// Form posted by the add/edit page.
#[derive(serde::Deserialize, Default)]
#[serde(default)]
pub struct StaffForm {
    pub id: String,
    pub name: String,
    pub email: String,
    pub mobile: String,
    pub address: String,
    pub join_date: String,
    pub position: String,
    pub role: String,
    pub department: String,
    pub notes: String,
    pub password: String, // required for new records; blank = keep current on edit
}

const MIN_PASSWORD_LEN: usize = 8;

/// Argon2 hash of a password (salted, safe to store).
pub fn hash_password(password: &str) -> Result<String> {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    let salt = SaltString::generate(&mut OsRng);
    argon2::Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| anyhow!("could not hash password: {e}"))
}

fn verify_password(password: &str, hash: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    match PasswordHash::new(hash) {
        Ok(parsed) => argon2::Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok(),
        Err(_) => false,
    }
}

/// Sign-in check. Admins are checked first, then Active staff.
/// Returns true only if the email and password match an allowed account.
pub async fn check_login(st: &AppState, email: &str, password: &str) -> Result<bool> {
    let email = email.trim().to_lowercase();
    if email.is_empty() || password.is_empty() {
        return Ok(false);
    }
    if let Some(hash) = with_db(st, |c| db::admin_hash(c, &email))? {
        return Ok(verify_password(password, &hash));
    }
    match all(st).await?.into_iter().find(|s| s.email.to_lowercase() == email) {
        Some(s) if s.status == "Active" => Ok(verify_password(password, &s.password_hash)),
        _ => Ok(false),
    }
}

/// True if the email belongs to an admin account.
pub async fn is_admin(st: &AppState, email: &str) -> Result<bool> {
    let email = email.to_lowercase();
    Ok(with_db(st, |c| db::admin_hash(c, &email))?.is_some())
}

/// Form posted by the access buttons.
#[derive(serde::Deserialize, Default)]
#[serde(default)]
pub struct StatusForm {
    pub status: String,
    pub exit_date: String,
    pub reason: String,
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && s.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// Runs a database operation with the connection lock held for its duration only.
fn with_db<T>(st: &AppState, f: impl FnOnce(&mut rusqlite::Connection) -> Result<T>) -> Result<T> {
    let mut conn = st.db.lock().map_err(|_| anyhow!("database lock poisoned"))?;
    f(&mut conn)
}

pub async fn all(st: &AppState) -> Result<Vec<Staff>> {
    with_db(st, |c| db::all(c))
}

pub async fn find(st: &AppState, id: &str) -> Result<Staff> {
    with_db(st, |c| db::get(c, id))?.ok_or_else(|| anyhow!("Staff record not found."))
}

pub async fn list(st: &AppState, filter: &str, q: &str) -> Result<Vec<Staff>> {
    let mut rows = all(st).await?;
    if POSITIONS.contains(&filter) {
        rows.retain(|r| r.position == filter);
    } else if STATUSES.contains(&filter) {
        rows.retain(|r| r.status == filter);
    }
    let term = q.trim().to_lowercase();
    if !term.is_empty() {
        rows.retain(|r| [&r.id, &r.name, &r.email].iter().any(|x| x.to_lowercase().contains(&term)));
    }
    Ok(rows)
}

/// Builds the ID card and stores it. Only Active staff get cards.
pub async fn issue_card(st: &AppState, id: &str) -> Result<()> {
    let mut s = find(st, id).await?;
    if s.status != "Active" {
        return Ok(());
    }
    let photo = if s.photo_id.is_empty() { None } else { with_db(st, |c| db::get_file(c, &s.photo_id))? };
    let pdf = card::build(&s, photo.as_deref())?;
    let ts = now();
    let new_card = with_db(st, |c| db::put_file(c, "application/pdf", &pdf, &ts))?;
    if !s.card_id.is_empty() {
        let old = s.card_id.clone();
        with_db(st, |c| db::delete_file(c, &old))?;
    }
    s.card_id = new_card;
    s.updated_at = ts;
    with_db(st, |c| db::update(c, &s))
}

/// Creates or updates a record, then rebuilds its card.
/// Returns (id, card error if the card could not be built).
pub async fn save(st: &AppState, f: StaffForm) -> Result<(String, Option<String>)> {
    let name = f.name.trim().to_string();
    let email = f.email.trim().to_lowercase();
    if name.is_empty() {
        bail!("Full name is required.");
    }
    if !(email.contains('@') && email.rsplit('@').next().map_or(false, |d| d.contains('.')) && !email.contains(' ')) {
        bail!("Enter a valid email address.");
    }
    if !is_date(&f.join_date) {
        bail!("Join date is required.");
    }
    if !POSITIONS.contains(&f.position.as_str()) {
        bail!("Position must be Staff or Internship.");
    }

    let existing = all(st).await?;
    if existing.iter().any(|r| r.email.to_lowercase() == email && r.id != f.id) {
        bail!("Another record already uses this email.");
    }
    if !f.password.is_empty() && f.password.len() < MIN_PASSWORD_LEN {
        bail!("Password must be at least {MIN_PASSWORD_LEN} characters.");
    }
    if f.id.is_empty() && f.password.len() < MIN_PASSWORD_LEN {
        bail!("Set a sign-in password (at least {MIN_PASSWORD_LEN} characters) for the new account.");
    }
    let new_hash = if f.password.is_empty() { None } else { Some(hash_password(&f.password)?) };

    let apply = |s: &mut Staff| {
        s.name = name.clone();
        s.email = email.clone();
        s.address = f.address.trim().to_string();
        s.mobile = f.mobile.trim().to_string();
        s.join_date = f.join_date.clone();
        s.position = f.position.clone();
        s.role = f.role.trim().to_string();
        s.department = f.department.trim().to_string();
        s.notes = f.notes.trim().to_string();
    };

    let id = if !f.id.is_empty() {
        let mut cur = find(st, &f.id).await?;
        apply(&mut cur);
        if let Some(h) = &new_hash {
            cur.password_hash = h.clone();
        }
        cur.updated_at = now();
        with_db(st, |c| db::update(c, &cur))?;
        f.id.clone()
    } else {
        let ts = now();
        let mut s = Staff {
            status: "Active".into(),
            password_hash: new_hash.clone().unwrap_or_default(),
            created_at: ts.clone(),
            updated_at: ts,
            ..Default::default()
        };
        apply(&mut s);
        // The ID is assigned inside the database transaction, so it is always unique
        with_db(st, |c| db::insert_new(c, s))?
    };

    let card_error = issue_card(st, &id).await.err().map(|e| e.to_string());
    Ok((id, card_error))
}

/// Changes status. Reactivating rebuilds the card. Disable/exit keep the existing card.
pub async fn set_status(st: &AppState, id: &str, f: StatusForm) -> Result<Option<String>> {
    if !STATUSES.contains(&f.status.as_str()) {
        bail!("Invalid status.");
    }
    let mut s = find(st, id).await?;
    s.status = f.status.clone();
    s.updated_at = now();
    match f.status.as_str() {
        "Exited" => {
            if !is_date(&f.exit_date) {
                bail!("Exit date is required.");
            }
            s.exit_date = f.exit_date.clone();
            s.exit_reason = f.reason.trim().to_string();
        }
        "Active" => {
            s.exit_date.clear();
            s.exit_reason.clear();
        }
        _ => {}
    }
    with_db(st, |c| db::update(c, &s))?;
    if f.status == "Active" {
        Ok(issue_card(st, id).await.err().map(|e| e.to_string()))
    } else {
        Ok(None)
    }
}

/// Stores a JPEG photo and rebuilds the card with it.
pub async fn upload_photo(st: &AppState, id: &str, jpeg: &[u8]) -> Result<Option<String>> {
    if jpeg.is_empty() || jpeg.len() > 3 * 1024 * 1024 {
        bail!("Photo is empty or larger than 3 MB.");
    }
    let mut s = find(st, id).await?;
    let ts = now();
    let new_photo = with_db(st, |c| db::put_file(c, "image/jpeg", jpeg, &ts))?;
    if !s.photo_id.is_empty() {
        let old = s.photo_id.clone();
        with_db(st, |c| db::delete_file(c, &old))?;
    }
    s.photo_id = new_photo;
    s.updated_at = ts;
    with_db(st, |c| db::update(c, &s))?;
    Ok(issue_card(st, id).await.err().map(|e| e.to_string()))
}

pub async fn photo_bytes(st: &AppState, id: &str) -> Result<Vec<u8>> {
    let s = find(st, id).await?;
    if s.photo_id.is_empty() {
        bail!("No photo on file.");
    }
    with_db(st, |c| db::get_file(c, &s.photo_id))?.ok_or_else(|| anyhow!("Photo file is missing."))
}

pub async fn card_bytes(st: &AppState, id: &str) -> Result<Vec<u8>> {
    let s = find(st, id).await?;
    if s.card_id.is_empty() {
        bail!("No ID card yet. Ask the administrator to generate one.");
    }
    with_db(st, |c| db::get_file(c, &s.card_id))?.ok_or_else(|| anyhow!("ID card file is missing."))
}
