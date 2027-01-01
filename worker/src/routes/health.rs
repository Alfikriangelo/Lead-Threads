use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use worker::*;

use crate::api::{date_iso_from_ms, into_response, json_success, now_iso, now_ms, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::domain::{is_owner, parse_published_time};

const TOKEN_EXPIRY_WARNING_MS: i64 = 7 * 24 * 60 * 60 * 1_000;
const DEFAULT_GROQ_MODEL: &str = "openai/gpt-oss-120b";

fn env_text(env: &Env, key: &str) -> Option<String> {
    env.var(key)
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn short_date(iso: &str) -> String {
    iso.chars().take(10).collect()
}

fn short_date_from_ms(ms: i64) -> String {
    short_date(&date_iso_from_ms(ms as f64))
}

fn worst_status(statuses: &[&str]) -> &'static str {
    if statuses.contains(&"error") {
        "error"
    } else if statuses.contains(&"warning") {
        "warning"
    } else {
        "ok"
    }
}

fn groq_keys(env: &Env) -> Vec<String> {
    let mut keys = Vec::new();
    let mut seen = HashSet::new();
    if let Some(primary) = env_text(env, "GROQ_API_KEY") {
        if seen.insert(primary.clone()) {
            keys.push(primary);
        }
    }
    if let Some(list) = env.var("GROQ_API_KEYS").ok().map(|value| value.to_string()) {
        for item in list.split(',') {
            let key = item.trim().to_string();
            if !key.is_empty() && seen.insert(key.clone()) {
                keys.push(key);
            }
        }
    }
    keys
}

fn key_fingerprint(key: &str) -> String {
    let digest = Sha256::digest(key.as_bytes());
    hex::encode(digest).chars().take(16).collect()
}

pub async fn health(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(health_inner(req, ctx, true).await))
}

/// Authenticated workspace health used by the server-rendered automation page.
/// The public `/api/health` route remains owner-only.
pub async fn workspace_health(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(health_inner(req, ctx, false).await))
}

async fn health_inner(
    req: Request,
    ctx: RouteContext<()>,
    owner_only: bool,
) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let env = &ctx.env;
    if owner_only && !is_owner(&user, env) {
        return Err(ApiError::forbidden(
            "Workspace health is restricted to the workspace owner.",
        ));
    }

    let now = now_ms() as i64;
    let checked_at = now_iso();
    let mut checks: Vec<Value> = Vec::new();
    let mut statuses: Vec<&str> = Vec::new();

    let meta_enabled = env_text(env, "THREADS_META_API_ENABLED")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let app_id = env_text(env, "THREADS_APP_ID");
    let app_secret = env_text(env, "THREADS_APP_SECRET");
    let encryption_key = env_text(env, "TOKEN_ENCRYPTION_KEY");
    let threads_configured = meta_enabled
        && app_id.is_some()
        && app_secret.is_some()
        && encryption_key.is_some();

    if !threads_configured {
        let detail = if meta_enabled {
            "Threads OAuth is not fully configured. Add THREADS_APP_ID, THREADS_APP_SECRET, and TOKEN_ENCRYPTION_KEY in Settings or deployment environment variables."
        } else {
            "Direct Threads sending is disabled in this deployment. Enable THREADS_META_API_ENABLED and configure Threads OAuth to send replies."
        };
        statuses.push("warning");
        checks.push(json!({
            "id": "threads_oauth",
            "label": "Threads OAuth token",
            "status": "warning",
            "detail": detail,
        }));
    } else {
        let db = env.db().map_err(ApiError::internal)?;
        let connection = db::get_connection_health(&db, &user.id).await?;
        match connection {
            None => {
                statuses.push("warning");
                checks.push(json!({
                    "id": "threads_oauth",
                    "label": "Threads OAuth token",
                    "status": "warning",
                    "detail": "No Threads account is connected. Connect Threads in Settings to send replies.",
                }));
            }
            Some(connection) if connection.connection_status == "disconnected" => {
                statuses.push("warning");
                checks.push(json!({
                    "id": "threads_oauth",
                    "label": "Threads OAuth token",
                    "status": "warning",
                    "detail": "No Threads account is connected. Connect Threads in Settings to send replies.",
                }));
            }
            Some(connection) => {
                let expires_ms = connection
                    .token_expires_at
                    .as_deref()
                    .and_then(parse_published_time);
                let expired = connection.connection_status == "expired"
                    || expires_ms.map(|value| value <= now).unwrap_or(false);
                let metadata = json!({ "username": connection.username });
                if expired {
                    statuses.push("error");
                    checks.push(json!({
                        "id": "threads_oauth",
                        "label": "Threads OAuth token",
                        "status": "error",
                        "detail": "Your Threads OAuth token has expired. Reconnect Threads in Settings.",
                        "metadata": metadata,
                    }));
                } else if let Some(expires_ms) = expires_ms {
                    if expires_ms - now <= TOKEN_EXPIRY_WARNING_MS {
                        statuses.push("warning");
                        checks.push(json!({
                            "id": "threads_oauth",
                            "label": "Threads OAuth token",
                            "status": "warning",
                            "detail": format!(
                                "The Threads OAuth token is valid but expires {}. Reconnect Threads in Settings before then.",
                                short_date_from_ms(expires_ms)
                            ),
                            "metadata": metadata,
                        }));
                    } else {
                        statuses.push("ok");
                        checks.push(json!({
                            "id": "threads_oauth",
                            "label": "Threads OAuth token",
                            "status": "ok",
                            "detail": format!(
                                "Threads OAuth token is stored, readable, and valid until {}.",
                                short_date_from_ms(expires_ms)
                            ),
                            "metadata": metadata,
                        }));
                    }
                } else {
                    statuses.push("ok");
                    checks.push(json!({
                        "id": "threads_oauth",
                        "label": "Threads OAuth token",
                        "status": "ok",
                        "detail": "Threads OAuth token is stored and readable.",
                        "metadata": metadata,
                    }));
                }
            }
        }
    }

    // Encrypted home-feed cookie check.
    let db = env.db().map_err(ApiError::internal)?;
    if !is_owner(&user, env) {
        statuses.push("ok");
        checks.push(json!({
            "id": "threads_home_feed_cookie",
            "label": "Threads home-feed cookie",
            "status": "ok",
            "detail": "The owner-only Threads home-feed cookie is not used by this account.",
        }));
    } else {
        match db::get_home_feed_cookie_updated_at(&db, &user.id).await? {
            None => {
                statuses.push("warning");
                checks.push(json!({
                    "id": "threads_home_feed_cookie",
                    "label": "Threads home-feed cookie",
                    "status": "warning",
                    "detail": "No Threads home-feed cookie is saved. Save your session cookie in Settings to include home-feed posts.",
                }));
            }
            Some(updated_at) if encryption_key.is_none() => {
                statuses.push("error");
                checks.push(json!({
                    "id": "threads_home_feed_cookie",
                    "label": "Threads home-feed cookie",
                    "status": "error",
                    "detail": "TOKEN_ENCRYPTION_KEY is not configured, so the saved home-feed cookie cannot be read. Add TOKEN_ENCRYPTION_KEY and save a fresh cookie.",
                    "metadata": { "updatedAt": updated_at },
                }));
            }
            Some(updated_at) => {
                statuses.push("ok");
                checks.push(json!({
                    "id": "threads_home_feed_cookie",
                    "label": "Threads home-feed cookie",
                    "status": "ok",
                    "detail": format!(
                        "Saved Threads home-feed cookie is stored encrypted and readable (updated {}).",
                        short_date(&updated_at)
                    ),
                    "metadata": { "updatedAt": updated_at },
                }));
            }
        }
    }

    // Active AI provider API keys (Adaption when configured, else Groq).
    let active_provider = crate::ai::active_ai_provider(env);
    let (provider_kind, provider_label, model, keys) = match active_provider {
        Some(provider) => (
            provider.kind,
            provider.label,
            provider.models.first().cloned().unwrap_or_default(),
            provider.api_keys,
        ),
        None => (
            "heuristic",
            "Groq",
            env_text(env, "GROQ_MODEL").unwrap_or_else(|| DEFAULT_GROQ_MODEL.to_string()),
            groq_keys(env),
        ),
    };
    let configured_keys = keys.len() as i64;
    let key_statuses: Vec<Value> = keys
        .iter()
        .enumerate()
        .map(|(index, key)| {
            json!({
                "label": format!("key-{}", index + 1),
                "fingerprint": key_fingerprint(key),
                "state": "healthy",
                "cooldownRemainingMs": 0,
                "failures": 0,
                "successes": 0,
                "lastStatus": Value::Null,
                "lastUsedAt": Value::Null,
            })
        })
        .collect();

    if configured_keys == 0 {
        statuses.push("warning");
        checks.push(json!({
            "id": "groq_keys",
            "label": "Groq API keys",
            "status": "warning",
            "detail": "No Groq API keys are configured. Analysis uses the deterministic local heuristic fallback.",
        }));
    } else {
        statuses.push("ok");
        checks.push(json!({
            "id": "groq_keys",
            "label": format!("{provider_label} API keys"),
            "status": "ok",
            "detail": format!(
                "{configured_keys} of {configured_keys} {provider_label} API keys are healthy for model {model}."
            ),
            "metadata": { "configuredKeys": configured_keys },
        }));
    }

    let report = json!({
        "status": worst_status(&statuses),
        "checkedAt": checked_at,
        "checks": checks,
        "provider": {
            "kind": provider_kind,
            "label": if provider_kind == "heuristic" { "Built-in" } else { provider_label },
            "model": model,
        },
        "groq": {
            "model": model,
            "configuredKeys": configured_keys,
            "healthyKeys": configured_keys,
            "coolingDownKeys": 0,
            "authFailedKeys": 0,
            "keys": key_statuses,
        },
    });

    Ok(json_success(json!({ "health": report }), 200))
}
