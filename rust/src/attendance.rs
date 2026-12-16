//! Attendance: login/logout sessions, working hours, reports, corrections and the audit log.
//! Instants are stored in UTC (RFC 3339, "Z"). Days, weeks and reports use Asia/Kolkata (UTC+05:30).
//! Every login, logout and correction is written to `attendance_audit`, which is never edited.

use crate::{card, db, model::{self, Filters, Marked, Staff}, AppState};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};

const IST_SECS: i32 = 5 * 3600 + 30 * 60;
/// Ignore a second scan of the same person within this many seconds (accidental double submit).
const DEBOUNCE_SECS: i64 = 5;
const MAX_PHOTO_BYTES: usize = 3 * 1024 * 1024;

// ---------- time helpers ----------

pub fn ist() -> FixedOffset {
    FixedOffset::east_opt(IST_SECS).expect("valid offset")
}

/// RFC 3339 in UTC with a fixed format, so the strings sort in time order.
fn ts(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn parse_ts(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc))
}

/// Date (YYYY-MM-DD) in Asia/Kolkata for an instant.
pub fn ist_date(t: DateTime<Utc>) -> String {
    t.with_timezone(&ist()).format("%Y-%m-%d").to_string()
}

pub fn today_ist() -> String {
    ist_date(Utc::now())
}

pub fn today_naive() -> NaiveDate {
    Utc::now().with_timezone(&ist()).date_naive()
}

/// "YYYY-MM-DD HH:MM" in Asia/Kolkata, or "" for an empty value.
pub fn ist_stamp(s: &str) -> String {
    parse_ts(s).map(|t| t.with_timezone(&ist()).format("%Y-%m-%d %H:%M").to_string()).unwrap_or_default()
}

pub fn parse_date(s: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| anyhow!("Enter a valid date (YYYY-MM-DD)."))
}

/// The Monday of the week containing `d`.
pub fn week_start(d: NaiveDate) -> NaiveDate {
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

fn week_days(start: NaiveDate) -> Vec<String> {
    (0..7).map(|i| (start + Duration::days(i)).format("%Y-%m-%d").to_string()).collect()
}

// ---------- pure rules (unit tested) ----------

/// One login/logout pair. `logout_at` is "" while the session is open.
#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    pub id: i64,
    pub staff_id: String,
    pub date: String,
    pub login_at: String,
    pub logout_at: String,
}

impl Session {
    fn is_open(&self) -> bool {
        self.logout_at.is_empty()
    }

    /// Length of a completed session in whole minutes. None while the session is open.
    fn minutes(&self) -> Option<i64> {
        let a = parse_ts(&self.login_at)?;
        let b = parse_ts(&self.logout_at)?;
        Some((b - a).num_seconds() / 60)
    }
}

#[derive(Debug, PartialEq)]
pub struct DayStats {
    pub completed_minutes: i64,
    pub break_minutes: i64,
    pub open_count: usize,
    pub first_login: String,
    pub last_logout: String,
}

/// Totals for one day. Only completed sessions count as working time. Break time is the
/// gap between a completed session's logout and the next login.
pub fn day_stats(sessions: &[Session]) -> DayStats {
    let mut v: Vec<&Session> = sessions.iter().collect();
    v.sort_by(|a, b| a.login_at.cmp(&b.login_at));
    let completed_minutes = v.iter().filter_map(|s| s.minutes()).sum();
    let mut break_minutes = 0;
    for pair in v.windows(2) {
        if let (Some(out), Some(next_in)) = (parse_ts(&pair[0].logout_at), parse_ts(&pair[1].login_at)) {
            let gap = (next_in - out).num_seconds() / 60;
            if gap > 0 {
                break_minutes += gap;
            }
        }
    }
    DayStats {
        completed_minutes,
        break_minutes,
        open_count: v.iter().filter(|s| s.is_open()).count(),
        first_login: v.first().map(|s| s.login_at.clone()).unwrap_or_default(),
        last_logout: v.iter().rev().find(|s| !s.is_open()).map(|s| s.logout_at.clone()).unwrap_or_default(),
    }
}

/// Status shown for a day. An open session on a past day means the logout is missing.
pub fn status_label(open: usize, date: &str, today: &str, has_sessions: bool) -> &'static str {
    match (open > 0, date == today, has_sessions) {
        (true, true, _) => "Working",
        (true, false, _) => "Missing logout",
        (false, _, true) => "Checked out",
        _ => "Not in",
    }
}

// ---------- database access ----------

const COLS: &str = "id, staff_id, date, login_at, logout_at";

fn from_row(r: &Row) -> rusqlite::Result<Session> {
    Ok(Session {
        id: r.get(0)?,
        staff_id: r.get(1)?,
        date: r.get(2)?,
        login_at: r.get(3)?,
        logout_at: r.get(4)?,
    })
}

fn open_session(c: &Connection, staff_id: &str) -> Result<Option<Session>> {
    Ok(c
        .query_row(
            &format!("SELECT {COLS} FROM attendance_sessions WHERE staff_id = ?1 AND logout_at = '' ORDER BY id DESC LIMIT 1"),
            [staff_id],
            from_row,
        )
        .optional()?)
}

fn session_by_id(c: &Connection, id: i64) -> Result<Option<Session>> {
    Ok(c
        .query_row(&format!("SELECT {COLS} FROM attendance_sessions WHERE id = ?1"), [id], from_row)
        .optional()?)
}

fn sessions_between(c: &Connection, from: &str, to: &str) -> Result<Vec<Session>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {COLS} FROM attendance_sessions WHERE date BETWEEN ?1 AND ?2 ORDER BY login_at"
    ))?;
    let v = stmt.query_map(params![from, to], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

fn open_sessions(c: &Connection) -> Result<Vec<Session>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {COLS} FROM attendance_sessions WHERE logout_at = '' ORDER BY login_at"
    ))?;
    let v = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

fn last_event_at(c: &Connection, staff_id: &str) -> Result<Option<DateTime<Utc>>> {
    let at: Option<String> = c
        .query_row(
            "SELECT at FROM attendance_audit WHERE staff_id = ?1 ORDER BY id DESC LIMIT 1",
            [staff_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(at.as_deref().and_then(parse_ts))
}

#[allow(clippy::too_many_arguments)]
fn audit(c: &Connection, session_id: i64, staff_id: &str, action: &str, actor: &str, reason: &str, before: &str, after: &str) -> Result<()> {
    c.execute(
        "INSERT INTO attendance_audit (session_id, staff_id, action, at, actor, reason, before, after)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![session_id, staff_id, action, ts(Utc::now()), actor, reason, before, after],
    )?;
    Ok(())
}

#[derive(Serialize)]
pub struct AuditEntry {
    pub at: String,
    pub action: String,
    pub actor: String,
    pub reason: String,
    pub before: String,
    pub after: String,
}

pub fn audit_log(st: &AppState, session_id: i64) -> Result<Vec<AuditEntry>> {
    model::with_db(st, |c| {
        let mut stmt = c.prepare(
            "SELECT at, action, actor, reason, before, after FROM attendance_audit WHERE session_id = ?1 ORDER BY id",
        )?;
        let v = stmt
            .query_map([session_id], |r| {
                Ok(AuditEntry {
                    at: r.get(0)?,
                    action: r.get(1)?,
                    actor: r.get(2)?,
                    reason: r.get(3)?,
                    before: r.get(4)?,
                    after: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(v)
    })
}

/// The distinct days each staff member was present in a date range, oldest first.
pub fn present_dates(c: &Connection, from: &str, to: &str) -> Result<HashMap<String, Vec<String>>> {
    let mut stmt = c.prepare(
        "SELECT DISTINCT staff_id, date FROM attendance_sessions WHERE date BETWEEN ?1 AND ?2 ORDER BY date",
    )?;
    let rows = stmt
        .query_map(params![from, to], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for (staff, date) in rows {
        map.entry(staff).or_default().push(date);
    }
    Ok(map)
}

/// Copies the old one-row-per-day attendance into sessions, once. Old times are read as IST.
pub fn migrate(c: &Connection) -> Result<()> {
    let done: Option<i64> = c
        .query_row("SELECT value FROM counters WHERE name = 'attendance_sessions_migrated'", [], |r| r.get(0))
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    let rows: Vec<(String, String, String, String, String, String)> = {
        let mut stmt = c.prepare(
            "SELECT staff_id, date, in_time, out_time, in_photo_id, out_photo_id FROM attendance WHERE in_time <> ''",
        )?;
        let v = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        v
    };
    for (staff, date, tin, tout, pin, pout) in rows {
        let login = local_to_utc(&date, &tin)?;
        let logout = if tout.is_empty() { String::new() } else { ts(local_to_utc(&date, &tout)?) };
        c.execute(
            "INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at, login_photo_id, logout_photo_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![staff, date, ts(login), logout, pin, pout],
        )?;
    }
    c.execute("INSERT INTO counters (name, value) VALUES ('attendance_sessions_migrated', 1)", [])?;
    Ok(())
}

fn local_to_utc(date: &str, time: &str) -> Result<DateTime<Utc>> {
    let naive = NaiveDateTime::parse_from_str(&format!("{date} {time}"), "%Y-%m-%d %H:%M:%S")?;
    let local = ist().from_local_datetime(&naive).single().ok_or_else(|| anyhow!("ambiguous local time"))?;
    Ok(local.with_timezone(&Utc))
}

// ---------- kiosk: login / logout ----------

/// A check-out must be this close (metres) to the location recorded at check-in.
pub const MAX_CHECKOUT_METERS: f64 = 50.0;

/// Great-circle distance in metres between two latitude/longitude points (haversine).
pub fn distance_m(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    const EARTH_RADIUS_M: f64 = 6_371_000.0;
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = (lat2 - lat1).to_radians();
    let dl = (lng2 - lng1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_M * a.sqrt().min(1.0).asin()
}

/// Records a login or logout for an Active staff member. `intent` is "login", "logout" or "auto".
/// "login" fails if a session is already open; "logout" fails if none is open; "auto" picks the
/// one that makes sense. The server clock sets the time. Photo and location are optional.
pub async fn toggle(
    st: &AppState,
    staff_id: &str,
    intent: &str,
    actor: &str,
    photo: Option<Vec<u8>>,
    lat: Option<f64>,
    lng: Option<f64>,
) -> Result<Marked> {
    if !matches!(intent, "login" | "logout" | "auto") {
        bail!("Action must be login or logout.");
    }
    let s = model::find(st, staff_id).await?;
    if !s.deleted_at.is_empty() {
        bail!("{} is deleted, so attendance cannot be recorded.", s.id);
    }
    if s.status != "Active" {
        bail!("{} is not active, so attendance cannot be recorded.", s.id);
    }
    if lat.map_or(false, |v| !(-90.0..=90.0).contains(&v)) || lng.map_or(false, |v| !(-180.0..=180.0).contains(&v)) {
        bail!("Location is not valid.");
    }
    let jpeg = match photo {
        Some(p) if !p.is_empty() => {
            if p.len() > MAX_PHOTO_BYTES {
                bail!("Photo is larger than 3 MB.");
            }
            Some(card::normalize_photo(&p)?)
        }
        _ => None,
    };

    let now = Utc::now();
    let at = ts(now);
    let action = model::with_db(st, |c| {
        let tx = c.transaction()?;
        if let Some(last) = last_event_at(&tx, &s.id)? {
            if (now - last).num_seconds() < DEBOUNCE_SECS {
                bail!("Please wait a few seconds before scanning again.");
            }
        }
        let photo_id = match &jpeg {
            Some(j) => db::put_file(&tx, "image/jpeg", j, &at)?,
            None => String::new(),
        };
        let open = open_session(&tx, &s.id)?;
        if intent == "login" {
            if let Some(o) = &open {
                let since = ist_stamp(&o.login_at);
                bail!("{} is already logged in since {since}. Log out first.", s.name);
            }
        }
        if intent == "logout" && open.is_none() {
            bail!("{} has no open session to log out of.", s.name);
        }
        let action = match open {
            Some(open) => {
                // Check-out must happen near the place of check-in (both locations are required).
                let (in_lat, in_lng): (Option<f64>, Option<f64>) = tx.query_row(
                    "SELECT login_lat, login_lng FROM attendance_sessions WHERE id = ?1",
                    params![open.id],
                    |r| Ok((r.get::<_, Option<f64>>(0)?, r.get::<_, Option<f64>>(1)?)),
                )?;
                match (in_lat, in_lng, lat, lng) {
                    (Some(a), Some(b), Some(c), Some(d)) => {
                        let meters = distance_m(a, b, c, d);
                        if meters > MAX_CHECKOUT_METERS {
                            bail!(
                                "Check-out must be within {MAX_CHECKOUT_METERS:.0} m of where you checked in. You are about {meters:.0} m away."
                            );
                        }
                    }
                    (None, _, _, _) | (_, None, _, _) => {
                        bail!("This check-in has no location recorded, so check-out cannot be verified. Ask an admin to correct it.");
                    }
                    _ => bail!("Check-out needs your location. Allow location access and scan again."),
                }
                tx.execute(
                    "UPDATE attendance_sessions SET logout_at = ?2, logout_photo_id = ?3, logout_lat = ?4, logout_lng = ?5
                     WHERE id = ?1",
                    params![open.id, at, photo_id, lat, lng],
                )?;
                let before = json!({ "logout_at": "" }).to_string();
                let after = json!({ "logout_at": at }).to_string();
                audit(&tx, open.id, &s.id, "logout", actor, "", &before, &after)?;
                "Logout"
            }
            None => {
                tx.execute(
                    "INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at, login_photo_id, login_lat, login_lng)
                     VALUES (?1, ?2, ?3, '', ?4, ?5, ?6)",
                    params![s.id, ist_date(now), at, photo_id, lat, lng],
                )?;
                let id = tx.last_insert_rowid();
                let after = json!({ "login_at": at }).to_string();
                audit(&tx, id, &s.id, "login", actor, "", "{}", &after)?;
                "Login"
            }
        };
        tx.commit()?;
        Ok(action)
    })?;

    let local = now.with_timezone(&ist());
    Ok(Marked {
        action: action.to_string(),
        staff_id: s.id.clone(),
        name: s.name.clone(),
        date: local.format("%Y-%m-%d").to_string(),
        time: local.format("%H:%M:%S").to_string(),
    })
}

/// Who is at the kiosk: the staff record and whether they are currently working.
#[derive(Serialize)]
pub struct Identified {
    pub id: String,
    pub name: String,
    pub department: String,
    pub position: String,
    pub status: String,
    pub photo_id: String,
    pub working: bool,
    pub since: String,
}

pub async fn identify(st: &AppState, staff_id: &str) -> Result<Identified> {
    let s = model::find(st, staff_id).await?;
    let open = model::with_db(st, |c| open_session(c, &s.id))?;
    Ok(Identified {
        id: s.id.clone(),
        name: s.name.clone(),
        department: s.department.clone(),
        position: s.position.clone(),
        status: s.status.clone(),
        photo_id: s.photo_id.clone(),
        working: open.is_some(),
        since: open.map(|o| o.login_at).unwrap_or_default(),
    })
}

// ---------- corrections (admin only, with reason and audit) ----------

/// Changes a session's times. The original values stay in the audit log with the reason.
pub async fn correct(st: &AppState, session_id: i64, login_at: &str, logout_at: &str, reason: &str, actor: &str) -> Result<()> {
    let reason = reason.trim().to_string();
    if reason.chars().count() < 5 {
        bail!("Enter a reason for the correction (at least 5 characters).");
    }
    let login = parse_ts(login_at).ok_or_else(|| anyhow!("Enter a valid login time."))?;
    let logout = parse_ts(logout_at).ok_or_else(|| anyhow!("Enter a valid logout time."))?;
    if logout <= login {
        bail!("Logout must be after login.");
    }
    model::with_db(st, |c| {
        let tx = c.transaction()?;
        let cur = session_by_id(&tx, session_id)?.ok_or_else(|| anyhow!("Session not found."))?;
        let before = json!({ "date": cur.date, "login_at": cur.login_at, "logout_at": cur.logout_at }).to_string();
        let date = ist_date(login);
        let (l, o) = (ts(login), ts(logout));
        tx.execute(
            "UPDATE attendance_sessions SET date = ?2, login_at = ?3, logout_at = ?4 WHERE id = ?1",
            params![session_id, date, l, o],
        )?;
        let after = json!({ "date": date, "login_at": l, "logout_at": o }).to_string();
        audit(&tx, session_id, &cur.staff_id, "correction", actor, &reason, &before, &after)?;
        tx.commit()?;
        Ok(())
    })
}

// ---------- reports ----------

/// One session, with the staff member's name and department.
#[derive(Serialize)]
pub struct SessionRow {
    pub id: i64,
    pub staff_id: String,
    pub name: String,
    pub department: String,
    pub date: String,
    pub login_at: String,
    pub logout_at: String,
    pub minutes: Option<i64>,
    pub open: bool,
    /// Still open on a day that is already over: the logout is missing.
    pub incomplete: bool,
}

fn row(s: &Session, staff: &Staff, today: &str) -> SessionRow {
    SessionRow {
        id: s.id,
        staff_id: s.staff_id.clone(),
        name: staff.name.clone(),
        department: staff.department.clone(),
        date: s.date.clone(),
        login_at: s.login_at.clone(),
        logout_at: s.logout_at.clone(),
        minutes: s.minutes(),
        open: s.is_open(),
        incomplete: s.is_open() && s.date != today,
    }
}

#[derive(Serialize)]
pub struct DayRow {
    pub staff_id: String,
    pub name: String,
    pub department: String,
    pub position: String,
    pub date: String,
    pub status: String,
    pub completed_minutes: i64,
    pub break_minutes: i64,
    pub first_login: String,
    pub last_logout: String,
    pub incomplete: usize,
    pub sessions: Vec<SessionRow>,
}

#[derive(Serialize)]
pub struct WeekRow {
    pub staff_id: String,
    pub name: String,
    pub department: String,
    pub position: String,
    pub days: Vec<String>,
    pub minutes_per_day: Vec<i64>,
    pub sessions_per_day: Vec<usize>,
    pub total_minutes: i64,
    pub days_attended: usize,
    pub average_minutes: i64,
    pub incomplete: usize,
}

fn group(v: Vec<Session>) -> HashMap<String, Vec<Session>> {
    let mut m: HashMap<String, Vec<Session>> = HashMap::new();
    for s in v {
        m.entry(s.staff_id.clone()).or_default().push(s);
    }
    m
}

fn select_staff(all: Vec<Staff>, only: Option<&str>, f: &Filters) -> Vec<Staff> {
    all.into_iter()
        .filter(|s| only.map_or(true, |id| s.id == id))
        .filter(|s| model::matches(s, f))
        .collect()
}

/// Every matching staff member's sessions and totals for one day.
pub async fn day_report(st: &AppState, date: &str, only: Option<&str>, f: &Filters) -> Result<Vec<DayRow>> {
    let today = today_ist();
    let mut by = group(model::with_db(st, |c| sessions_between(c, date, date))?);
    let mut out = Vec::new();
    for s in select_staff(model::all(st).await?, only, f) {
        let list = by.remove(&s.id).unwrap_or_default();
        let stats = day_stats(&list);
        let mut sessions: Vec<SessionRow> = list.iter().map(|x| row(x, &s, &today)).collect();
        sessions.sort_by(|a, b| a.login_at.cmp(&b.login_at));
        out.push(DayRow {
            staff_id: s.id.clone(),
            name: s.name.clone(),
            department: s.department.clone(),
            position: s.position.clone(),
            date: date.to_string(),
            status: status_label(stats.open_count, date, &today, !list.is_empty()).to_string(),
            completed_minutes: stats.completed_minutes,
            break_minutes: stats.break_minutes,
            first_login: stats.first_login,
            last_logout: stats.last_logout,
            incomplete: sessions.iter().filter(|r| r.incomplete).count(),
            sessions,
        });
    }
    Ok(out)
}

/// Monday to Sunday totals for each matching staff member.
pub async fn week_report(st: &AppState, start: NaiveDate, only: Option<&str>, f: &Filters) -> Result<Vec<WeekRow>> {
    let days = week_days(start);
    let today = today_ist();
    let mut by = group(model::with_db(st, |c| sessions_between(c, &days[0], &days[6]))?);
    let mut out = Vec::new();
    for s in select_staff(model::all(st).await?, only, f) {
        let list = by.remove(&s.id).unwrap_or_default();
        let mut minutes_per_day = Vec::new();
        let mut sessions_per_day = Vec::new();
        for d in &days {
            let day: Vec<Session> = list.iter().filter(|x| &x.date == d).cloned().collect();
            minutes_per_day.push(day_stats(&day).completed_minutes);
            sessions_per_day.push(day.len());
        }
        let total_minutes: i64 = minutes_per_day.iter().sum();
        let days_attended = sessions_per_day.iter().filter(|n| **n > 0).count();
        let average_minutes = if days_attended > 0 { total_minutes / days_attended as i64 } else { 0 };
        out.push(WeekRow {
            staff_id: s.id.clone(),
            name: s.name.clone(),
            department: s.department.clone(),
            position: s.position.clone(),
            days: days.clone(),
            minutes_per_day,
            sessions_per_day,
            total_minutes,
            days_attended,
            average_minutes,
            incomplete: list.iter().filter(|x| x.is_open() && x.date != today).count(),
        });
    }
    Ok(out)
}

/// Sessions in a date range (inclusive), newest first within each day.
pub async fn sessions_report(st: &AppState, from: &str, to: &str, only: Option<&str>, f: &Filters) -> Result<Vec<SessionRow>> {
    let today = today_ist();
    let sessions = model::with_db(st, |c| sessions_between(c, from, to))?;
    let staff: HashMap<String, Staff> = select_staff(model::all(st).await?, only, f)
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect();
    Ok(sessions
        .iter()
        .filter_map(|x| staff.get(&x.staff_id).map(|s| row(x, s, &today)))
        .collect())
}

/// Everyone who is logged in right now (open sessions).
pub async fn working_now(st: &AppState) -> Result<Vec<SessionRow>> {
    let today = today_ist();
    let open = model::with_db(st, |c| open_sessions(c))?;
    let staff: HashMap<String, Staff> = model::all(st).await?.into_iter().map(|s| (s.id.clone(), s)).collect();
    Ok(open.iter().filter_map(|x| staff.get(&x.staff_id).map(|s| row(x, s, &today))).collect())
}

// ---------- monthly and yearly grid ----------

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
    pub kind: String,
    pub columns: Vec<String>,
    pub rows: Vec<SummaryRow>,
}

pub async fn summary(st: &AppState, year: i32, month: Option<u32>, f: &Filters) -> Result<Summary> {
    let (from, to, kind, columns): (NaiveDate, NaiveDate, &str, Vec<String>) = match month {
        Some(m) => {
            let first = model::ymd(year, m, 1)?;
            let next = if m == 12 { model::ymd(year + 1, 1, 1)? } else { model::ymd(year, m + 1, 1)? };
            let last = next.pred_opt().ok_or_else(|| anyhow!("Invalid month."))?;
            (first, last, "month", (1..=last.day()).map(|d| d.to_string()).collect())
        }
        None => (
            model::ymd(year, 1, 1)?,
            model::ymd(year, 12, 31)?,
            "year",
            ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
        ),
    };
    let records = model::with_db(st, |c| sessions_between(c, &from.to_string(), &to.to_string()))?;
    let mut dates: HashMap<String, HashSet<String>> = HashMap::new();
    for r in records {
        dates.entry(r.staff_id).or_default().insert(r.date);
    }

    let mut rows = Vec::new();
    for s in model::all(st).await?.into_iter().filter(|s| model::matches(s, f)) {
        let set = dates.get(&s.id);
        let counts: Vec<u32> = match month {
            Some(m) => (1..=columns.len() as u32)
                .map(|d| {
                    let key = format!("{year:04}-{m:02}-{d:02}");
                    u32::from(set.map_or(false, |x| x.contains(&key)))
                })
                .collect(),
            None => (1..=12u32)
                .map(|m| {
                    let mm = format!("{m:02}");
                    set.map_or(0, |x| x.iter().filter(|d| d.get(5..7) == Some(mm.as_str())).count()) as u32
                })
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

// ---------- tests (pure rules) ----------

#[cfg(test)]
mod tests {
    use super::*;

    fn s(id: i64, date: &str, login: &str, logout: &str) -> Session {
        Session {
            id,
            staff_id: "AMDG-0001".into(),
            date: date.into(),
            login_at: login.into(),
            logout_at: logout.into(),
        }
    }

    #[test]
    fn three_sessions_total_and_breaks() {
        // 09:00-11:00, 11:30-13:00, 13:45-17:30 Asia/Kolkata (UTC+05:30)
        let v = vec![
            s(1, "2026-12-15", "2026-12-15T03:30:00Z", "2026-12-15T05:30:00Z"),
            s(2, "2026-12-15", "2026-12-15T06:00:00Z", "2026-12-15T07:30:00Z"),
            s(3, "2026-12-15", "2026-12-15T08:15:00Z", "2026-12-15T12:00:00Z"),
        ];
        let st = day_stats(&v);
        assert_eq!(st.completed_minutes, 120 + 90 + 225); // 7.25 hours
        assert_eq!(st.break_minutes, 30 + 45);
        assert_eq!(st.open_count, 0);
        assert_eq!(st.first_login, "2026-12-15T03:30:00Z");
        assert_eq!(st.last_logout, "2026-12-15T12:00:00Z");
    }

    #[test]
    fn open_session_is_not_counted_as_work() {
        let v = vec![
            s(1, "2026-12-15", "2026-12-15T03:30:00Z", "2026-12-15T05:30:00Z"),
            s(2, "2026-12-15", "2026-12-15T06:00:00Z", ""),
        ];
        let st = day_stats(&v);
        assert_eq!(st.completed_minutes, 120);
        assert_eq!(st.open_count, 1);
        assert_eq!(status_label(st.open_count, "2026-12-15", "2026-12-15", true), "Working");
        assert_eq!(status_label(st.open_count, "2026-12-14", "2026-12-15", true), "Missing logout");
    }

    #[test]
    fn status_when_not_in_or_checked_out() {
        assert_eq!(status_label(0, "2026-12-15", "2026-12-15", false), "Not in");
        assert_eq!(status_label(0, "2026-12-15", "2026-12-15", true), "Checked out");
    }

    #[test]
    fn ist_date_uses_kolkata_midnight() {
        // 19:00 UTC on 14 Dec is 00:30 IST on 15 Dec
        let t = parse_ts("2026-12-14T19:00:00Z").unwrap();
        assert_eq!(ist_date(t), "2026-12-15");
        let t2 = parse_ts("2026-12-14T18:00:00Z").unwrap(); // 23:30 IST on 14 Dec
        assert_eq!(ist_date(t2), "2026-12-14");
    }

    #[test]
    fn week_starts_on_monday() {
        // 15 Dec 2026 is a Tuesday, so the week starts on Monday 14 Dec
        let d = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
        assert_eq!(week_start(d).to_string(), "2026-12-14");
        assert_eq!(week_days(week_start(d))[6], "2026-12-20");
    }

    #[test]
    fn stamp_is_shown_in_kolkata_time() {
        assert_eq!(ist_stamp("2026-12-15T03:30:00Z"), "2026-12-15 09:00");
        assert_eq!(ist_stamp(""), "");
    }
}
