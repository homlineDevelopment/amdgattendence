//! AMDG Staff & Intern Portal: a Rust (axum) JSON API with SQLite storage.
//! The React frontend (../frontend) is served from FRONTEND_DIR, so the app runs on one address.

mod api;
mod attendance;
mod auth;
mod card;
mod db;
mod model;

use anyhow::{anyhow, bail, Result};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post, put},
    Router,
};
use std::{path::Path, sync::Arc};
use tower_http::services::{ServeDir, ServeFile};

pub struct Config {
    pub session_secret: Vec<u8>,
    pub db_path: String,
    pub public_url: String,
    pub frontend_dir: String,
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
            // On Render, point DB_PATH at a persistent disk (e.g. /data/amdg.db).
            db_path: std::env::var("DB_PATH").unwrap_or_else(|_| "data/amdg.db".to_string()),
            public_url: std::env::var("PUBLIC_URL").unwrap_or_else(|_| "http://localhost:8080".to_string()),
            frontend_dir: std::env::var("FRONTEND_DIR").unwrap_or_else(|_| "../frontend/dist".to_string()),
            admin_email: std::env::var("ADMIN_EMAIL").ok().filter(|v| !v.trim().is_empty()),
            admin_password: std::env::var("ADMIN_PASSWORD").ok().filter(|v| !v.is_empty()),
        })
    }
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

    // React build: real files are served as-is; any other path returns index.html (single-page app)
    let index = Path::new(&cfg.frontend_dir).join("index.html");
    let spa = ServeDir::new(&cfg.frontend_dir).fallback(ServeFile::new(index));
    if !Path::new(&cfg.frontend_dir).join("index.html").exists() {
        println!("Warning: no React build found in {}. Run `npm run build` in frontend/.", cfg.frontend_dir);
    }

    let state = Arc::new(AppState { cfg, db: std::sync::Mutex::new(conn) });

    let app = Router::new()
        .route("/api/me", get(api::me))
        .route("/api/login", post(api::login))
        .route("/api/logout", post(api::logout))
        .route("/api/staff", get(api::list_staff).post(api::create_staff))
        .route("/api/staff/:id", get(api::detail).put(api::update_staff).delete(api::delete_staff))
        .route("/api/staff/:id/status", post(api::set_status))
        .route("/api/staff/:id/password/auto", post(api::reset_password))
        .route("/api/staff/:id/restore", post(api::restore_staff))
        .route("/api/staff/:id/history", get(api::staff_history))
        .route("/api/me/password", post(api::change_password))
        .route("/api/staff/:id/photo", get(api::photo_get).post(api::photo_post))
        .route("/api/staff/:id/card", get(api::card_get).post(api::card_post))
        .route("/api/verify/:id", get(api::verify))
        .route("/api/cards/rebuild", post(api::rebuild_cards))
        .route("/api/attendance/scan", post(api::card_scan))
        .route("/api/attendance/identify", post(api::identify))
        .route("/api/attendance/mark", post(api::mark_attendance))
        .route("/api/attendance/my/day", get(api::my_day))
        .route("/api/attendance/my/week", get(api::my_week))
        .route("/api/attendance/my/history", get(api::my_history))
        .route("/api/attendance/working", get(api::working))
        .route("/api/attendance/daily", get(api::daily))
        .route("/api/attendance/daily.csv", get(api::daily_csv))
        .route("/api/attendance/weekly", get(api::weekly))
        .route("/api/attendance/sessions", get(api::sessions))
        .route("/api/attendance/sessions.csv", get(api::sessions_csv))
        .route("/api/attendance/sessions/:id", put(api::correct))
        .route("/api/attendance/sessions/:id/audit", get(api::session_audit))
        .route("/api/attendance/summary", get(api::attendance_summary))
        .route("/api/attendance/export.csv", get(api::attendance_csv))
        .route("/api/payments", post(api::record_payment))
        .route("/api/payments/item/:id", put(api::correct_payment))
        .route("/api/payments/report", get(api::payment_report))
        .route("/api/payments/report.csv", get(api::payment_report_csv))
        .route("/api/payments/staff/:id", get(api::payments_for_staff))
        .route("/api/staff/:id/salary", get(api::salary_get).post(api::salary_set))
        .route("/api/staff/:id/bonus", post(api::bonus_add))
        .route("/api/salary/overview", get(api::salary_overview))
        .route("/api/departments", get(api::departments_list))
        .route("/api/departments/rename", post(api::department_rename))
        .route("/api/departments/move", post(api::department_move))
        .fallback_service(spa)
        .layer(DefaultBodyLimit::max(10 * 1024 * 1024))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    println!("AMDG Staff Portal listening on port {port}");
    axum::serve(listener, app).await?;
    Ok(())
}
