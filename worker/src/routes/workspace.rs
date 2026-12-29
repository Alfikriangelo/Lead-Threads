use serde_json::json;
use worker::*;

use crate::api::{into_response, json_success, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::domain::normalize_data_source;

pub async fn delete_workspace(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_workspace_inner(req, ctx).await))
}

async fn delete_workspace_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    // Best-effort revoke and removal of the Threads connection before clearing.
    let _ = disconnect_threads_connection(&ctx.env, &db, &user.id).await;
    db::delete_workspace_data(&db, &user.id).await?;
    Ok(json_success(json!({ "deleted": true }), 200))
}

async fn disconnect_threads_connection(
    env: &Env,
    db: &worker::D1Database,
    user_id: &str,
) -> ApiResult<(bool, bool)> {
    let connection = db::get_connection(db, user_id, "threads").await?;
    let mut revoked = false;
    if let Some(connection) = &connection {
        let encryption_key = env
            .var("TOKEN_ENCRYPTION_KEY")
            .ok()
            .map(|value| value.to_string())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(key) = encryption_key {
            if let Ok(token) =
                crate::crypto::decrypt_secret(&connection.access_token_encrypted, &key)
            {
                revoked = crate::threads::revoke_threads_permissions(&token).await;
            }
        }
        db::delete_connection(db, user_id, "threads").await?;
    }
    Ok((connection.is_some(), revoked))
}

pub async fn disconnect_source(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(disconnect_inner(req, ctx, false).await))
}

pub async fn disconnect_threads_alias(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(disconnect_inner(req, ctx, true).await))
}

async fn disconnect_inner(
    req: Request,
    ctx: RouteContext<()>,
    alias: bool,
) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let raw_source = if alias {
        "threads".to_string()
    } else {
        ctx.param("source").cloned().unwrap_or_default()
    };
    let source = normalize_data_source(&raw_source).ok_or_else(|| {
        ApiError::new("INVALID_SOURCE", "Choose a valid data source.", 400)
    })?;
    if source != "threads" {
        return Err(ApiError::new(
            "UNSUPPORTED_SOURCE",
            "This source does not have an account connection to disconnect.",
            422,
        ));
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let (disconnected, revoked) =
        disconnect_threads_connection(&ctx.env, &db, &user.id).await?;
    if alias {
        Ok(json_success(
            json!({
                "ok": true,
                "source": source,
                "disconnected": disconnected,
                "revoked": revoked,
            }),
            200,
        ))
    } else {
        Ok(json_success(
            json!({
                "source": source,
                "disconnected": disconnected,
                "revoked": revoked,
            }),
            200,
        ))
    }
}

pub async fn data_sources(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(data_sources_inner(req, ctx).await))
}

async fn data_sources_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let connection = db::get_connection(&db, &user.id, "threads").await?;
    let has_cookie = db::get_home_feed_cookie_updated_at(&db, &user.id).await?.is_some();
    let is_owner = crate::domain::is_owner(&user, &ctx.env);
    let now = crate::api::now_ms() as i64;

    let env_text = |key: &str| {
        ctx.env
            .var(key)
            .ok()
            .map(|value| value.to_string())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let meta_enabled = env_text("THREADS_META_API_ENABLED")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let threads_configured = meta_enabled
        && env_text("THREADS_APP_ID").is_some()
        && env_text("THREADS_APP_SECRET").is_some()
        && env_text("TOKEN_ENCRYPTION_KEY").is_some();
    let threads_status = if !threads_configured {
        json!({
            "source": "threads",
            "label": "Threads",
            "kind": "authorized_api",
            "state": "not_configured",
            "available": false,
            "message": "Threads account connection is unavailable right now. Use Live Threads search on the Search page instead.",
            "testData": false,
            "requiresAccount": true,
        })
    } else {
        let base_message = "Connect your Threads account in Settings to search public posts your granted permissions allow.";
        match &connection {
            None => json!({
                "source": "threads",
                "label": "Threads",
                "kind": "authorized_api",
                "state": "not_connected",
                "available": false,
                "message": base_message,
                "testData": false,
                "requiresAccount": true,
            }),
            Some(connection) if connection.connection_status == "disconnected" => json!({
                "source": "threads",
                "label": "Threads",
                "kind": "authorized_api",
                "state": "not_connected",
                "available": false,
                "message": base_message,
                "testData": false,
                "requiresAccount": true,
            }),
            Some(connection) => {
                let expired = connection.connection_status == "expired"
                    || connection
                        .token_expires_at
                        .as_deref()
                        .and_then(crate::domain::parse_published_time)
                        .map(|value| value <= now)
                        .unwrap_or(false);
                if expired {
                    json!({
                        "source": "threads",
                        "label": "Threads",
                        "kind": "authorized_api",
                        "state": "expired",
                        "available": false,
                        "message": "Your Threads connection has expired. Reconnect Threads in Settings.",
                        "testData": false,
                        "requiresAccount": true,
                    })
                } else {
                    json!({
                        "source": "threads",
                        "label": "Threads",
                        "kind": "authorized_api",
                        "state": "connected",
                        "available": true,
                        "message": format!("Connected as @{}. You can search public posts your granted permissions allow.", connection.username),
                        "testData": false,
                        "requiresAccount": true,
                    })
                }
            }
        }
    };

    let ck_disable = env_text("CKELEPEL_THREADS_DISABLED")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let ck_base_available = !ck_disable;
    let ck_status = if !is_owner {
        json!({
            "source": "ckelepel_threads",
            "label": "Live Threads search",
            "kind": "third_party_connector",
            "state": if ck_base_available { "available" } else { "disabled" },
            "available": ck_base_available,
            "message": if ck_base_available {
                "Search public Threads posts for keywords with date and language filters."
            } else {
                "Live Threads search is currently unavailable."
            },
            "testData": false,
            "requiresAccount": false,
        })
    } else if !has_cookie {
        json!({
            "source": "ckelepel_threads",
            "label": "Live Threads search",
            "kind": "third_party_connector",
            "state": if ck_base_available { "available" } else { "disabled" },
            "available": ck_base_available,
            "message": if ck_base_available {
                "Public Threads search is enabled. Save your Threads session cookie below to add home-feed and Threads Communities posts to the same searches and hourly automation."
            } else {
                "Live public Threads search is unavailable right now. Save your Threads session cookie below to include home-feed and Threads Communities posts in searches."
            },
            "testData": false,
            "requiresAccount": false,
        })
    } else if !ck_base_available {
        json!({
            "source": "ckelepel_threads",
            "label": "Live Threads search",
            "kind": "third_party_connector",
            "state": "available",
            "available": true,
            "message": "Public Threads search is currently unavailable, but your saved Threads home feed and selected Threads Communities are included in searches. Result badges show Normal search, Home feed, or a Threads Community.",
            "testData": false,
            "requiresAccount": false,
        })
    } else {
        json!({
            "source": "ckelepel_threads",
            "label": "Live Threads search",
            "kind": "third_party_connector",
            "state": "connected",
            "available": true,
            "message": "Public Threads search, your saved Threads home feed, and selected Threads Communities are combined. Result badges show whether each post came from Normal search, Home feed, or a Threads Community.",
            "testData": false,
            "requiresAccount": false,
        })
    };

    let manual_status = json!({
        "source": "manual",
        "label": "Manual import",
        "kind": "manual_import",
        "state": "available",
        "available": true,
        "message": "Paste a public post and your own optional details to analyze it and save it as a lead.",
        "testData": false,
        "requiresAccount": false,
    });

    Ok(json_success(
        json!({ "items": [threads_status, ck_status, manual_status] }),
        200,
    ))
}
