//! Read-only endpoints used by the Next.js server-side WorkerStore bridge.

use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, query_param, ApiError, ApiResult};
use crate::auth::require_user;
use crate::auto_reply_eligibility;
use crate::db;

fn parse_limit_offset(
    req: &Request,
    default_limit: i64,
    max_limit: i64,
) -> ApiResult<(i64, i64)> {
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

fn split_ids(raw: Option<String>) -> Vec<String> {
    raw.map(|value| {
        value
            .split(',')
            .map(|item| item.trim().to_string())
            .filter(|item| !item.is_empty())
            .collect()
    })
    .unwrap_or_default()
}

pub async fn connection(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(connection_inner(req, ctx).await))
}

async fn connection_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let connection = db::get_connection(&db, &user.id, "threads").await?;
    let payload = connection.map(|row| {
        json!({
            "provider": "threads",
            "providerUserId": row.provider_user_id,
            "username": row.username,
            "tokenExpiresAt": row.token_expires_at,
            "connectionStatus": row.connection_status,
        })
    });
    Ok(json_success(json!({ "connection": payload }), 200))
}

pub async fn learning_profile(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(learning_profile_inner(req, ctx).await))
}

async fn learning_profile_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let profile = db::get_learning_profile(&db, &user.id).await?;
    Ok(json_success(json!({ "profile": profile }), 200))
}

pub async fn reply_outcomes(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(reply_outcomes_inner(req, ctx).await))
}

async fn reply_outcomes_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 50, 200)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items = db::list_reply_outcomes(&db, &user.id, limit, offset).await?;
    let total = db::count_reply_outcomes(&db, &user.id).await?;
    Ok(json_success(json!({ "items": items, "total": total }), 200))
}

pub async fn search_history_links(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(search_history_links_inner(req, ctx).await))
}

async fn search_history_links_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let history_ids = split_ids(query_param(&req, "historyIds"));
    let post_ids = split_ids(query_param(&req, "postIds"));
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items =
        db::find_search_result_history_links(&db, &user.id, &history_ids, &post_ids).await?;
    Ok(json_success(json!({ "items": items }), 200))
}

pub async fn schedule_runs(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(schedule_runs_inner(req, ctx).await))
}

async fn schedule_runs_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 20, 100)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items = db::list_search_schedule_runs(&db, &user.id, limit, offset).await?;
    let total = db::count_search_schedule_runs(&db, &user.id).await?;
    Ok(json_success(json!({ "items": items, "total": total }), 200))
}

pub async fn automation_sent_replies(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(automation_sent_replies_inner(req, ctx).await))
}

async fn automation_sent_replies_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 10, 100)?;
    let trigger = query_param(&req, "trigger").unwrap_or_else(|| "all".to_string());
    if !["all", "hourly", "manual"].contains(&trigger.as_str()) {
        return Err(ApiError::bad_request("Choose a valid trigger."));
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items_fut = db::list_automation_sent_replies(&db, &user.id, &trigger, limit, offset);
    let hourly_fut = db::count_automation_sent_replies(&db, &user.id, "hourly");
    let manual_fut = db::count_automation_sent_replies(&db, &user.id, "manual");
    let (items, hourly, manual) =
        futures_util::future::join3(items_fut, hourly_fut, manual_fut).await;
    let items = items?;
    let hourly = hourly?;
    let manual = manual?;
    let all = hourly + manual;
    let total = match trigger.as_str() {
        "hourly" => hourly,
        "manual" => manual,
        _ => all,
    };
    Ok(json_success(
        json!({
            "items": items,
            "total": total,
            "counts": { "all": all, "hourly": hourly, "manual": manual },
        }),
        200,
    ))
}

pub async fn automation_events(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(automation_events_inner(req, ctx).await))
}

async fn automation_events_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 20, 200)?;
    let level = query_param(&req, "level");
    if let Some(value) = &level {
        if !["info", "warning", "error"].contains(&value.as_str()) {
            return Err(ApiError::bad_request("Choose a valid event level."));
        }
    }
    let kind = query_param(&req, "kind");
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items = db::list_automation_events(
        &db,
        &user.id,
        limit,
        offset,
        level.as_deref(),
        kind.as_deref(),
    )
    .await?;
    let total =
        db::count_automation_events(&db, &user.id, level.as_deref(), kind.as_deref()).await?;
    Ok(json_success(json!({ "items": items, "total": total }), 200))
}

pub async fn automation_alerts(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(automation_alerts_inner(req, ctx).await))
}

async fn automation_alerts_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 20, 200)?;
    let include_resolved = query_param(&req, "includeResolved")
        .map(|value| value.eq_ignore_ascii_case("true") || value == "1")
        .unwrap_or(false);
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items =
        db::list_automation_alerts(&db, &user.id, include_resolved, limit, offset).await?;
    let total = db::count_automation_alerts(&db, &user.id, include_resolved).await?;
    Ok(json_success(
        json!({ "items": items, "total": total }),
        200,
    ))
}

pub async fn automation_jobs(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(automation_jobs_inner(req, ctx).await))
}

async fn automation_jobs_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (limit, offset) = parse_limit_offset(&req, 50, 200)?;
    let status = query_param(&req, "status");
    if let Some(value) = &status {
        if !["pending", "running", "completed", "dead_letter"].contains(&value.as_str()) {
            return Err(ApiError::bad_request("Choose a valid job status."));
        }
    }
    let job_type = query_param(&req, "type");
    if let Some(value) = &job_type {
        if !["discovery", "analysis", "reply"].contains(&value.as_str()) {
            return Err(ApiError::bad_request("Choose a valid job type."));
        }
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items = db::list_automation_jobs_paged(
        &db,
        &user.id,
        limit,
        offset,
        status.as_deref(),
        job_type.as_deref(),
    )
    .await?;
    let total = db::count_automation_jobs(&db, &user.id, status.as_deref()).await?;
    Ok(json_success(json!({ "items": items, "total": total }), 200))
}

pub async fn lead_auto_reply_eligibility(
    req: Request,
    ctx: RouteContext<()>,
) -> Result<Response> {
    Ok(into_response(lead_auto_reply_eligibility_inner(req, ctx).await))
}

async fn lead_auto_reply_eligibility_inner(
    req: Request,
    ctx: RouteContext<()>,
) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let eligibility = auto_reply_eligibility::get_lead_auto_reply_eligibility(
        &ctx.env, &db, &user.id, &id, None,
    )
    .await?;
    Ok(json_success(json!({ "eligibility": eligibility }), 200))
}

#[allow(dead_code)]
fn _unused() -> Value {
    json!({})
}
