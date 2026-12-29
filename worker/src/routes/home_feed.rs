use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::crypto::{decrypt_secret, encrypt_secret};
use crate::db;
use crate::domain::is_owner;
use crate::rate_limit;

fn require_home_feed_owner(user: &crate::models::User, env: &Env) -> ApiResult<()> {
    if !is_owner(user, env) {
        return Err(ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Threads home feed is only available to the workspace owner.",
            403,
        ));
    }
    Ok(())
}

fn encryption_key(env: &Env) -> Option<String> {
    env.var("TOKEN_ENCRYPTION_KEY")
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn source_disabled() -> ApiError {
    ApiError::new(
        "SOURCE_DISABLED",
        "Saving a Threads session cookie is unavailable right now because TOKEN_ENCRYPTION_KEY is not configured.",
        503,
    )
}

fn invalid_cookie(message: impl Into<String>) -> ApiError {
    ApiError::new("INVALID_COOKIE", message, 400)
}

fn rate_limited() -> ApiError {
    ApiError::new(
        "RATE_LIMITED",
        "Too many requests. Wait a moment and try again.",
        429,
    )
}

fn parse_cookie_body(body: &Value) -> ApiResult<String> {
    let Some(object) = body.as_object() else {
        return Err(invalid_cookie("Paste the full Threads session cookie."));
    };
    let unknown = crate::domain::find_unknown_keys(object, &["cookie"]);
    if !unknown.is_empty() {
        let refs: Vec<&str> = unknown.iter().map(String::as_str).collect();
        return Err(invalid_cookie(crate::domain::unsupported_keys_message(&refs)));
    }
    let cookie = match object.get("cookie") {
        Some(Value::String(value)) => value.trim(),
        _ => return Err(invalid_cookie("Paste the full Threads session cookie.")),
    };
    let length = cookie.chars().count();
    if length < 8 {
        return Err(invalid_cookie("Paste the full Threads session cookie."));
    }
    if length > 20_000 {
        return Err(invalid_cookie("Keep the cookie under 20,000 characters."));
    }
    if cookie
        .chars()
        .any(|c| c == '\r' || c == '\n' || c == '\u{7f}' || (c as u32) < 0x20)
    {
        return Err(invalid_cookie("The cookie contains invalid characters."));
    }
    if !cookie.contains('=') {
        return Err(invalid_cookie("Paste the cookie in name=value format."));
    }
    Ok(cookie.to_string())
}

pub async fn get(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_inner(req, ctx).await))
}

async fn get_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    require_home_feed_owner(&user, &ctx.env)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let updated = db::get_home_feed_cookie_updated_at(&db, &user.id).await?;
    Ok(json_success(
        json!({
            "status": {
                "hasCookie": updated.is_some(),
                "updatedAt": updated,
            }
        }),
        200,
    ))
}

pub async fn put(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(put_inner(req, ctx).await))
}

async fn put_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let cookie = parse_cookie_body(&body)?;
    if !rate_limit::enforce(&user.id, "home-feed-cookie", 10, 60_000.0) {
        return Err(rate_limited());
    }
    require_home_feed_owner(&user, &ctx.env)?;
    let key = encryption_key(&ctx.env).ok_or_else(source_disabled)?;
    let encrypted = encrypt_secret(&cookie, &key)
        .map_err(|_| ApiError::internal("could not encrypt home-feed cookie"))?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let updated_at = db::save_home_feed_cookie(&db, &user.id, &encrypted).await?;
    Ok(json_success(
        json!({
            "status": {
                "hasCookie": true,
                "updatedAt": updated_at,
            }
        }),
        200,
    ))
}

pub async fn delete(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_inner(req, ctx).await))
}

async fn delete_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "home-feed-cookie", 10, 60_000.0) {
        return Err(rate_limited());
    }
    require_home_feed_owner(&user, &ctx.env)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    db::delete_home_feed_cookie(&db, &user.id).await?;
    Ok(json_success(
        json!({
            "status": {
                "hasCookie": false,
                "updatedAt": Value::Null,
            }
        }),
        200,
    ))
}

/// Loads and decrypts the owner's saved Threads session cookie for connector
/// calls. Fails closed with a safe error message.
pub async fn load_home_feed_cookie(
    env: &Env,
    user_id: &str,
) -> Result<String, String> {
    let db = env.d1("DB").map_err(|error| error.to_string())?;
    let record = db::get_home_feed_cookie(&db, user_id)
        .await
        .map_err(|error| error.message)?;
    let Some(record) = record else {
        return Err("Save your Threads session cookie in Settings to scrape your home feed.".to_string());
    };
    let key = encryption_key(env).ok_or_else(|| {
        "Threads home feed is unavailable right now because TOKEN_ENCRYPTION_KEY is not configured."
            .to_string()
    })?;
    decrypt_secret(&record.cookie_encrypted, &key).map_err(|_| {
        "Your saved Threads session cookie could not be read. Save a fresh cookie in Settings."
            .to_string()
    })
}
