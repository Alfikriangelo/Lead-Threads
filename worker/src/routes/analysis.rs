use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::learning;

pub async fn feedback(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(feedback_inner(req, ctx).await))
}

async fn feedback_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let feedback = match object.get("feedback").and_then(Value::as_str) {
        Some("relevant") => "relevant",
        Some("irrelevant") => "irrelevant",
        _ => {
            return Err(ApiError::validation(
                "Expected \"relevant\" or \"irrelevant\".",
            ))
        }
    };
    let db = ctx.env.db().map_err(ApiError::internal)?;
    let Some(analysis) = db::set_analysis_feedback(&db, &user.id, &id, feedback).await? else {
        return Err(ApiError::not_found("Analysis not found."));
    };
    // Retrain the learned preference profile immediately so the user's next
    // search, ranking, analysis, and auto-lead run uses this label. Learning
    // failures must never fail feedback persistence.
    let learning = match learning::learn_user_preferences(&ctx.env, &db, &user.id).await {
        Ok(result) => result.to_route_json(),
        Err(_) => json!({
            "learned": false,
            "reason": "error",
            "feedbackCount": 0,
            "newFeedbackCount": 0,
            "profile": null,
            "errorMessage": "Feedback was saved, but learning could not be updated.",
        }),
    };
    Ok(json_success(
        json!({ "analysis": analysis, "learning": learning }),
        200,
    ))
}
