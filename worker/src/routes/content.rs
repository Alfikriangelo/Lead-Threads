use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, query_param, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::content;
use crate::db;
use crate::rate_limit;

fn parse_limit_offset(req: &Request, default_limit: i64, max_limit: i64) -> ApiResult<(i64, i64)> {
    let limit = match query_param(req, "limit") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| ApiError::bad_request("Limit must be a number."))?,
        None => default_limit,
    };
    let offset = match query_param(req, "offset") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| ApiError::bad_request("Offset must be a number."))?,
        None => 0,
    };
    if !(1..=max_limit).contains(&limit) {
        return Err(ApiError::bad_request(format!(
            "Limit must be between 1 and {max_limit}."
        )));
    }
    if offset < 0 {
        return Err(ApiError::bad_request("Offset must be zero or greater."));
    }
    Ok((limit, offset))
}

fn settings_payload(
    schedule: content::ContentSchedule,
    selection: content::SlotSelection,
    connection_status: String,
) -> Value {
    json!({
        "settings": schedule,
        "slotSelection": selection,
        "defaultSlotHours": content::DEFAULT_SLOT_HOURS_WIB,
        "supportedRegions": content::SUPPORTED_TREND_REGIONS,
        "connectionStatus": connection_status,
        "wibTimezone": "Asia/Jakarta (UTC+7)",
        "maxChars": content::CONTENT_MAX_CHARS,
    })
}

pub async fn get_settings(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_settings_inner(req, ctx).await))
}

async fn get_settings_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let schedule = content::get_effective_schedule(&db, &user.id).await?;
    let posts = content::list_posts(&db, &user.id, 200, 0, None).await?;
    let insights = content::list_insights_for_user(&db, &user.id).await?;
    let selection = content::select_slot_hours(&posts, &insights);
    let connection = db::get_connection(&db, &user.id, "threads").await?;
    let connection_status = connection
        .map(|row| row.connection_status)
        .unwrap_or_else(|| "not_connected".to_string());
    Ok(json_success(
        settings_payload(schedule, selection, connection_status),
        200,
    ))
}

pub async fn put_settings(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(put_settings_inner(req, ctx).await))
}

async fn put_settings_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let input = content::validate_settings_body(&body)?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let schedule = content::save_schedule(&db, &user.id, &input).await?;
    let posts = content::list_posts(&db, &user.id, 200, 0, None).await?;
    let insights = content::list_insights_for_user(&db, &user.id).await?;
    let selection = content::select_slot_hours(&posts, &insights);
    let connection = db::get_connection(&db, &user.id, "threads").await?;
    let connection_status = connection
        .map(|row| row.connection_status)
        .unwrap_or_else(|| "not_connected".to_string());
    Ok(json_success(
        settings_payload(schedule, selection, connection_status),
        200,
    ))
}

pub async fn dashboard(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(dashboard_inner(req, ctx).await))
}

async fn dashboard_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::get_dashboard(&ctx.env, &db, &user.id).await?;
    Ok(json_success(payload, 200))
}

pub async fn list_posts(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(list_posts_inner(req, ctx).await))
}

async fn list_posts_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 50, 100)?;
    let status = query_param(&req, "status");
    if let Some(value) = &status {
        if ![
            "generating",
            "draft",
            "needs_review",
            "approved",
            "scheduled",
            "publishing",
            "published",
            "failed",
            "skipped",
            "deleted",
            "archived",
        ]
        .contains(&value.as_str())
        {
            return Err(ApiError::bad_request("Choose a valid content status."));
        }
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let (items, total) =
        content::list_post_views(&db, &user.id, limit, offset, status.as_deref()).await?;
    Ok(json_success(
        json!({ "items": items, "total": total }),
        200,
    ))
}

pub async fn generate_draft(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(generate_draft_inner(req, ctx).await))
}

async fn generate_draft_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-generate", 5, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many content draft requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let request_id = match body.get("requestId") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 128 {
                return Err(ApiError::validation(
                    "requestId must be 1 to 128 characters.",
                ));
            }
            Some(trimmed.to_string())
        }
        Some(_) => return Err(ApiError::validation("requestId must be text.")),
    };
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::generate_manual_draft_with_request(
        &ctx.env,
        &db,
        &user.id,
        request_id.as_deref(),
    )
    .await?;
    Ok(json_success(json!({ "post": post }), 201))
}

pub async fn generate_post_image(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(generate_post_image_inner(req, ctx).await))
}

async fn generate_post_image_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "content-image", 6, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many image requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::generate_post_image(&ctx.env, &db, &user.id, &id).await?;
    Ok(json_success(json!({ "post": post }), 200))
}

pub async fn update_post(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(update_post_inner(req, ctx).await))
}

async fn update_post_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let unknown = crate::domain::find_unknown_keys(object, &["content"]);
    if !unknown.is_empty() {
        return Err(ApiError::validation("Only post content can be edited."));
    }
    let Some(content_value) = object.get("content").and_then(Value::as_str) else {
        return Err(ApiError::validation("Post content must be text."));
    };
    let db = ctx.env.db().map_err(ApiError::internal)?;
    content::update_post_content(&db, &user.id, &id, content_value).await?;
    let post = content::get_post_view(&db, &user.id, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))?;
    Ok(json_success(json!({ "post": post }), 200))
}

pub async fn approve_post(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(approve_post_inner(req, ctx).await))
}

async fn approve_post_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::approve_post(&db, &user.id, &id).await?;
    Ok(json_success(json!({ "post": post }), 200))
}

pub async fn publish_post(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(publish_post_inner(req, ctx).await))
}

async fn publish_post_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "content-publish", 6, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many publish attempts. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post =
        content::publish_post_now(&ctx.env, &db, &user.id, &id, "manual").await?;
    Ok(json_success(json!({ "post": post }), 200))
}

pub async fn delete_post(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_post_inner(req, ctx).await))
}

async fn delete_post_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let result = content::delete_post(&ctx.env, &db, &user.id, &id).await?;
    Ok(json_success(result, 200))
}

pub async fn refresh_post_insights(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(refresh_post_insights_inner(req, ctx).await))
}

async fn refresh_post_insights_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "content-insights", 10, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many insight refresh requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post =
        content::refresh_post_insights_now(&ctx.env, &db, &user.id, &id).await?;
    Ok(json_success(json!({ "post": post }), 200))
}

pub async fn get_trends(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_trends_inner(req, ctx).await))
}

async fn get_trends_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let snapshot =
        content::get_trends_snapshot(&ctx.env, &db, &user.id, false).await?;
    Ok(json_success(snapshot, 200))
}

pub async fn refresh_trends(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(refresh_trends_inner(req, ctx).await))
}

async fn refresh_trends_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-trends", 3, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many trend refresh requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let snapshot =
        content::get_trends_snapshot(&ctx.env, &db, &user.id, true).await?;
    Ok(json_success(snapshot, 200))
}

pub async fn run_now(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(run_now_inner(req, ctx).await))
}

async fn run_now_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-run", 3, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many content automation runs. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let summary = content::run_user_content_now(&ctx.env, &db, &user.id).await?;
    Ok(json_success(json!({ "summary": summary }), 200))
}


// ---------------------------------------------------------------------------
// PRD AI Content Intelligence endpoints
// ---------------------------------------------------------------------------

fn body_text<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty())
}

pub async fn analyze_topic(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(analyze_topic_inner(req, ctx).await))
}

async fn analyze_topic_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-intelligence", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many AI content requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let Some(topic) = body_text(&body, "topic") else {
        return Err(ApiError::validation("Topic is required."));
    };
    if topic.chars().count() > 200 {
        return Err(ApiError::validation("Keep topic under 200 characters."));
    }
    let description = body_text(&body, "description").unwrap_or("");
    if description.chars().count() > 600 {
        return Err(ApiError::validation("Keep description under 600 characters."));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::analyze_topic_for_user(&ctx.env, &db, &user.id, topic, description).await?;
    Ok(json_success(payload, 200))
}

pub async fn generate_angles(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(generate_angles_inner(req, ctx).await))
}

async fn generate_angles_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-intelligence", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many AI content requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let description = body_text(&body, "description").unwrap_or("");
    let analysis = if let Some(value) = body.get("analysis").filter(|value| value.is_object()) {
        serde_json::from_value::<crate::content_ai::TopicAnalysis>(value.clone())
            .map_err(|_| ApiError::validation("Provide a valid topic analysis."))?
    } else if let Some(topic) = body_text(&body, "topic") {
        let result = content::analyze_topic_for_user(&ctx.env, &db, &user.id, topic, description).await?;
        serde_json::from_value::<crate::content_ai::TopicAnalysis>(
            result.get("analysis").cloned().unwrap_or(Value::Null),
        )
        .map_err(|_| ApiError::validation("Could not analyze the topic."))?
    } else {
        return Err(ApiError::validation(
            "Provide a topic analysis or topic to generate content angles.",
        ));
    };
    let payload = content::generate_angles_for_user(
        &ctx.env,
        &db,
        &user.id,
        analysis,
        body_text(&body, "topic"),
        description,
    )
    .await?;
    Ok(json_success(payload, 200))
}

pub async fn generate_brief(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(generate_brief_inner(req, ctx).await))
}

async fn generate_brief_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-intelligence", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many AI content requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let Some(analysis_value) = body.get("analysis").filter(|value| value.is_object()) else {
        return Err(ApiError::validation("Provide a valid topic analysis."));
    };
    let analysis = serde_json::from_value::<crate::content_ai::TopicAnalysis>(analysis_value.clone())
        .map_err(|_| ApiError::validation("Provide a valid topic analysis."))?;
    let Some(angle_value) = body.get("angle").filter(|value| value.is_object()) else {
        return Err(ApiError::validation("Provide a valid content angle."));
    };
    let mut angle = serde_json::from_value::<crate::content_ai::ContentAngle>(angle_value.clone())
        .map_err(|_| ApiError::validation("Provide a valid content angle."))?;
    let normalized_type = crate::content_ai::normalize_angle_type(&angle.angle_type)
        .ok_or_else(|| ApiError::validation("Content angle has an invalid angleType."))?;
    angle.angle_type = normalized_type.to_string();
    if angle.angle.trim().is_empty() {
        return Err(ApiError::validation("Content angle text is required."));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::generate_brief_for_user(&ctx.env, &db, &user.id, analysis, angle).await?;
    Ok(json_success(payload, 200))
}

pub async fn review_content(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(review_content_inner(req, ctx).await))
}

async fn review_content_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-intelligence", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many AI content requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::review_content_for_user(
        &ctx.env,
        &db,
        &user.id,
        body_text(&body, "postId"),
        body_text(&body, "content"),
        body.get("brief"),
        body.get("analysis"),
    )
    .await?;
    Ok(json_success(payload, 200))
}

pub async fn revise_content(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(revise_content_inner(req, ctx).await))
}

async fn revise_content_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-intelligence", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many AI content requests. Wait a moment and try again.",
            429,
        ));
    }
    let body: Value = read_json(req).await?;
    let Some(post_id) = body_text(&body, "postId") else {
        return Err(ApiError::validation("postId is required to revise content."));
    };
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::revise_content_for_user(
        &ctx.env,
        &db,
        &user.id,
        post_id,
        body_text(&body, "instructions"),
    )
    .await?;
    Ok(json_success(payload, 200))
}

pub async fn check_duplicate(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(check_duplicate_inner(req, ctx).await))
}

async fn check_duplicate_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let Some(content_text) = body_text(&body, "content") else {
        return Err(ApiError::validation("Content is required to check duplicates."));
    };
    if content_text.chars().count() > 2000 {
        return Err(ApiError::validation("Content is too long to check duplicates."));
    }
    let topic = body_text(&body, "topic").unwrap_or("");
    let angle = body_text(&body, "angle").unwrap_or("");
    let angle_type = body_text(&body, "angleType")
        .and_then(crate::content_ai::normalize_angle_type)
        .unwrap_or("");
    let exclude = body_text(&body, "excludePostId");
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::check_duplicates_for_user(
        &db,
        &user.id,
        content_text,
        topic,
        angle,
        angle_type,
        exclude,
    )
    .await?;
    Ok(json_success(payload, 200))
}

pub async fn get_generation(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_generation_inner(req, ctx).await))
}

async fn get_generation_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let Some(request_id) = query_param(&req, "requestId") else {
        return Err(ApiError::validation("requestId is required."));
    };
    let request_id = request_id.trim();
    if request_id.is_empty() || request_id.chars().count() > 128 {
        return Err(ApiError::validation(
            "requestId must be 1 to 128 characters.",
        ));
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let generation =
        crate::content_ai::get_generation_status(&db, &user.id, request_id).await?;
    Ok(json_success(json!({ "generation": generation }), 200))
}

pub async fn history(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(history_inner(req, ctx).await))
}

async fn history_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 50, 200)?;
    let status = query_param(&req, "status");
    if let Some(value) = &status {
        if ![
            "generating",
            "draft",
            "needs_review",
            "approved",
            "scheduled",
            "publishing",
            "published",
            "failed",
            "skipped",
            "deleted",
            "archived",
        ]
        .contains(&value.as_str())
        {
            return Err(ApiError::bad_request("Choose a valid content status."));
        }
    }
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let (items, total) =
        content::list_post_views(&db, &user.id, limit, offset, status.as_deref()).await?;
    Ok(json_success(json!({ "items": items, "total": total }), 200))
}

pub async fn insights(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(insights_inner(req, ctx).await))
}

async fn insights_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let payload = content::get_content_insights_for_user(&ctx.env, &db, &user.id).await?;
    Ok(json_success(payload, 200))
}

pub async fn regenerate_post(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(regenerate_post_inner(req, ctx).await))
}

async fn regenerate_post_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-generate", 5, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many content draft requests. Wait a moment and try again.",
            429,
        ));
    }
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::regenerate_post_content(
        &ctx.env,
        &db,
        &user.id,
        &id,
        body_text(&body, "angle"),
        "regenerate",
        false,
    )
    .await?;
    Ok(json_success(json!({ "post": post }), 201))
}

pub async fn change_angle(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(change_angle_inner(req, ctx).await))
}

async fn change_angle_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-generate", 5, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many content draft requests. Wait a moment and try again.",
            429,
        ));
    }
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::regenerate_post_content(
        &ctx.env,
        &db,
        &user.id,
        &id,
        body_text(&body, "angle"),
        "change_angle",
        true,
    )
    .await?;
    Ok(json_success(json!({ "post": post }), 201))
}

pub async fn change_hook(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(change_hook_inner(req, ctx).await))
}

async fn change_hook_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "content-generate", 10, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many content draft requests. Wait a moment and try again.",
            429,
        ));
    }
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let post = content::change_post_hook(
        &ctx.env,
        &db,
        &user.id,
        &id,
        body_text(&body, "hook"),
        body_text(&body, "hookType"),
    )
    .await?;
    Ok(json_success(json!({ "post": post }), 200))
}
