//! Shared reply readiness and send service mirroring `lib/services/leads.ts`.

use worker::{EngineDatabase, Env};

use crate::api::{date_iso_from_ms, now_iso, now_ms, ApiError, ApiResult};
use crate::db;
use crate::models::{Post, ReplySuggestion};
use crate::threads::ConnectorError;

pub const REPLY_MAX_CHARS: usize = 500;

#[derive(Debug)]
pub enum ReplySendError {
    Api(ApiError),
    Connector(ConnectorError),
}

impl ReplySendError {
    pub fn into_api(self) -> ApiError {
        match self {
            ReplySendError::Api(error) => error,
            ReplySendError::Connector(error) => crate::threads::connector_error_to_api(&error),
        }
    }

    pub fn message(&self) -> String {
        match self {
            ReplySendError::Api(error) => error.message.clone(),
            ReplySendError::Connector(error) => error.message.clone(),
        }
    }
}

impl From<ApiError> for ReplySendError {
    fn from(error: ApiError) -> Self {
        ReplySendError::Api(error)
    }
}

impl From<ConnectorError> for ReplySendError {
    fn from(error: ConnectorError) -> Self {
        ReplySendError::Connector(error)
    }
}

pub type ReplySendResult<T> = std::result::Result<T, ReplySendError>;

#[derive(Debug, Clone)]
pub struct ReplySendReadiness {
    pub ready: bool,
    pub post_sendable: bool,
    pub reason: Option<String>,
}

fn connector_error(code: &str, message: &str) -> ConnectorError {
    ConnectorError::new(code, message)
}

fn is_connection_expired(connection: &db::ConnectionRow) -> bool {
    connection.connection_status == "expired"
        || connection
            .token_expires_at
            .as_deref()
            .and_then(crate::http_client::parse_time_ms)
            .map(|expires| expires <= now_ms())
            .unwrap_or(false)
}

/// Safe, user-facing readiness for sending a reply through the Meta API.
pub async fn get_reply_send_readiness_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post: &Post,
) -> ApiResult<ReplySendReadiness> {
    if !crate::threads::is_threads_reply_target(&post.source, &post.external_post_id) {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: false,
            reason: Some(
                "This post is from demo data or a manual import, so it cannot be sent directly. Copy the reply and post it yourself."
                    .to_string(),
            ),
        });
    }
    if crate::threads::requires_threads_permalink_resolution(&post.source)
        && !crate::threads::can_resolve_threads_reply_target_from_permalink(
            post.permalink.as_deref(),
        )
    {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: false,
            reason: Some(
                "This Threads post is missing a valid public permalink, so its reply target cannot be verified. Copy the reply and post it yourself."
                    .to_string(),
            ),
        });
    }
    if !crate::threads::is_threads_configured(env) {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: true,
            reason: Some(
                "Direct send is currently unavailable. Copy the reply and post it yourself."
                    .to_string(),
            ),
        });
    }
    let connection = db::get_connection(db, user_id, "threads").await?;
    let Some(connection) = connection else {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: true,
            reason: Some(
                "Connect your Threads account in Settings to send replies directly from here."
                    .to_string(),
            ),
        });
    };
    if connection.connection_status == "disconnected" {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: true,
            reason: Some(
                "Connect your Threads account in Settings to send replies directly from here."
                    .to_string(),
            ),
        });
    }
    if is_connection_expired(&connection) {
        return Ok(ReplySendReadiness {
            ready: false,
            post_sendable: true,
            reason: Some(
                "Your Threads connection has expired. Reconnect Threads in Settings to send replies directly."
                    .to_string(),
            ),
        });
    }
    Ok(ReplySendReadiness {
        ready: true,
        post_sendable: true,
        reason: None,
    })
}

pub const REPLY_ALREADY_COMMENTED_CODE: &str = "REPLY_ALREADY_COMMENTED";

pub fn already_commented_error() -> ApiError {
    ApiError::new(
        REPLY_ALREADY_COMMENTED_CODE,
        "You already commented on this Threads post, so no new reply was sent.",
        409,
    )
}

/// True when sending was skipped because the account already commented there.
pub fn is_already_commented_reply_error(error: &ApiError) -> bool {
    error.code == REPLY_ALREADY_COMMENTED_CODE
}

async fn try_public_own_reply_fallback(
    env: &Env,
    user_id: &str,
    post: &Post,
    connection: &db::ConnectionRow,
    deadline_at: Option<f64>,
) -> Option<bool> {
    let permalink = post.permalink.as_deref()?.trim();
    if permalink.is_empty() {
        return None;
    }
    let timeout_ms = match deadline_at {
        Some(deadline) => {
            let remaining = deadline - now_ms();
            if remaining <= 0.0 {
                return None;
            }
            Some(remaining.min(12_000.0).max(1_000.0) as u64)
        }
        None => None,
    };
    let cookie = crate::routes::home_feed::load_home_feed_cookie(env, user_id)
        .await
        .ok();
    let gate = crate::threads::get_ckelepel_gate(env);
    crate::ckelepel::check_ckelepel_post_for_own_reply(
        &gate,
        permalink,
        Some(connection.username.as_str()),
        Some(connection.provider_user_id.as_str()),
        cookie.as_deref(),
        timeout_ms,
    )
    .await
    .ok()
}

async fn assert_no_own_threads_comment(
    env: &Env,
    user_id: &str,
    post: &Post,
    connection: &db::ConnectionRow,
    access_token: &str,
    media_id: &str,
    deadline_at: Option<f64>,
) -> ReplySendResult<()> {
    let primary_error = match crate::threads::has_own_threads_reply_in_conversation(
        media_id,
        access_token,
        Some(connection.username.as_str()),
        deadline_at,
    )
    .await
    {
        Ok(true) => return Err(ReplySendError::Api(already_commented_error())),
        Ok(false) => return Ok(()),
        Err(error) => error,
    };

    let fallback = try_public_own_reply_fallback(env, user_id, post, connection, deadline_at).await;
    match fallback {
        Some(true) => return Err(ReplySendError::Api(already_commented_error())),
        Some(false) => return Ok(()),
        None => {}
    }
    if primary_error.code != "not_authorized" {
        return Err(ReplySendError::Connector(primary_error));
    }
    Err(ReplySendError::Connector(connector_error(
        "not_authorized",
        "Threads could not verify whether you already commented on this post. Reconnect Threads in Settings and approve reply-reading permission, then try again.",
    )))
}

/// Publishes the reply draft to Threads through the Meta Threads API using the
/// user's connected account, then records the sent content and remote reply ID.
/// Mirrors `sendReplyForUser` from `lib/services/leads.ts`.
#[allow(clippy::too_many_arguments)]
pub async fn send_reply_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    reply_id: &str,
    content: &str,
    now_ms_override: Option<f64>,
    deadline_at: Option<f64>,
    send_source: &str,
) -> ReplySendResult<ReplySuggestion> {
    let Some(reply) = db::get_reply(db, user_id, reply_id).await? else {
        return Err(ReplySendError::Api(ApiError::not_found(
            "Reply draft not found.",
        )));
    };
    if reply.sent_at.is_some() {
        return Err(ReplySendError::Api(ApiError::new(
            "REPLY_ALREADY_SENT",
            "This reply was already sent to Threads.",
            409,
        )));
    }
    let text = content.trim();
    if text.is_empty() {
        return Err(ReplySendError::Api(ApiError::validation(
            "Reply cannot be empty.",
        )));
    }
    if text.chars().count() > REPLY_MAX_CHARS {
        return Err(ReplySendError::Api(ApiError::validation(format!(
            "Keep the reply under {REPLY_MAX_CHARS} characters."
        ))));
    }

    let Some(lead) = db::get_lead_detail(db, user_id, &reply.lead_id).await? else {
        return Err(ReplySendError::Api(ApiError::not_found("Lead not found.")));
    };
    if !crate::threads::is_threads_reply_target(&lead.post.source, &lead.post.external_post_id) {
        return Err(ReplySendError::Api(ApiError::new(
            "REPLY_NOT_SENDABLE",
            "Only live Threads posts can be replied to directly. Copy this reply and post it yourself.",
            422,
        )));
    }
    if crate::threads::requires_threads_permalink_resolution(&lead.post.source)
        && !crate::threads::can_resolve_threads_reply_target_from_permalink(
            lead.post.permalink.as_deref(),
        )
    {
        return Err(ReplySendError::Api(ApiError::new(
            "REPLY_NOT_SENDABLE",
            "This Threads post is missing a valid public permalink, so its reply target cannot be verified. Copy the reply and post it yourself.",
            422,
        )));
    }
    if !crate::threads::is_threads_configured(env) {
        return Err(ReplySendError::Connector(connector_error(
            "not_configured",
            "Sending replies is currently unavailable. Copy the reply and post it yourself.",
        )));
    }
    let Some(connection) = db::get_connection(db, user_id, "threads").await? else {
        return Err(ReplySendError::Connector(connector_error(
            "not_connected",
            "Connect your Threads account in Settings before sending replies directly.",
        )));
    };
    if connection.connection_status == "disconnected" {
        return Err(ReplySendError::Connector(connector_error(
            "not_connected",
            "Connect your Threads account in Settings before sending replies directly.",
        )));
    }
    if is_connection_expired(&connection) {
        return Err(ReplySendError::Connector(connector_error(
            "token_expired",
            "Your Threads connection has expired. Reconnect Threads in Settings.",
        )));
    }
    let config = crate::threads::get_threads_config(env);
    let Some(encryption_key) = config.encryption_key else {
        return Err(ReplySendError::Connector(connector_error(
            "not_configured",
            "Sending replies is not available right now. Copy the reply and post it yourself.",
        )));
    };
    let Ok(access_token) =
        crate::crypto::decrypt_secret(&connection.access_token_encrypted, &encryption_key)
    else {
        return Err(ReplySendError::Connector(connector_error(
            "not_authorized",
            "Your Threads connection could not be read. Reconnect Threads in Settings and try again.",
        )));
    };

    let current_now_ms = now_ms_override.unwrap_or_else(now_ms);
    if let Some(deadline) = deadline_at {
        if current_now_ms >= deadline {
            return Err(ReplySendError::Connector(connector_error(
                "timeout",
                "Sending ran out of time for this run. It will continue on the next run.",
            )));
        }
    }
    // Deadlines are expressed in the caller's clock domain (which may be an
    // injected simulated clock in tests), while connector timeouts run on the
    // real clock. Translate the remaining budget exactly once.
    let remaining_ms = deadline_at.map(|deadline| (deadline - current_now_ms).max(1.0));
    let real_deadline_at =
        remaining_ms.map(|remaining| now_ms() + remaining);
    let timeout_ms = remaining_ms.map(|remaining| remaining.ceil().max(1.0) as u64);
    let reply_to_id = crate::threads::resolve_threads_reply_target_id(
        &lead.post.source,
        &lead.post.external_post_id,
        lead.post.permalink.as_deref(),
        timeout_ms,
    )
    .await
    .map_err(ReplySendError::Connector)?;
    assert_no_own_threads_comment(
        env,
        user_id,
        &lead.post,
        &connection,
        &access_token,
        &reply_to_id,
        real_deadline_at,
    )
    .await?;
    let remote_reply_id = crate::threads::publish_threads_reply(
        &connection.provider_user_id,
        &access_token,
        text,
        &reply_to_id,
        real_deadline_at,
    )
    .await
    .map_err(ReplySendError::Connector)?;
    let sent_at = match now_ms_override {
        Some(ms) => date_iso_from_ms(ms),
        None => now_iso(),
    };
    let Some(sent) = db::mark_reply_sent(
        db,
        user_id,
        &reply.id,
        text,
        &sent_at,
        &remote_reply_id,
        send_source,
    )
    .await?
    else {
        return Err(ReplySendError::Api(ApiError::new(
            "REPLY_ALREADY_SENT",
            "This reply was already sent to Threads.",
            409,
        )));
    };
    let _ = db::upsert_reply_outcome(
        db,
        db::ReplyOutcomeInput {
            user_id,
            reply_id: &sent.id,
            lead_id: &lead.lead.id,
            sent_at: sent.sent_at.as_deref(),
            evaluation: "pending",
            rejection_reason: None,
            rejection_notes: None,
            model_provider: &reply.model_provider,
            prompt_version: lead.analysis.prompt_version.as_deref(),
            lead_score: Some(lead.analysis.score),
            lead_category: Some(lead.analysis.classification.as_str()),
        },
    )
    .await;
    Ok(sent)
}

#[allow(dead_code)]
fn _keep_api_result(_: ApiResult<()>) {}
