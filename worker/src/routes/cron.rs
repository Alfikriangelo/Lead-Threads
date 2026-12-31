use worker::*;

use crate::api::{into_response, json_success, ApiError, ApiResult};
use crate::crypto::safe_equal;
use crate::learning;

pub fn verify_cron(req: &Request, env: &Env) -> ApiResult<()> {
    let secret = env
        .var("CRON_SECRET")
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .unwrap_or_default();
    if secret.is_empty() {
        return Err(ApiError::new(
            "CRON_NOT_CONFIGURED",
            "Scheduled jobs are currently unavailable.",
            503,
        ));
    }
    let headers = req.headers();
    let authorization = headers
        .get("authorization")
        .ok()
        .flatten()
        .unwrap_or_default();
    let trimmed = authorization.trim();
    let bearer = if trimmed.len() > 7
        && trimmed.as_bytes()[..6].eq_ignore_ascii_case(b"bearer")
        && trimmed.as_bytes()[6].is_ascii_whitespace()
    {
        trimmed[6..].trim()
    } else {
        ""
    };
    let header_secret = headers
        .get("x-cron-secret")
        .ok()
        .flatten()
        .unwrap_or_default()
        .trim()
        .to_string();
    let authorized = (!bearer.is_empty() && safe_equal(bearer, &secret))
        || (!header_secret.is_empty() && safe_equal(&header_secret, &secret));
    if !authorized {
        return Err(ApiError::new(
            "UNAUTHORIZED",
            "Invalid cron credentials.",
            401,
        ));
    }
    Ok(())
}

pub async fn schedule(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(schedule_inner(req, ctx).await))
}

async fn schedule_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    verify_cron(&req, &ctx.env)?;
    let summary = crate::scheduler::run_scheduled_searches(&ctx.env).await?;
    Ok(json_success(summary, 200))
}

pub async fn process(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(process_inner(req, ctx).await))
}

async fn process_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    verify_cron(&req, &ctx.env)?;
    let summary = crate::scheduler::run_scheduled_analysis_queue(&ctx.env).await?;
    Ok(json_success(summary, 200))
}

pub async fn learn(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(learn_inner(req, ctx).await))
}

async fn learn_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    verify_cron(&req, &ctx.env)?;
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let summary = learning::run_scheduled_learning(&ctx.env, &db).await?;
    Ok(json_success(summary, 200))
}

pub async fn content(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(content_inner(req, ctx).await))
}

async fn content_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    verify_cron(&req, &ctx.env)?;
    let summary = crate::content::run_scheduled_content(&ctx.env).await?;
    Ok(json_success(summary, 200))
}
