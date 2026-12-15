//! JSON API used by the React frontend. Every route checks the signed-in user.

use crate::{
    auth, card,
    model::{self, Filters, Marked, Payment, PayRow, Staff, StaffForm, StatusForm, Summary},
    AppState,
};
use anyhow::anyhow;
use axum::{
    extract::{Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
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
    let email = auth::cookie_value(cookie)
        .and_then(|t| auth::verify(&st.cfg.session_secret, t))
        .map(|e| e.to_lowercase())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Not signed in."))?;
    let is_admin = model::is_admin(st, &email).await?;
    let staff = model::all(st).await?.into_iter().find(|s| s.email.to_lowercase() == email);
    let active = staff.as_ref().map(|s| s.status == "Active").unwrap_or(false);
    if !is_admin && !active {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Your account is not active. Please contact the administrator.",
        ));
    }
    Ok(Me { email, is_admin, staff })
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

// ---------- sign-in ----------

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
}

pub async fn login(State(st): State<Arc<AppState>>, Json(b): Json<LoginBody>) -> ApiResult<Response> {
    if !model::check_login(&st, &b.email, &b.password).await? {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Wrong email or password, or the account is not active.",
        ));
    }
    let token = auth::create(&st.cfg.session_secret, &b.email.trim().to_lowercase());
    let cookie = format!("{}={token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800", auth::COOKIE);
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(|e| anyhow!("cookie: {e}"))?,
    );
    Ok(resp)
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
    require_admin(&st, &headers).await?;
    Ok(Json(model::save(&st, f).await?))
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
    require_admin(&st, &headers).await?;
    f.id = id; // the URL decides which record is changed
    Ok(Json(model::save(&st, f).await?))
}

pub async fn delete_staff(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    require_admin(&st, &headers).await?;
    model::delete(&st, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_status(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(f): Json<StatusForm>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&st, &headers).await?;
    let status = f.status.clone();
    let card_error = model::set_status(&st, &id, f).await?;
    Ok(Json(json!({ "status": status, "card_error": card_error })))
}

pub async fn reset_password(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&st, &headers).await?;
    let password = model::reset_auto_password(&st, &id).await?;
    Ok(Json(json!({ "password": password })))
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

// ---------- attendance ----------

/// Check-in or check-out: multipart fields staff_id, lat, lng and photo (the ID card photo).
pub async fn mark_attendance(State(st): State<Arc<AppState>>, headers: HeaderMap, mut mp: Multipart) -> ApiResult<Json<Marked>> {
    require_admin(&st, &headers).await?;
    let mut staff_id = String::new();
    let mut lat: Option<f64> = None;
    let mut lng: Option<f64> = None;
    let mut photo: Option<Vec<u8>> = None;
    while let Some(field) = mp.next_field().await.map_err(|e| anyhow!("upload failed: {e}"))? {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "staff_id" => staff_id = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().to_uppercase(),
            "lat" => lat = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().parse().ok(),
            "lng" => lng = field.text().await.map_err(|e| anyhow!("{e}"))?.trim().parse().ok(),
            "photo" => photo = Some(field.bytes().await.map_err(|e| anyhow!("upload failed: {e}"))?.to_vec()),
            _ => {}
        }
    }
    if staff_id.is_empty() {
        return Err(anyhow!("Scan the ID card QR code or enter the staff ID.").into());
    }
    let lat = lat.ok_or_else(|| anyhow!("Location is required. Allow location access and try again."))?;
    let lng = lng.ok_or_else(|| anyhow!("Location is required. Allow location access and try again."))?;
    let photo = photo.ok_or_else(|| anyhow!("Take a photo of the ID card first."))?;
    Ok(Json(model::mark_attendance(&st, &staff_id, &photo, lat, lng).await?))
}

/// Filters and period shared by the attendance and payment reports.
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
        Filters {
            position: self.position.clone(),
            department: self.department.clone(),
            status: self.status.clone(),
            q: self.q.clone(),
        }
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
    Ok(Json(model::attendance_summary(&st, q.year, q.month, &q.filters()).await?))
}

pub async fn attendance_csv(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<ReportQuery>) -> ApiResult<Response> {
    require_admin(&st, &headers).await?;
    if !(2000..=2100).contains(&q.year) {
        return Err(anyhow!("Enter a valid year.").into());
    }
    let s = model::attendance_summary(&st, q.year, q.month, &q.filters()).await?;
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
    let mut out: Vec<Vec<String>> = vec![["ID", "Name", "Position", "Department", "Status", "Daily rate", "Days present", "Earned", "Paid", "Balance"]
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
    require_admin(&st, &headers).await?;
    model::record_payment(&st, &f.staff_id, &f.period, f.amount, &f.paid_on, &f.note).await?;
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
