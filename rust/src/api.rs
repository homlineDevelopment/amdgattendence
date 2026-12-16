//! JSON API used by the React frontend. Every route checks the signed-in user.

use crate::{
    attendance::{self, AuditEntry, DayRow, Identified, SessionRow, Summary, WeekRow},
    auth, card,
    model::{self, Filters, Marked, Payment, PayRow, Staff, StaffForm, StatusForm},
    AppState,
};
use anyhow::anyhow;
use axum::{
    extract::{Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;

/// Error returned as JSON: { "error": "..." }.
pub struct ApiError(StatusCode, String);

impl ApiError {
    fn new(code: StatusCode, msg: impl Into<String>) -> Self {
        ApiError(code, msg.into())
    }
}

/// Business and validation errors are shown to the user as 400 responses.
impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        ApiError(StatusCode::BAD_REQUEST, e.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

type ApiResult<T> = Result<T, ApiError>;

/// The signed-in user. Admins may use everything; staff may only see their own record.
#[derive(Serialize)]
pub struct Me {
    pub email: String,
    pub is_admin: bool,
    pub staff: Option<Staff>,
}

async fn current_user(st: &AppState, headers: &HeaderMap) -> ApiResult<Me> {
    let cookie = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let (email, cookie_version) = auth::cookie_value(cookie)
        .and_then(|t| auth::verify(&st.cfg.session_secret, t))
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Not signed in."))?;
    let account = model::account(st, &email).await?.ok_or_else(|| {
        ApiError::new(
            StatusCode::FORBIDDEN,
            "Your account is not active. Please contact the administrator.",
        )
    })?;
    // The account changed since sign-in (password changed, disabled or deleted): the cookie no longer counts.
    if account.version != cookie_version {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Your session has ended. Please sign in again."));
    }
    let active = account.staff.as_ref().map(|s| s.status == "Active").unwrap_or(false);
    if !account.is_admin && !active {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Your account is not active. Please contact the administrator.",
        ));
    }
    Ok(Me { email: email.to_lowercase(), is_admin: account.is_admin, staff: account.staff })
}

/// Sets the signed-in cookie for this browser. `version` is the account's current session version.
fn signed_in(st: &AppState, email: &str, version: i64) -> ApiResult<Response> {
    let token = auth::create(&st.cfg.session_secret, email, version);
    let cookie = format!("{}={token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800", auth::COOKIE);
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(|e| anyhow!("cookie: {e}"))?,
    );
    Ok(resp)
}

async fn require_admin(st: &AppState, headers: &HeaderMap) -> ApiResult<Me> {
    let me = current_user(st, headers).await?;
    if !me.is_admin {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Admins only."));
    }
    Ok(me)
}

/// Admins can view anyone; staff can view only themselves.
fn can_view(me: &Me, id: &str) -> bool {
    me.is_admin || me.staff.as_ref().map(|s| s.id == id).unwrap_or(false)
}

/// The staff member a personal attendance request is about. Staff always get themselves;
/// admins must name a staff member.
async fn person_for(st: &AppState, headers: &HeaderMap, requested: &str) -> ApiResult<String> {
    let me = current_user(st, headers).await?;
    if me.is_admin {
        if requested.is_empty() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "Choose a staff member."));
        }
        return Ok(requested.to_string());
    }
    let own = me.staff.map(|s| s.id).unwrap_or_default();
    if !requested.is_empty() && requested != own {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Not allowed."));
    }
    Ok(own)
}

fn csv_response(body: String, filename: &str) -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{filename}\"")),
        ],
        body,
    )
        .into_response()
}

fn filters(position: &str, department: &str, status: &str, q: &str) -> Filters {
    Filters {
        position: position.to_string(),
        department: department.to_string(),
        status: status.to_string(),
        q: q.to_string(),
    }
}

// ---------- sign-in ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
}

pub async fn login(State(st): State<Arc<AppState>>, Json(b): Json<LoginBody>) -> ApiResult<Response> {
    // Too many failed attempts returns its own message from check_login (HTTP 400).
    if !model::check_login(&st, &b.email, &b.password).await? {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Wrong email or password, or the account is not active.",
        ));
    }
    let email = b.email.trim().to_lowercase();
    let account = model::account(&st, &email)
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Wrong email or password, or the account is not active."))?;
    signed_in(&st, &email, account.version)
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ChangePasswordBody {
    pub current: String,
    pub new: String,
}

/// A staff member changes their own password. Their other sessions stop working; this browser gets a fresh cookie.
pub async fn change_password(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(b): Json<ChangePasswordBody>,
) -> ApiResult<Response> {
    let me = current_user(&st, &headers).await?;
    let staff = me
        .staff
        .clone()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "No staff record is linked to this account."))?;
    let version = model::change_own_password(&st, &staff.id, &b.current, &b.new, &me.email).await?;
    signed_in(&st, &me.email, version)
}

pub async fn logout() -> Response {
    let cookie = format!("{}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0", auth::COOKIE);
    let mut resp = Json(json!({ "ok": true })).into_response();
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, v);
    }
    resp
}

pub async fn me(State(st): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Json<Me>> {
    Ok(Json(current_user(&st, &headers).await?))
}

// ---------- staff ----------

#[derive(Deserialize, Default)]
pub struct ListQuery {
    pub filter: Option<String>,
    pub q: Option<String>,
}

pub async fn list_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<Staff>>> {
    require_admin(&st, &headers).await?;
    let rows = model::list(&st, q.filter.as_deref().unwrap_or("All"), q.q.as_deref().unwrap_or("")).await?;
    Ok(Json(rows))
}

pub async fn create_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(f): Json<StaffForm>,
) -> ApiResult<Json<model::Saved>> {
    let me = require_admin(&st, &headers).await?;
    Ok(Json(model::save(&st, f, &me.email).await?))
}

pub async fn detail(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Staff>> {
    let me = current_user(&st, &headers).await?;
    if !can_view(&me, &id) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Not allowed."));
    }
    Ok(Json(model::find(&st, &id).await?))
}

pub async fn update_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut f): Json<StaffForm>,
) -> ApiResult<Json<model::Saved>> {
    let me = require_admin(&st, &headers).await?;
    f.id = id; // the URL decides which record is changed
    Ok(Json(model::save(&st, f, &me.email).await?))
}

/// "Delete record": a soft delete. The record and its history are kept; the person can no longer sign in.
pub async fn delete_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let me = require_admin(&st, &headers).await?;
    model::delete(&st, &id, &me.email).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Brings a deleted record back.
pub async fn restore_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    let card_error = model::restore(&st, &id, &me.email).await?;
    Ok(Json(json!({ "card_error": card_error })))
}

pub async fn set_status(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(f): Json<StatusForm>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    let status = f.status.clone();
    let card_error = model::set_status(&st, &id, f, &me.email).await?;
    Ok(Json(json!({ "status": status, "card_error": card_error })))
}

pub async fn reset_password(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    let password = model::reset_password(&st, &id, &me.email).await?;
    Ok(Json(json!({ "password": password })))
}

/// The audit history of one staff member (admins only).
pub async fn staff_history(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<model::AuditRow>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(model::audit_for(&st, &id).await?))
}

pub async fn photo_get(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Response> {
    let me = current_user(&st, &headers).await?;
    if !can_view(&me, &id) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Not allowed."));
    }
    let bytes = model::photo_bytes(&st, &id).await.map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "No photo."))?;
    Ok((
        [(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, no-cache")],
        bytes,
    )
        .into_response())
}

pub async fn photo_post(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    mut mp: Multipart,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&st, &headers).await?;
    let mut raw: Option<Vec<u8>> = None;
    while let Some(field) = mp.next_field().await.map_err(|e| anyhow!("upload failed: {e}"))? {
        if field.name() == Some("photo") {
            raw = Some(field.bytes().await.map_err(|e| anyhow!("upload failed: {e}"))?.to_vec());
        }
    }
    let raw = raw.filter(|b| !b.is_empty()).ok_or_else(|| anyhow!("Choose a photo first."))?;
    let jpeg = card::normalize_photo(&raw).map_err(|_| anyhow!("Photo must be a JPG or PNG image."))?;
    let card_error = model::upload_photo(&st, &id, &jpeg).await?;
    Ok(Json(json!({ "card_error": card_error })))
}

pub async fn card_get(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Response> {
    let me = current_user(&st, &headers).await?;
    if !can_view(&me, &id) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Not allowed."));
    }
    let bytes = model::card_bytes(&st, &id).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf".to_string()),
            (header::CONTENT_DISPOSITION, format!("inline; filename=\"AMDG-ID-{id}.pdf\"")),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
        ],
        bytes,
    )
        .into_response())
}

pub async fn card_post(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&st, &headers).await?;
    model::issue_card(&st, &id).await?;
    Ok(Json(json!({ "card_error": null })))
}

pub async fn rebuild_cards(State(st): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&st, &headers).await?;
    let (rebuilt, errors) = model::rebuild_all_cards(&st).await?;
    Ok(Json(json!({ "rebuilt": rebuilt, "errors": errors })))
}

// ---------- public card check (the QR code target) ----------

#[derive(Deserialize, Default)]
pub struct VerifyQuery {
    pub t: Option<String>,
}

pub async fn verify(State(st): State<Arc<AppState>>, Path(id): Path<String>, Query(q): Query<VerifyQuery>) -> ApiResult<Json<serde_json::Value>> {
    let code = q.t.unwrap_or_default();
    let s = model::verify_card(&st, &id, &code)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "This ID card could not be verified."))?;
    Ok(Json(json!({
        "id": s.id,
        "name": s.name,
        "position": s.position,
        "department": s.department,
        "status": s.status,
    })))
}

// ---------- kiosk: identify and login / logout ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct IdentifyBody {
    pub staff_id: String,
}

/// Looks up the staff member for the kiosk (QR scan or typed ID) and whether they are working.
pub async fn identify(State(st): State<Arc<AppState>>, headers: HeaderMap, Json(b): Json<IdentifyBody>) -> ApiResult<Json<Identified>> {
    require_admin(&st, &headers).await?;
    let id = b.staff_id.trim().to_uppercase();
    if id.is_empty() {
        return Err(anyhow!("Enter the staff ID.").into());
    }
    Ok(Json(attendance::identify(&st, &id).await?))
}

/// Login or logout, decided by the server: a login when no session is open, otherwise a logout.
/// Multipart fields: staff_id (required); lat, lng and photo (optional).
pub async fn mark_attendance(State(st): State<Arc<AppState>>, headers: HeaderMap, mut mp: Multipart) -> ApiResult<Json<Marked>> {
    let me = current_user(&st, &headers).await?;
    let mut staff_id = String::new();
    let mut action = String::from("auto");
    let mut lat: Option<f64> = None;
    let mut lng: Option<f64> = None;
    let mut photo: Option<Vec<u8>> = None;
    while let Some(field) = mp.next_field().await.map_err(|e| anyhow!("upload failed: {e}"))? {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "staff_id" => staff_id = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().to_uppercase(),
            "action" => action = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().to_lowercase(),
            "lat" => lat = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().parse().ok(),
            "lng" => lng = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().parse().ok(),
            "photo" => photo = Some(field.bytes().await.map_err(|e| anyhow!("upload failed: {e}"))?.to_vec()),
            _ => {}
        }
    }
    if staff_id.is_empty() {
        return Err(anyhow!("Scan the ID card QR code or enter the staff ID.").into());
    }
    // Staff may mark only their own attendance; admins may mark anyone (kiosk).
    if !me.is_admin && me.staff.as_ref().map(|s| s.id.as_str()) != Some(staff_id.as_str()) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "You can only mark your own attendance."));
    }
    Ok(Json(attendance::toggle(&st, &staff_id, &action, &me.email, photo, lat, lng).await?))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ScanBody {
    /// The text read from the ID card's QR code (a /verify/<ID>?t=<code> link).
    pub url: String,
    pub lat: Option<f64>,
    pub lng: Option<f64>,
}

/// Pulls the staff ID and check code out of a card link: /verify/AMDG-0001?t=CODE.
fn card_link_parts(s: &str) -> Option<(String, String)> {
    let rest = s.split("/verify/").nth(1)?;
    let (id_part, query) = rest.split_once('?').unwrap_or((rest, ""));
    let id = id_part.trim().to_uppercase();
    if id.len() < 6 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    let code = query.split('&').find_map(|kv| kv.strip_prefix("t="))?.to_string();
    Some((id, code))
}

/// Public check-in / check-out from the login page. No sign-in needed: the card's signed check code
/// proves the card is genuine. The server decides login or logout from the open session.
pub async fn card_scan(State(st): State<Arc<AppState>>, Json(b): Json<ScanBody>) -> ApiResult<Json<Marked>> {
    let (id, code) = card_link_parts(&b.url)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "This is not an AMDG ID card QR code."))?;
    let staff = model::verify_card(&st, &id, &code)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "This ID card could not be verified."))?;
    Ok(Json(attendance::toggle(&st, &staff.id, "auto", "card scan", None, b.lat, b.lng).await?))
}

// ---------- staff: own day, week and history ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct DayQuery {
    pub date: String,
    pub staff_id: String,
}

fn date_or_today(s: &str) -> ApiResult<String> {
    if s.is_empty() {
        Ok(attendance::today_ist())
    } else {
        Ok(attendance::parse_date(s)?.format("%Y-%m-%d").to_string())
    }
}

pub async fn my_day(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<DayQuery>) -> ApiResult<Json<DayRow>> {
    let who = person_for(&st, &headers, &q.staff_id).await?;
    let date = date_or_today(&q.date)?;
    let rows = attendance::day_report(&st, &date, Some(&who), &Filters::default()).await?;
    rows.into_iter()
        .next()
        .map(Json)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Staff record not found."))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct WeekQuery {
    pub start: String,
    pub staff_id: String,
}

/// Monday of the week that contains `start` (default: this week).
fn week_start_or_today(s: &str) -> ApiResult<NaiveDate> {
    let d = if s.is_empty() { attendance::today_naive() } else { attendance::parse_date(s)? };
    Ok(attendance::week_start(d))
}

pub async fn my_week(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<WeekQuery>) -> ApiResult<Json<WeekRow>> {
    let who = person_for(&st, &headers, &q.staff_id).await?;
    let start = week_start_or_today(&q.start)?;
    let rows = attendance::week_report(&st, start, Some(&who), &Filters::default()).await?;
    rows.into_iter()
        .next()
        .map(Json)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Staff record not found."))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct HistoryQuery {
    pub from: String,
    pub to: String,
    pub staff_id: String,
}

/// Session history. Default range: the last 30 days.
pub async fn my_history(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<HistoryQuery>) -> ApiResult<Json<Vec<SessionRow>>> {
    let who = person_for(&st, &headers, &q.staff_id).await?;
    let (from, to) = range_or_default(&q.from, &q.to)?;
    Ok(Json(attendance::sessions_report(&st, &from, &to, Some(&who), &Filters::default()).await?))
}

fn range_or_default(from: &str, to: &str) -> ApiResult<(String, String)> {
    let today = attendance::today_naive();
    let to_d = if to.is_empty() { today } else { attendance::parse_date(to)? };
    let from_d = if from.is_empty() { to_d - Duration::days(29) } else { attendance::parse_date(from)? };
    if from_d > to_d {
        return Err(anyhow!("The start date must be before the end date.").into());
    }
    Ok((from_d.format("%Y-%m-%d").to_string(), to_d.format("%Y-%m-%d").to_string()))
}

// ---------- admin: attendance dashboard ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct DailyQuery {
    pub date: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
}

pub async fn working(State(st): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Json<Vec<SessionRow>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(attendance::working_now(&st).await?))
}

pub async fn daily(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<DailyQuery>) -> ApiResult<Json<Vec<DayRow>>> {
    require_admin(&st, &headers).await?;
    let date = date_or_today(&q.date)?;
    let f = filters(&q.position, &q.department, &q.status, &q.q);
    Ok(Json(attendance::day_report(&st, &date, None, &f).await?))
}

pub async fn daily_csv(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<DailyQuery>) -> ApiResult<Response> {
    require_admin(&st, &headers).await?;
    let date = date_or_today(&q.date)?;
    let f = filters(&q.position, &q.department, &q.status, &q.q);
    let rows = attendance::day_report(&st, &date, None, &f).await?;
    let mut out: Vec<Vec<String>> = vec![["Staff ID", "Name", "Department", "Position", "Date", "Status", "Working hours", "Break minutes", "Sessions", "First login (IST)", "Last logout (IST)", "Missing logouts"]
        .iter()
        .map(|s| s.to_string())
        .collect()];
    for r in rows {
        out.push(vec![
            r.staff_id,
            r.name,
            r.department,
            r.position,
            r.date,
            r.status,
            format!("{:.2}", r.completed_minutes as f64 / 60.0),
            r.break_minutes.to_string(),
            r.sessions.len().to_string(),
            attendance::ist_stamp(&r.first_login),
            attendance::ist_stamp(&r.last_logout),
            r.incomplete.to_string(),
        ]);
    }
    Ok(csv_response(model::to_csv(&out), &format!("attendance-daily-{date}.csv")))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct WeeklyQuery {
    pub start: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
}

pub async fn weekly(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<WeeklyQuery>) -> ApiResult<Json<Vec<WeekRow>>> {
    require_admin(&st, &headers).await?;
    let start = week_start_or_today(&q.start)?;
    let f = filters(&q.position, &q.department, &q.status, &q.q);
    Ok(Json(attendance::week_report(&st, start, None, &f).await?))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct SessionsQuery {
    pub from: String,
    pub to: String,
    pub staff_id: String,
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
}

pub async fn sessions(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<SessionsQuery>) -> ApiResult<Json<Vec<SessionRow>>> {
    require_admin(&st, &headers).await?;
    let (from, to) = range_or_default(&q.from, &q.to)?;
    let f = filters(&q.position, &q.department, &q.status, &q.q);
    let only = if q.staff_id.is_empty() { None } else { Some(q.staff_id.as_str()) };
    Ok(Json(attendance::sessions_report(&st, &from, &to, only, &f).await?))
}

pub async fn sessions_csv(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<SessionsQuery>) -> ApiResult<Response> {
    require_admin(&st, &headers).await?;
    let (from, to) = range_or_default(&q.from, &q.to)?;
    let f = filters(&q.position, &q.department, &q.status, &q.q);
    let only = if q.staff_id.is_empty() { None } else { Some(q.staff_id.as_str()) };
    let rows = attendance::sessions_report(&st, &from, &to, only, &f).await?;
    let mut out: Vec<Vec<String>> = vec![["Staff ID", "Name", "Department", "Date", "Login (IST)", "Logout (IST)", "Minutes", "Open", "Incomplete"]
        .iter()
        .map(|s| s.to_string())
        .collect()];
    for r in rows {
        out.push(vec![
            r.staff_id,
            r.name,
            r.department,
            r.date,
            attendance::ist_stamp(&r.login_at),
            attendance::ist_stamp(&r.logout_at),
            r.minutes.map(|m| m.to_string()).unwrap_or_default(),
            if r.open { "yes" } else { "no" }.to_string(),
            if r.incomplete { "yes" } else { "no" }.to_string(),
        ]);
    }
    Ok(csv_response(model::to_csv(&out), &format!("attendance-sessions-{from}-to-{to}.csv")))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct CorrectBody {
    pub login_at: String,
    pub logout_at: String,
    pub reason: String,
}

/// Admin correction of one session. Requires a reason; the old values are kept in the audit log.
pub async fn correct(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(b): Json<CorrectBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    attendance::correct(&st, id, &b.login_at, &b.logout_at, &b.reason, &me.email).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn session_audit(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<i64>) -> ApiResult<Json<Vec<AuditEntry>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(attendance::audit_log(&st, id)?))
}

// ---------- monthly and yearly grid (reports page) ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ReportQuery {
    pub year: i32,
    pub month: Option<u32>,
    pub position: String,
    pub department: String,
    pub status: String,
    pub q: String,
    pub period: String,
}

impl ReportQuery {
    fn filters(&self) -> Filters {
        filters(&self.position, &self.department, &self.status, &self.q)
    }
}

pub async fn attendance_summary(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<ReportQuery>,
) -> ApiResult<Json<Summary>> {
    require_admin(&st, &headers).await?;
    if !(2000..=2100).contains(&q.year) {
        return Err(anyhow!("Enter a valid year.").into());
    }
    Ok(Json(attendance::summary(&st, q.year, q.month, &q.filters()).await?))
}

pub async fn attendance_csv(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<ReportQuery>) -> ApiResult<Response> {
    require_admin(&st, &headers).await?;
    if !(2000..=2100).contains(&q.year) {
        return Err(anyhow!("Enter a valid year.").into());
    }
    let s = attendance::summary(&st, q.year, q.month, &q.filters()).await?;
    let monthly = s.kind == "month";
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut header: Vec<String> = ["ID", "Name", "Position", "Department", "Status"].iter().map(|s| s.to_string()).collect();
    header.extend(s.columns.iter().cloned());
    header.push("Total".to_string());
    rows.push(header);
    for r in &s.rows {
        let mut row = vec![r.id.clone(), r.name.clone(), r.position.clone(), r.department.clone(), r.status.clone()];
        row.extend(r.counts.iter().map(|c| {
            if monthly {
                if *c == 1 { "P".to_string() } else { String::new() }
            } else {
                c.to_string()
            }
        }));
        row.push(r.total.to_string());
        rows.push(row);
    }
    let name = match q.month {
        Some(m) => format!("attendance-{}-{:02}.csv", q.year, m),
        None => format!("attendance-{}.csv", q.year),
    };
    Ok(csv_response(model::to_csv(&rows), &name))
}

// ---------- payments ----------

pub async fn payment_report(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<ReportQuery>) -> ApiResult<Json<Vec<PayRow>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(model::payment_report(&st, &q.period, &q.filters()).await?))
}

pub async fn payment_report_csv(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<ReportQuery>) -> ApiResult<Response> {
    require_admin(&st, &headers).await?;
    let rows = model::payment_report(&st, &q.period, &q.filters()).await?;
    let mut out: Vec<Vec<String>> = vec![["ID", "Name", "Position", "Department", "Status", "Daily rate", "Days present", "Earned", "Bonus", "Paid", "Balance"]
        .iter()
        .map(|s| s.to_string())
        .collect()];
    for r in rows {
        out.push(vec![
            r.id,
            r.name,
            r.position,
            r.department,
            r.status,
            r.daily_rate.to_string(),
            r.days_present.to_string(),
            r.earned.to_string(),
            r.bonus.to_string(),
            r.paid.to_string(),
            r.balance.to_string(),
        ]);
    }
    Ok(csv_response(model::to_csv(&out), &format!("payments-{}.csv", q.period)))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct PaymentForm {
    pub staff_id: String,
    pub period: String,
    pub amount: i64,
    pub paid_on: String,
    pub note: String,
}

pub async fn record_payment(State(st): State<Arc<AppState>>, headers: HeaderMap, Json(f): Json<PaymentForm>) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    model::record_payment(&st, &f.staff_id, &f.period, f.amount, &f.paid_on, &f.note, &me.email).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct PaymentCorrection {
    pub amount: i64,
    pub paid_on: String,
    pub note: String,
    pub reason: String,
}

/// Corrects a recorded payment (admins only). The reason is required; the old and new values are kept in the audit log.
pub async fn correct_payment(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(b): Json<PaymentCorrection>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    model::correct_payment(&st, id, b.amount, &b.paid_on, &b.note, &b.reason, &me.email).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn payments_for_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<Payment>>> {
    let me = current_user(&st, &headers).await?;
    if !can_view(&me, &id) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "Not allowed."));
    }
    Ok(Json(model::payments_for_staff(&st, &id)?))
}

// ---------- admin: salary, bonus and departments ----------

pub async fn salary_get(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Json<model::SalaryDetail>> {
    require_admin(&st, &headers).await?;
    Ok(Json(model::salary_detail(&st, &id).await?))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct SalaryForm {
    pub effective_from: String,
    pub daily_rate: i64,
    pub reason: String,
}

pub async fn salary_set(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(f): Json<SalaryForm>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    model::set_salary(&st, &id, &f.effective_from, f.daily_rate, &f.reason, &me.email).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct BonusForm {
    pub period: String,
    pub amount: i64,
    pub awarded_on: String,
    pub reason: String,
}

pub async fn bonus_add(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(f): Json<BonusForm>,
) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    model::add_bonus(&st, &id, &f.period, f.amount, &f.awarded_on, &f.reason, &me.email).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn salary_overview(State(st): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Json<Vec<model::SalaryRow>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(model::salary_overview(&st).await?))
}

pub async fn departments_list(State(st): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Json<Vec<model::DepartmentRow>>> {
    require_admin(&st, &headers).await?;
    Ok(Json(model::departments(&st).await?))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct RenameDepartment {
    pub from: String,
    pub to: String,
}

pub async fn department_rename(State(st): State<Arc<AppState>>, headers: HeaderMap, Json(f): Json<RenameDepartment>) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    let changed = model::rename_department(&st, &f.from, &f.to, &me.email).await?;
    Ok(Json(json!({ "changed": changed })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MoveStaff {
    pub staff_ids: Vec<String>,
    pub department: String,
}

pub async fn department_move(State(st): State<Arc<AppState>>, headers: HeaderMap, Json(f): Json<MoveStaff>) -> ApiResult<Json<serde_json::Value>> {
    let me = require_admin(&st, &headers).await?;
    let changed = model::move_staff(&st, &f.staff_ids, &f.department, &me.email).await?;
    Ok(Json(json!({ "changed": changed })))
}
