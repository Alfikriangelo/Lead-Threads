use serde_json::{json, Value};
use worker::*;

use crate::analysis_queue::{self, ProcessSearchAnalysisOptions};
use crate::api::{
    into_response, json_success, parse_pagination, query_param, ApiError, ApiResult,
};
use crate::auth::require_user;
use crate::db;
use crate::domain::{sort_by_published_at_desc, summarize_search_analysis, LEAD_CATEGORIES};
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
    let mut items = db::get_search_history_results(&db, &user.id, &id).await?;
    sort_by_published_at_desc(&mut items, |item| item.post.published_at.as_deref());
    let metrics = summarize_search_analysis(&items).to_json();
    let paged = query_param(&req, "page").is_some()
        || query_param(&req, "limit").is_some()
        || query_param(&req, "categories").is_some();
    if !paged {
        return Ok(json_success(
            json!({
                "history": history,
                "items": items,
                "metrics": metrics,
            }),
            200,
        ));
    }
    let (page, limit) = parse_pagination(&req)?;
    let limit = limit.clamp(1, 50);
    let categories: Vec<String> = query_param(&req, "categories")
        .map(|raw| {
            raw.split(',')
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if let Some(invalid) = categories
        .iter()
        .find(|category| !LEAD_CATEGORIES.contains(&category.as_str()))
    {
        return Err(ApiError::new(
            "INVALID_REQUEST",
            format!("Unknown category: {invalid}"),
            400,
        ));
    }
    let mut counts: Vec<(&str, i64)> = Vec::new();
    for category in LEAD_CATEGORIES {
        let count = items
            .iter()
            .filter(|item| {
                item.analysis
                    .as_ref()
                    .map(|analysis| analysis.classification.as_str() == category)
                    .unwrap_or(false)
            })
            .count() as i64;
        if count > 0 {
            counts.push((category, count));
        }
    }
    let category_counts: Vec<Value> = counts
        .into_iter()
        .map(|(category, count)| json!({ "category": category, "count": count }))
        .collect();
    let unfiltered_total = items.len() as i64;
    let filtered: Vec<crate::models::SearchResultItem> = if categories.is_empty() {
        items
    } else {
        items
            .into_iter()
            .filter(|item| {
                item.analysis
                    .as_ref()
                    .map(|analysis| categories.iter().any(|category| category == &analysis.classification))
                    .unwrap_or(false)
            })
            .collect()
    };
    let total = filtered.len() as i64;
    let start = ((page - 1) * limit).max(0) as usize;
    let page_items: Vec<crate::models::SearchResultItem> = filtered
        .iter()
        .skip(start)
        .take(limit as usize)
        .cloned()
        .collect();
    let has_more = start as i64 + (page_items.len() as i64) < total;
    Ok(json_success(
        json!({
            "history": history,
            "items": page_items,
            "page": page,
            "limit": limit,
            "total": total,
            "unfilteredTotal": unfiltered_total,
            "hasMore": has_more,
            "categoryCounts": category_counts,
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
