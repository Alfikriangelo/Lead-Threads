use serde_json::json;
use worker::*;

use crate::api::{into_response, json_success, ApiError, ApiResult};
use crate::auth::require_user;
use crate::learning;
use crate::rate_limit;

pub async fn retrain(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(retrain_inner(req, ctx).await))
}

async fn retrain_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    if !rate_limit::enforce(&user.id, "learning-retrain", 10, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let result = learning::learn_user_preferences(&ctx.env, &db, &user.id).await?;
    Ok(json_success(result.to_route_json(), 200))
}

#[allow(dead_code)]
fn _unused() -> serde_json::Value {
    json!({})
}
