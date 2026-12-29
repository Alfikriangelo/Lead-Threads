use worker::*;

use crate::api::{into_response, json_success, ApiError, ApiResult};
use crate::auth::require_user;
use crate::auto_reply_eligibility;
use crate::rate_limit;

pub async fn retry(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(retry_inner(req, ctx).await))
}

async fn retry_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "auto-reply-retry", 10, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let result =
        auto_reply_eligibility::retry_automated_reply_for_lead(
            &ctx.env,
            &db,
            &user.id,
            &id,
            None,
            None,
            None,
        )
        .await?;
    Ok(json_success(result, 200))
}
