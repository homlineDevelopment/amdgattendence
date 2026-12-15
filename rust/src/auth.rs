//! Session cookies: "<base64url(email|expiry)>.<hex HMAC-SHA256>", signed with SESSION_SECRET.

use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;
pub const COOKIE: &str = "amdg_session";
const LIFETIME_SECS: u64 = 8 * 3600;

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn sign(secret: &[u8], payload: &str) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(payload.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

/// A signed cookie for `email`. `version` is the account's session version at sign-in: when the
/// account's version changes (disable, delete, password change), old cookies stop working.
pub fn create(secret: &[u8], email: &str, version: i64) -> String {
    let payload = format!("{}|{}|{}", email, now_secs() + LIFETIME_SECS, version);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&payload);
    format!("{}.{}", encoded, hex::encode(sign(secret, &payload)))
}

/// Returns (email, session version) if the token is valid and not expired.
pub fn verify(secret: &[u8], token: &str) -> Option<(String, i64)> {
    let (encoded, sig_hex) = token.split_once('.')?;
    let payload_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(encoded).ok()?;
    let payload = String::from_utf8(payload_bytes).ok()?;

    let sig = hex::decode(sig_hex).ok()?;
    let mut mac = HmacSha256::new_from_slice(secret).ok()?;
    mac.update(payload.as_bytes());
    mac.verify_slice(&sig).ok()?; // constant-time comparison

    // payload = email|expiry|version. Split from the right, so the email is whatever is left.
    let mut parts = payload.rsplitn(3, '|');
    let version = parts.next()?.parse::<i64>().ok()?;
    let exp = parts.next()?.parse::<u64>().ok()?;
    let email = parts.next()?;
    if exp < now_secs() {
        return None;
    }
    Some((email.to_string(), version))
}

/// Short check code for the QR link on an ID card. It is derived from the secret, so the
/// verify page cannot be used to look up other staff by guessing IDs.
pub fn verify_code(secret: &[u8], staff_id: &str) -> String {
    let full = hex::encode(sign(secret, &format!("verify|{staff_id}")));
    full[..24].to_string()
}

/// Pulls the session cookie out of a Cookie header value.
pub fn cookie_value(header: &str) -> Option<&str> {
    header
        .split(';')
        .map(str::trim)
        .find_map(|p| p.strip_prefix(COOKIE).and_then(|r| r.strip_prefix('=')))
}
