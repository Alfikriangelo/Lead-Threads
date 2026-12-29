use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, read_json, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;
use crate::domain::{
    coerce_i64, default_threads_community_ids, find_unknown_keys, is_one_of, is_owner,
    is_valid_keyword, normalize_keywords, normalize_search_source, normalize_threads_community_ids,
    search_max_keywords, search_max_results, SEARCH_POST_LANGUAGES, THREADS_COMMUNITY_IDS,
};
use crate::models::{SearchSchedule, User};
use crate::rate_limit;

fn invalid_schedule(message: impl Into<String>) -> ApiError {
    ApiError::new("INVALID_SCHEDULE", message, 400)
}

struct ScheduleInput {
    enabled: bool,
    goal: String,
    keywords: Vec<String>,
    source: String,
    language: String,
    limit: i64,
    auto_reply: bool,
    max_replies_per_run: i64,
    community_ids: Vec<String>,
}

fn parse_schedule(body: &Value, env: &Env) -> ApiResult<ScheduleInput> {
    let Some(object) = body.as_object() else {
        return Err(invalid_schedule("Please check the form and try again."));
    };

    let unknown = find_unknown_keys(
        object,
        &[
            "enabled",
            "goal",
            "keywords",
            "source",
            "language",
            "limit",
            "autoReply",
            "maxRepliesPerRun",
            "communityIds",
        ],
    );

    let enabled = match object.get("enabled") {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            return Err(invalid_schedule(
                "Enabled must be true or false.",
            ))
        }
    };

    let goal = match object.get("goal") {
        None => String::new(),
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.encode_utf16().count() > 300 {
                return Err(invalid_schedule(
                    "Keep your goal under 300 characters.",
                ));
            }
            if !trimmed.is_empty() && trimmed.encode_utf16().count() < 3 {
                return Err(invalid_schedule(
                    "Describe your goal in at least 3 characters.",
                ));
            }
            trimmed.to_string()
        }
        Some(_) => return Err(invalid_schedule("Goal must be text.")),
    };

    let raw_keywords: Vec<String> = match object.get("keywords") {
        None => Vec::new(),
        Some(Value::Array(items)) => {
            let mut keywords = Vec::with_capacity(items.len());
            for item in items {
                let Some(text) = item.as_str() else {
                    return Err(invalid_schedule(
                        "Each keyword must be at least 2 characters.",
                    ));
                };
                let trimmed = text.trim();
                let length = trimmed.encode_utf16().count();
                if length < 2 {
                    return Err(invalid_schedule(
                        "Each keyword must be at least 2 characters.",
                    ));
                }
                if length > 100 {
                    return Err(invalid_schedule("Keep each keyword under 100 characters."));
                }
                if !is_valid_keyword(trimmed) {
                    return Err(invalid_schedule(
                        "Keywords can only contain letters, numbers, spaces, and basic punctuation.",
                    ));
                }
                keywords.push(trimmed.to_string());
            }
            keywords
        }
        Some(_) => return Err(invalid_schedule("Keywords must be a list.")),
    };
    let keywords = normalize_keywords(&raw_keywords);

    let source_raw = match object.get("source") {
        Some(Value::String(value)) => value.as_str(),
        _ => return Err(invalid_schedule("Choose a supported data source.")),
    };
    let source = match normalize_search_source(source_raw) {
        Some("demo") if crate::routes::search::get_app_mode(env) == "demo" => {
            "demo".to_string()
        }
        Some(normalized) if normalized != "demo" => normalized.to_string(),
        _ => return Err(invalid_schedule("Choose a supported data source.")),
    };

    let language = match object.get("language") {
        None => "all".to_string(),
        Some(Value::String(value)) if is_one_of(value, &SEARCH_POST_LANGUAGES) => {
            value.to_string()
        }
        Some(_) => {
            return Err(invalid_schedule(
                "Choose a supported language.",
            ))
        }
    };

    let limit_value = match object.get("limit") {
        None => None,
        Some(value) => match coerce_i64(value) {
            Some(parsed) => Some(parsed),
            None => return Err(invalid_schedule("Limit must be a whole number.")),
        },
    };
    if let Some(limit) = limit_value {
        if limit < 1 {
            return Err(invalid_schedule("Limit must be at least 1."));
        }
    }

    let auto_reply = match object.get("autoReply") {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            return Err(invalid_schedule(
                "Auto reply must be true or false.",
            ))
        }
    };

    let max_replies_per_run = match object.get("maxRepliesPerRun") {
        None => 3,
        Some(value) => {
            let Some(parsed) = coerce_i64(value) else {
                return Err(invalid_schedule(
                    "Replies per run must be a whole number.",
                ));
            };
            if parsed < 1 {
                return Err(invalid_schedule("Send at least 1 reply per run."));
            }
            if parsed > 20 {
                return Err(invalid_schedule("Send at most 20 replies per run."));
            }
            parsed
        }
    };

    let community_ids = match object.get("communityIds") {
        None => Vec::new(),
        Some(Value::Array(items)) => {
            if items.len() > THREADS_COMMUNITY_IDS.len() {
                return Err(invalid_schedule(
                    "Too many Threads Communities selected.",
                ));
            }
            let mut raw = Vec::with_capacity(items.len());
            for item in items {
                let Some(text) = item.as_str() else {
                    return Err(invalid_schedule(
                        "Choose a supported Threads Community.",
                    ));
                };
                if !is_one_of(text.trim(), &THREADS_COMMUNITY_IDS) {
                    return Err(invalid_schedule(
                        "Choose a supported Threads Community.",
                    ));
                }
                raw.push(text.trim().to_string());
            }
            normalize_threads_community_ids(&raw)
        }
        Some(_) => {
            return Err(invalid_schedule(
                "Threads Communities must be a list.",
            ))
        }
    };

    if !unknown.is_empty() {
        let quoted: Vec<String> = unknown
            .iter()
            .map(|key| format!("\"{key}\""))
            .collect();
        let prefix = if quoted.len() == 1 {
            "Unrecognized key: "
        } else {
            "Unrecognized keys: "
        };
        return Err(invalid_schedule(format!("{prefix}{}", quoted.join(", "))));
    }

    let max_keywords = search_max_keywords(env);
    let max_results = search_max_results(env);
    if goal.is_empty() && keywords.is_empty() {
        return Err(invalid_schedule(
            "Describe your goal or enter at least one keyword.",
        ));
    }
    if keywords.len() as i64 > max_keywords {
        return Err(invalid_schedule(format!(
            "Use at most {max_keywords} keywords per schedule."
        )));
    }
    let resolved_limit = limit_value.unwrap_or_else(|| 20.min(max_results));
    if resolved_limit > max_results {
        return Err(invalid_schedule(format!(
            "Limit must be {max_results} or fewer."
        )));
    }
    if !community_ids.is_empty() && source != "ckelepel_threads" {
        return Err(invalid_schedule(
            "Threads Communities are only supported by Live Threads search.",
        ));
    }

    Ok(ScheduleInput {
        enabled,
        goal,
        keywords,
        source,
        language,
        limit: resolved_limit.min(max_results),
        auto_reply,
        max_replies_per_run,
        community_ids,
    })
}

pub async fn run_now(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(run_now_inner(req, ctx).await))
}

async fn run_now_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let schedule = db::get_search_schedule(&db, &user.id).await?;
    let Some(schedule) = schedule else {
        return Err(ApiError::new(
            "SCHEDULE_NOT_CONFIGURED",
            "Set up hourly automation in Settings first.",
            404,
        ));
    };
    if !rate_limit::enforce(&user.id, "schedule-run", 3, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }
    let result =
        crate::scheduler::run_search_schedule(&ctx.env, &schedule, Some("manual"), None).await?;
    Ok(json_success(json!({ "result": result }), 200))
}

pub async fn get(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_inner(req, ctx).await))
}

async fn get_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let schedule = db::get_search_schedule(&db, &user.id).await?;
    Ok(json_success(json!({ "schedule": schedule }), 200))
}

pub async fn put(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(put_inner(req, ctx).await))
}

fn save_schedule_for(
    user: &User,
    input: ScheduleInput,
    existing: Option<SearchSchedule>,
    is_workspace_owner: bool,
    timestamp: String,
) -> SearchSchedule {
    let community_ids = if input.source == "ckelepel_threads"
        && is_workspace_owner
        && input.community_ids.is_empty()
    {
        default_threads_community_ids()
    } else {
        input.community_ids
    };
    SearchSchedule {
        user_id: user.id.clone(),
        enabled: input.enabled,
        goal: input.goal,
        keywords: json!(input.keywords),
        source: input.source,
        language: input.language,
        limit: input.limit,
        auto_reply: input.auto_reply,
        max_replies_per_run: input.max_replies_per_run,
        community_ids: json!(community_ids),
        last_run_at: existing.as_ref().and_then(|value| value.last_run_at.clone()),
        last_run_status: existing
            .as_ref()
            .and_then(|value| value.last_run_status.clone()),
        last_run_error: existing
            .as_ref()
            .and_then(|value| value.last_run_error.clone()),
        last_fetched_count: existing
            .as_ref()
            .map(|value| value.last_fetched_count)
            .unwrap_or(0),
        last_replied_count: existing
            .as_ref()
            .map(|value| value.last_replied_count)
            .unwrap_or(0),
        created_at: existing
            .map(|value| value.created_at)
            .unwrap_or_else(|| timestamp.clone()),
        updated_at: timestamp,
    }
}

async fn put_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let input = parse_schedule(&body, &ctx.env)?;
    let workspace_owner = is_owner(&user, &ctx.env);
    if !input.community_ids.is_empty() && !workspace_owner {
        return Err(ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Threads Communities are only available to the workspace owner.",
            403,
        ));
    }
    if !rate_limit::enforce(&user.id, "schedule", 20, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let existing = db::get_search_schedule(&db, &user.id).await?;
    let timestamp = crate::api::now_iso();
    let schedule = save_schedule_for(&user, input, existing, workspace_owner, timestamp);
    let saved = db::save_search_schedule(&db, &schedule).await?;
    Ok(json_success(json!({ "schedule": saved }), 200))
}
