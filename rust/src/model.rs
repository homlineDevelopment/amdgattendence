//! Staff records, photos, ID cards, attendance and payments: the business rules.

use crate::{auth, card, db, AppState};
use anyhow::{anyhow, bail, Result};
use chrono::{Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const POSITIONS: [&str; 2] = ["Staff", "Internship"];
pub const STATUSES: [&str; 3] = ["Active", "Disabled", "Exited"];
const MIN_PASSWORD_LEN: usize = 8;
const MAX_PHOTO_BYTES: usize = 3 * 1024 * 1024;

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
    pub dob: String,        // YYYY-MM-DD, used for the automatic password
    pub daily_rate: i64,    // pay per day present, whole units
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
    pub password: String, // blank on create = automatic; blank on edit = keep current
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

/// Filters shared by the attendance and payment reports. Empty or "All" means no filter.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Filters {
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
}

/// One day of attendance for one staff member.
#[derive(Clone, Default, Serialize)]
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

/// Returned after a check-in or check-out is recorded.
#[derive(Serialize)]
pub struct Marked {
    pub action: String, // "Check-in" or "Check-out"
    pub staff_id: String,
    pub name: String,
    pub date: String,
    pub time: String,
}

/// One row of the attendance summary (monthly or yearly).
#[derive(Serialize)]
pub struct SummaryRow {
    pub id: String,
    pub name: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub counts: Vec<u32>,
    pub total: u32,
}

/// Monthly (one column per day, 1 = present) or yearly (one column per month, days present).
#[derive(Serialize)]
pub struct Summary {
    pub kind: String, // "month" or "year"
    pub columns: Vec<String>,
    pub rows: Vec<SummaryRow>,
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
    pub paid: i64,
    pub balance: i64,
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

/// Automatic sign-in password: last four digits of the mobile number, then the
/// date of birth as DDMMYYYY. Example: mobile 98765 43210, born 15 Mar 1990 -> "321015031990".
pub fn auto_password(mobile: &str, dob: &str) -> Result<String> {
    let digits: String = mobile.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 4 {
        bail!("Enter a mobile number with at least 4 digits to set the automatic password.");
    }
    if !is_date(dob) {
        bail!("Enter the date of birth to set the automatic password.");
    }
    let last4 = &digits[digits.len() - 4..];
    Ok(format!("{last4}{}{}{}", &dob[8..10], &dob[5..7], &dob[0..4]))
}

/// Sign-in check. Admins are checked first, then Active staff.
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

// ---------- helpers ----------

fn now() -> String {
    Utc::now().to_rfc3339()
}

/// Server-local date (YYYY-MM-DD) and time (HH:MM:SS).
fn local_now() -> (String, String) {
    let n = chrono::Local::now();
    (n.format("%Y-%m-%d").to_string(), n.format("%H:%M:%S").to_string())
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && s.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn ymd(year: i32, month: u32, day: u32) -> Result<NaiveDate> {
    NaiveDate::from_ymd_opt(year, month, day).ok_or_else(|| anyhow!("Invalid date {year}-{month:02}-{day:02}."))
}

/// Runs a database operation with the connection lock held for its duration only.
fn with_db<T>(st: &AppState, f: impl FnOnce(&mut rusqlite::Connection) -> Result<T>) -> Result<T> {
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

/// Returns the staff record if the check code in a card's QR link is correct.
pub fn verify_card(st: &AppState, id: &str, code: &str) -> Option<Staff> {
    if code != auth::verify_code(&st.cfg.session_secret, id) {
        return None;
    }
    with_db(st, |c| db::get(c, id)).ok().flatten()
}

fn matches(s: &Staff, f: &Filters) -> bool {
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

// ---------- staff records ----------

pub async fn all(st: &AppState) -> Result<Vec<Staff>> {
    with_db(st, |c| db::all(c))
}

pub async fn find(st: &AppState, id: &str) -> Result<Staff> {
    with_db(st, |c| db::get(c, id))?.ok_or_else(|| anyhow!("Staff record not found."))
}

/// Admin list: `filter` is a position, a status, or "All".
pub async fn list(st: &AppState, filter: &str, q: &str) -> Result<Vec<Staff>> {
    let mut f = Filters { q: q.to_string(), ..Default::default() };
    if POSITIONS.contains(&filter) {
        f.position = filter.to_string();
    } else if STATUSES.contains(&filter) {
        f.status = filter.to_string();
    }
    Ok(all(st).await?.into_iter().filter(|s| matches(s, &f)).collect())
}

/// Builds the ID card (with photo and QR code) and stores it. Only Active staff get cards.
pub async fn issue_card(st: &AppState, id: &str) -> Result<()> {
    let mut s = find(st, id).await?;
    if s.status != "Active" {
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

/// Creates or updates a record, then rebuilds its card.
pub async fn save(st: &AppState, f: StaffForm) -> Result<Saved> {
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

    // New record with no password: set it automatically from mobile and date of birth.
    let mut generated = None;
    let new_hash = if !f.password.is_empty() {
        Some(hash_password(&f.password)?)
    } else if f.id.is_empty() {
        let pw = auto_password(&f.mobile, &f.dob)?;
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
        s.daily_rate = f.daily_rate;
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
        with_db(st, |c| db::insert_new(c, s))?
    };

    let card_error = issue_card(st, &id).await.err().map(|e| e.to_string());
    Ok(Saved { id, card_error, generated_password: generated })
}

/// Sets the password to the automatic one (last 4 of mobile + DOB). Returns it, to show the admin once.
pub async fn reset_auto_password(st: &AppState, id: &str) -> Result<String> {
    let mut s = find(st, id).await?;
    let pw = auto_password(&s.mobile, &s.dob)?;
    s.password_hash = hash_password(&pw)?;
    s.updated_at = now();
    with_db(st, |c| db::update(c, &s))?;
    Ok(pw)
}

/// Rebuilds the ID card of every Active staff member, for example after the card design changes.
/// Returns how many were rebuilt and any errors (one failure does not stop the rest).
pub async fn rebuild_all_cards(st: &AppState) -> Result<(usize, Vec<String>)> {
    let ids: Vec<String> = all(st).await?.into_iter().filter(|s| s.status == "Active").map(|s| s.id).collect();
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

/// Permanently deletes a record with its photo and ID card, and its attendance and payments.
pub async fn delete(st: &AppState, id: &str) -> Result<()> {
    let s = find(st, id).await?;
    for fid in [&s.photo_id, &s.card_id] {
        if !fid.is_empty() {
            with_db(st, |c| db::delete_file(c, fid))?;
        }
    }
    with_db(st, |c| db::delete_staff(c, id))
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

// ---------- attendance ----------

/// Records a check-in (first scan of the day) or check-out (second scan) for an Active staff member,
/// with the ID card photo and the current location.
pub async fn mark_attendance(st: &AppState, staff_id: &str, photo: &[u8], lat: f64, lng: f64) -> Result<Marked> {
    let s = find(st, staff_id).await?;
    if s.status != "Active" {
        bail!("{} is not active, so attendance cannot be taken.", s.id);
    }
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lng) {
        bail!("Location is not valid. Allow location access and try again.");
    }
    if photo.is_empty() || photo.len() > MAX_PHOTO_BYTES {
        bail!("ID card photo is missing or too large.");
    }
    let (date, time) = local_now();
    let mut row = with_db(st, |c| db::attendance_get(c, &s.id, &date))?
        .unwrap_or(Attendance { staff_id: s.id.clone(), date: date.clone(), ..Default::default() });
    let is_checkin = row.in_time.is_empty();
    if !is_checkin && !row.out_time.is_empty() {
        bail!("{} has already checked in and out today.", s.name);
    }

    let jpeg = card::normalize_photo(photo)?;
    let ts = now();
    let photo_id = with_db(st, |c| db::put_file(c, "image/jpeg", &jpeg, &ts))?;
    if is_checkin {
        row.in_time = time.clone();
        row.in_lat = lat;
        row.in_lng = lng;
        row.in_photo_id = photo_id;
    } else {
        row.out_time = time.clone();
        row.out_lat = lat;
        row.out_lng = lng;
        row.out_photo_id = photo_id;
    }
    with_db(st, |c| db::attendance_put(c, &row))?;
    Ok(Marked {
        action: if is_checkin { "Check-in" } else { "Check-out" }.to_string(),
        staff_id: s.id,
        name: s.name,
        date,
        time,
    })
}

/// Monthly (when `month` is given) or yearly attendance for all staff who match the filters.
pub async fn attendance_summary(st: &AppState, year: i32, month: Option<u32>, f: &Filters) -> Result<Summary> {
    let (from, to, kind, columns) = match month {
        Some(m) => {
            let first = ymd(year, m, 1)?;
            let next = if m == 12 { ymd(year + 1, 1, 1)? } else { ymd(year, m + 1, 1)? };
            let last = next.pred_opt().ok_or_else(|| anyhow!("Invalid month."))?;
            let cols: Vec<String> = (1..=last.day()).map(|d| d.to_string()).collect();
            (first, last, "month", cols)
        }
        None => {
            let cols: Vec<String> = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
                .iter()
                .map(|s| s.to_string())
                .collect();
            (ymd(year, 1, 1)?, ymd(year, 12, 31)?, "year", cols)
        }
    };
    let records = with_db(st, |c| db::attendance_range(c, &from.to_string(), &to.to_string()))?;
    let mut present: HashMap<String, Vec<String>> = HashMap::new();
    for r in records.iter().filter(|r| !r.in_time.is_empty()) {
        present.entry(r.staff_id.clone()).or_default().push(r.date.clone());
    }

    let mut rows = Vec::new();
    for s in all(st).await?.into_iter().filter(|s| matches(s, f)) {
        let dates: HashSet<&String> = present.get(&s.id).map(|v| v.iter().collect()).unwrap_or_default();
        let counts: Vec<u32> = match month {
            Some(m) => (1..=columns.len() as u32)
                .map(|d| u32::from(dates.contains(&ymd(year, m, d).map(|x| x.to_string()).unwrap_or_default())))
                .collect(),
            None => (1..=12u32)
                .map(|m| dates.iter().filter(|d| d[5..7].parse::<u32>().ok() == Some(m)).count() as u32)
                .collect(),
        };
        let total = counts.iter().sum();
        rows.push(SummaryRow {
            id: s.id,
            name: s.name,
            position: s.position,
            department: s.department,
            status: s.status,
            counts,
            total,
        });
    }
    Ok(Summary { kind: kind.to_string(), columns, rows })
}

// ---------- payments ----------

fn valid_period(period: &str) -> bool {
    NaiveDate::parse_from_str(&format!("{period}-01"), "%Y-%m-%d").is_ok() && period.len() == 7
}

/// Payment report for one month: days present, earned (days x rate), paid, and balance.
pub async fn payment_report(st: &AppState, period: &str, f: &Filters) -> Result<Vec<PayRow>> {
    if !valid_period(period) {
        bail!("Period must be a month like 2026-12.");
    }
    let (y, m) = (period[0..4].parse::<i32>()?, period[5..7].parse::<u32>()?);
    let from = ymd(y, m, 1)?;
    let next = if m == 12 { ymd(y + 1, 1, 1)? } else { ymd(y, m + 1, 1)? };
    let to = next.pred_opt().ok_or_else(|| anyhow!("Invalid month."))?;
    let records = with_db(st, |c| db::attendance_range(c, &from.to_string(), &to.to_string()))?;
    let payments = with_db(st, |c| db::payments_in_period(c, period))?;

    let mut days: HashMap<String, u32> = HashMap::new();
    for r in records.iter().filter(|r| !r.in_time.is_empty()) {
        *days.entry(r.staff_id.clone()).or_default() += 1;
    }
    let mut paid: HashMap<String, i64> = HashMap::new();
    for p in &payments {
        *paid.entry(p.staff_id.clone()).or_default() += p.amount;
    }

    let mut out = Vec::new();
    for s in all(st).await?.into_iter().filter(|s| matches(s, f)) {
        let days_present = days.get(&s.id).copied().unwrap_or(0);
        let earned = days_present as i64 * s.daily_rate;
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
            paid: paid_amt,
            balance: earned - paid_amt,
        });
    }
    Ok(out)
}

/// Records a payment made to one staff member for one month.
pub async fn record_payment(st: &AppState, staff_id: &str, period: &str, amount: i64, paid_on: &str, note: &str) -> Result<()> {
    find(st, staff_id).await?;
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
    with_db(st, |c| db::payment_insert(c, &p))
}

pub fn payments_for_staff(st: &AppState, staff_id: &str) -> Result<Vec<Payment>> {
    with_db(st, |c| db::payments_for_staff(c, staff_id))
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
