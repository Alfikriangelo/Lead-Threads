use serde::Serialize;
use serde_json::{json, Value};
use worker::*;

use crate::api::{date_iso_from_ms, now_iso, now_ms, ApiError};
use crate::crypto::{b64url_encode, hmac_sha256_b64url, safe_equal};
use crate::http_client;

pub const GRAPH_BASE: &str = "https://graph.threads.com";
pub const AUTHORIZE_URL: &str = "https://threads.com/oauth/authorize";
const TOKEN_URL: &str = "https://graph.threads.com/oauth/access_token";
const LONG_LIVED_URL: &str = "https://graph.threads.com/access_token";
const REQUEST_TIMEOUT_MS: u32 = 20_000;
const DEFAULT_THREADS_SCOPES: &str = "threads_basic,threads_keyword_search,threads_content_publish,threads_read_replies,threads_manage_insights,threads_delete";
const DEFAULT_SITE_URL: &str = "https://threadsleadfinder.com";
const KEYWORD_SEARCH_FIELDS: &str = "id,text,media_type,permalink,timestamp,username";
const CONTAINER_NOT_READY_SUBCODE: i64 = 4279009;
const PUBLISH_RETRY_DELAYS_MS: [u64; 5] = [1_000, 2_000, 3_000, 4_000, 5_000];

// ---------------------------------------------------------------------------
// Environment / configuration helpers
// ---------------------------------------------------------------------------

pub fn env_text(env: &Env, key: &str) -> Option<String> {
    env.var(key)
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Mirrors `isCookieSecure()`: explicit true/false wins, otherwise the Vercel
/// environment marker decides.
pub fn is_cookie_secure(env: &Env) -> bool {
    match env_text(env, "COOKIE_SECURE") {
        Some(value) if value.eq_ignore_ascii_case("false") => false,
        Some(value) if value.eq_ignore_ascii_case("true") => true,
        _ => env.var("VERCEL").is_ok(),
    }
}

pub fn get_site_url(env: &Env) -> String {
    env_text(env, "NEXT_PUBLIC_SITE_URL")
        .unwrap_or_else(|| DEFAULT_SITE_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

#[derive(Debug, Clone)]
pub struct ThreadsConfig {
    pub app_id: Option<String>,
    pub app_secret: Option<String>,
    pub redirect_uri: String,
    pub scopes: String,
    pub encryption_key: Option<String>,
}

pub fn get_threads_config(env: &Env) -> ThreadsConfig {
    ThreadsConfig {
        app_id: env_text(env, "THREADS_APP_ID"),
        app_secret: env_text(env, "THREADS_APP_SECRET"),
        redirect_uri: env_text(env, "THREADS_REDIRECT_URI")
            .unwrap_or_else(|| format!("{}/api/auth/threads/callback", get_site_url(env))),
        scopes: env_text(env, "THREADS_SCOPES")
            .unwrap_or_else(|| DEFAULT_THREADS_SCOPES.to_string()),
        encryption_key: env_text(env, "TOKEN_ENCRYPTION_KEY"),
    }
}

pub fn is_meta_threads_api_enabled(env: &Env) -> bool {
    env_text(env, "THREADS_META_API_ENABLED")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

pub fn is_threads_configured(env: &Env) -> bool {
    if !is_meta_threads_api_enabled(env) {
        return false;
    }
    let config = get_threads_config(env);
    config.app_id.is_some() && config.app_secret.is_some() && config.encryption_key.is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CkelepelGateReason {
    Enabled,
    Disabled,
    AuthorizationPending,
    ReviewReferenceMissing,
}

#[derive(Debug, Clone)]
pub struct CkelepelGate {
    pub enabled: bool,
    pub authorization_status: String,
    pub review_reference: Option<String>,
    pub available: bool,
    pub reason: CkelepelGateReason,
}

pub fn get_ckelepel_gate(env: &Env) -> CkelepelGate {
    let enabled = env_text(env, "THREADS_CKELEPEL_ENABLED")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let raw_status =
        env_text(env, "THREADS_CKELEPEL_AUTHORIZATION_STATUS").map(|v| v.to_lowercase());
    let authorization_status = if raw_status.as_deref() == Some("approved") {
        "approved".to_string()
    } else {
        "pending".to_string()
    };
    let review_reference = env_text(env, "THREADS_CKELEPEL_REVIEW_REFERENCE");

    if !enabled {
        return CkelepelGate {
            enabled,
            authorization_status,
            review_reference,
            available: false,
            reason: CkelepelGateReason::Disabled,
        };
    }
    if authorization_status != "approved" {
        return CkelepelGate {
            enabled,
            authorization_status,
            review_reference,
            available: false,
            reason: CkelepelGateReason::AuthorizationPending,
        };
    }
    if review_reference.is_none() {
        return CkelepelGate {
            enabled,
            authorization_status,
            review_reference,
            available: false,
            reason: CkelepelGateReason::ReviewReferenceMissing,
        };
    }
    CkelepelGate {
        enabled,
        authorization_status,
        review_reference,
        available: true,
        reason: CkelepelGateReason::Enabled,
    }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorError {
    pub code: String,
    pub message: String,
    pub permanent: bool,
}

impl ConnectorError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            permanent: false,
        }
    }

    pub fn permanent(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            permanent: true,
        }
    }
}

pub fn connector_error_to_api(error: &ConnectorError) -> ApiError {
    let (code, status) = match error.code.as_str() {
        "invalid_request" => ("INVALID_SEARCH_REQUEST", 400),
        "disabled" | "not_configured" => ("SOURCE_DISABLED", 409),
        "not_authorized" | "not_connected" | "token_expired" => ("SOURCE_NOT_AUTHORIZED", 403),
        "rate_limited" => ("RATE_LIMITED", 429),
        "timeout" => ("SOURCE_TIMEOUT", 504),
        "unsupported" => ("UNSUPPORTED_FILTER", 422),
        _ => ("SOURCE_PROVIDER_ERROR", 502),
    };
    ApiError::new(code, error.message.clone(), status)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadsErrorAction {
    Search,
    Publish,
    Replies,
    Content,
}

/// JavaScript truthiness for the error fields inspected by the connector:
/// `payload?.error || payload?.error_message` is only treated as present when
/// the value is not null/undefined/false/0/"".
fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None => false,
        Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|n| n != 0.0).unwrap_or(true),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

fn payload_has_error(payload: Option<&Value>) -> bool {
    let Some(payload) = payload else {
        return false;
    };
    js_truthy(payload.get("error")) || js_truthy(payload.get("error_message"))
}

fn payload_error_code(payload: Option<&Value>) -> Option<i64> {
    let payload = payload?;
    payload
        .get("error")
        .and_then(|error| error.get("code"))
        .and_then(Value::as_i64)
        .or_else(|| payload.get("code").and_then(Value::as_i64))
}

fn payload_message(payload: Option<&Value>) -> Option<String> {
    let payload = payload?;
    payload
        .get("error")
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .or_else(|| payload.get("error_message").and_then(Value::as_str))
        .map(str::to_string)
}

fn truncate_utf16(text: &str, max_units: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        let len = ch.len_utf16();
        if units + len > max_units {
            break;
        }
        out.push(ch);
        units += len;
    }
    out
}

pub fn clean_message(message: Option<&str>, fallback: &str) -> String {
    let compact = message
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if compact.is_empty() {
        return fallback.to_string();
    }
    if compact.encode_utf16().count() > 180 {
        format!("{}...", truncate_utf16(&compact, 177))
    } else {
        compact
    }
}

/// Mirrors `isPermanentThreadsReplyError` from `lib/connectors/threads.ts`.
pub fn is_permanent_threads_reply_error(message: Option<&str>) -> bool {
    let Some(message) = message else {
        return false;
    };
    let lower = message.to_lowercase();
    lower.contains("the requested resource does not exist")
        || lower.contains("no longer available to reply")
        || lower.contains("did not return a media id")
        || lower.contains("missing a valid public permalink")
        || lower.contains("http 404")
        || lower.contains("http 400")
}

pub fn classify_threads_error(
    status: u16,
    payload: Option<&Value>,
    action: ThreadsErrorAction,
) -> ConnectorError {
    let code = payload_error_code(payload);
    if status == 429 || matches!(code, Some(4 | 17 | 32 | 613)) {
        let message = match action {
            ThreadsErrorAction::Publish => {
                "Threads rate limit reached. Wait a few minutes before sending again."
            }
            ThreadsErrorAction::Replies => {
                "Threads rate limit reached. Wait a few minutes before checking replies again."
            }
            ThreadsErrorAction::Search => {
                "Threads rate limit reached. Wait a few minutes before searching again."
            }
            ThreadsErrorAction::Content => {
                "Threads rate limit reached. Wait a few minutes before publishing content again."
            }
        };
        return ConnectorError::new("rate_limited", message);
    }
    if code == Some(190) || status == 401 {
        return ConnectorError::new(
            "token_expired",
            "Your Threads connection has expired. Reconnect Threads in Settings.",
        );
    }
    if status == 403 || code == Some(10) || code == Some(200) {
        let message = match action {
            ThreadsErrorAction::Publish => "Your Threads connection is not allowed to publish replies. Reconnect Threads in Settings and approve reply publishing permission.",
            ThreadsErrorAction::Replies => "Your Threads connection is missing permission to read replies. Reconnect Threads in Settings and approve reply reading permission.",
            ThreadsErrorAction::Search => "Your Threads connection is missing permission for this request. Reconnect Threads in Settings and approve the requested permissions.",
            ThreadsErrorAction::Content => "Your Threads connection is missing permission for content automation. Reconnect Threads in Settings and approve publishing, insights, and delete permissions.",
        };
        return ConnectorError::new("not_authorized", message);
    }
    let raw_message = payload_message(payload).unwrap_or_default();
    let raw_lower = raw_message.to_lowercase();
    let resource_missing = code == Some(24)
        || raw_lower.contains("requested resource does not exist")
        || raw_lower.contains("does not exist")
        || raw_lower.contains("not found");
    if resource_missing
        && matches!(
            action,
            ThreadsErrorAction::Publish | ThreadsErrorAction::Replies
        )
    {
        return ConnectorError::permanent(
            "provider_error",
            "This Threads post is no longer available to reply to. It may have been deleted, is private, or replies are restricted. Copy the reply and post it manually.",
        );
    }
    let fallback = match action {
        ThreadsErrorAction::Publish => "Threads could not send this reply right now. Please try again.",
        ThreadsErrorAction::Replies => {
            "Threads could not check this post's replies right now. Please try again."
        }
        ThreadsErrorAction::Search => "Threads could not complete this request right now. Please try again.",
        ThreadsErrorAction::Content => "Threads could not complete this content request right now. Please try again.",
    };
    let message = clean_message(Some(raw_message.as_str()), fallback);
    ConnectorError::new("provider_error", message)
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

/// `application/x-www-form-urlencoded` serialization matching URLSearchParams.
pub fn form_encode(pairs: &[(&str, &str)]) -> String {
    fn push_encoded(out: &mut String, value: &str, keep: fn(u8) -> bool) {
        for byte in value.as_bytes() {
            let b = *byte;
            if keep(b) {
                out.push(b as char);
            } else if b == b' ' {
                out.push('+');
            } else {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    let mut out = String::new();
    for (index, (key, value)) in pairs.iter().enumerate() {
        if index > 0 {
            out.push('&');
        }
        push_encoded(&mut out, key, |b| {
            b.is_ascii_alphanumeric() || matches!(b, b'*' | b'-' | b'.' | b'_')
        });
        out.push('=');
        push_encoded(&mut out, value, |b| {
            b.is_ascii_alphanumeric() || matches!(b, b'*' | b'-' | b'.' | b'_')
        });
    }
    out
}

/// Equivalent of `encodeURIComponent` for path segments / query values.
pub fn encode_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let b = *byte;
        if b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')')
        {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Equivalent of `new URLSearchParams(pairs).toString()` for TS code that
/// builds a query string through URLSearchParams.
pub fn encode_query_pairs(pairs: &[(&str, &str)]) -> String {
    form_encode(pairs)
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

fn require_oauth_config(env: &Env) -> Result<ThreadsConfig, ConnectorError> {
    let config = get_threads_config(env);
    if config.app_id.is_none() || config.app_secret.is_none() {
        return Err(ConnectorError::new(
            "not_configured",
            "Threads account connection is not available right now.",
        ));
    }
    Ok(config)
}

fn sign_state(nonce: &str, user_id: &str, secret: &str) -> String {
    hmac_sha256_b64url(secret, &format!("{nonce}:{user_id}"))
}

pub fn create_threads_oauth_state(env: &Env, user_id: &str) -> Result<String, ConnectorError> {
    let config = require_oauth_config(env)?;
    let secret = config.app_secret.as_deref().unwrap_or_default();
    let nonce = b64url_encode(&crate::api::random_bytes(24));
    Ok(format!("{nonce}.{}", sign_state(&nonce, user_id, secret)))
}

pub fn verify_threads_oauth_state(state: &str, user_id: &str, env: &Env) -> bool {
    let config = get_threads_config(env);
    let Some(secret) = config.app_secret.as_deref() else {
        return false;
    };
    let parts: Vec<&str> = state.split('.').collect();
    if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
        return false;
    }
    let expected = sign_state(parts[0], user_id, secret);
    safe_equal(parts[1], &expected)
}

pub fn build_threads_authorize_url(
    env: &Env,
    user_id: &str,
) -> Result<(String, String), ConnectorError> {
    let config = require_oauth_config(env)?;
    let state = create_threads_oauth_state(env, user_id)?;
    let mut url = Url::parse(AUTHORIZE_URL)
        .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("client_id", config.app_id.as_deref().unwrap_or_default());
        pairs.append_pair("redirect_uri", &config.redirect_uri);
        pairs.append_pair("scope", &config.scopes);
        pairs.append_pair("response_type", "code");
        pairs.append_pair("state", &state);
    }
    Ok((url.to_string(), state))
}

fn oauth_error_message(payload: Option<&Value>, fallback: &str) -> String {
    let raw = payload
        .and_then(|value| {
            value
                .get("error_message")
                .and_then(Value::as_str)
                .or_else(|| {
                    value
                        .get("error")
                        .and_then(|error| error.get("message"))
                        .and_then(Value::as_str)
                })
        })
        .unwrap_or("");
    let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return fallback.to_string();
    }
    if clean.encode_utf16().count() > 180 {
        format!("{}...", truncate_utf16(&clean, 177))
    } else {
        clean
    }
}

pub async fn exchange_threads_code(
    env: &Env,
    code: &str,
) -> Result<(String, String), ConnectorError> {
    let config = require_oauth_config(env)?;
    let app_id = config.app_id.as_deref().unwrap_or_default();
    let app_secret = config.app_secret.as_deref().unwrap_or_default();
    let body = form_encode(&[
        ("client_id", app_id),
        ("client_secret", app_secret),
        ("grant_type", "authorization_code"),
        ("redirect_uri", &config.redirect_uri),
        ("code", code),
    ]);
    let short_response = http_client::request_with_timeout(
        Method::Post,
        TOKEN_URL,
        &[
            ("Content-Type", "application/x-www-form-urlencoded"),
            ("Accept", "application/json"),
        ],
        Some(body),
        Some(REQUEST_TIMEOUT_MS),
    )
    .await
    .map_err(|_| {
        ConnectorError::new(
            "provider_error",
            "Could not reach Threads to complete the connection.",
        )
    })?;
    let short_payload = short_response.json();
    let short_token = short_payload
        .as_ref()
        .and_then(|value| value.get("access_token"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let Some(short_token) = short_token else {
        return Err(ConnectorError::new(
            "provider_error",
            oauth_error_message(
                short_payload.as_ref(),
                "Threads rejected the authorization code. Please try connecting again.",
            ),
        ));
    };
    if !short_response.ok() {
        return Err(ConnectorError::new(
            "provider_error",
            oauth_error_message(
                short_payload.as_ref(),
                "Threads rejected the authorization code. Please try connecting again.",
            ),
        ));
    }

    let mut long_url = Url::parse(LONG_LIVED_URL)
        .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    {
        let mut pairs = long_url.query_pairs_mut();
        pairs.append_pair("grant_type", "th_exchange_token");
        pairs.append_pair("client_secret", app_secret);
        pairs.append_pair("access_token", &short_token);
    }
    let long_response = http_client::request_with_timeout(
        Method::Get,
        long_url.as_str(),
        &[("Accept", "application/json")],
        None,
        Some(REQUEST_TIMEOUT_MS),
    )
    .await
    .map_err(|_| {
        ConnectorError::new(
            "provider_error",
            "Could not reach Threads to finish the connection.",
        )
    })?;
    let long_payload = long_response.json();
    let long_token = long_payload
        .as_ref()
        .and_then(|value| value.get("access_token"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let Some(long_token) = long_token else {
        return Err(ConnectorError::new(
            "provider_error",
            oauth_error_message(
                long_payload.as_ref(),
                "Could not complete the Threads connection. Please try again.",
            ),
        ));
    };
    if !long_response.ok() {
        return Err(ConnectorError::new(
            "provider_error",
            oauth_error_message(
                long_payload.as_ref(),
                "Could not complete the Threads connection. Please try again.",
            ),
        ));
    }

    let expires_in = long_payload
        .as_ref()
        .and_then(|value| value.get("expires_in"))
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(60.0 * 24.0 * 60.0 * 60.0);
    let expires_at = date_iso_from_ms(now_ms() + expires_in * 1000.0);
    Ok((long_token, expires_at))
}

pub async fn fetch_threads_profile(
    access_token: &str,
) -> Result<(String, String), ConnectorError> {
    let mut url = Url::parse(&format!("{GRAPH_BASE}/v1.0/me"))
        .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    url.query_pairs_mut().append_pair("fields", "id,username");
    let response = http_client::request_with_timeout(
        Method::Get,
        url.as_str(),
        &[
            ("Authorization", &format!("Bearer {access_token}")),
            ("Accept", "application/json"),
        ],
        None,
        Some(REQUEST_TIMEOUT_MS),
    )
    .await
    .map_err(|_| {
        ConnectorError::new(
            "provider_error",
            "Could not reach Threads to load your profile.",
        )
    })?;
    let payload = response.json();
    let id = payload
        .as_ref()
        .and_then(|value| value.get("id"))
        .and_then(|value| {
            value
                .as_str()
                .map(str::to_string)
                .or_else(|| value.as_i64().map(|n| n.to_string()))
        })
        .filter(|value| !value.is_empty());
    if !response.ok() || id.is_none() {
        let code = payload_error_code(payload.as_ref());
        if code == Some(190) || response.status == 401 {
            return Err(ConnectorError::new(
                "token_expired",
                "Threads rejected the connection. Please try connecting again.",
            ));
        }
        return Err(ConnectorError::new(
            "provider_error",
            oauth_error_message(payload.as_ref(), "Could not load your Threads profile."),
        ));
    }
    let username = payload
        .as_ref()
        .and_then(|value| value.get("username"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("threads_user")
        .to_string();
    Ok((id.unwrap_or_default(), username))
}

pub async fn revoke_threads_permissions(access_token: &str) -> bool {
    let Ok(mut url) = Url::parse(&format!("{GRAPH_BASE}/v1.0/me/permissions")) else {
        return false;
    };
    url.query_pairs_mut()
        .append_pair("access_token", access_token);
    match http_client::request_with_timeout(
        Method::Delete,
        url.as_str(),
        &[("Accept", "application/json")],
        None,
        Some(10_000),
    )
    .await
    {
        Ok(response) => response.ok(),
        Err(_) => false,
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

pub fn safe_http_url(value: Option<&Value>) -> Option<String> {
    let value = value?;
    let text = value.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    let parsed = Url::parse(text).ok()?;
    if parsed.scheme() == "https" || parsed.scheme() == "http" {
        Some(parsed.to_string())
    } else {
        None
    }
}

pub fn safe_http_url_str(value: &str) -> Option<String> {
    safe_http_url(Some(&Value::String(value.to_string())))
}

pub fn requires_threads_permalink_resolution(source: &str) -> bool {
    source == "ckelepel_threads" || source == "threads_home_feed"
}

fn is_shortcode_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn shortcode_run(rest: &str) -> Option<&str> {
    let end = rest
        .char_indices()
        .find(|(_, c)| !is_shortcode_char(*c))
        .map(|(idx, _)| idx)
        .unwrap_or(rest.len());
    if end == 0 {
        None
    } else {
        Some(&rest[..end])
    }
}

/// Equivalent of `/\/(?:@[^/]+\/post|t)\/([A-Za-z0-9_-]+)/.exec(pathname)`.
fn match_permalink_path(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    for index in 0..bytes.len() {
        if bytes[index] != b'/' {
            continue;
        }
        let rest = &path[index..];
        if let Some(after_t) = rest.strip_prefix("/t/") {
            if let Some(shortcode) = shortcode_run(after_t) {
                return Some(shortcode.to_string());
            }
        }
        if let Some(after_at) = rest.strip_prefix("/@") {
            let handle_end = after_at.find('/').unwrap_or(after_at.len());
            let handle = &after_at[..handle_end];
            if !handle.is_empty() {
                if let Some(after_post) = after_at[handle_end..].strip_prefix("/post/") {
                    if let Some(shortcode) = shortcode_run(after_post) {
                        return Some(shortcode.to_string());
                    }
                }
            }
        }
    }
    None
}

/// Extracts `{url, shortcode}` from a public Threads permalink.
pub fn threads_post_target_from_permalink(permalink: Option<&str>) -> Option<(String, String)> {
    let safe = safe_http_url_str(permalink?)?;
    let parsed = Url::parse(&safe).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    if !matches!(
        host.as_str(),
        "threads.com" | "www.threads.com" | "threads.net" | "www.threads.net"
    ) {
        return None;
    }
    let shortcode = match_permalink_path(parsed.path())?;
    Some((parsed.to_string(), shortcode))
}

pub fn can_resolve_threads_reply_target_from_permalink(permalink: Option<&str>) -> bool {
    threads_post_target_from_permalink(permalink).is_some()
}

pub fn is_threads_reply_target(source: &str, external_post_id: &str) -> bool {
    if source == "demo" || source == "manual" {
        return false;
    }
    if requires_threads_permalink_resolution(source) {
        return !external_post_id.trim().is_empty();
    }
    let trimmed = external_post_id.trim();
    !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit())
}

/// Returns the Graph API `reply_to_id` media ID for a stored post when it can
/// be determined without a network call. Sources that need permalink
/// resolution return None here.
pub fn direct_reply_target_id(source: &str, external_post_id: &str) -> Option<String> {
    if requires_threads_permalink_resolution(source) {
        return None;
    }
    let trimmed = external_post_id.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Media ID extraction and resolution
// ---------------------------------------------------------------------------

fn is_media_id(value: &str) -> bool {
    (10..=25).contains(&value.len()) && value.chars().all(|c| c.is_ascii_digit())
}

fn find_media_id_in_json_value(value: &Value, shortcode: &str) -> Option<String> {
    match value {
        Value::Array(items) => items
            .iter()
            .find_map(|item| find_media_id_in_json_value(item, shortcode)),
        Value::Object(map) => {
            if map.get("code").and_then(Value::as_str) == Some(shortcode) {
                if let Some(fbid) = map.get("fbid").and_then(Value::as_str) {
                    if is_media_id(fbid) {
                        return Some(fbid.to_string());
                    }
                }
            }
            map.values()
                .find_map(|child| find_media_id_in_json_value(child, shortcode))
        }
        _ => None,
    }
}

fn find_media_id_in_json_script(html: &str, shortcode: &str) -> Option<String> {
    let encoded = serde_json::to_string(shortcode).ok()?;
    let marker = format!("\"code\":{encoded}");
    let mut search_from = 0usize;
    while let Some(relative) = html[search_from..].find(&marker) {
        let index = search_from + relative;
        if let Some(script_start) = html[..index].rfind("<script") {
            if let Some(open_rel) = html[script_start..].find('>') {
                let open_end = script_start + open_rel;
                if let Some(close_rel) = html[open_end..].find("</script>") {
                    let script_end = open_end + close_rel;
                    if script_end > index {
                        let body = &html[open_end + 1..script_end];
                        if let Ok(parsed) = serde_json::from_str::<Value>(body.trim()) {
                            if let Some(found) = find_media_id_in_json_value(&parsed, shortcode) {
                                return Some(found);
                            }
                        }
                    }
                }
            }
        }
        search_from = index + marker.len();
        if search_from >= html.len() {
            break;
        }
    }
    None
}

fn find_fbid_in_segment(segment: &str) -> Option<String> {
    let mut from = 0usize;
    while let Some(rel) = segment[from..].find("\"fbid\":") {
        let pos = from + rel + "\"fbid\":".len();
        let rest = &segment[pos..];
        let mut chars = rest.chars().peekable();
        if chars.peek() == Some(&'"') {
            chars.next();
        }
        let mut digits = String::new();
        for ch in chars {
            if ch.is_ascii_digit() {
                digits.push(ch);
                if digits.len() == 25 {
                    break;
                }
            } else {
                break;
            }
        }
        if digits.len() >= 10 {
            let tail = digits
                .encode_utf16()
                .skip(25)
                .collect::<Vec<u16>>();
            let _ = tail;
            return Some(digits);
        }
        from = pos;
        if from >= segment.len() {
            break;
        }
    }
    None
}

pub fn extract_threads_media_id_from_html(html: &str, shortcode: &str) -> Option<String> {
    if let Some(found) = find_media_id_in_json_script(html, shortcode) {
        return Some(found);
    }
    let encoded = serde_json::to_string(shortcode).ok()?;
    let marker = format!("\"code\":{encoded}");
    let mut search_from = 0usize;
    while let Some(relative) = html[search_from..].find(&marker) {
        let index = search_from + relative;
        let start = index + marker.len();
        let next_marker = html[start..].find("\"code\":").map(|value| start + value);
        let max_end = html.len().min(start + 50_000);
        let end = next_marker.map(|next| next.min(max_end)).unwrap_or(max_end);
        if start < end {
            if let Some(found) = find_fbid_in_segment(&html[start..end]) {
                return Some(found);
            }
        }
        search_from = start;
        if search_from >= html.len() {
            break;
        }
    }
    None
}

fn threads_page_headers(accept_language: &str) -> Vec<(&'static str, String)> {
    vec![
        (
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8".to_string(),
        ),
        ("Accept-Language", accept_language.to_string()),
        ("Cache-Control", "no-cache".to_string()),
        ("Pragma", "no-cache".to_string()),
        ("Sec-Fetch-Dest", "document".to_string()),
        ("Sec-Fetch-Mode", "navigate".to_string()),
        ("Sec-Fetch-Site", "none".to_string()),
        ("Sec-Fetch-User", "?1".to_string()),
        ("Upgrade-Insecure-Requests", "1".to_string()),
        (
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".to_string(),
        ),
    ]
}

pub async fn resolve_threads_reply_target_id(
    source: &str,
    external_post_id: &str,
    permalink: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<String, ConnectorError> {
    if !requires_threads_permalink_resolution(source) {
        return Ok(external_post_id.to_string());
    }
    let Some((target_url, shortcode)) = threads_post_target_from_permalink(permalink) else {
        return Err(ConnectorError::permanent(
            "provider_error",
            "This Threads post is missing a valid public permalink, so its Threads media ID could not be resolved. Copy the reply and post it yourself.",
        ));
    };
    let timeout_ms = timeout_ms.unwrap_or(15_000).max(1) as f64;
    let attempts = 3usize;
    let retry_delay_ms = 400u64;
    let overall_deadline = now_ms() + timeout_ms;

    let header_store = threads_page_headers("en-US,en;q=0.9");
    let headers: Vec<(&str, &str)> = header_store
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();

    let wait_before_retry = |attempt_index: usize| -> bool {
        let remaining = overall_deadline - now_ms();
        if remaining <= 0.0 {
            return false;
        }
        let delay = remaining.min((retry_delay_ms as f64) * (attempt_index as f64 + 1.0));
        delay > 0.0
    };

    let mut last_error: Option<ConnectorError> = None;
    for attempt in 0..attempts {
        let remaining = overall_deadline - now_ms();
        if remaining <= 0.0 {
            break;
        }
        let attempt_timeout = remaining.min(8_000.0).max(1.0) as u32;
        let response = match http_client::request_with_timeout(
            Method::Get,
            &target_url,
            &headers,
            None,
            Some(attempt_timeout),
        )
        .await
        {
            Ok(response) => response,
            Err(error) => {
                let timed_out = error == "timeout";
                last_error = Some(if timed_out {
                    ConnectorError::new(
                        "timeout",
                        "Threads took too long to verify this post. Please try again.",
                    )
                } else {
                    ConnectorError::new(
                        "provider_error",
                        "Could not reach Threads to verify this post. Please try again.",
                    )
                });
                if attempt + 1 < attempts && wait_before_retry(attempt) {
                    let remaining_after = overall_deadline - now_ms();
                    let delay = remaining_after.min((retry_delay_ms as f64) * (attempt as f64 + 1.0));
                    if delay > 0.0 {
                        http_client::sleep_ms(delay as u64).await;
                    }
                    continue;
                }
                return Err(last_error.take().unwrap_or_else(|| {
                    ConnectorError::new(
                        "provider_error",
                        "Could not reach Threads to verify this post. Please try again.",
                    )
                }));
            }
        };

        if !response.ok() {
            let status = response.status;
            let transient = status == 429 || status == 408 || status >= 500;
            last_error = Some(if status == 429 {
                ConnectorError::new(
                    "rate_limited",
                    "Threads rate limit reached. Wait a few minutes before sending again.",
                )
            } else {
                let mut error = ConnectorError::new(
                    "provider_error",
                    format!(
                        "Threads could not verify this post (HTTP {status}). Please try again."
                    ),
                );
                error.permanent = !transient;
                error
            });
            if transient && attempt + 1 < attempts && wait_before_retry(attempt) {
                let remaining_after = overall_deadline - now_ms();
                let delay = remaining_after.min((retry_delay_ms as f64) * (attempt as f64 + 1.0));
                if delay > 0.0 {
                    http_client::sleep_ms(delay as u64).await;
                }
                continue;
            }
            return Err(last_error.take().unwrap_or_else(|| {
                ConnectorError::new(
                    "provider_error",
                    format!("Threads could not verify this post (HTTP {status}). Please try again."),
                )
            }));
        }

        if let Some(media_id) = extract_threads_media_id_from_html(&response.body, &shortcode) {
            return Ok(media_id);
        }
        last_error = Some(ConnectorError::permanent(
            "provider_error",
            "Threads did not return a media ID for this post. Copy the reply and post it yourself.",
        ));
        if attempt + 1 < attempts && wait_before_retry(attempt) {
            let remaining_after = overall_deadline - now_ms();
            let delay = remaining_after.min((retry_delay_ms as f64) * (attempt as f64 + 1.0));
            if delay > 0.0 {
                http_client::sleep_ms(delay as u64).await;
            }
            continue;
        }
        return Err(last_error.take().unwrap_or_else(|| {
            ConnectorError::permanent(
                "provider_error",
                "Threads did not return a media ID for this post. Copy the reply and post it yourself.",
            )
        }));
    }
    Err(last_error.unwrap_or_else(|| {
        ConnectorError::new(
            "timeout",
            "Threads took too long to verify this post. Please try again.",
        )
    }))
}

// ---------------------------------------------------------------------------
// Publish reply
// ---------------------------------------------------------------------------

fn is_container_not_ready(payload: Option<&Value>) -> bool {
    let Some(payload) = payload else {
        return false;
    };
    let error = payload.get("error");
    let code = error
        .and_then(|value| value.get("code"))
        .and_then(Value::as_i64)
        .or_else(|| payload.get("code").and_then(Value::as_i64));
    let subcode = error
        .and_then(|value| value.get("error_subcode"))
        .and_then(Value::as_i64);
    let message = payload_message(Some(payload))
        .unwrap_or_default()
        .to_lowercase();
    code == Some(24)
        || subcode == Some(CONTAINER_NOT_READY_SUBCODE)
        || message.contains("requested resource does not exist")
        || message.contains("not ready")
        || message.contains("try again in a few seconds")
}

async fn post_graph_form(
    path: &str,
    access_token: &str,
    params: &[(&str, &str)],
    retry_container_not_ready: bool,
    retry_delays_ms: Option<&[u64]>,
    deadline_at: Option<f64>,
) -> Result<Value, ConnectorError> {
    let owned_delays: Vec<u64> = if retry_container_not_ready {
        retry_delays_ms
            .map(|values| values.to_vec())
            .unwrap_or_else(|| PUBLISH_RETRY_DELAYS_MS.to_vec())
    } else {
        Vec::new()
    };
    let url = format!("{GRAPH_BASE}{path}");
    let authorization = format!("Bearer {access_token}");
    let body = form_encode(params);
    let mut attempt = 0usize;
    loop {
        let remaining_ms = match deadline_at {
            Some(deadline) => (deadline - now_ms()).min(REQUEST_TIMEOUT_MS as f64),
            None => REQUEST_TIMEOUT_MS as f64,
        };
        if remaining_ms <= 0.0 {
            return Err(ConnectorError::new(
                "timeout",
                "Threads took too long to respond. Please try again.",
            ));
        }
        let response = match http_client::request_with_timeout(
            Method::Post,
            &url,
            &[
                ("Authorization", &authorization),
                ("Accept", "application/json"),
                ("Content-Type", "application/x-www-form-urlencoded"),
            ],
            Some(body.clone()),
            Some(remaining_ms.max(1.0) as u32),
        )
        .await
        {
            Ok(response) => response,
            Err(error) => {
                if error == "timeout" {
                    return Err(ConnectorError::new(
                        "timeout",
                        "Threads took too long to respond. Please try again.",
                    ));
                }
                return Err(ConnectorError::new(
                    "provider_error",
                    "Could not reach Threads. Check your connection and try again.",
                ));
            }
        };
        let payload = response.json();
        let failed = !response.ok() || payload_has_error(payload.as_ref());
        if !failed {
            return Ok(payload.unwrap_or_else(|| json!({})));
        }
        if retry_container_not_ready && is_container_not_ready(payload.as_ref()) {
            if attempt < owned_delays.len() {
                let delay = owned_delays[attempt];
                if let Some(deadline) = deadline_at {
                    if now_ms() + delay as f64 >= deadline {
                        return Err(ConnectorError::new(
                            "timeout",
                            "Threads took too long to prepare this reply. Please try again in a few seconds.",
                        ));
                    }
                }
                http_client::sleep_ms(delay).await;
                attempt += 1;
                continue;
            }
            return Err(ConnectorError::new(
                "provider_error",
                "Threads took too long to prepare this reply. Please try again in a few seconds.",
            ));
        }
        return Err(classify_threads_error(
            response.status,
            payload.as_ref(),
            ThreadsErrorAction::Publish,
        ));
    }
}

pub async fn publish_threads_reply_with_delays(
    threads_user_id: &str,
    access_token: &str,
    text: &str,
    reply_to_id: &str,
    retry_delays_ms: Option<&[u64]>,
    deadline_at: Option<f64>,
) -> Result<String, ConnectorError> {
    let user_id = encode_component(threads_user_id);
    let container = post_graph_form(
        &format!("/v1.0/{user_id}/threads"),
        access_token,
        &[
            ("media_type", "TEXT"),
            ("text", text),
            ("reply_to_id", reply_to_id),
        ],
        false,
        None,
        deadline_at,
    )
    .await?;
    let creation_id = container
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if creation_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not return a draft id for this reply. Please try again.",
        ));
    }
    let published = post_graph_form(
        &format!("/v1.0/{user_id}/threads_publish"),
        access_token,
        &[("creation_id", &creation_id)],
        true,
        retry_delays_ms,
        deadline_at,
    )
    .await?;
    let remote_reply_id = published
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if remote_reply_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not confirm the published reply. Check your Threads profile before trying again.",
        ));
    }
    Ok(remote_reply_id)
}

pub async fn publish_threads_reply(
    threads_user_id: &str,
    access_token: &str,
    text: &str,
    reply_to_id: &str,
    deadline_at: Option<f64>,
) -> Result<String, ConnectorError> {
    publish_threads_reply_with_delays(
        threads_user_id,
        access_token,
        text,
        reply_to_id,
        None,
        deadline_at,
    )
    .await
}

/// Publishes a Threads post with an attached image.
///
/// Flow: create an IMAGE media container from a public image URL, poll the
/// container until Threads finishes processing it, then publish with the
/// caption text.
pub async fn publish_threads_post_with_image(
    threads_user_id: &str,
    access_token: &str,
    text: &str,
    image_url: &str,
    deadline_at: Option<f64>,
) -> Result<String, ConnectorError> {
    let user_id = encode_component(threads_user_id);
    let image_url = image_url.trim();
    if image_url.is_empty() || !image_url.starts_with("https://") {
        return Err(ConnectorError::new(
            "invalid_request",
            "The image URL is missing or invalid. Regenerate the image and try again.",
        ));
    }
    let container = post_graph_form(
        &format!("/v1.0/{user_id}/threads"),
        access_token,
        &[
            ("media_type", "IMAGE"),
            ("image_url", image_url),
            ("text", text),
        ],
        false,
        None,
        deadline_at,
    )
    .await?;
    let creation_id = container
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if creation_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not return a draft id for this image post. Please try again.",
        ));
    }
    wait_for_image_container(&user_id, access_token, &creation_id, deadline_at).await?;
    let published = post_graph_form(
        &format!("/v1.0/{user_id}/threads_publish"),
        access_token,
        &[("creation_id", &creation_id)],
        true,
        None,
        deadline_at,
    )
    .await?;
    let remote_post_id = published
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if remote_post_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not confirm the published image post. Check your Threads profile before trying again.",
        ));
    }
    Ok(remote_post_id)
}

/// Polls an IMAGE container until Threads reports it finished processing.
async fn wait_for_image_container(
    user_id: &str,
    access_token: &str,
    creation_id: &str,
    deadline_at: Option<f64>,
) -> Result<(), ConnectorError> {
    // Threads needs a moment to download and process the image.
    http_client::sleep_ms(1_500).await;
    loop {
        if let Some(deadline) = deadline_at {
            if now_ms() >= deadline {
                return Err(ConnectorError::new(
                    "timeout",
                    "Threads took too long to prepare the image. Please try again.",
                ));
            }
        }
        let mut url = Url::parse(&format!(
            "{GRAPH_BASE}/v1.0/{}",
            encode_component(user_id)
        ))
        .map_err(|_| {
            ConnectorError::new(
                "provider_error",
                "Could not reach Threads. Check your connection and try again.",
            )
        })?;
        url.query_pairs_mut()
            .append_pair("fields", "status")
            .append_pair("ids", creation_id);
        let response = http_client::request_with_timeout(
            Method::Get,
            url.as_str(),
            &[
                ("Authorization", &format!("Bearer {access_token}")),
                ("Accept", "application/json"),
            ],
            None,
            Some(10_000),
        )
        .await
        .map_err(|error| {
            if error == "timeout" {
                ConnectorError::new(
                    "timeout",
                    "Threads took too long to prepare the image. Please try again.",
                )
            } else {
                ConnectorError::new(
                    "provider_error",
                    "Could not reach Threads. Check your connection and try again.",
                )
            }
        })?;
        let payload = response.json();
        if !response.ok() {
            return Err(classify_threads_error(
                response.status,
                payload.as_ref(),
                ThreadsErrorAction::Content,
            ));
        }
        // The status endpoint returns {"data":[{"status":"FINISHED","id":"..."}]}
        // when queried with `ids`; accept a top-level `status` too for safety.
        let status = payload
            .as_ref()
            .and_then(|value| {
                value
                    .get("data")
                    .and_then(Value::as_array)
                    .and_then(|items| items.first())
                    .and_then(|item| item.get("status"))
                    .and_then(Value::as_str)
                    .or_else(|| value.get("status").and_then(Value::as_str))
            })
            .unwrap_or("")
            .to_uppercase();
        match status.as_str() {
            "FINISHED" => return Ok(()),
            "IN_PROGRESS" => {}
            "" => {
                return Err(ConnectorError::new(
                    "invalid_response",
                    "Threads did not report the image status. Please try again.",
                ))
            }
            _ => {
                return Err(ConnectorError::new(
                    "provider_error",
                    "Threads could not process the image. Try regenerating it and publish again.",
                ))
            }
        }
        http_client::sleep_ms(2_000).await;
    }
}

// ---------------------------------------------------------------------------
// Conversation check
// ---------------------------------------------------------------------------

pub fn normalize_threads_username(value: &str) -> String {
    value.trim().trim_start_matches('@').to_lowercase()
}

pub async fn has_own_threads_reply_in_conversation_with(
    media_id: &str,
    access_token: &str,
    username: Option<&str>,
    deadline_at: Option<f64>,
    page_limit: Option<i64>,
    max_pages: Option<usize>,
) -> Result<bool, ConnectorError> {
    let media_id = media_id.trim();
    if media_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_request",
            "This post is missing a Threads media ID, so its replies could not be checked.",
        ));
    }
    let target_username = normalize_threads_username(username.unwrap_or(""));
    let page_limit = page_limit.unwrap_or(50).clamp(1, 100);
    let max_pages = max_pages.unwrap_or(4).max(1);
    let mut seen_cursors: Vec<String> = Vec::new();
    let mut after: Option<String> = None;
    let authorization = format!("Bearer {access_token}");

    for _ in 0..max_pages {
        let remaining = match deadline_at {
            Some(deadline) => (deadline - now_ms()).min(REQUEST_TIMEOUT_MS as f64),
            None => REQUEST_TIMEOUT_MS as f64,
        };
        if remaining <= 0.0 {
            return Err(ConnectorError::new(
                "timeout",
                "Threads took too long to check this post's replies. Please try again.",
            ));
        }
        let mut url = Url::parse(&format!(
            "{GRAPH_BASE}/v1.0/{}/conversation",
            encode_component(media_id)
        ))
        .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("fields", "id,username,is_reply,is_reply_owned_by_me");
            pairs.append_pair("reverse", "true");
            pairs.append_pair("limit", &page_limit.to_string());
            if let Some(after) = &after {
                pairs.append_pair("after", after);
            }
        }
        let response = match http_client::request_with_timeout(
            Method::Get,
            url.as_str(),
            &[
                ("Authorization", &authorization),
                ("Accept", "application/json"),
            ],
            None,
            Some(remaining.max(1.0) as u32),
        )
        .await
        {
            Ok(response) => response,
            Err(error) => {
                if error == "timeout" {
                    return Err(ConnectorError::new(
                        "timeout",
                        "Threads took too long to check this post's replies. Please try again.",
                    ));
                }
                return Err(ConnectorError::new(
                    "provider_error",
                    "Could not reach Threads to check this post's replies. Please try again.",
                ));
            }
        };
        let payload = response.json();
        if !response.ok() || payload_has_error(payload.as_ref()) {
            return Err(classify_threads_error(
                response.status,
                payload.as_ref(),
                ThreadsErrorAction::Replies,
            ));
        }
        let rows = payload
            .as_ref()
            .and_then(|value| value.get("data"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for row in &rows {
            let Some(item) = row.as_object() else {
                continue;
            };
            if item.get("is_reply_owned_by_me").and_then(Value::as_bool) == Some(true) {
                return Ok(true);
            }
            if !target_username.is_empty() {
                let row_username = item
                    .get("username")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if normalize_threads_username(row_username) == target_username {
                    return Ok(true);
                }
            }
        }
        let next_cursor = payload
            .as_ref()
            .and_then(|value| value.get("paging"))
            .and_then(|value| value.get("cursors"))
            .and_then(|value| value.get("after"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let Some(next_cursor) = next_cursor else {
            break;
        };
        if rows.is_empty() || seen_cursors.contains(&next_cursor) {
            break;
        }
        seen_cursors.push(next_cursor.clone());
        after = Some(next_cursor);
    }
    Ok(false)
}

pub async fn has_own_threads_reply_in_conversation(
    media_id: &str,
    access_token: &str,
    username: Option<&str>,
    deadline_at: Option<f64>,
) -> Result<bool, ConnectorError> {
    has_own_threads_reply_in_conversation_with(
        media_id,
        access_token,
        username,
        deadline_at,
        None,
        None,
    )
    .await
}

// ---------------------------------------------------------------------------
// Keyword search connector
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ConnectorPost {
    pub external_post_id: String,
    pub author_identifier: Option<String>,
    pub content: String,
    pub permalink: Option<String>,
    pub published_at: Option<String>,
    pub retrieved_at: String,
    pub community_id: Option<String>,
    pub engagement: Option<serde_json::Value>,
}

impl ConnectorPost {
    pub fn new(external_post_id: String, content: String, retrieved_at: String) -> Self {
        Self {
            external_post_id,
            author_identifier: None,
            content,
            permalink: None,
            published_at: None,
            retrieved_at,
            community_id: None,
            engagement: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorDiagnostic {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct ConnectorSearchResult {
    pub posts: Vec<ConnectorPost>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
    pub note: Option<String>,
    pub diagnostics: Vec<ConnectorDiagnostic>,
}

pub fn to_unix_seconds(date: &str, end_of_day: bool) -> Option<i64> {
    use chrono::{FixedOffset, NaiveDate, TimeZone};
    let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let naive = if end_of_day {
        parsed.and_hms_milli_opt(23, 59, 59, 999)?
    } else {
        parsed.and_hms_milli_opt(0, 0, 0, 0)?
    };
    let offset = FixedOffset::east_opt(7 * 3600)?;
    offset
        .from_local_datetime(&naive)
        .single()
        .map(|dt| dt.timestamp())
}

async fn search_one_keyword(
    keyword: &str,
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    deadline_at: Option<f64>,
    access_token: &str,
) -> Result<Vec<Value>, ConnectorError> {
    let clamped_limit = limit.clamp(1, 100);
    let mut params: Vec<(String, String)> = vec![
        ("q".to_string(), keyword.to_string()),
        ("search_type".to_string(), "RECENT".to_string()),
        ("search_mode".to_string(), "KEYWORD".to_string()),
        ("limit".to_string(), clamped_limit.to_string()),
        ("fields".to_string(), KEYWORD_SEARCH_FIELDS.to_string()),
    ];
    if let Some(from) = date_from {
        if let Some(value) = to_unix_seconds(from, false) {
            params.push(("since".to_string(), value.to_string()));
        }
    }
    if let Some(to) = date_to {
        if let Some(value) = to_unix_seconds(to, true) {
            // Meta rejects `until` timestamps later than its current clock,
            // which happens when the range ends today (WIB end of day is future).
            let now_seconds = (now_ms() / 1000.0).floor() as i64;
            params.push(("until".to_string(), value.min(now_seconds).to_string()));
        }
    }
    let param_refs: Vec<(&str, &str)> = params
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let query = encode_query_pairs(&param_refs);
    let url = format!("{GRAPH_BASE}/v1.0/keyword_search?{query}");

    let remaining_ms = match deadline_at {
        Some(deadline) => (deadline - now_ms()).min(REQUEST_TIMEOUT_MS as f64),
        None => REQUEST_TIMEOUT_MS as f64,
    };
    if remaining_ms <= 0.0 {
        return Err(ConnectorError::new(
            "timeout",
            "Threads took too long to respond. Please try again.",
        ));
    }
    let authorization = format!("Bearer {access_token}");
    let response = http_client::request_with_timeout(
        Method::Get,
        &url,
        &[
            ("Authorization", &authorization),
            ("Accept", "application/json"),
        ],
        None,
        Some(remaining_ms.max(1.0) as u32),
    )
    .await
    .map_err(|error| {
        if error == "timeout" {
            ConnectorError::new(
                "timeout",
                "Threads took too long to respond. Please try again.",
            )
        } else {
            ConnectorError::new(
                "provider_error",
                "Could not reach Threads. Check your connection and try again.",
            )
        }
    })?;
    let payload = response.json();
    if !response.ok() || payload_has_error(payload.as_ref()) {
        return Err(classify_threads_error(
            response.status,
            payload.as_ref(),
            ThreadsErrorAction::Search,
        ));
    }
    Ok(payload
        .as_ref()
        .and_then(|value| value.get("data"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub fn dedupe_connector_posts(posts: Vec<ConnectorPost>) -> (Vec<ConnectorPost>, usize) {
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::new();
    let mut duplicates = 0usize;
    for post in posts {
        if seen.insert(post.external_post_id.clone()) {
            unique.push(post);
        } else {
            duplicates += 1;
        }
    }
    (unique, duplicates)
}

#[allow(clippy::too_many_arguments)]
pub async fn search_threads(
    env: &Env,
    access_token: &str,
    keywords: &[String],
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
    deadline_at: Option<f64>,
) -> Result<ConnectorSearchResult, ConnectorError> {
    if access_token.trim().is_empty() {
        return Err(ConnectorError::new(
            "not_connected",
            "Connect your Threads account in Settings before searching Threads.",
        ));
    }
    let keywords: Vec<String> = keywords
        .iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();
    if keywords.is_empty() {
        return Err(ConnectorError::new(
            "provider_error",
            "Enter at least one keyword to search Threads.",
        ));
    }
    if !is_threads_configured(env) {
        return Err(ConnectorError::new(
            "not_configured",
            "Threads account connection is unavailable right now. Use Live Threads search instead.",
        ));
    }
    let retrieved_at = now_iso();
    let language_active = language
        .map(|value| !value.is_empty() && value != "all")
        .unwrap_or(false);
    let per_keyword_limit = (if language_active { limit * 2 } else { limit }).clamp(1, 100);
    let mut collected: Vec<ConnectorPost> = Vec::new();
    let mut diagnostics: Vec<ConnectorDiagnostic> = Vec::new();

    for keyword in &keywords {
        if let Some(deadline) = deadline_at {
            if now_ms() >= deadline {
                if !collected.is_empty() {
                    break;
                }
                return Err(ConnectorError::new(
                    "timeout",
                    "Threads took too long to respond. Please try again.",
                ));
            }
        }
        let rows = search_one_keyword(
            keyword,
            per_keyword_limit,
            date_from,
            date_to,
            deadline_at,
            access_token,
        )
        .await?;
        for (index, row) in rows.iter().enumerate() {
            let Some(object) = row.as_object() else {
                diagnostics.push(ConnectorDiagnostic {
                    code: "malformed_record".into(),
                    message: "Skipped a Threads record that was not an object.".into(),
                    index: Some(index as i64),
                });
                continue;
            };
            let id = object
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let text = object
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let (Some(id), Some(text)) = (id, text) else {
                diagnostics.push(ConnectorDiagnostic {
                    code: "malformed_record".into(),
                    message: "Skipped a Threads record missing a required id or text field.".into(),
                    index: Some(index as i64),
                });
                continue;
            };
            let timestamp = object
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(http_client::parse_time_ms)
                .map(date_iso_from_ms);
            let permalink = safe_http_url(object.get("permalink"));
            let username = object
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            collected.push(ConnectorPost {
                external_post_id: id.to_string(),
                author_identifier: username,
                content: text.to_string(),
                permalink,
                published_at: timestamp,
                retrieved_at: retrieved_at.clone(),
                community_id: None,
                engagement: None,
            });
        }
    }

    let (mut posts, duplicates) = dedupe_connector_posts(collected);
    if duplicates > 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "duplicate_record".into(),
            message: format!(
                "Merged {duplicates} duplicate Threads record{}.",
                if duplicates == 1 { "" } else { "s" }
            ),
            index: None,
        });
    }
    posts.retain(|post| crate::post_language::matches_post_language(&post.content, language));
    posts.sort_by(|a, b| {
        let left = a.published_at.clone().unwrap_or_default();
        let right = b.published_at.clone().unwrap_or_default();
        right.cmp(&left)
    });
    let filtered_count = posts.len();
    posts.truncate(limit.max(0) as usize);
    let has_more = filtered_count > posts.len();
    let note = if posts.is_empty() {
        Some(if language_active {
            "Threads returned no matching posts in the selected language. Try another language, broader keywords, or a wider date range.".to_string()
        } else {
            "Threads returned no matching posts. Try broader keywords or a wider date range."
                .to_string()
        })
    } else {
        None
    };
    if diagnostics.len() > 20 {
        diagnostics.truncate(20);
    }
    Ok(ConnectorSearchResult {
        posts,
        has_more,
        next_cursor: None,
        note,
        diagnostics,
    })
}

// Silence unused import warning if json macro is only needed in some builds.
#[allow(dead_code)]
fn _json_marker() -> Value {
    json!({})
}

// ---------------------------------------------------------------------------
// Content automation Graph API helpers (trends, top-level publish, insights, delete)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendingTopic {
    pub title: String,
    pub description: String,
    pub trend_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsPostMetrics {
    pub views: i64,
    pub likes: i64,
    pub replies: i64,
    pub reposts: i64,
    pub quotes: i64,
    pub shares: i64,
}

impl ThreadsPostMetrics {
    pub fn engagement(&self) -> i64 {
        self.likes + self.replies + self.reposts + self.quotes + self.shares
    }
}

/// App access token format documented by Meta for Trending Topics.
pub fn threads_app_access_token(env: &Env) -> Option<String> {
    let config = get_threads_config(env);
    match (config.app_id, config.app_secret) {
        (Some(app_id), Some(app_secret)) => Some(format!("TH|{app_id}|{app_secret}")),
        _ => None,
    }
}

fn parse_metric_value(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|n| n.round() as i64))
            .unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse::<i64>().unwrap_or(0),
        Some(Value::Object(object)) => parse_metric_value(object.get("value")),
        _ => 0,
    }
}

fn parse_trending_payload(payload: &Value) -> Vec<TrendingTopic> {
    let items = payload
        .get("trends")
        .and_then(Value::as_array)
        .or_else(|| payload.get("data").and_then(Value::as_array));
    let Some(items) = items else {
        return Vec::new();
    };
    let mut topics = Vec::new();
    for item in items {
        let title = item
            .get("title")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if title.is_empty() {
            continue;
        }
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let trend_id = item
            .get("trend_id")
            .or_else(|| item.get("id"))
            .and_then(|value| {
                value
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| value.as_i64().map(|n| n.to_string()))
            })
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        topics.push(TrendingTopic {
            title: title.chars().take(160).collect(),
            description: description.chars().take(400).collect(),
            trend_id,
        });
        if topics.len() >= 25 {
            break;
        }
    }
    topics
}

pub async fn fetch_threads_trending_topics(
    env: &Env,
    region: &str,
) -> Result<Vec<TrendingTopic>, ConnectorError> {
    let Some(app_token) = threads_app_access_token(env) else {
        return Err(ConnectorError::new(
            "not_configured",
            "Threads Trending Topics is not configured.",
        ));
    };
    let region = region.trim().to_uppercase();
    let mut url = Url::parse(&format!("{GRAPH_BASE}/v1.0/trending_topics"))
        .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("country_code", &region);
        pairs.append_pair("access_token", &app_token);
    }
    let response = http_client::request_with_timeout(
        Method::Get,
        url.as_str(),
        &[("Accept", "application/json")],
        None,
        Some(REQUEST_TIMEOUT_MS),
    )
    .await
    .map_err(|error| {
        if error == "timeout" {
            ConnectorError::new(
                "timeout",
                "Threads Trending Topics took too long to respond.",
            )
        } else {
            ConnectorError::new(
                "provider_error",
                "Could not reach Threads Trending Topics right now.",
            )
        }
    })?;
    let payload = response.json();
    if !response.ok() || payload_has_error(payload.as_ref()) {
        if response.status == 403
            || matches!(
                payload_error_code(payload.as_ref()),
                Some(10 | 200)
            )
        {
            return Err(ConnectorError::new(
                "not_authorized",
                "Threads Trending Topics is not available for this app or region. Curated tech topics will be used instead.",
            ));
        }
        return Err(classify_threads_error(
            response.status,
            payload.as_ref(),
            ThreadsErrorAction::Content,
        ));
    }
    Ok(payload
        .as_ref()
        .map(parse_trending_payload)
        .unwrap_or_default())
}

/// Publishes a top-level text post (no reply target) and returns the media id.
pub async fn publish_threads_text_with_delays(
    threads_user_id: &str,
    access_token: &str,
    text: &str,
    retry_delays_ms: Option<&[u64]>,
    deadline_at: Option<f64>,
) -> Result<String, ConnectorError> {
    let user_id = encode_component(threads_user_id);
    let container = post_graph_form(
        &format!("/v1.0/{user_id}/threads"),
        access_token,
        &[("media_type", "TEXT"), ("text", text)],
        false,
        None,
        deadline_at,
    )
    .await?;
    let creation_id = container
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if creation_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not return a post draft id. Please try again.",
        ));
    }
    let published = post_graph_form(
        &format!("/v1.0/{user_id}/threads_publish"),
        access_token,
        &[("creation_id", &creation_id)],
        true,
        retry_delays_ms,
        deadline_at,
    )
    .await?;
    let remote_post_id = published
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if remote_post_id.is_empty() {
        return Err(ConnectorError::new(
            "invalid_response",
            "Threads did not confirm the published post. Check your Threads profile before trying again.",
        ));
    }
    Ok(remote_post_id)
}

pub async fn publish_threads_text(
    threads_user_id: &str,
    access_token: &str,
    text: &str,
    deadline_at: Option<f64>,
) -> Result<String, ConnectorError> {
    publish_threads_text_with_delays(threads_user_id, access_token, text, None, deadline_at).await
}

pub async fn fetch_threads_post_permalink(media_id: &str, access_token: &str) -> Option<String> {
    let mut url = Url::parse(&format!(
        "{GRAPH_BASE}/v1.0/{}",
        encode_component(media_id)
    ))
    .ok()?;
    url.query_pairs_mut().append_pair("fields", "permalink");
    let response = http_client::request_with_timeout(
        Method::Get,
        url.as_str(),
        &[
            ("Authorization", &format!("Bearer {access_token}")),
            ("Accept", "application/json"),
        ],
        None,
        Some(10_000),
    )
    .await
    .ok()?;
    if !response.ok() {
        return None;
    }
    let payload = response.json()?;
    payload
        .get("permalink")
        .and_then(Value::as_str)
        .and_then(|value| safe_http_url_str(value))
}

pub async fn fetch_threads_post_insights(
    media_id: &str,
    access_token: &str,
    deadline_at: Option<f64>,
) -> Result<ThreadsPostMetrics, ConnectorError> {
    let mut url = Url::parse(&format!(
        "{GRAPH_BASE}/v1.0/{}/insights",
        encode_component(media_id)
    ))
    .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    url.query_pairs_mut()
        .append_pair("metric", "views,likes,replies,reposts,quotes,shares");
    let timeout = match deadline_at {
        Some(deadline) => (deadline - now_ms()).max(1.0).min(REQUEST_TIMEOUT_MS as f64) as u32,
        None => REQUEST_TIMEOUT_MS,
    };
    let response = http_client::request_with_timeout(
        Method::Get,
        url.as_str(),
        &[
            ("Authorization", &format!("Bearer {access_token}")),
            ("Accept", "application/json"),
        ],
        None,
        Some(timeout),
    )
    .await
    .map_err(|error| {
        if error == "timeout" {
            ConnectorError::new("timeout", "Threads took too long to load post insights.")
        } else {
            ConnectorError::new("provider_error", "Could not reach Threads for post insights.")
        }
    })?;
    let payload = response.json();
    if !response.ok() || payload_has_error(payload.as_ref()) {
        return Err(classify_threads_error(
            response.status,
            payload.as_ref(),
            ThreadsErrorAction::Content,
        ));
    }
    let mut metrics = ThreadsPostMetrics::default();
    if let Some(Value::Array(items)) = payload.as_ref().and_then(|value| value.get("data")) {
        for item in items {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let metric_value = if let Some(total) = item
                .get("total_value")
                .and_then(|total| total.get("value"))
            {
                parse_metric_value(Some(total))
            } else if let Some(values) = item.get("values").and_then(Value::as_array) {
                values
                    .iter()
                    .map(|entry| parse_metric_value(Some(entry)))
                    .sum::<i64>()
            } else {
                parse_metric_value(item.get("value"))
            };
            match name.as_str() {
                "views" => metrics.views = metric_value,
                "likes" => metrics.likes = metric_value,
                "replies" => metrics.replies = metric_value,
                "reposts" => metrics.reposts = metric_value,
                "quotes" => metrics.quotes = metric_value,
                "shares" => metrics.shares = metric_value,
                _ => {}
            }
        }
    }
    Ok(metrics)
}

pub async fn delete_threads_post(
    media_id: &str,
    access_token: &str,
    deadline_at: Option<f64>,
) -> Result<(), ConnectorError> {
    let mut url = Url::parse(&format!(
        "{GRAPH_BASE}/v1.0/{}",
        encode_component(media_id)
    ))
    .map_err(|error| ConnectorError::new("provider_error", error.to_string()))?;
    url.query_pairs_mut()
        .append_pair("access_token", access_token);
    let timeout = match deadline_at {
        Some(deadline) => (deadline - now_ms()).max(1.0).min(REQUEST_TIMEOUT_MS as f64) as u32,
        None => REQUEST_TIMEOUT_MS,
    };
    let response = http_client::request_with_timeout(
        Method::Delete,
        url.as_str(),
        &[("Accept", "application/json")],
        None,
        Some(timeout),
    )
    .await
    .map_err(|error| {
        if error == "timeout" {
            ConnectorError::new("timeout", "Threads took too long to delete the post.")
        } else {
            ConnectorError::new("provider_error", "Could not reach Threads to delete the post.")
        }
    })?;
    let payload = response.json();
    if response.ok() && !payload_has_error(payload.as_ref()) {
        return Ok(());
    }
    let code = payload_error_code(payload.as_ref());
    let raw_message = payload_message(payload.as_ref()).unwrap_or_default();
    let raw_lower = raw_message.to_lowercase();
    if response.status == 404
        || code == Some(24)
        || raw_lower.contains("does not exist")
        || raw_lower.contains("not found")
    {
        return Ok(());
    }
    if response.status == 429 || matches!(code, Some(4 | 17 | 32 | 613)) {
        return Err(ConnectorError::new(
            "rate_limited",
            "Threads rate limit reached. Wait a few minutes before deleting again.",
        ));
    }
    if code == Some(190) || response.status == 401 {
        return Err(ConnectorError::new(
            "token_expired",
            "Your Threads connection has expired. Reconnect Threads in Settings.",
        ));
    }
    if response.status == 403 || code == Some(10) || code == Some(200) {
        return Err(ConnectorError::new(
            "not_authorized",
            "Your Threads connection is missing permission to delete posts. Reconnect Threads in Settings and approve threads_delete.",
        ));
    }
    Err(ConnectorError::new(
        "provider_error",
        clean_message(
            if raw_message.is_empty() {
                None
            } else {
                Some(raw_message.as_str())
            },
            "Threads could not delete this post right now. Please try again.",
        ),
    ))
}
