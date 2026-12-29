use sha2::{Digest, Sha256};
use worker::*;

use crate::api::{date_iso_from_ms, new_id, now_iso, now_ms, random_token, ApiError, ApiResult};
use crate::models::{User, UserWithSecret};

pub const SESSION_COOKIE: &str = "lt_session";
const SESSION_LIFETIME_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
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
        wasm_bindgen::JsValue::from_str(&token_hash),
        wasm_bindgen::JsValue::from_str(&now),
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
    let prune = [wasm_bindgen::JsValue::from_str(&now)];
    let _ = db
        .prepare("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(&prune)
        .map_err(ApiError::internal)?
        .run()
        .await;

    let values = [
        wasm_bindgen::JsValue::from_str(&id),
        wasm_bindgen::JsValue::from_str(user_id),
        wasm_bindgen::JsValue::from_str(&token_hash),
        wasm_bindgen::JsValue::from_str(&expires),
        wasm_bindgen::JsValue::from_str(&now),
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
    let values = [wasm_bindgen::JsValue::from_str(&hash)];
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
    let values = [wasm_bindgen::JsValue::from_str(&email.to_lowercase())];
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
    let values = [wasm_bindgen::JsValue::from_str(user_id)];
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
