use serde_json::{json, Value};
use worker::*;

use crate::api::{
    into_response, json_success, parse_pagination, query_param, read_json, ApiError, ApiResult,
};
use crate::auth::require_user;
use crate::db;
use crate::domain::{
    is_one_of, normalize_data_source, LEAD_CATEGORIES, LEAD_STATUSES, PRIORITIES,
};

fn invalid_query(message: impl Into<String>) -> ApiError {
    ApiError::new("INVALID_REQUEST", message, 400)
}

pub async fn list(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(list_inner(req, ctx).await))
}

async fn list_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;

    let q = query_param(&req, "q");
    if let Some(value) = &q {
        if value.chars().count() > 100 {
            return Err(invalid_query("Keep this under 100 characters."));
        }
    }

    let status = query_param(&req, "status");
    if let Some(value) = &status {
        if !is_one_of(value, &LEAD_STATUSES) {
            return Err(invalid_query("Choose a valid status."));
        }
    }
    let priority = query_param(&req, "priority");
    if let Some(value) = &priority {
        if !is_one_of(value, &PRIORITIES) {
            return Err(invalid_query("Choose a valid priority."));
        }
    }
    let category = query_param(&req, "category");
    if let Some(value) = &category {
        if !is_one_of(value, &LEAD_CATEGORIES) {
            return Err(invalid_query("Choose a valid category."));
        }
    }
    let source = match query_param(&req, "source") {
        Some(value) => match normalize_data_source(&value) {
            Some(normalized) => Some(normalized.to_string()),
            None => return Err(invalid_query("Choose a valid source.")),
        },
        None => None,
    };

    let page = match query_param(&req, "page") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| invalid_query("Page must be a whole number."))?,
        None => 1,
    };
    let limit = match query_param(&req, "limit") {
        Some(raw) => raw
            .parse::<i64>()
            .map_err(|_| invalid_query("Limit must be a whole number."))?,
        None => 20,
    };
    if !(1..=10_000).contains(&page) {
        return Err(invalid_query("Page must be between 1 and 10000."));
    }
    if !(1..=100).contains(&limit) {
        return Err(invalid_query("Limit must be between 1 and 100."));
    }

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let offset = (page - 1) * limit;
    let filters = db::LeadPageFilters {
        status: status.as_deref(),
        priority: priority.as_deref(),
        category: category.as_deref(),
        source: source.as_deref(),
        query: q.as_deref(),
    };
    let page_result = db::list_leads_page(&db, &user.id, &filters, limit, offset).await?;
    let all_total = if q.is_none()
        && status.is_none()
        && priority.is_none()
        && category.is_none()
        && source.is_none()
    {
        page_result.total
    } else {
        db::count_leads(&db, &user.id).await?
    };
    let total = page_result.total;
    let has_more = offset + (page_result.items.len() as i64) < total;
    Ok(json_success(
        json!({
            "items": page_result.items,
            "page": page,
            "limit": limit,
            "total": total,
            "allTotal": all_total,
            "hasMore": has_more,
        }),
        200,
    ))
}

pub async fn create(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(create_inner(req, ctx).await))
}

async fn create_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };

    let post_id = object
        .get("postId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::validation("Missing post reference."))?;
    if post_id.chars().count() > 100 {
        return Err(ApiError::validation("Post reference is too long."));
    }

    let analysis_id = match object.get("analysisId") {
        None => None,
        Some(Value::Null) => None,
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Err(ApiError::validation("Missing analysis reference."));
            }
            if trimmed.chars().count() > 100 {
                return Err(ApiError::validation("Analysis reference is too long."));
            }
            Some(trimmed.to_string())
        }
        Some(_) => {
            return Err(ApiError::validation(
                "Missing analysis reference.",
            ))
        }
    };

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(post) = db::get_post(&db, &user.id, post_id).await? else {
        return Err(ApiError::not_found(
            "That post could not be found. Run the search again.",
        ));
    };

    let analysis = if let Some(analysis_id) = analysis_id {
        let Some(analysis) = db::get_analysis(&db, &user.id, &analysis_id).await? else {
            return Err(ApiError::not_found(
                "That post or analysis could not be found. Run the search again.",
            ));
        };
        if analysis.post_id != post.id {
            return Err(ApiError::not_found(
                "That post or analysis could not be found. Run the search again.",
            ));
        }
        analysis
    } else {
        match db::get_analysis_by_post(&db, &user.id, &post.id).await? {
            Some(analysis) => analysis,
            None => db::save_fallback_analysis(&db, &user.id, &post).await?,
        }
    };

    let lead = db::create_lead(&db, &user.id, &post.id, &analysis.id).await?;
    Ok(json_success(json!({ "lead": lead }), 201))
}

pub async fn get(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_inner(req, ctx).await))
}

async fn get_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(lead) = db::get_lead_detail(&db, &user.id, &id).await? else {
        return Err(ApiError::not_found("Lead not found."));
    };
    Ok(json_success(json!({ "lead": lead }), 200))
}

pub async fn update(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(update_inner(req, ctx).await))
}

async fn update_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };

    let mut status: Option<String> = None;
    if let Some(value) = object.get("status") {
        let Some(text) = value.as_str() else {
            return Err(ApiError::validation("Choose a valid lead status."));
        };
        if !is_one_of(text, &LEAD_STATUSES) {
            return Err(ApiError::validation("Choose a valid lead status."));
        }
        status = Some(text.to_string());
    }
    let mut notes: Option<String> = None;
    if let Some(value) = object.get("notes") {
        let Some(text) = value.as_str() else {
            return Err(ApiError::validation("Notes must be text."));
        };
        if text.chars().count() > 4000 {
            return Err(ApiError::validation("Keep notes under 4,000 characters."));
        }
        notes = Some(text.to_string());
    }
    if status.is_none() && notes.is_none() {
        return Err(ApiError::validation("Nothing to update."));
    }

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(lead) = db::update_lead(
        &db,
        &user.id,
        &id,
        status.as_deref(),
        notes.as_deref(),
    )
    .await?
    else {
        return Err(ApiError::not_found("Lead not found."));
    };
    Ok(json_success(json!({ "lead": lead }), 200))
}

pub async fn delete(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_inner(req, ctx).await))
}

async fn delete_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let deleted = db::delete_lead(&db, &user.id, &id).await?;
    if !deleted {
        return Err(ApiError::not_found("Lead not found."));
    }
    Ok(json_success(json!({ "deleted": true, "id": id }), 200))
}

pub async fn analyze(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(analyze_inner(req, ctx).await))
}

async fn analyze_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !crate::rate_limit::enforce(&user.id, "analyze", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let analysis =
        crate::lead_service::analyze_lead_for_user(&ctx.env, &db, &user.id, &id).await?;
    Ok(json_success(json!({ "analysis": analysis }), 200))
}

#[allow(dead_code)]
fn _unused_parse(req: &Request) -> ApiResult<(i64, i64)> {
    parse_pagination(req)
}
