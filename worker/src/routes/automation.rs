use serde_json::json;
use worker::*;

use crate::api::{into_response, json_success, now_ms, ApiError, ApiResult};
use crate::auth::require_user;
use crate::automation_jobs::is_retryable_automation_job;
use crate::db;
use crate::rate_limit;

pub async fn retry_job(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(retry_inner(req, ctx).await))
}

async fn retry_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "automation-job-retry", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let jobs = db::list_automation_jobs(&db, &user.id, 200).await?;
    let Some(job) = jobs.into_iter().find(|job| job.id == id) else {
        return Err(ApiError::not_found("Automation job not found."));
    };
    if !is_retryable_automation_job(&job, now_ms()) {
        return Err(ApiError::new(
            "JOB_NOT_RETRYABLE",
            "Only dead-lettered or stuck analysis/discovery jobs can be retried.",
            409,
        ));
    }
    let Some(retried) = db::retry_automation_job(&db, &user.id, &id).await? else {
        return Err(ApiError::not_found("Automation job not found."));
    };
    Ok(json_success(json!({ "job": retried }), 200))
}
