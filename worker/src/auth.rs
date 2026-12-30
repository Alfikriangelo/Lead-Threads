use pbkdf2::pbkdf2_hmac;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use worker::*;

use crate::api::{
    date_iso_from_ms, new_id, now_iso, now_ms, random_bytes, random_token, ApiError, ApiResult,
};
use crate::models::{User, UserWithSecret};

pub const SESSION_COOKIE: &str = "lt_session";
const SESSION_LIFETIME_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

const PBKDF2_SCHEME: &str = "pbkdf2-sha256";
const PBKDF2_ITERATIONS: u32 = 100_000;
const PBKDF2_SALT_BYTES: usize = 16;
const PBKDF2_OUTPUT_BYTES: usize = 32;

async fn derive_pbkdf2_sha256(
    password: &str,
    salt: &[u8],
    iterations: u32,
) -> ApiResult<Vec<u8>> {
    let mut output = vec![0u8; PBKDF2_OUTPUT_BYTES];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, iterations, &mut output);
    Ok(output)
}

pub async fn hash_password(password: &str) -> ApiResult<String> {
    let salt = random_bytes(PBKDF2_SALT_BYTES);
    let derived = derive_pbkdf2_sha256(password, &salt, PBKDF2_ITERATIONS).await?;
    Ok(format!(
        "{PBKDF2_SCHEME}${PBKDF2_ITERATIONS}${}${}",
        hex::encode(salt),
        hex::encode(derived)
    ))
}

pub fn is_legacy_password_hash(stored: &str) -> bool {
    !stored.starts_with(&format!("{PBKDF2_SCHEME}$"))
}

pub async fn verify_password(password: &str, stored: &str) -> ApiResult<bool> {
    if stored.starts_with(&format!("{PBKDF2_SCHEME}$")) {
        let mut parts = stored.split('$');
        let (Some(scheme), Some(iterations_raw), Some(salt_hex), Some(hash_hex), None) = (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ) else {
            return Ok(false);
        };
        if scheme != PBKDF2_SCHEME {
            return Ok(false);
        }
        let Ok(iterations) = iterations_raw.parse::<u32>() else {
            return Ok(false);
        };
        if !(10_000..=1_000_000).contains(&iterations) {
            return Ok(false);
        }
        let Ok(salt) = hex::decode(salt_hex) else {
            return Ok(false);
        };
        let Ok(expected) = hex::decode(hash_hex) else {
            return Ok(false);
        };
        if expected.len() != PBKDF2_OUTPUT_BYTES {
            return Ok(false);
        }
        let actual = derive_pbkdf2_sha256(password, &salt, iterations).await?;
        return Ok(bool::from(expected.ct_eq(&actual)));
    }

    // Legacy bcrypt hashes are verified once, then upgraded on successful login.
    if stored.starts_with("$2") {
        return Ok(bcrypt::verify(password, stored).unwrap_or(false));
    }
    Ok(false)
}

fn cookie_token(req: &Request) -> Option<String> {
    let raw = req
        .headers()
        .get("Cookie")
        .ok()
        .flatten()
        .unwrap_or_default();
    for part in raw.split(';') {
        if let Some((name, value)) = part.trim().split_once('=') {
            if name.trim() == SESSION_COOKIE {
                let value = value.trim();
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

pub fn session_cookie(env: &Env, token: &str, max_age_seconds: i64) -> String {
    let secure = env
        .var("COOKIE_SECURE")
        .ok()
        .map(|value| value.to_string())
        .map(|value| value != "false")
        .unwrap_or(true);
    let same_site = env
        .var("COOKIE_SAME_SITE")
        .ok()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Lax".to_string());
    format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite={same_site}; Max-Age={max_age_seconds}{}",
        if secure { "; Secure" } else { "" }
    )
}

pub fn clear_session_cookie(env: &Env) -> String {
    session_cookie(env, "", 0)
}

/// Returns the signed-in user and the raw session token (if a valid cookie exists).
pub async fn current_session(req: &Request, env: &Env) -> ApiResult<Option<(User, String)>> {
    let Some(token) = cookie_token(req) else {
        return Ok(None);
    };
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let token_hash = hash_token(&token);
    let now = now_iso();
    let values = [
        worker::JsValue::from_str(&token_hash),
        worker::JsValue::from_str(&now),
    ];
    let row: Option<User> = db
        .prepare(
            "SELECT u.id AS id, u.email AS email, u.full_name AS fullName, \
                    u.created_at AS createdAt, u.updated_at AS updatedAt \
             FROM sessions s JOIN users u ON u.id = s.user_id \
             WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1",
        )
        .bind(&values)
        .map_err(ApiError::internal)?
        .first(None)
        .await
        .map_err(ApiError::internal)?;
    Ok(row.map(|user| (user, token)))
}

pub async fn current_user(req: &Request, env: &Env) -> ApiResult<Option<User>> {
    Ok(current_session(req, env).await?.map(|(user, _)| user))
}

pub async fn require_user(req: &Request, env: &Env) -> ApiResult<User> {
    current_user(req, env)
        .await?
        .ok_or_else(ApiError::unauthorized)
}

pub async fn create_session(env: &Env, user_id: &str) -> ApiResult<String> {
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let token = random_token();
    let token_hash = hash_token(&token);
    let id = new_id();
    let now = now_iso();
    let expires = date_iso_from_ms(now_ms() + SESSION_LIFETIME_MS);

    // Opportunistically prune expired sessions.
    let prune = [worker::JsValue::from_str(&now)];
    let _ = db
        .prepare("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(&prune)
        .map_err(ApiError::internal)?
        .run()
        .await;

    let values = [
        worker::JsValue::from_str(&id),
        worker::JsValue::from_str(user_id),
        worker::JsValue::from_str(&token_hash),
        worker::JsValue::from_str(&expires),
        worker::JsValue::from_str(&now),
    ];
    db.prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&values)
    .map_err(ApiError::internal)?
    .run()
    .await
    .map_err(ApiError::internal)?;
    Ok(token)
}

pub async fn delete_session(req: &Request, env: &Env) -> ApiResult<()> {
    let Some(token) = cookie_token(req) else {
        return Ok(());
    };
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let hash = hash_token(&token);
    let values = [worker::JsValue::from_str(&hash)];
    db.prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(&values)
        .map_err(ApiError::internal)?
        .run()
        .await
        .map_err(ApiError::internal)?;
    Ok(())
}

pub async fn find_user_with_secret_by_email(
    env: &Env,
    email: &str,
) -> ApiResult<Option<UserWithSecret>> {
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let values = [worker::JsValue::from_str(&email.to_lowercase())];
    db.prepare(
        "SELECT id, email, full_name AS fullName, password_hash AS passwordHash, \
                created_at AS createdAt, updated_at AS updatedAt \
         FROM users WHERE lower(email) = ? LIMIT 1",
    )
    .bind(&values)
    .map_err(ApiError::internal)?
    .first(None)
    .await
    .map_err(ApiError::internal)
}

pub async fn find_user_by_id(env: &Env, user_id: &str) -> ApiResult<Option<User>> {
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let values = [worker::JsValue::from_str(user_id)];
    db.prepare(
        "SELECT id, email, full_name AS fullName, created_at AS createdAt, updated_at AS updatedAt \
         FROM users WHERE id = ? LIMIT 1",
    )
    .bind(&values)
    .map_err(ApiError::internal)?
    .first(None)
    .await
    .map_err(ApiError::internal)
}
