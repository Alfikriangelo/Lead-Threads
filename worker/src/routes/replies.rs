use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::domain::find_unknown_keys;
use crate::rate_limit;

const REPLY_MAX_CHARS: usize = 500;
const REPLY_REJECTION_REASONS: [&str; 6] = [
    "off_topic",
    "too_generic",
    "too_salesy",
    "wrong_language",
    "wrong_details",
    "other",
];

fn rate_limited() -> ApiError {
    ApiError::new(
        "RATE_LIMITED",
        "Too many requests. Wait a moment and try again.",
        429,
    )
}

fn reply_content(body: &Value) -> ApiResult<String> {
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let content = match object.get("content") {
        Some(Value::String(value)) => value.trim(),
        _ => return Err(ApiError::validation("Reply cannot be empty.")),
    };
    if content.is_empty() {
        return Err(ApiError::validation("Reply cannot be empty."));
    }
    if content.chars().count() > REPLY_MAX_CHARS {
        return Err(ApiError::validation(format!(
            "Keep the reply under {REPLY_MAX_CHARS} characters."
        )));
    }
    Ok(content.to_string())
}

pub async fn update(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(update_inner(req, ctx).await))
}

async fn update_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let content = reply_content(&body)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(reply) = db::update_reply_content(&db, &user.id, &id, &content).await? else {
        return Err(ApiError::not_found("Reply draft not found."));
    };
    Ok(json_success(json!({ "reply": reply }), 200))
}

pub async fn outcome(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(outcome_inner(req, ctx).await))
}

async fn outcome_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "reply-outcome", 60, 60_000.0) {
        return Err(rate_limited());
    }
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let unknown = find_unknown_keys(object, &["evaluation", "rejectionReason", "rejectionNotes"]);
    if !unknown.is_empty() {
        let refs: Vec<&str> = unknown.iter().map(String::as_str).collect();
        return Err(ApiError::validation(
            crate::domain::unsupported_keys_message(&refs),
        ));
    }

    let evaluation = match object.get("evaluation").and_then(Value::as_str) {
        Some(value) if ["good", "bad", "pending"].contains(&value) => value,
        _ => {
            return Err(ApiError::validation(
                "Invalid input: expected \"good\", \"bad\", or \"pending\".",
            ))
        }
    };

    let rejection_reason_provided = object.contains_key("rejectionReason");
    let rejection_reason: Option<&str> = match object.get("rejectionReason") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => {
            if !REPLY_REJECTION_REASONS.contains(&value.as_str()) {
                return Err(ApiError::validation("Invalid rejection reason."));
            }
            Some(value.as_str())
        }
        Some(_) => return Err(ApiError::validation("Invalid rejection reason.")),
    };
    if evaluation != "bad" && rejection_reason.is_some() {
        return Err(ApiError::validation(
            "Choose a rejection reason only for a rejected reply.",
        ));
    }

    let rejection_notes_provided = object.contains_key("rejectionNotes");
    let rejection_notes_input: Option<&str> = match object.get("rejectionNotes") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.chars().count() > 300 {
                return Err(ApiError::validation(
                    "Keep rejection notes under 300 characters.",
                ));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        Some(_) => {
            return Err(ApiError::validation(
                "Invalid input: expected string for rejectionNotes.",
            ))
        }
    };

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(reply) = db::get_reply(&db, &user.id, &id).await? else {
        return Err(ApiError::not_found("Reply draft not found."));
    };
    let Some(sent_at) = reply.sent_at.clone() else {
        return Err(ApiError::new(
            "REPLY_NOT_SENT",
            "Quality feedback can be recorded after the reply is sent.",
            409,
        ));
    };
    let existing = db::get_reply_outcome(&db, &user.id, &id).await?;

    let (lead_score_fallback, lead_category_fallback, prompt_version_fallback) =
        if existing.is_some() {
            (None, None, None)
        } else {
            let lead = db::get_lead(&db, &user.id, &reply.lead_id).await?;
            match lead {
                Some(lead) => {
                    let analysis = db::get_analysis(&db, &user.id, &lead.analysis_id).await?;
                    (
                        analysis.as_ref().map(|a| a.score),
                        analysis.as_ref().map(|a| a.classification.clone()),
                        analysis.and_then(|a| a.prompt_version),
                    )
                }
                None => (None, None, None),
            }
        };

    let rejection_reason_value = if evaluation == "bad" {
        if rejection_reason_provided {
            rejection_reason.map(str::to_string)
        } else {
            existing.as_ref().and_then(|value| value.rejection_reason.clone())
        }
    } else {
        None
    };
    let rejection_notes_value = if evaluation == "bad" {
        if rejection_notes_provided {
            rejection_notes_input.map(str::to_string)
        } else {
            existing.as_ref().and_then(|value| value.rejection_notes.clone())
        }
    } else {
        None
    };

    let outcome = db::upsert_reply_outcome(
        &db,
        db::ReplyOutcomeInput {
            user_id: &user.id,
            reply_id: &id,
            lead_id: &reply.lead_id,
            sent_at: Some(&sent_at),
            evaluation,
            rejection_reason: rejection_reason_value.as_deref(),
            rejection_notes: rejection_notes_value.as_deref(),
            model_provider: &reply.model_provider,
            prompt_version: existing
                .as_ref()
                .and_then(|value| value.prompt_version.clone())
                .or(prompt_version_fallback)
                .as_deref(),
            lead_score: existing
                .as_ref()
                .and_then(|value| value.lead_score)
                .or(lead_score_fallback),
            lead_category: existing
                .as_ref()
                .and_then(|value| value.lead_category.clone())
                .or(lead_category_fallback)
                .as_deref(),
        },
    )
    .await?;
    Ok(json_success(json!({ "outcome": outcome }), 200))
}

pub async fn suggestion(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(suggestion_inner(req, ctx).await))
}

async fn suggestion_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "reply", 20, 60_000.0) {
        return Err(rate_limited());
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let reply = crate::lead_service::generate_draft_reply_for_lead(
        &ctx.env, &db, &user.id, &id, None, None,
    )
    .await?;
    Ok(json_success(json!({ "reply": reply }), 201))
}

pub async fn send(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(send_inner(req, ctx).await))
}

async fn send_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    if !rate_limit::enforce(&user.id, "reply-send", 10, 60_000.0) {
        return Err(rate_limited());
    }
    let body: Value = read_json(req).await?;
    let text = reply_content(&body)?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(reply) = db::get_reply(&db, &user.id, &id).await? else {
        return Err(ApiError::not_found("Reply draft not found."));
    };
    if reply.sent_at.is_some() {
        return Err(ApiError::new(
            "REPLY_ALREADY_SENT",
            "This reply was already sent to Threads.",
            409,
        ));
    }
    let validation = || -> ApiResult<String> {
        if text.is_empty() {
            return Err(ApiError::validation("Reply cannot be empty."));
        }
        if text.chars().count() > REPLY_MAX_CHARS {
            return Err(ApiError::validation(format!(
                "Keep the reply under {REPLY_MAX_CHARS} characters."
            )));
        }
        Ok(text.clone())
    };
    let text = validation()?;
    let sent = crate::reply_service::send_reply_for_user(
        &ctx.env,
        &db,
        &user.id,
        &reply.id,
        &text,
        None,
        None,
        "manual",
    )
    .await
    .map_err(|error| error.into_api())?;
    Ok(json_success(json!({ "reply": sent }), 200))
}
