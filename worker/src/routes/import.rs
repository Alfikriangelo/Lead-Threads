use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, now_iso, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::domain::parse_published_time;
use crate::rate_limit;

fn validation(message: impl Into<String>) -> ApiError {
    ApiError::validation(message)
}

fn optional_text(object: &serde_json::Map<String, Value>, key: &str) -> ApiResult<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(validation(format!("Invalid input for {key}."))),
    }
}

fn is_valid_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let year: i32 = match value[0..4].parse() {
        Ok(year) => year,
        Err(_) => return false,
    };
    let month: u32 = match value[5..7].parse() {
        Ok(month) => month,
        Err(_) => return false,
    };
    let day: u32 = match value[8..10].parse() {
        Ok(day) => day,
        Err(_) => return false,
    };
    chrono::NaiveDate::from_ymd_opt(year, month, day).is_some()
}

fn is_valid_http_url(value: &str) -> bool {
    if value.len() > 500 {
        return false;
    }
    match Url::parse(value) {
        Ok(url) => matches!(url.scheme(), "http" | "https"),
        Err(_) => false,
    }
}

pub async fn create(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(create_inner(req, ctx).await))
}

async fn create_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(validation("Please check the form and try again."));
    };

    let content = match object.get("content") {
        Some(Value::String(value)) => value.trim(),
        _ => return Err(validation("Paste at least 10 characters of the post.")),
    };
    let content_len = content.chars().count();
    if content_len < 10 {
        return Err(validation("Paste at least 10 characters of the post."));
    }
    if content_len > 1000 {
        return Err(validation("Keep the imported post under 1,000 characters."));
    }

    let author = optional_text(object, "authorIdentifier")?;
    if let Some(value) = &author {
        if value.chars().count() > 80 {
            return Err(validation("Keep this under 80 characters."));
        }
    }

    let published_raw = optional_text(object, "publishedAt")?;
    let published_at = match published_raw {
        Some(value) => {
            if !is_valid_date(&value) {
                return Err(validation("Enter a valid date (YYYY-MM-DD)."));
            }
            Some(format!("{value}T12:00:00.000Z"))
        }
        None => None,
    };

    let permalink = optional_text(object, "permalink")?;
    if let Some(value) = &permalink {
        if value.chars().count() > 500 {
            return Err(validation("Keep the link under 500 characters."));
        }
        if !is_valid_http_url(value) {
            return Err(validation("Enter a valid http(s) link."));
        }
    }

    if !rate_limit::enforce(&user.id, "import", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let retrieved_at = now_iso();
    let result = crate::lead_service::import_manual_lead(
        &ctx.env,
        &db,
        &user.id,
        content,
        author.as_deref(),
        published_at.as_deref(),
        permalink.as_deref(),
        &retrieved_at,
    )
    .await?;
    let _ = (db::save_fallback_analysis, parse_published_time);
    Ok(json_success(
        json!({
            "leadId": result.lead_id,
            "postId": result.post_id,
            "analysisId": result.analysis_id,
        }),
        201,
    ))
}
