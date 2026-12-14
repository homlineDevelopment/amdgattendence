//! AMDG Staff & Intern Portal: a single Rust server (axum).
//! Email + password sign-in; SQLite for all data (records, accounts, photos, ID cards).

mod auth;
mod card;
mod db;
mod html;
mod model;

use anyhow::{anyhow, bail, Result};
use axum::{
    extract::{Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::get,
    Form, Router,
};
use model::{Staff, StaffForm, StatusForm};
use serde::Deserialize;
use std::sync::Arc;

pub struct Config {
    pub session_secret: Vec<u8>,
    pub db_path: String,
    pub admin_email: Option<String>,
    pub admin_password: Option<String>,
}

pub struct AppState {
    pub cfg: Config,
    pub db: std::sync::Mutex<rusqlite::Connection>,
}

fn env(name: &str) -> Result<String> {
    std::env::var(name).map_err(|_| anyhow!("Missing environment variable: {name}"))
}

impl Config {
    fn from_env() -> Result<Self> {
        let secret = env("SESSION_SECRET")?;
        if secret.len() < 32 {
            bail!("SESSION_SECRET must be at least 32 characters (e.g. openssl rand -hex 32)");
        }
        Ok(Config {
            session_secret: secret.into_bytes(),
            // SQLite file. On Render, point this at a persistent disk (e.g. /data/amdg.db).
            db_path: std::env::var("DB_PATH").unwrap_or_else(|_| "data/amdg.db".to_string()),
            admin_email: std::env::var("ADMIN_EMAIL").ok().filter(|v| !v.trim().is_empty()),
            admin_password: std::env::var("ADMIN_PASSWORD").ok().filter(|v| !v.is_empty()),
        })
    }
}

// ---------- errors and helpers ----------

/// Any error from a handler becomes a 500 page with the message.
struct AppError(anyhow::Error);

impl<E: Into<anyhow::Error>> From<E> for AppError {
    fn from(e: E) -> Self {
        AppError(e.into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let page = html::layout("Error", None, &format!(r#"<div class="card"><p>{}</p></div>"#, html::esc(&self.0.to_string())));
        (StatusCode::INTERNAL_SERVER_ERROR, Html(page)).into_response()
    }
}

type Handler = Result<Response, AppError>;

/// Redirects to `path` with a flash message in the query string.
fn go(path: &str, msg: &str, ok: bool) -> Response {
    let enc: String = url::form_urlencoded::byte_serialize(msg.as_bytes()).collect();
    Redirect::to(&format!("{path}?msg={enc}&ok={}", ok as u8)).into_response()
}

#[derive(Deserialize, Default)]
struct Flash {
    msg: Option<String>,
    ok: Option<u8>,
}

impl Flash {
    fn parts(&self) -> (Option<&str>, bool) {
        (self.msg.as_deref(), self.ok.unwrap_or(0) == 1)
    }
}

/// The signed-in user, with access enforced (admins, or Active staff in the database).
pub struct Me {
    pub email: String,
    pub is_admin: bool,
    pub staff: Option<Staff>,
}

async fn current_user(st: &AppState, headers: &HeaderMap) -> Result<Me, Response> {
    let cookie = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let email = match auth::cookie_value(cookie).and_then(|t| auth::verify(&st.cfg.session_secret, t)) {
        Some(e) => e.to_lowercase(),
        None => return Err(Redirect::to("/").into_response()), // no valid session: show sign-in
    };
    let is_admin = match model::is_admin(st, &email).await {
        Ok(v) => v,
        Err(e) => return Err(AppError(e).into_response()),
    };
    let staff = match model::all(st).await {
        Ok(rows) => rows.into_iter().find(|s| s.email.to_lowercase() == email),
        Err(e) => return Err(AppError(e).into_response()),
    };
    let active = staff.as_ref().map(|s| s.status == "Active").unwrap_or(false);
    if !is_admin && !active {
        let page = html::denied(&email, "Access denied. Your account is not active. Please contact the administrator.");
        return Err((StatusCode::FORBIDDEN, Html(page)).into_response());
    }
    Ok(Me { email, is_admin, staff })
}

async fn require_admin(st: &AppState, headers: &HeaderMap) -> Result<Me, Response> {
    let me = current_user(st, headers).await?;
    if !me.is_admin {
        return Err((StatusCode::FORBIDDEN, "Admins only.").into_response());
    }
    Ok(me)
}

/// Admins can view anyone; staff can view only themselves.
fn can_view(me: &Me, id: &str) -> bool {
    me.is_admin || me.staff.as_ref().map(|s| s.id == id).unwrap_or(false)
}

// ---------- sign-in ----------

#[derive(Deserialize, Default)]
struct LoginForm {
    email: String,
    password: String,
}

#[derive(Deserialize, Default)]
struct LoginPageQuery {
    error: Option<u8>,
}

async fn login_page(Query(q): Query<LoginPageQuery>) -> Response {
    let err = if q.error.is_some() { Some("Wrong email or password, or the account is not active.") } else { None };
    Html(html::sign_in(err)).into_response()
}

async fn login_submit(State(st): State<Arc<AppState>>, Form(form): Form<LoginForm>) -> Handler {
    if !model::check_login(&st, &form.email, &form.password).await? {
        let page = html::sign_in(Some("Wrong email or password, or the account is not active."));
        return Ok((StatusCode::UNAUTHORIZED, Html(page)).into_response());
    }
    let token = auth::create(&st.cfg.session_secret, &form.email.trim().to_lowercase());
    let cookie = format!("{}={token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800", auth::COOKIE);
    let mut resp = Redirect::to("/").into_response();
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie)?);
    Ok(resp)
}

async fn logout() -> Response {
    let cookie = format!("{}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0", auth::COOKIE);
    let mut resp = Redirect::to("/").into_response();
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).unwrap());
    resp
}

// ---------- pages ----------

#[derive(Deserialize, Default)]
struct HomeQuery {
    filter: Option<String>,
    q: Option<String>,
    msg: Option<String>,
    ok: Option<u8>,
}

async fn home(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(q): Query<HomeQuery>) -> Handler {
    let me = match current_user(&st, &headers).await {
        Ok(me) => me,
        Err(resp) => {
            // Not signed in: show the sign-in page. Denied users already got their page.
            let cookie = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or("");
            if auth::cookie_value(cookie).is_none() || auth::verify(&st.cfg.session_secret, auth::cookie_value(cookie).unwrap_or("")).is_none() {
                return Ok(Html(html::sign_in(None)).into_response());
            }
            return Ok(resp);
        }
    };
    let flash = Flash { msg: q.msg.clone(), ok: q.ok };
    let (msg, ok) = flash.parts();
    if me.is_admin {
        let filter = q.filter.as_deref().unwrap_or("All");
        let search = q.q.as_deref().unwrap_or("");
        let rows = model::list(&st, filter, search).await?;
        Ok(Html(html::admin_home(&rows, filter, search, msg, ok, &me.email)).into_response())
    } else {
        let s = me.staff.clone().unwrap_or_default();
        Ok(Html(html::staff_home(&s, msg, ok, &me.email)).into_response())
    }
}

async fn new_staff(State(st): State<Arc<AppState>>, headers: HeaderMap, Query(f): Query<Flash>) -> Handler {
    let me = match require_admin(&st, &headers).await {
        Ok(me) => me,
        Err(r) => return Ok(r),
    };
    let (msg, ok) = f.parts();
    Ok(Html(html::staff_form(None, msg, ok, &me.email)).into_response())
}

async fn create_staff(State(st): State<Arc<AppState>>, headers: HeaderMap, Form(form): Form<StaffForm>) -> Handler {
    if let Err(r) = require_admin(&st, &headers).await {
        return Ok(r);
    }
    Ok(match model::save(&st, form).await {
        Ok((id, None)) => go(&format!("/staff/{id}"), &format!("Saved as {id}. ID card created."), true),
        Ok((id, Some(e))) => go(&format!("/staff/{id}"), &format!("Saved as {id}, but the ID card could not be created: {e}"), false),
        Err(e) => go("/staff/new", &e.to_string(), false),
    })
}

async fn detail(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>, Query(f): Query<Flash>) -> Handler {
    let me = match current_user(&st, &headers).await {
        Ok(me) => me,
        Err(r) => return Ok(r),
    };
    if !can_view(&me, &id) {
        return Ok((StatusCode::FORBIDDEN, "Not allowed.").into_response());
    }
    let s = model::find(&st, &id).await?;
    let (msg, ok) = f.parts();
    if me.is_admin {
        Ok(Html(html::staff_detail(&s, msg, ok, &me.email)).into_response())
    } else {
        Ok(Html(html::staff_home(&s, msg, ok, &me.email)).into_response())
    }
}

async fn edit_form(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>, Query(f): Query<Flash>) -> Handler {
    let me = match require_admin(&st, &headers).await {
        Ok(me) => me,
        Err(r) => return Ok(r),
    };
    let s = model::find(&st, &id).await?;
    let (msg, ok) = f.parts();
    Ok(Html(html::staff_form(Some(&s), msg, ok, &me.email)).into_response())
}

async fn update_staff(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>, Form(mut form): Form<StaffForm>) -> Handler {
    if let Err(r) = require_admin(&st, &headers).await {
        return Ok(r);
    }
    form.id = id.clone(); // the URL decides which record is changed
    Ok(match model::save(&st, form).await {
        Ok((id, None)) => go(&format!("/staff/{id}"), "Saved.", true),
        Ok((id, Some(e))) => go(&format!("/staff/{id}"), &format!("Saved, but the ID card could not be updated: {e}"), false),
        Err(e) => go(&format!("/staff/{id}/edit"), &e.to_string(), false),
    })
}

async fn set_status(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>, Form(form): Form<StatusForm>) -> Handler {
    if let Err(r) = require_admin(&st, &headers).await {
        return Ok(r);
    }
    let status = form.status.clone();
    Ok(match model::set_status(&st, &id, form).await {
        Ok(None) => go(&format!("/staff/{id}"), &format!("Status updated: {status}."), true),
        Ok(Some(e)) => go(&format!("/staff/{id}"), &format!("Status updated, but the ID card could not be updated: {e}"), false),
        Err(e) => go(&format!("/staff/{id}"), &e.to_string(), false),
    })
}

async fn photo_get(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    let me = match current_user(&st, &headers).await {
        Ok(me) => me,
        Err(r) => return r,
    };
    if !can_view(&me, &id) {
        return (StatusCode::FORBIDDEN, "Not allowed.").into_response();
    }
    match model::photo_bytes(&st, &id).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, no-cache")], bytes).into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "No photo").into_response(),
    }
}

async fn photo_post(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>, mut mp: Multipart) -> Handler {
    if let Err(r) = require_admin(&st, &headers).await {
        return Ok(r);
    }
    let mut raw: Option<Vec<u8>> = None;
    while let Some(field) = mp.next_field().await.map_err(|e| anyhow!("upload failed: {e}"))? {
        if field.name() == Some("photo") {
            raw = Some(field.bytes().await.map_err(|e| anyhow!("upload failed: {e}"))?.to_vec());
        }
    }
    let Some(raw) = raw.filter(|b| !b.is_empty()) else {
        return Ok(go(&format!("/staff/{id}"), "Choose a photo first.", false));
    };
    let jpeg = match card::normalize_photo(&raw) {
        Ok(j) => j,
        Err(_) => return Ok(go(&format!("/staff/{id}"), "Photo must be a JPG or PNG image.", false)),
    };
    Ok(match model::upload_photo(&st, &id, &jpeg).await {
        Ok(None) => go(&format!("/staff/{id}"), "Photo updated. ID card rebuilt.", true),
        Ok(Some(e)) => go(&format!("/staff/{id}"), &format!("Photo updated, but the ID card could not be rebuilt: {e}"), false),
        Err(e) => go(&format!("/staff/{id}"), &e.to_string(), false),
    })
}

async fn card_get(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    let me = match current_user(&st, &headers).await {
        Ok(me) => me,
        Err(r) => return r,
    };
    if !can_view(&me, &id) {
        return (StatusCode::FORBIDDEN, "Not allowed.").into_response();
    }
    match model::card_bytes(&st, &id).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, "application/pdf".to_string()),
                (header::CONTENT_DISPOSITION, format!("inline; filename=\"AMDG-ID-{id}.pdf\"")),
                (header::CACHE_CONTROL, "private, no-store".to_string()),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

async fn card_post(State(st): State<Arc<AppState>>, headers: HeaderMap, Path(id): Path<String>) -> Handler {
    if let Err(r) = require_admin(&st, &headers).await {
        return Ok(r);
    }
    Ok(match model::issue_card(&st, &id).await {
        Ok(()) => go(&format!("/staff/{id}"), "ID card regenerated.", true),
        Err(e) => go(&format!("/staff/{id}"), &format!("ID card could not be regenerated: {e}"), false),
    })
}

#[tokio::main]
async fn main() -> Result<()> {
    let cfg = Config::from_env()?;
    let conn = db::open(&cfg.db_path)?;
    println!("Database: {}", cfg.db_path);

    // Create or update the admin account from the environment (safe to repeat)
    if let (Some(email), Some(password)) = (&cfg.admin_email, &cfg.admin_password) {
        if password.len() < 8 {
            bail!("ADMIN_PASSWORD must be at least 8 characters");
        }
        let hash = model::hash_password(password)?;
        db::admin_put(&conn, &email.trim().to_lowercase(), &hash)?;
        println!("Admin account ready: {email}");
    }

    let port = std::env::var("PORT").unwrap_or_else(|_| "8080".to_string());
    let state = Arc::new(AppState { cfg, db: std::sync::Mutex::new(conn) });

    let app = Router::new()
        .route("/", get(home))
        .route("/login", get(login_page).post(login_submit))
        .route("/logout", get(logout))
        .route("/staff/new", get(new_staff))
        .route("/staff", axum::routing::post(create_staff))
        .route("/staff/:id", get(detail).post(update_staff))
        .route("/staff/:id/edit", get(edit_form))
        .route("/staff/:id/status", axum::routing::post(set_status))
        .route("/staff/:id/photo", get(photo_get).post(photo_post))
        .route("/staff/:id/card", get(card_get).post(card_post))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    println!("AMDG Staff Portal listening on port {port}");
    axum::serve(listener, app).await?;
    Ok(())
}
