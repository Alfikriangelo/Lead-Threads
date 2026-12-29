use serde_json::{json, Value};
use worker::*;

use crate::analysis_queue::{self, ProcessSearchAnalysisOptions};
use crate::api::{
    into_response, json_success, parse_pagination, query_param, ApiError, ApiResult,
};
use crate::auth::require_user;
use crate::db;
use crate::domain::summarize_search_analysis;
use crate::rate_limit;

fn rate_limited() -> ApiError {
    ApiError::new(
        "RATE_LIMITED",
        "Too many requests. Wait a moment and try again.",
        429,
    )
}

pub async fn list(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(list_inner(req, ctx).await))
}

async fn list_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let (page, limit) = parse_pagination(&req)?;
    let offset = (page - 1) * limit;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let items = db::list_search_history(&db, &user.id, limit, offset).await?;
    let total = db::count_search_history(&db, &user.id).await?;
    let has_more = offset + (items.len() as i64) < total;
    Ok(json_success(
        json!({
            "items": items,
            "page": page,
            "limit": limit,
            "total": total,
            "hasMore": has_more,
        }),
        200,
    ))
}

pub async fn get(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_inner(req, ctx).await))
}

async fn get_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(history) = db::get_search_history(&db, &user.id, &id).await? else {
        return Err(ApiError::not_found("Search history record not found."));
    };
    let items = db::get_search_history_results(&db, &user.id, &id).await?;
    let metrics = summarize_search_analysis(&items).to_json();
    Ok(json_success(
        json!({
            "history": history,
            "items": items,
            "metrics": metrics,
        }),
        200,
    ))
}

pub async fn delete(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_inner(req, ctx).await))
}

async fn delete_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let deleted = db::delete_search_history(&db, &user.id, &id).await?;
    if !deleted {
        return Err(ApiError::not_found("Search history record not found."));
    }
    Ok(json_success(json!({ "deleted": true, "id": id }), 200))
}

pub async fn process_next(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(process_next_inner(req, ctx).await))
}

async fn process_next_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "search-analysis-queue", 60, 60_000.0) {
        return Err(rate_limited());
    }
    let exclude = query_param(&req, "exclude")
        .map(|value| value.chars().take(100).collect::<String>());
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let result = analysis_queue::process_next_search_analysis_batch(
        &ctx.env,
        &db,
        &user.id,
        exclude.as_deref(),
        &ProcessSearchAnalysisOptions::default(),
    )
    .await?;
    Ok(json_success(result, 200))
}

pub async fn process(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(process_inner(req, ctx).await))
}

async fn process_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "search-analysis-process", 60, 60_000.0) {
        return Err(rate_limited());
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let result = analysis_queue::process_search_analysis_batch(
        &ctx.env,
        &db,
        &user.id,
        &id,
        &ProcessSearchAnalysisOptions::default(),
    )
    .await?;
    let Some(result) = result else {
        return Err(ApiError::not_found("Search history record not found."));
    };
    Ok(json_success(result, 200))
}

pub async fn analyze_retry(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(analyze_retry_inner(req, ctx).await))
}

async fn analyze_retry_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "search-analysis-retry", 10, 60_000.0) {
        return Err(rate_limited());
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let result = analysis_queue::request_search_analysis_retry(&db, &user.id, &id).await?;
    Ok(json_success(result, 200))
}

#[allow(dead_code)]
fn _unused(_value: Value) {}
