//! Staff records, photos, ID cards, payments, sign-in and the audit log: the business rules.
//! Attendance rules are in attendance.rs.

use crate::{attendance, auth, card, db, AppState};
use anyhow::{anyhow, bail, Result};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};

pub const POSITIONS: [&str; 2] = ["Staff", "Internship"];
pub const STATUSES: [&str; 3] = ["Active", "Disabled", "Exited"];
const MIN_PASSWORD_LEN: usize = 8;
const GENERATED_PASSWORD_LEN: usize = 14;
const MAX_PHOTO_BYTES: usize = 3 * 1024 * 1024;
/// Failed sign-ins allowed before an email is locked, and how long the lock lasts.
const LOGIN_MAX_FAILURES: i64 = 5;
const LOGIN_LOCK_SECS: i64 = 15 * 60;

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
    pub dob: String,        // YYYY-MM-DD
    pub daily_rate: i64,    // pay per day present, whole units
    pub deleted_at: String, // "" = live record; otherwise when it was deleted (kept as a company record)
    #[serde(skip)]
    pub session_version: i64, // bumped to sign out existing sessions
    #[serde(skip)]
    pub password_hash: String, // never sent to the browser
}

/// Form posted by the add/edit page (JSON).
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct StaffForm {
    pub id: String,
    pub name: String,
    pub email: String,
    pub mobile: String,
    pub dob: String,
    pub address: String,
    pub join_date: String,
    pub position: String,
    pub role: String,
    pub department: String,
    pub notes: String,
    pub daily_rate: i64,
    pub password: String, // blank on create = random password; blank on edit = keep current
}

/// Result of saving a record.
#[derive(Serialize)]
pub struct Saved {
    pub id: String,
    pub card_error: Option<String>,
    pub generated_password: Option<String>,
}

/// Form for status changes.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct StatusForm {
    pub status: String,
    pub exit_date: String,
    pub reason: String,
}

/// Filters shared by the reports. Empty or "All" means no filter.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Filters {
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
}

/// One row of the old one-row-per-day attendance table. Kept only so existing data can be migrated.
#[derive(Clone, Default)]
pub struct Attendance {
    pub staff_id: String,
    pub date: String,
    pub in_time: String,
    pub in_lat: f64,
    pub in_lng: f64,
    pub in_photo_id: String,
    pub out_time: String,
    pub out_lat: f64,
    pub out_lng: f64,
    pub out_photo_id: String,
}

/// One payment made for a month.
#[derive(Clone, Serialize)]
pub struct Payment {
    pub id: i64,
    pub staff_id: String,
    pub period: String, // YYYY-MM
    pub amount: i64,
    pub paid_on: String,
    pub note: String,
    pub created_at: String,
}

/// Returned after a login or logout is recorded.
#[derive(Serialize)]
pub struct Marked {
    pub action: String, // "Login" or "Logout"
    pub staff_id: String,
    pub name: String,
    pub date: String,   // Asia/Kolkata
    pub time: String,   // Asia/Kolkata, HH:MM:SS
}

/// One row of the payments report for a month.
#[derive(Serialize)]
pub struct PayRow {
    pub id: String,
    pub name: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub daily_rate: i64,
    pub days_present: u32,
    pub earned: i64,
    pub bonus: i64,
    pub paid: i64,
    pub balance: i64, // earned + bonus - paid
}

/// One pay-per-day rate and the day it starts to apply.
#[derive(Clone, Debug, Serialize)]
pub struct SalaryRate {
    pub id: i64,
    pub staff_id: String,
    pub effective_from: String, // YYYY-MM-DD
    pub daily_rate: i64,
    pub reason: String,
    pub actor: String,
    pub created_at: String,
}

/// A bonus for one month, added to what the person is owed.
#[derive(Clone, Serialize)]
pub struct Bonus {
    pub id: i64,
    pub staff_id: String,
    pub period: String, // YYYY-MM
    pub amount: i64,
    pub awarded_on: String,
    pub reason: String,
    pub actor: String,
    pub created_at: String,
}

/// Everything about one person's pay: the rate now, every rate (newest first) and every bonus.
#[derive(Serialize)]
pub struct SalaryDetail {
    pub staff_id: String,
    pub current_rate: i64,
    pub rates: Vec<SalaryRate>,
    pub bonuses: Vec<Bonus>,
}

/// One line of the salary overview page.
#[derive(Serialize)]
pub struct SalaryRow {
    pub id: String,
    pub name: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub daily_rate: i64,
    pub bonus_year: i64, // bonuses for the current year
}

/// One department with its headcount (deleted records are not counted).
#[derive(Serialize, Debug, PartialEq)]
pub struct DepartmentRow {
    pub name: String, // "" = no department
    pub active: u32,
    pub total: u32,
}

/// One entry of the audit log, shown in a staff member's history.
#[derive(Serialize)]
pub struct AuditRow {
    pub at: String,
    pub actor: String,
    pub action: String,
    pub reason: String,
    pub before: String,
    pub after: String,
}

/// Who a signed-in email is: an admin or a staff member, the live staff record, and the session version.
pub struct Account {
    pub is_admin: bool,
    pub staff: Option<Staff>,
    pub version: i64,
}

// ---------- passwords ----------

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

/// A random password for a new account or a reset. Letters without look-alikes (no I, l, O, 0)
/// so it is easy to read and type. Generated from the operating system's random source.
pub fn random_password() -> String {
    use argon2::password_hash::rand_core::{OsRng, RngCore};
    const ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    let n = ALPHABET.len();
    // Bytes at or above this limit are skipped, so every symbol is equally likely.
    let limit = 256 - 256 % n;
    let mut out = String::with_capacity(GENERATED_PASSWORD_LEN);
    let mut byte = [0u8; 1];
    while out.len() < GENERATED_PASSWORD_LEN {
        OsRng.fill_bytes(&mut byte);
        let b = byte[0] as usize;
        if b < limit {
            out.push(ALPHABET[b % n] as char);
        }
    }
    out
}

/// Sign-in check. Admins are checked first, then Active staff who are not deleted.
/// Failed attempts are counted per email. After LOGIN_MAX_FAILURES the email is locked for
/// LOGIN_LOCK_SECS. The lock applies to any email, known or not, so it does not reveal which accounts exist.
pub async fn check_login(st: &AppState, email: &str, password: &str) -> Result<bool> {
    let email = email.trim().to_lowercase();
    if email.is_empty() || password.is_empty() {
        return Ok(false);
    }
    let key = format!("email:{email}");
    let now_s = Utc::now().timestamp();
    let locked_until = with_db(st, |c| db::login_locked_until(c, &key))?;
    if locked_until > now_s {
        let minutes = (locked_until - now_s + 59) / 60;
        bail!("Too many failed sign-in attempts. Try again in {minutes} minute(s).");
    }
    let hash = with_db(st, |c| {
        if let Some(h) = db::admin_hash(c, &email)? {
            return Ok(Some(h));
        }
        Ok(db::get_by_email(c, &email)?
            .filter(|s| s.deleted_at.is_empty() && s.status == "Active")
            .map(|s| s.password_hash))
    })?;
    let ok = hash.map_or(false, |h| verify_password(password, &h));
    with_db(st, |c| {
        if ok {
            db::login_clear(c, &key)
        } else {
            db::login_failed(c, &key, now_s, LOGIN_MAX_FAILURES, LOGIN_LOCK_SECS)
        }
    })?;
    Ok(ok)
}

/// The account for a signed-in email, or None if it is neither an admin nor a live staff record.
/// Disabled and exited staff are returned too; the caller checks their status.
pub async fn account(st: &AppState, email: &str) -> Result<Option<Account>> {
    let email = email.trim().to_lowercase();
    with_db(st, |c| {
        let staff = db::get_by_email(c, &email)?.filter(|s| s.deleted_at.is_empty());
        if let Some(version) = db::admin_version(c, &email)? {
            return Ok(Some(Account { is_admin: true, staff, version }));
        }
        Ok(staff.map(|s| Account { is_admin: false, version: s.session_version, staff: Some(s) }))
    })
}

// ---------- helpers ----------

fn now() -> String {
    Utc::now().to_rfc3339()
}

pub fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && s.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub fn ymd(year: i32, month: u32, day: u32) -> Result<NaiveDate> {
    NaiveDate::from_ymd_opt(year, month, day).ok_or_else(|| anyhow!("Invalid date {year}-{month:02}-{day:02}."))
}

/// Runs a database operation with the connection lock held for its duration only.
pub fn with_db<T>(st: &AppState, f: impl FnOnce(&mut rusqlite::Connection) -> Result<T>) -> Result<T> {
    let mut conn = st.db.lock().map_err(|_| anyhow!("database lock poisoned"))?;
    f(&mut conn)
}

/// The URL printed as a QR code on the ID card. The check code stops anyone guessing other IDs.
pub fn verify_url(st: &AppState, id: &str) -> String {
    format!(
        "{}/verify/{id}?t={}",
        st.cfg.public_url.trim_end_matches('/'),
        auth::verify_code(&st.cfg.session_secret, id)
    )
}

/// Returns the live staff record if the check code in a card's QR link is correct.
pub fn verify_card(st: &AppState, id: &str, code: &str) -> Option<Staff> {
    if code != auth::verify_code(&st.cfg.session_secret, id) {
        return None;
    }
    with_db(st, |c| db::get(c, id)).ok().flatten().filter(|s| s.deleted_at.is_empty())
}

/// True if a staff record matches the filters.
pub fn matches(s: &Staff, f: &Filters) -> bool {
    let pick = |v: &str| !v.is_empty() && v != "All";
    if pick(&f.position) && s.position != f.position {
        return false;
    }
    if pick(&f.department) && !s.department.eq_ignore_ascii_case(&f.department) {
        return false;
    }
    if pick(&f.status) && s.status != f.status {
        return false;
    }
    let term = f.q.trim().to_lowercase();
    if !term.is_empty() && ![&s.id, &s.name, &s.email].iter().any(|x| x.to_lowercase().contains(&term)) {
        return false;
    }
    true
}

/// The fields of a record that the audit log keeps. Never the password.
fn snapshot(s: &Staff) -> String {
    serde_json::json!({
        "name": s.name,
        "email": s.email,
        "mobile": s.mobile,
        "dob": s.dob,
        "join_date": s.join_date,
        "position": s.position,
        "role": s.role,
        "department": s.department,
        "address": s.address,
        "notes": s.notes,
        "daily_rate": s.daily_rate,
        "status": s.status,
        "exit_date": s.exit_date,
        "exit_reason": s.exit_reason,
        "deleted_at": s.deleted_at,
    })
    .to_string()
}

// ---------- staff records ----------

pub async fn all(st: &AppState) -> Result<Vec<Staff>> {
    with_db(st, |c| db::all(c))
}

/// Any record by ID, including deleted ones (admins can still open those).
pub async fn find(st: &AppState, id: &str) -> Result<Staff> {
    with_db(st, |c| db::get(c, id))?.ok_or_else(|| anyhow!("Staff record not found."))
}

/// Admin list. `filter` is a position, a status, "Deleted" (deleted records only), or "All" (live records only).
pub async fn list(st: &AppState, filter: &str, q: &str) -> Result<Vec<Staff>> {
    let deleted_view = filter == "Deleted";
    let mut f = Filters { q: q.to_string(), ..Default::default() };
    if POSITIONS.contains(&filter) {
        f.position = filter.to_string();
    } else if STATUSES.contains(&filter) {
        f.status = filter.to_string();
    }
    Ok(all(st)
        .await?
        .into_iter()
        .filter(|s| (!s.deleted_at.is_empty()) == deleted_view && matches(s, &f))
        .collect())
}

/// Builds the ID card (with photo and QR code) and stores it. Only live, Active staff get cards.
pub async fn issue_card(st: &AppState, id: &str) -> Result<()> {
    let mut s = find(st, id).await?;
    if s.status != "Active" || !s.deleted_at.is_empty() {
        return Ok(());
    }
    let photo = if s.photo_id.is_empty() { None } else { with_db(st, |c| db::get_file(c, &s.photo_id))? };
    let url = verify_url(st, &s.id);
    let pdf = card::build(&s, photo.as_deref(), &url)?;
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

/// Creates or updates a record, then rebuilds its card. `actor` is who made the change (for the audit log).
pub async fn save(st: &AppState, f: StaffForm, actor: &str) -> Result<Saved> {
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
    if !f.dob.is_empty() && !is_date(&f.dob) {
        bail!("Date of birth must be a valid date.");
    }
    if !POSITIONS.contains(&f.position.as_str()) {
        bail!("Position must be Staff or Internship.");
    }
    if f.daily_rate < 0 {
        bail!("Daily pay rate cannot be negative.");
    }

    let existing = all(st).await?;
    if existing.iter().any(|r| r.email.to_lowercase() == email && r.id != f.id) {
        bail!("Another record already uses this email.");
    }
    if !f.password.is_empty() && f.password.len() < MIN_PASSWORD_LEN {
        bail!("Password must be at least {MIN_PASSWORD_LEN} characters.");
    }

    // New record with no password: a random one, shown to the admin once.
    let mut generated = None;
    let new_hash = if !f.password.is_empty() {
        Some(hash_password(&f.password)?)
    } else if f.id.is_empty() {
        let pw = random_password();
        let hash = hash_password(&pw)?;
        generated = Some(pw);
        Some(hash)
    } else {
        None
    };

    let apply = |s: &mut Staff| {
        s.name = name.clone();
        s.email = email.clone();
        s.address = f.address.trim().to_string();
        s.mobile = f.mobile.trim().to_string();
        s.dob = f.dob.clone();
        s.join_date = f.join_date.clone();
        s.position = f.position.clone();
        s.role = f.role.trim().to_string();
        s.department = f.department.trim().to_string();
        s.notes = f.notes.trim().to_string();
    };

    let id = if !f.id.is_empty() {
        let mut cur = find(st, &f.id).await?;
        if !cur.deleted_at.is_empty() {
            bail!("This record is deleted. Restore it before changing it.");
        }
        let before = snapshot(&cur);
        let rate_before = cur.daily_rate;
        let email_changed = !cur.email.eq_ignore_ascii_case(&email);
        apply(&mut cur);
        if let Some(h) = &new_hash {
            cur.password_hash = h.clone();
        }
        // A new password or a new email signs out the old cookies.
        if new_hash.is_some() || email_changed {
            cur.session_version += 1;
        }
        cur.updated_at = now();
        let after = snapshot(&cur);
        let reason = if new_hash.is_some() { "password set by admin" } else { "" };
        with_db(st, |c| {
            db::update(c, &cur)?;
            db::audit_put(c, actor, "update", &cur.id, reason, &before, &after)
        })?;
        // A changed pay rate goes through the rate history, so it is never lost.
        if f.daily_rate != rate_before {
            set_salary(st, &f.id, &attendance::today_ist(), f.daily_rate, "Edited in staff form", actor).await?;
        }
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
        s.daily_rate = f.daily_rate;
        let (join, rate) = (s.join_date.clone(), s.daily_rate);
        with_db(st, |c| {
            let new_id = db::insert_new(c, s)?;
            let after = db::get(c, &new_id)?.map(|x| snapshot(&x)).unwrap_or_default();
            db::audit_put(c, actor, "create", &new_id, "", "", &after)?;
            let first = SalaryRate {
                id: 0,
                staff_id: new_id.clone(),
                effective_from: join,
                daily_rate: rate,
                reason: "Starting rate".into(),
                actor: actor.into(),
                created_at: now(),
            };
            db::rate_insert(c, &first)?;
            Ok(new_id)
        })?
    };

    let card_error = issue_card(st, &id).await.err().map(|e| e.to_string());
    Ok(Saved { id, card_error, generated_password: generated })
}

/// Gives an account a new random password and signs out its existing sessions.
/// Returns the password, to show the admin once.
pub async fn reset_password(st: &AppState, id: &str, actor: &str) -> Result<String> {
    let mut s = find(st, id).await?;
    let pw = random_password();
    s.password_hash = hash_password(&pw)?;
    s.session_version += 1;
    s.updated_at = now();
    with_db(st, |c| {
        db::update(c, &s)?;
        db::audit_put(c, actor, "password", id, "password reset by admin", "", "")
    })?;
    Ok(pw)
}

/// A staff member changes their own password. Their other sessions stop working.
/// Returns the new session version, so the caller can issue a fresh cookie for this browser.
pub async fn change_own_password(st: &AppState, staff_id: &str, current: &str, new: &str, actor: &str) -> Result<i64> {
    let mut s = find(st, staff_id).await?;
    if !verify_password(current, &s.password_hash) {
        bail!("The current password is wrong.");
    }
    if new.len() < MIN_PASSWORD_LEN {
        bail!("The new password must be at least {MIN_PASSWORD_LEN} characters.");
    }
    s.password_hash = hash_password(new)?;
    s.session_version += 1;
    s.updated_at = now();
    let version = s.session_version;
    with_db(st, |c| {
        db::update(c, &s)?;
        db::audit_put(c, actor, "password", staff_id, "password changed by staff member", "", "")
    })?;
    Ok(version)
}

/// Rebuilds the ID card of every live, Active staff member, for example after the card design changes.
/// Returns how many were rebuilt and any errors (one failure does not stop the rest).
pub async fn rebuild_all_cards(st: &AppState) -> Result<(usize, Vec<String>)> {
    let ids: Vec<String> = all(st)
        .await?
        .into_iter()
        .filter(|s| s.status == "Active" && s.deleted_at.is_empty())
        .map(|s| s.id)
        .collect();
    let mut rebuilt = 0;
    let mut errors = Vec::new();
    for id in ids {
        match issue_card(st, &id).await {
            Ok(()) => rebuilt += 1,
            Err(e) => errors.push(format!("{id}: {e}")),
        }
    }
    Ok((rebuilt, errors))
}

/// Changes status. Any change signs the person out at once. Reactivating rebuilds the card.
pub async fn set_status(st: &AppState, id: &str, f: StatusForm, actor: &str) -> Result<Option<String>> {
    if !STATUSES.contains(&f.status.as_str()) {
        bail!("Invalid status.");
    }
    let mut s = find(st, id).await?;
    if !s.deleted_at.is_empty() {
        bail!("This record is deleted. Restore it first.");
    }
    let before = snapshot(&s);
    s.status = f.status.clone();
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
    s.session_version += 1;
    s.updated_at = now();
    let after = snapshot(&s);
    with_db(st, |c| {
        db::update(c, &s)?;
        db::audit_put(c, actor, "status", id, f.reason.trim(), &before, &after)
    })?;
    if f.status == "Active" {
        Ok(issue_card(st, id).await.err().map(|e| e.to_string()))
    } else {
        Ok(None)
    }
}

/// Deletes a staff record. Nothing is erased: the record, its attendance, payments, photo, card and
/// history stay as company records. The person can no longer sign in, and their cookies stop working.
/// An admin can restore the record.
pub async fn delete(st: &AppState, id: &str, actor: &str) -> Result<()> {
    let mut s = find(st, id).await?;
    if !s.deleted_at.is_empty() {
        bail!("This record is already deleted.");
    }
    let before = snapshot(&s);
    s.deleted_at = now();
    s.session_version += 1;
    s.updated_at = now();
    let after = snapshot(&s);
    with_db(st, |c| {
        db::update(c, &s)?;
        db::audit_put(c, actor, "delete", id, "", &before, &after)
    })
}

/// Brings a deleted record back. Its card is rebuilt if the person is Active.
pub async fn restore(st: &AppState, id: &str, actor: &str) -> Result<Option<String>> {
    let mut s = find(st, id).await?;
    if s.deleted_at.is_empty() {
        bail!("This record is not deleted.");
    }
    let before = snapshot(&s);
    s.deleted_at.clear();
    s.session_version += 1;
    s.updated_at = now();
    let after = snapshot(&s);
    with_db(st, |c| {
        db::update(c, &s)?;
        db::audit_put(c, actor, "restore", id, "", &before, &after)
    })?;
    Ok(issue_card(st, id).await.err().map(|e| e.to_string()))
}

/// Stores a JPEG photo and rebuilds the card with it.
pub async fn upload_photo(st: &AppState, id: &str, jpeg: &[u8]) -> Result<Option<String>> {
    if jpeg.is_empty() || jpeg.len() > MAX_PHOTO_BYTES {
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

/// The audit history of one staff member, oldest first.
pub async fn audit_for(st: &AppState, staff_id: &str) -> Result<Vec<AuditRow>> {
    with_db(st, |c| db::audit_list(c, staff_id))
}

// ---------- payments ----------

fn valid_period(period: &str) -> bool {
    period.len() == 7 && NaiveDate::parse_from_str(&format!("{period}-01"), "%Y-%m-%d").is_ok()
}

/// Payment report for one month: days present, earned (each day at the rate in force that day), bonus, paid, and
/// balance (earned + bonus - paid).
/// Days present are the distinct days with at least one attendance session. Deleted records are left out.
pub async fn payment_report(st: &AppState, period: &str, f: &Filters) -> Result<Vec<PayRow>> {
    if !valid_period(period) {
        bail!("Period must be a month like 2026-12.");
    }
    let (y, m) = (period[0..4].parse::<i32>()?, period[5..7].parse::<u32>()?);
    let from = ymd(y, m, 1)?;
    let next = if m == 12 { ymd(y + 1, 1, 1)? } else { ymd(y, m + 1, 1)? };
    let to = next.pred_opt().ok_or_else(|| anyhow!("Invalid month."))?;
    let dates = with_db(st, |c| attendance::present_dates(c, &from.to_string(), &to.to_string()))?;
    let rates = with_db(st, |c| db::all_rates(c))?;
    let bonuses = with_db(st, |c| db::bonus_totals(c, period))?;
    let payments = with_db(st, |c| db::payments_in_period(c, period))?;

    let mut paid: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for p in &payments {
        *paid.entry(p.staff_id.clone()).or_default() += p.amount;
    }

    let mut out = Vec::new();
    for s in all(st).await?.into_iter().filter(|s| s.deleted_at.is_empty() && matches(s, f)) {
        let days_list: &[String] = dates.get(&s.id).map(|v| v.as_slice()).unwrap_or(&[]);
        let days_present = days_list.len() as u32;
        let earned = earned_for(rates.get(&s.id).map(|v| v.as_slice()).unwrap_or(&[]), days_list, s.daily_rate);
        let bonus = bonuses.get(&s.id).copied().unwrap_or(0);
        let paid_amt = paid.get(&s.id).copied().unwrap_or(0);
        out.push(PayRow {
            id: s.id,
            name: s.name,
            position: s.position,
            department: s.department,
            status: s.status,
            daily_rate: s.daily_rate,
            days_present,
            earned,
            bonus,
            paid: paid_amt,
            balance: earned + bonus - paid_amt,
        });
    }
    Ok(out)
}

/// Records a payment made to one staff member for one month.
pub async fn record_payment(
    st: &AppState,
    staff_id: &str,
    period: &str,
    amount: i64,
    paid_on: &str,
    note: &str,
    actor: &str,
) -> Result<()> {
    let staff = find(st, staff_id).await?;
    if !staff.deleted_at.is_empty() {
        bail!("This record is deleted, so no payment can be recorded.");
    }
    if !valid_period(period) {
        bail!("Period must be a month like 2026-12.");
    }
    if amount <= 0 {
        bail!("Amount must be more than zero.");
    }
    if !is_date(paid_on) {
        bail!("Enter the payment date.");
    }
    let p = Payment {
        id: 0,
        staff_id: staff_id.to_string(),
        period: period.to_string(),
        amount,
        paid_on: paid_on.to_string(),
        note: note.trim().to_string(),
        created_at: now(),
    };
    let after = serde_json::json!({ "period": period, "amount": amount, "paid_on": paid_on, "note": p.note }).to_string();
    with_db(st, |c| {
        db::payment_insert(c, &p)?;
        db::audit_put(c, actor, "payment", staff_id, "", "", &after)
    })
}

/// Corrects a recorded payment. The old and new values and the reason go to the audit log, so nothing is lost.
pub async fn correct_payment(
    st: &AppState,
    id: i64,
    amount: i64,
    paid_on: &str,
    note: &str,
    reason: &str,
    actor: &str,
) -> Result<()> {
    let reason = reason.trim();
    if reason.is_empty() {
        bail!("Give a reason for the correction.");
    }
    if amount <= 0 {
        bail!("Amount must be more than zero.");
    }
    if !is_date(paid_on) {
        bail!("Enter the payment date.");
    }
    let note = note.trim();
    with_db(st, |c| {
        let old = db::payment_get(c, id)?.ok_or_else(|| anyhow!("Payment not found."))?;
        let before = serde_json::json!({ "amount": old.amount, "paid_on": old.paid_on, "note": old.note }).to_string();
        let after = serde_json::json!({ "amount": amount, "paid_on": paid_on, "note": note }).to_string();
        db::payment_update(c, id, amount, paid_on, note)?;
        db::audit_put(c, actor, "payment_correction", &old.staff_id, reason, &before, &after)
    })
}

pub fn payments_for_staff(st: &AppState, staff_id: &str) -> Result<Vec<Payment>> {
    with_db(st, |c| db::payments_for_staff(c, staff_id))
}

// ---------- salary, bonus and departments ----------

/// The pay per day in force on `date`: the latest rate that starts on or before it. A day before the first rate
/// uses the first rate. With no rates at all, `fallback`. `rates` must be oldest first.
pub fn rate_on(rates: &[SalaryRate], date: &str, fallback: i64) -> i64 {
    rates
        .iter()
        .rev()
        .find(|r| r.effective_from.as_str() <= date)
        .or_else(|| rates.first())
        .map(|r| r.daily_rate)
        .unwrap_or(fallback)
}

/// What the given present days earn, each at the rate in force on that day.
pub fn earned_for(rates: &[SalaryRate], dates: &[String], fallback: i64) -> i64 {
    dates.iter().map(|d| rate_on(rates, d, fallback)).sum()
}

/// Changes a person's pay per day from `effective_from`. Earlier days keep the old rate. The change and the
/// reason go to the audit log.
pub async fn set_salary(st: &AppState, staff_id: &str, effective_from: &str, rate: i64, reason: &str, actor: &str) -> Result<()> {
    let staff = find(st, staff_id).await?;
    if !staff.deleted_at.is_empty() {
        bail!("This record is deleted, so its salary cannot be changed.");
    }
    if !is_date(effective_from) {
        bail!("Enter the date the new salary starts.");
    }
    if rate < 0 {
        bail!("Salary cannot be negative.");
    }
    let reason = reason.trim();
    if reason.is_empty() {
        bail!("Give a reason for the change.");
    }
    let today = attendance::today_ist();
    with_db(st, |c| {
        let before = serde_json::json!({ "daily_rate": staff.daily_rate }).to_string();
        db::rate_insert(
            c,
            &SalaryRate {
                id: 0,
                staff_id: staff_id.to_string(),
                effective_from: effective_from.to_string(),
                daily_rate: rate,
                reason: reason.to_string(),
                actor: actor.to_string(),
                created_at: now(),
            },
        )?;
        let rates = db::rates_for_staff(c, staff_id)?;
        let current = rate_on(&rates, &today, rate);
        db::set_daily_rate(c, staff_id, current, &now())?;
        let after = serde_json::json!({ "daily_rate": current, "new_rate": rate, "effective_from": effective_from }).to_string();
        db::audit_put(c, actor, "salary", staff_id, reason, &before, &after)
    })
}

/// Records a bonus for one month. It is added to what the person is owed in that month's payment report.
pub async fn add_bonus(st: &AppState, staff_id: &str, period: &str, amount: i64, awarded_on: &str, reason: &str, actor: &str) -> Result<()> {
    let staff = find(st, staff_id).await?;
    if !staff.deleted_at.is_empty() {
        bail!("This record is deleted, so no bonus can be added.");
    }
    if !valid_period(period) {
        bail!("Period must be a month like 2026-12.");
    }
    if amount <= 0 {
        bail!("Amount must be more than zero.");
    }
    if !is_date(awarded_on) {
        bail!("Enter the date the bonus is given.");
    }
    let reason = reason.trim();
    if reason.is_empty() {
        bail!("Give a reason for the bonus.");
    }
    let bonus = Bonus {
        id: 0,
        staff_id: staff_id.to_string(),
        period: period.to_string(),
        amount,
        awarded_on: awarded_on.to_string(),
        reason: reason.to_string(),
        actor: actor.to_string(),
        created_at: now(),
    };
    let after = serde_json::json!({ "period": period, "amount": amount, "awarded_on": awarded_on }).to_string();
    with_db(st, |c| {
        db::bonus_insert(c, &bonus)?;
        db::audit_put(c, actor, "bonus", staff_id, reason, "", &after)
    })
}

pub async fn salary_detail(st: &AppState, staff_id: &str) -> Result<SalaryDetail> {
    let staff = find(st, staff_id).await?;
    let (mut rates, bonuses) = with_db(st, |c| Ok((db::rates_for_staff(c, staff_id)?, db::bonuses_for_staff(c, staff_id)?)))?;
    rates.reverse(); // newest first for display
    Ok(SalaryDetail { staff_id: staff.id, current_rate: staff.daily_rate, rates, bonuses })
}

/// Every live record with its pay rate and this year's bonuses, for the salary overview page.
pub async fn salary_overview(st: &AppState) -> Result<Vec<SalaryRow>> {
    let year = attendance::today_ist()[0..4].to_string();
    let bonus = with_db(st, |c| db::bonus_totals(c, &year))?;
    Ok(all(st)
        .await?
        .into_iter()
        .filter(|s| s.deleted_at.is_empty())
        .map(|s| SalaryRow {
            bonus_year: bonus.get(&s.id).copied().unwrap_or(0),
            id: s.id,
            name: s.name,
            position: s.position,
            department: s.department,
            status: s.status,
            daily_rate: s.daily_rate,
        })
        .collect())
}

/// Departments with headcounts. Names that differ only in capital letters count as one.
pub fn group_departments(staff: &[Staff]) -> Vec<DepartmentRow> {
    let mut out: Vec<DepartmentRow> = Vec::new();
    for s in staff.iter().filter(|s| s.deleted_at.is_empty()) {
        let name = s.department.trim();
        let active = u32::from(s.status == "Active");
        match out.iter_mut().find(|d| d.name.eq_ignore_ascii_case(name)) {
            Some(d) => {
                d.total += 1;
                d.active += active;
            }
            None => out.push(DepartmentRow { name: name.to_string(), active, total: 1 }),
        }
    }
    out.sort_by_key(|d| d.name.to_lowercase());
    out
}

pub async fn departments(st: &AppState) -> Result<Vec<DepartmentRow>> {
    Ok(group_departments(&all(st).await?))
}

/// Gives these people a department, logs each change, and refreshes their ID cards (the card shows the department).
async fn change_department(st: &AppState, targets: Vec<Staff>, dept: &str, actor: &str, reason: &str) -> Result<usize> {
    let changed: Vec<String> = with_db(st, |c| {
        let mut ids = Vec::new();
        for mut s in targets {
            if s.department == dept {
                continue;
            }
            let before = snapshot(&s);
            s.department = dept.to_string();
            s.updated_at = now();
            db::update(c, &s)?;
            db::audit_put(c, actor, "department", &s.id, reason, &before, &snapshot(&s))?;
            ids.push(s.id.clone());
        }
        Ok(ids)
    })?;
    for id in &changed {
        let _ = issue_card(st, id).await; // a card problem must not undo the change
    }
    Ok(changed.len())
}

/// Renames a department for everyone in it. Returns how many people changed.
pub async fn rename_department(st: &AppState, from: &str, to: &str, actor: &str) -> Result<usize> {
    let to = to.trim();
    if to.is_empty() {
        bail!("Enter the new department name.");
    }
    let from = from.trim();
    let targets: Vec<Staff> =
        all(st).await?.into_iter().filter(|s| s.deleted_at.is_empty() && s.department.trim().eq_ignore_ascii_case(from)).collect();
    if targets.is_empty() {
        bail!("Nobody is in that department.");
    }
    change_department(st, targets, to, actor, "department renamed").await
}

/// Moves the chosen people to a department. Returns how many people changed.
pub async fn move_staff(st: &AppState, ids: &[String], department: &str, actor: &str) -> Result<usize> {
    let department = department.trim();
    if department.is_empty() {
        bail!("Choose or enter a department.");
    }
    if ids.is_empty() {
        bail!("Choose at least one person.");
    }
    let mut targets = Vec::new();
    for id in ids {
        let s = find(st, id).await?;
        if !s.deleted_at.is_empty() {
            bail!("{} is deleted, so cannot be moved.", s.name);
        }
        targets.push(s);
    }
    change_department(st, targets, department, actor, "moved to another department").await
}

/// Builds CSV text (with a UTF-8 byte-order mark, so Excel reads the names correctly).
pub fn to_csv(rows: &[Vec<String>]) -> String {
    let mut out = String::from("\u{feff}");
    for row in rows {
        let line: Vec<String> = row
            .iter()
            .map(|cell| {
                if cell.contains([',', '"', '\n', '\r']) {
                    format!("\"{}\"", cell.replace('"', "\"\""))
                } else {
                    cell.clone()
                }
            })
            .collect();
        out.push_str(&line.join(","));
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_password_has_the_right_length_and_alphabet() {
        for _ in 0..50 {
            let pw = random_password();
            assert_eq!(pw.len(), GENERATED_PASSWORD_LEN);
            assert!(pw.chars().all(|c| c.is_ascii_alphanumeric() && !"0OoIlL1".contains(c)), "{pw}");
        }
    }

    #[test]
    fn random_passwords_differ() {
        assert_ne!(random_password(), random_password());
    }
}

#[cfg(test)]
mod pay_tests {
    use super::*;

    fn rate(id: i64, from: &str, daily: i64) -> SalaryRate {
        SalaryRate {
            id,
            staff_id: "AMDG-0001".into(),
            effective_from: from.into(),
            daily_rate: daily,
            reason: String::new(),
            actor: String::new(),
            created_at: String::new(),
        }
    }

    fn person(id: &str, dept: &str, status: &str, deleted: bool) -> Staff {
        Staff {
            id: id.into(),
            department: dept.into(),
            status: status.into(),
            deleted_at: if deleted { "2026-01-01".into() } else { String::new() },
            ..Default::default()
        }
    }

    #[test]
    fn rate_on_uses_the_latest_rate_that_has_started() {
        let rates = vec![rate(1, "2026-01-01", 1000), rate(2, "2026-11-15", 1200)];
        assert_eq!(rate_on(&rates, "2026-11-14", 0), 1000);
        assert_eq!(rate_on(&rates, "2026-11-15", 0), 1200);
        assert_eq!(rate_on(&rates, "2027-01-01", 0), 1200);
    }

    #[test]
    fn rate_on_before_the_first_rate_uses_the_first_and_no_rates_use_the_fallback() {
        let rates = vec![rate(1, "2026-03-01", 900)];
        assert_eq!(rate_on(&rates, "2026-01-01", 5), 900);
        assert_eq!(rate_on(&[], "2026-01-01", 5), 5);
    }

    #[test]
    fn a_later_entry_for_the_same_date_wins() {
        let rates = vec![rate(1, "2026-02-01", 800), rate(2, "2026-02-01", 850)];
        assert_eq!(rate_on(&rates, "2026-02-10", 0), 850);
    }

    #[test]
    fn earned_uses_the_rate_of_each_day_so_old_months_do_not_change() {
        let rates = vec![rate(1, "2026-01-01", 1000), rate(2, "2026-11-15", 1200)];
        let days: Vec<String> = ["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16"].iter().map(|d| d.to_string()).collect();
        assert_eq!(earned_for(&rates, &days, 0), 1000 + 1000 + 1200 + 1200);
        // A month wholly before the change is unaffected by it.
        let october: Vec<String> = vec!["2026-10-01".into(), "2026-10-02".into()];
        assert_eq!(earned_for(&rates, &october, 0), 2000);
    }

    #[test]
    fn departments_are_grouped_ignoring_case_and_skip_deleted_records() {
        let staff = vec![
            person("1", "Finance", "Active", false),
            person("2", "finance", "Exited", false),
            person("3", "Operations", "Active", false),
            person("4", "Operations", "Active", true),
            person("5", "", "Active", false),
        ];
        let d = group_departments(&staff);
        assert_eq!(
            d,
            vec![
                DepartmentRow { name: "".into(), active: 1, total: 1 },
                DepartmentRow { name: "Finance".into(), active: 1, total: 2 },
                DepartmentRow { name: "Operations".into(), active: 1, total: 1 },
            ]
        );
    }
}
