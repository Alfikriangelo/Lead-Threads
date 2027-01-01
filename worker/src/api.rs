use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use worker::*;

use crate::routes;

#[derive(Debug)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub status: u16,
}

impl ApiError {
    pub fn new(code: &str, message: impl Into<String>, status: u16) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            status,
        }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new("INVALID_REQUEST", message, 400)
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_ERROR", message, 400)
    }

    pub fn unauthorized() -> Self {
        Self::new("UNAUTHENTICATED", "Sign in to continue.", 401)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new("FORBIDDEN", message, 403)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("NOT_FOUND", message, 404)
    }

    pub fn conflict(code: &str, message: impl Into<String>) -> Self {
        Self::new(code, message, 409)
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        console_error!("[worker] internal error: {}", error);
        Self::new(
            "INTERNAL_ERROR",
            "Something went wrong. Please try again.",
            500,
        )
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut buffer = vec![0u8; len];
    getrandom::getrandom(&mut buffer).expect("secure random source unavailable");
    buffer
}

/// UUID v4-shaped identifier. Kept in the same format as Postgres UUIDs so
/// migrated rows and newly-created rows are interchangeable.
pub fn new_id() -> String {
    let mut bytes = random_bytes(16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub fn random_token() -> String {
    hex::encode(random_bytes(32))
}

const MAX_JS_DATE_MS: f64 = 8.64e15;

fn clipped_epoch_ms(ms: f64) -> Option<i64> {
    if ms.is_finite() && (-MAX_JS_DATE_MS..=MAX_JS_DATE_MS).contains(&ms) {
        Some(ms.trunc() as i64)
    } else {
        None
    }
}

pub fn iso_from_ms(ms: f64) -> Option<String> {
    clipped_epoch_ms(ms)
        .and_then(chrono::DateTime::<chrono::Utc>::from_timestamp_millis)
        .map(|date| {
            use chrono::SecondsFormat;
            date.to_rfc3339_opts(SecondsFormat::Millis, true)
        })
}

pub fn now_iso() -> String {
    use chrono::SecondsFormat;
    chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn date_iso_from_ms(ms: f64) -> String {
    iso_from_ms(ms).unwrap_or_default()
}

pub fn now_ms() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64
}

pub fn wib_date_string_from_ms(ms: f64) -> String {
    let Some(epoch_ms) = clipped_epoch_ms(ms) else {
        return "1970-01-01".to_string();
    };
    let wib_ms = epoch_ms.saturating_add(7 * 3600 * 1000);
    let Some(date) = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(wib_ms) else {
        return "1970-01-01".to_string();
    };
    date.format("%Y-%m-%d").to_string()
}

pub fn random_unit_f64() -> f64 {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).expect("secure random source unavailable");
    let value = u64::from_le_bytes(bytes) >> 11;
    value as f64 / (1u64 << 53) as f64
}

pub fn encode_uri_component(value: &str) -> String {
    use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
    const ENCODE_URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    utf8_percent_encode(value, ENCODE_URI_COMPONENT).to_string()
}

pub fn json_success<T: Serialize>(data: T, status: u16) -> Response {
    let body = json!({ "success": true, "data": data });
    Response::builder()
        .with_status(status)
        .from_json(&body)
        .unwrap_or_else(|_| {
            Response::from_json(&json!({
                "success": false,
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": "Could not encode response.",
                    "requestId": new_id()
                }
            }))
            .expect("static JSON response")
        })
}

pub fn json_error(error: ApiError) -> Response {
    let body = json!({
        "success": false,
        "error": {
            "code": error.code,
            "message": error.message,
            "requestId": new_id()
        }
    });
    Response::builder()
        .with_status(error.status)
        .from_json(&body)
        .unwrap_or_else(|_| Response::error("{\"success\":false}", 500).expect("error response"))
}

pub fn into_response(result: ApiResult<Response>) -> Response {
    match result {
        Ok(response) => response,
        Err(error) => json_error(error),
    }
}

pub async fn read_json<T: DeserializeOwned>(mut req: Request) -> ApiResult<T> {
    let text = req.text().await.map_err(ApiError::internal)?;
    if text.trim().is_empty() {
        return serde_json::from_str("{}")
            .map_err(|_| ApiError::new("INVALID_JSON", "Request body must be valid JSON.", 400));
    }
    serde_json::from_str(&text).map_err(|error| {
        if error.is_data() {
            ApiError::validation(error.to_string())
        } else {
            ApiError::new("INVALID_JSON", "Request body must be valid JSON.", 400)
        }
    })
}

pub fn query_param(req: &Request, key: &str) -> Option<String> {
    let url = req.url().ok()?;
    url.query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn parse_pagination(req: &Request) -> ApiResult<(i64, i64)> {
    let page = match query_param(req, "page") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| ApiError::bad_request("Page must be a number."))?,
        None => 1,
    };
    let limit = match query_param(req, "limit") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| ApiError::bad_request("Limit must be a number."))?,
        None => 20,
    };
    if !(1..=10_000).contains(&page) {
        return Err(ApiError::bad_request("Page must be between 1 and 10000."));
    }
    if !(1..=100).contains(&limit) {
        return Err(ApiError::bad_request("Limit must be between 1 and 100."));
    }
    Ok((page, limit))
}

pub fn header_json(headers: &Headers, name: &str) -> Option<String> {
    headers
        .get(name)
        .ok()
        .flatten()
        .filter(|value| !value.is_empty())
}

fn apply_cors(mut response: Response, origin: Option<&str>, app_origin: Option<&str>) -> Response {
    let allow_origin = match app_origin {
        Some(configured) if !configured.is_empty() => Some(configured.to_string()),
        _ => origin.map(|value| value.to_string()),
    };
    if let Some(allow_origin) = allow_origin {
        let _ = response
            .headers_mut()
            .set("Access-Control-Allow-Origin", &allow_origin);
        let _ = response.headers_mut().set("Vary", "Origin");
        let _ = response
            .headers_mut()
            .set("Access-Control-Allow-Credentials", "true");
        let _ = response.headers_mut().set(
            "Access-Control-Allow-Methods",
            "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        );
        let _ = response.headers_mut().set(
            "Access-Control-Allow-Headers",
            "Content-Type, Accept, X-Requested-With",
        );
        let _ = response
            .headers_mut()
            .set("Access-Control-Max-Age", "86400");
    }
    response
}

pub fn build_router() -> Router<'static, ()> {
    Router::new()
        .get("/", |_, _| {
            Ok(json_success(
                json!({
                    "service": "lead-threads-worker",
                    "status": "ok",
                    "version": env!("CARGO_PKG_VERSION")
                }),
                200,
            ))
        })
        .get_async("/api/health", routes::health::health)
        .get_async("/api/workspace-health", routes::health::workspace_health)
        // Auth
        .post_async("/api/auth/signup", routes::auth::signup)
        .post_async("/api/auth/login", routes::auth::login)
        .post_async("/api/auth/logout", routes::auth::logout)
        .get_async("/api/auth/me", routes::auth::me)
        // Search
        .post_async("/api/search", routes::search::search)
        .get_async("/api/auth/threads", routes::auth_threads::start)
        .get_async(
            "/api/auth/threads/callback",
            routes::auth_threads::callback,
        )
        .get_async("/api/auth/confirm", routes::auth_threads::confirm)
        // Profile
        .patch_async("/api/profile", routes::profile::update)
        .get_async("/api/connection", routes::reads::connection)
        .get_async("/api/learning-profile", routes::reads::learning_profile)
        .get_async("/api/reply-outcomes", routes::reads::reply_outcomes)
        .get_async(
            "/api/search-history/links",
            routes::reads::search_history_links,
        )
        .get_async("/api/schedule/runs", routes::reads::schedule_runs)
        .get_async(
            "/api/automation/sent-replies",
            routes::reads::automation_sent_replies,
        )
        .get_async("/api/automation/events", routes::reads::automation_events)
        .get_async("/api/automation/alerts", routes::reads::automation_alerts)
        .get_async("/api/automation/jobs", routes::reads::automation_jobs)
        .get_async(
            "/api/leads/:id/auto-reply-eligibility",
            routes::reads::lead_auto_reply_eligibility,
        )
        // Dashboard summary
        .get_async("/api/dashboard", routes::dashboard::get)
        // Threads leads
        .get_async("/api/leads", routes::leads::list)
        .post_async("/api/leads", routes::leads::create)
        .get_async("/api/leads/:id", routes::leads::get)
        .patch_async("/api/leads/:id", routes::leads::update)
        .delete_async("/api/leads/:id", routes::leads::delete)
        // Search history
        .post_async(
            "/api/search-history/process",
            routes::search_history::process_next,
        )
        .get_async("/api/search-history", routes::search_history::list)
        .get_async("/api/search-history/:id", routes::search_history::get)
        .delete_async("/api/search-history/:id", routes::search_history::delete)
        .post_async(
            "/api/search-history/:id/process",
            routes::search_history::process,
        )
        .post_async(
            "/api/search-history/:id/analyze",
            routes::search_history::analyze_retry,
        )
        // Local business leads
        .get_async("/api/local-leads", routes::local_leads::list)
        .post_async("/api/local-leads/search", routes::local_leads::search)
        .patch_async("/api/local-leads/:id", routes::local_leads::update)
        .delete_async("/api/local-leads/:id", routes::local_leads::delete)
        // Scheduled search settings
        .get_async("/api/schedule", routes::schedule::get)
        .put_async("/api/schedule", routes::schedule::put)
        .post_async("/api/schedule/run", routes::schedule::run_now)
        // Manual import
        .post_async("/api/import", routes::import::create)
        // Analysis feedback
        .post_async(
            "/api/analysis/:id/feedback",
            routes::analysis::feedback,
        )
        // Replies
        .patch_async("/api/replies/:id", routes::replies::update)
        .post_async("/api/replies/:id/send", routes::replies::send)
        .post_async("/api/replies/:id/outcome", routes::replies::outcome)
        .post_async(
            "/api/leads/:id/reply-suggestion",
            routes::replies::suggestion,
        )
        .post_async("/api/leads/:id/reply", routes::replies::suggestion)
        .post_async("/api/leads/:id/analyze", routes::leads::analyze)
        .post_async(
            "/api/leads/:id/auto-reply",
            routes::auto_reply::retry,
        )
        // Data sources / workspace
        .get_async("/api/data-sources", routes::workspace::data_sources)
        .post_async(
            "/api/data-sources/:source/disconnect",
            routes::workspace::disconnect_source,
        )
        .post_async(
            "/api/connections/threads/disconnect",
            routes::workspace::disconnect_threads_alias,
        )
        .delete_async(
            "/api/workspace/data",
            routes::workspace::delete_workspace,
        )
        // Automation jobs
        .post_async(
            "/api/automation/jobs/:id/retry",
            routes::automation::retry_job,
        )
        // Threads home feed session cookie
        .get_async(
            "/api/data-sources/threads-home-feed/cookie",
            routes::home_feed::get,
        )
        .put_async(
            "/api/data-sources/threads-home-feed/cookie",
            routes::home_feed::put,
        )
        .delete_async(
            "/api/data-sources/threads-home-feed/cookie",
            routes::home_feed::delete,
        )
        // Learning
        .post_async("/api/learning/retrain", routes::learning::retrain)
        // Tech content automation
        .get_async("/api/content/settings", routes::content::get_settings)
        .put_async("/api/content/settings", routes::content::put_settings)
        .get_async("/api/content/dashboard", routes::content::dashboard)
        .get_async("/api/content/posts", routes::content::list_posts)
        .post_async("/api/content/posts/generate", routes::content::generate_draft)
        .post_async("/api/content/generate", routes::content::generate_draft)
        .post_async("/api/content/analyze-topic", routes::content::analyze_topic)
        .post_async("/api/content/generate-angles", routes::content::generate_angles)
        .post_async("/api/content/generate-brief", routes::content::generate_brief)
        .post_async("/api/content/review", routes::content::review_content)
        .post_async("/api/content/revise", routes::content::revise_content)
        .post_async("/api/content/check-duplicate", routes::content::check_duplicate)
        .get_async("/api/content/generations", routes::content::get_generation)
        .get_async("/api/content/history", routes::content::history)
        .get_async("/api/content/insights", routes::content::insights)
        .put_async("/api/content/posts/:id", routes::content::update_post)
        .patch_async("/api/content/posts/:id", routes::content::update_post)
        .post_async("/api/content/posts/:id/approve", routes::content::approve_post)
        .post_async("/api/content/posts/:id/publish", routes::content::publish_post)
        .post_async("/api/content/posts/:id/generate-image", routes::content::generate_post_image)
        .post_async(
            "/api/content/posts/:id/regenerate",
            routes::content::regenerate_post,
        )
        .post_async(
            "/api/content/posts/:id/change-angle",
            routes::content::change_angle,
        )
        .post_async(
            "/api/content/posts/:id/change-hook",
            routes::content::change_hook,
        )
        .delete_async("/api/content/posts/:id", routes::content::delete_post)
        .post_async(
            "/api/content/posts/:id/insights",
            routes::content::refresh_post_insights,
        )
        .get_async("/api/content/trends", routes::content::get_trends)
        .post_async("/api/content/trends/refresh", routes::content::refresh_trends)
        .post_async("/api/content/run", routes::content::run_now)
        .put_async("/api/content/:id", routes::content::update_post)
        .patch_async("/api/content/:id", routes::content::update_post)
        .delete_async("/api/content/:id", routes::content::delete_post)
        .post_async("/api/content/:id/approve", routes::content::approve_post)
        .post_async("/api/content/:id/publish", routes::content::publish_post)
        .post_async(
            "/api/content/:id/regenerate",
            routes::content::regenerate_post,
        )
        .post_async(
            "/api/content/:id/change-angle",
            routes::content::change_angle,
        )
        .post_async("/api/content/:id/change-hook", routes::content::change_hook)
        .post_async(
            "/api/content/:id/insights",
            routes::content::refresh_post_insights,
        )
        // Cron jobs
        .get_async("/api/cron/content", routes::cron::content)
        .post_async("/api/cron/content", routes::cron::content)
        .get_async("/api/cron/learn", routes::cron::learn)
        .post_async("/api/cron/learn", routes::cron::learn)
        .get_async("/api/cron/schedule", routes::cron::schedule)
        .post_async("/api/cron/schedule", routes::cron::schedule)
        .get_async("/api/cron/process", routes::cron::process)
        .post_async("/api/cron/process", routes::cron::process)
}

pub async fn handle(req: Request, env: Env) -> Result<Response> {
    let origin = header_json(req.headers(), "Origin");
    let app_origin = env
        .var("APP_ORIGIN")
        .ok()
        .map(|value| value.to_string());
    let preflight = req.method() == Method::Options;

    let response = if preflight {
        Response::builder().with_status(204).empty()
    } else {
        let mut response = match build_router().run(req, env).await {
            Ok(response) => response,
            Err(error) => json_error(ApiError::internal(error)),
        };
        // Router-level 404/405 responses are plain text; normalize to the API
        // envelope so clients only ever parse one response shape.
        if matches!(response.status_code(), 404 | 405)
            && response
                .headers()
                .get("content-type")
                .ok()
                .flatten()
                .map(|value| value.starts_with("text/plain"))
                .unwrap_or(false)
        {
            let (code, message) = if response.status_code() == 404 {
                ("NOT_FOUND", "Route not found.")
            } else {
                ("METHOD_NOT_ALLOWED", "Method not allowed for this route.")
            };
            response = json_error(ApiError::new(code, message, response.status_code()));
        }
        response
    };

    Ok(apply_cors(response, origin.as_deref(), app_origin.as_deref()))
}

pub fn value_or_null(value: Option<String>) -> Value {
    value.map(Value::String).unwrap_or(Value::Null)
}
