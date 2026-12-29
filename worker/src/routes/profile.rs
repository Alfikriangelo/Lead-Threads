use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;

pub async fn update(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(update_inner(req, ctx).await))
}

async fn update_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let full_name = object
        .get("fullName")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::validation("Enter your full name."))?
        .trim();
    let len = full_name.chars().count();
    if len < 2 {
        return Err(ApiError::validation("Enter your full name."));
    }
    if len > 80 {
        return Err(ApiError::validation(
            "Keep your name under 80 characters.",
        ));
    }

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let updated = db::update_user_full_name(&db, &user.id, full_name).await?;
    let Some(updated) = updated else {
        return Err(ApiError::not_found("Profile not found."));
    };
    Ok(json_success(json!({ "user": updated }), 200))
}
