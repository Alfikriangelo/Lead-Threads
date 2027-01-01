//! Scheduled automation reply gates and immediate analysis handling.
//! Mirrors `lib/services/automation-reply.ts`.

use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use worker::{EngineDatabase, Env};

use crate::api::{date_iso_from_ms, now_ms, ApiError, ApiResult};
use crate::db;
use crate::lead_service;
use crate::models::{Post, SearchHistoryRecord, SearchResultItem, SearchSchedule};
use crate::observability::{
    raise_alert_safe, record_event_safe, resolve_alert_safe, safe_error_from_api, safe_error_text,
    AlertInput,
};
use crate::reply_pacing;
use crate::reply_quality;
use crate::reply_service::{self, ReplySendError};
use crate::search_date_range;

pub const AUTO_REPLY_MIN_SCORE: i64 = 75;
const GLOBAL_REPLY_ERROR_CODES: [&str; 6] = [
    "rate_limited",
    "token_expired",
    "not_connected",
    "not_authorized",
    "not_configured",
    "disabled",
];
const RECURRING_REPLY_ERROR_WINDOW_MS: f64 = 60.0 * 60_000.0;
const RECURRING_REPLY_ERROR_THRESHOLD: i64 = 3;

#[derive(Debug, Clone, Default)]
pub struct AutomationSendState {
    pub max_replies: i64,
    pub replied: i64,
    pub leads_saved: i64,
    pub errors: Vec<String>,
    pub blocked_reasons: Vec<String>,
    pub incomplete: bool,
    pub halted: bool,
}

pub type AutomationSendStateRef = Arc<Mutex<AutomationSendState>>;

pub fn create_automation_send_state(max_replies_per_run: i64) -> AutomationSendStateRef {
    Arc::new(Mutex::new(AutomationSendState {
        max_replies: max_replies_per_run.max(0),
        ..AutomationSendState::default()
    }))
}

pub fn create_automation_send_state_value(max_replies_per_run: i64) -> AutomationSendState {
    AutomationSendState {
        max_replies: max_replies_per_run.max(0),
        ..AutomationSendState::default()
    }
}

fn add_blocked_reason(state: &mut AutomationSendState, reason: String) {
    if !state.blocked_reasons.iter().any(|item| item == &reason) {
        state.blocked_reasons.push(reason);
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomatedReplyOutcome {
    Sent,
    Skipped,
    Blocked { reason: String },
    Incomplete,
    Error { message: String },
    GlobalError { message: String },
}

impl AutomatedReplyOutcome {
    pub fn kind(&self) -> &'static str {
        match self {
            AutomatedReplyOutcome::Sent => "sent",
            AutomatedReplyOutcome::Skipped => "skipped",
            AutomatedReplyOutcome::Blocked { .. } => "blocked",
            AutomatedReplyOutcome::Incomplete => "incomplete",
            AutomatedReplyOutcome::Error { .. } => "error",
            AutomatedReplyOutcome::GlobalError { .. } => "global_error",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ImmediateAutomationContext {
    pub history: SearchHistoryRecord,
    pub schedule: SearchSchedule,
    pub trigger: String,
    pub allow_disabled_schedule: bool,
    pub deadline_at: f64,
    pub state: AutomationSendStateRef,
}

/// Mirrors `loadScheduledAutomationSendState`.
pub async fn load_scheduled_automation_send_state(
    db: &EngineDatabase,
    schedule: &SearchSchedule,
    now_ms_value: f64,
) -> ApiResult<AutomationSendState> {
    let mut state = create_automation_send_state_value(schedule.max_replies_per_run);
    let last_run_ms = schedule
        .last_run_at
        .as_deref()
        .and_then(crate::http_client::parse_time_ms)
        .unwrap_or(f64::NAN);
    let already_sent = if last_run_ms.is_finite()
        && last_run_ms <= now_ms_value
        && schedule.last_run_at.is_some()
    {
        let last_run_at = schedule.last_run_at.as_deref().unwrap_or("");
        let since = db::count_automation_sent_replies_since(
            db,
            &schedule.user_id,
            last_run_at,
            "all",
        )
        .await?;
        schedule.last_replied_count.max(0) + since
    } else {
        let since_iso = date_iso_from_ms(now_ms_value - 60.0 * 60_000.0);
        db::count_automation_sent_replies_since(
            db,
            &schedule.user_id,
            &since_iso,
            "all",
        )
        .await?
    };
    state.replied = state.max_replies.min(already_sent);
    Ok(state)
}

fn normalize_schedule_scope(value: Option<&str>) -> String {
    value
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn value_string_list(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_scope_keywords(keywords: &[String]) -> Vec<String> {
    let mut normalized: Vec<String> = keywords
        .iter()
        .map(|keyword| normalize_schedule_scope(Some(keyword)))
        .filter(|keyword| !keyword.is_empty())
        .collect();
    normalized.sort();
    normalized.dedup();
    normalized
}

/// Scope work to the schedule's current goal (or keywords when no goal is set).
pub fn history_matches_schedule_scope(
    schedule: &SearchSchedule,
    history: &SearchHistoryRecord,
) -> bool {
    let schedule_goal = normalize_schedule_scope(Some(&schedule.goal));
    let history_goal = normalize_schedule_scope(
        history.parameters.get("goal").and_then(Value::as_str),
    );
    if !schedule_goal.is_empty() {
        return history_goal == schedule_goal;
    }
    if !history_goal.is_empty() {
        return false;
    }
    let schedule_keywords = normalize_scope_keywords(&value_string_list(&schedule.keywords));
    let history_keywords = normalize_scope_keywords(&value_string_list(
        history
            .parameters
            .get("keywords")
            .unwrap_or(&Value::Null),
    ));
    !schedule_keywords.is_empty() && schedule_keywords.join("\u{0}") == history_keywords.join("\u{0}")
}

pub fn is_sendable_lead_status(status: &str) -> bool {
    status != "Contacted" && status != "Converted" && status != "Not Interested"
}

/// Older scheduled histories may still contain posts fetched before the fresh
/// 7-day window existed. Never save or auto-send those stale posts.
pub fn is_in_schedule_freshness_window(published_at: Option<&str>, now_ms_value: f64) -> bool {
    let (from, to) = search_date_range::get_quick_search_date_range("1w", now_ms_value);
    search_date_range::is_within_wib_date_range(
        published_at,
        Some(from.as_str()),
        Some(to.as_str()),
    )
}

/// Canonical current schedule goal (or keyword-derived goal when no goal is set).
pub fn schedule_goal_text(schedule: &SearchSchedule) -> Option<String> {
    let goal = crate::ai::normalize_goal_text(&schedule.goal);
    if !goal.is_empty() {
        return Some(goal);
    }
    let keywords = value_string_list(&schedule.keywords)
        .into_iter()
        .map(|keyword| crate::ai::normalize_goal_text(&keyword))
        .filter(|keyword| !keyword.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    if keywords.is_empty() {
        None
    } else {
        Some(keywords)
    }
}

/// Auto-send requires a real LLM positive goal verdict bound to the current goal.
pub fn analysis_matches_schedule_goal(
    analysis: &crate::models::LeadAnalysis,
    schedule: &SearchSchedule,
) -> bool {
    let goal = schedule_goal_text(schedule);
    crate::ai::analysis_matches_goal(analysis, goal.as_deref())
}

async fn read_recent_auto_reply_errors(
    db: &EngineDatabase,
    user_id: &str,
    now_value: f64,
) -> Option<i64> {
    let events = db::list_automation_events(
        db,
        user_id,
        50,
        0,
        None,
        Some("auto_reply_error"),
    )
    .await
    .ok()?;
    let cutoff = now_value - RECURRING_REPLY_ERROR_WINDOW_MS;
    Some(
        events
            .iter()
            .filter(|event| {
                if event.metadata.get("permanent").and_then(Value::as_bool) == Some(true) {
                    return false;
                }
                crate::http_client::parse_time_ms(&event.created_at)
                    .map(|created| created >= cutoff)
                    .unwrap_or(false)
            })
            .count() as i64,
    )
}

async fn count_recent_auto_reply_errors(db: &EngineDatabase, user_id: &str) -> i64 {
    read_recent_auto_reply_errors(db, user_id, now_ms())
        .await
        .unwrap_or(0)
}

/// Resolves the recurring auto-reply alert once fewer than the threshold of
/// non-permanent errors remain inside the rolling hour window. Runs on every
/// scheduler tick so an old alert cannot stay active merely because no new
/// reply was sent.
pub async fn reconcile_recurring_reply_error_alert(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    now_value: f64,
) {
    if let Some(count) = read_recent_auto_reply_errors(db, user_id, now_value).await {
        if count < RECURRING_REPLY_ERROR_THRESHOLD {
            resolve_alert_safe(db, user_id, "auto_reply_recurring_error").await;
        }
    }
    reconcile_global_reply_error_alert(env, db, user_id, now_value).await;
}

/// Clears a stale `auto_reply_global_error` alert after its cooldown expires or
/// after a later automated reply succeeds. Mirrors the TS reconciliation.
async fn reconcile_global_reply_error_alert(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    now_value: f64,
) {
    let Ok(alerts) = db::list_automation_alerts(db, user_id, false, 50, 0).await else {
        return;
    };
    let Some(alert) = alerts
        .iter()
        .find(|alert| alert.alert_key == "auto_reply_global_error")
    else {
        return;
    };
    let mut latest_error_ms = crate::http_client::parse_time_ms(&alert.last_seen_at)
        .or_else(|| crate::http_client::parse_time_ms(&alert.created_at));
    let mut latest_code = alert
        .metadata
        .get("code")
        .and_then(Value::as_str)
        .map(str::to_string);
    if let Ok(events) = db::list_automation_events(
        db,
        user_id,
        20,
        0,
        None,
        Some("auto_reply_global_error"),
    )
    .await
    {
        for event in events {
            let created_ms = crate::http_client::parse_time_ms(&event.created_at);
            if latest_code.is_none() {
                latest_code = event
                    .metadata
                    .get("code")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
            if let Some(created_ms) = created_ms {
                if latest_error_ms.map(|value| created_ms > value).unwrap_or(true) {
                    latest_error_ms = Some(created_ms);
                    latest_code = event
                        .metadata
                        .get("code")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
            }
            break;
        }
    }
    if let Ok(sent) = db::list_automation_sent_replies(db, user_id, "all", 1, 0).await {
        if let Some(sent_ms) = sent
            .first()
            .and_then(|reply| crate::http_client::parse_time_ms(&reply.sent_at))
        {
            if latest_error_ms.map(|error_ms| sent_ms >= error_ms).unwrap_or(true) {
                resolve_alert_safe(db, user_id, "auto_reply_global_error").await;
                return;
            }
        }
    }
    let pacing = reply_pacing::config_from_env(env);
    if reply_pacing::global_error_alert_expired(
        latest_code.as_deref(),
        latest_error_ms,
        now_value,
        pacing,
    ) {
        resolve_alert_safe(db, user_id, "auto_reply_global_error").await;
    }
}

async fn maybe_raise_recurring_reply_error_alert(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    post_id: &str,
    message: &str,
) {
    let count = count_recent_auto_reply_errors(db, user_id).await;
    if count < RECURRING_REPLY_ERROR_THRESHOLD {
        return;
    }
    let alert_message = format!("{count} replies failed in the last hour. Latest: {message}");
    let metadata = json!({
        "count": count,
        "windowMinutes": 60,
        "leadId": lead_id,
        "postId": post_id,
    });
    raise_alert_safe(
        db,
        user_id,
        AlertInput {
            alert_key: "auto_reply_recurring_error",
            severity: "warning",
            title: "Auto-reply failures are recurring",
            message: &alert_message,
            metadata: Some(&metadata),
        },
    )
    .await;
}

async fn complete_reply_job(db: &EngineDatabase, user_id: &str, job_id: Option<&str>) {
    let Some(job_id) = job_id else {
        return;
    };
    let _ = db::complete_automation_job(db, user_id, job_id).await;
}

async fn retry_reply_job(db: &EngineDatabase, user_id: &str, job_id: Option<&str>) {
    let Some(job_id) = job_id else {
        return;
    };
    let _ = db::retry_automation_job(db, user_id, job_id).await;
}

async fn fail_reply_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: Option<&str>,
    message: &str,
    dead_letter: bool,
) {
    let Some(job_id) = job_id else {
        return;
    };
    let _ = db::fail_automation_job(
        db,
        user_id,
        job_id,
        db::FailAutomationJobInput {
            error: message,
            retry_delay_ms: None,
            now_iso: None,
            dead_letter: Some(dead_letter),
        },
    )
    .await;
}

async fn release_reply_claim(db: &EngineDatabase, user_id: &str, post_id: &str) {
    let _ = db::release_automation_reply(db, user_id, post_id).await;
}

fn is_ai_deadline_error(error: &ReplySendError) -> bool {
    match error {
        ReplySendError::Api(api_error) => api_error.code == "AI_TIMEOUT",
        ReplySendError::Connector(_) => false,
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_attempt_error(
    db: &EngineDatabase,
    user_id: &str,
    item: &SearchResultItem,
    lead_id: &str,
    trigger: &str,
    deadline_at: f64,
    reply_job_id: Option<&str>,
    claimed_reply: &mut bool,
    error: ReplySendError,
) -> AutomatedReplyOutcome {
    if let ReplySendError::Api(api_error) = &error {
        if reply_service::is_already_commented_reply_error(api_error) {
            let _ = db::update_lead(db, user_id, lead_id, Some("Contacted"), None).await;
            let _ = db::complete_automation_reply(db, user_id, &item.post.id, None).await;
            complete_reply_job(db, user_id, reply_job_id).await;
            let metadata = json!({ "postId": item.post.id, "leadId": lead_id });
            record_event_safe(
                db,
                user_id,
                "auto_reply_already_commented",
                "info",
                "The connected account already commented on this post.",
                Some(&metadata),
            )
            .await;
            return AutomatedReplyOutcome::Skipped;
        }
    }
    if now_ms() >= deadline_at || is_ai_deadline_error(&error) {
        if *claimed_reply {
            *claimed_reply = false;
            release_reply_claim(db, user_id, &item.post.id).await;
        }
        retry_reply_job(db, user_id, reply_job_id).await;
        return AutomatedReplyOutcome::Incomplete;
    }
    let message = safe_error_text(
        Some(error.message().as_str()),
        "Could not send an automated reply.",
    );
    let (permanent, connector_code) = match &error {
        ReplySendError::Connector(connector) => (connector.permanent, Some(connector.code.clone())),
        ReplySendError::Api(_) => (false, None),
    };
    if *claimed_reply {
        *claimed_reply = false;
        release_reply_claim(db, user_id, &item.post.id).await;
    }
    if permanent {
        // The post itself cannot be replied to (deleted, private, restricted,
        // or its media ID could not be resolved). Retrying or dead-lettering
        // would only create repeated failure alerts, so treat it as a terminal
        // skip and keep the job completed.
        complete_reply_job(db, user_id, reply_job_id).await;
        let mut metadata = Map::new();
        metadata.insert("postId".into(), json!(item.post.id));
        metadata.insert("leadId".into(), json!(lead_id));
        metadata.insert("trigger".into(), json!(trigger));
        metadata.insert("permanent".into(), json!(true));
        if let Some(code) = &connector_code {
            metadata.insert("code".into(), json!(code));
        }
        let metadata = Value::Object(metadata);
        record_event_safe(
            db,
            user_id,
            "auto_reply_blocked",
            "warning",
            &message,
            Some(&metadata),
        )
        .await;
        return AutomatedReplyOutcome::Skipped;
    }
    fail_reply_job(db, user_id, reply_job_id, &message, false).await;
    let global_error = connector_code
        .as_deref()
        .map(|code| GLOBAL_REPLY_ERROR_CODES.contains(&code))
        .unwrap_or(false)
        && !permanent;
    let mut metadata = Map::new();
    metadata.insert("postId".into(), json!(item.post.id));
    metadata.insert("leadId".into(), json!(lead_id));
    metadata.insert("trigger".into(), json!(trigger));
    metadata.insert("permanent".into(), json!(permanent));
    if let Some(code) = &connector_code {
        metadata.insert("code".into(), json!(code));
    }
    let metadata = Value::Object(metadata);
    record_event_safe(
        db,
        user_id,
        if global_error {
            "auto_reply_global_error"
        } else {
            "auto_reply_error"
        },
        "error",
        &message,
        Some(&metadata),
    )
    .await;
    if global_error {
        let alert_metadata = json!({
            "leadId": lead_id,
            "postId": item.post.id,
            "code": connector_code,
        });
        raise_alert_safe(
            db,
            user_id,
            AlertInput {
                alert_key: "auto_reply_global_error",
                severity: "error",
                title: "Automated replies are halted",
                message: &message,
                metadata: Some(&alert_metadata),
            },
        )
        .await;
        return AutomatedReplyOutcome::GlobalError { message };
    }
    maybe_raise_recurring_reply_error_alert(db, user_id, lead_id, &item.post.id, &message).await;
    AutomatedReplyOutcome::Error { message }
}

/// Publishes one automated reply for a scheduled item after re-checking every
/// eligibility rule. Mirrors `sendAutomatedReplyForScheduledItem`.
#[allow(clippy::too_many_arguments)]
pub async fn send_automated_reply_for_scheduled_item(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    history: &SearchHistoryRecord,
    item: &SearchResultItem,
    schedule: &SearchSchedule,
    trigger: &str,
    allow_disabled_schedule: bool,
    deadline_at: f64,
) -> ApiResult<AutomatedReplyOutcome> {
    if !schedule.auto_reply {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    if !schedule.enabled && !allow_disabled_schedule {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    if !is_in_schedule_freshness_window(item.post.published_at.as_deref(), now_ms()) {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    let Some(analysis) = item.analysis.as_ref() else {
        return Ok(AutomatedReplyOutcome::Skipped);
    };
    if !analysis_matches_schedule_goal(analysis, schedule) {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    if analysis.score < AUTO_REPLY_MIN_SCORE {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    if now_ms() >= deadline_at {
        return Ok(AutomatedReplyOutcome::Incomplete);
    }

    let pacing =
        reply_pacing::get_reply_pacing_state(env, db, user_id, now_ms()).await;
    if !pacing.allowed {
        if trigger == "hourly" {
            return Ok(AutomatedReplyOutcome::Incomplete);
        }
        let reason = pacing
            .reason
            .unwrap_or_else(|| "Automated replies are cooling down.".to_string());
        let metadata = json!({
            "postId": item.post.id,
            "pacing": true,
            "waitUntil": pacing
                .wait_until_ms
                .map(crate::api::date_iso_from_ms),
        });
        record_event_safe(
            db,
            user_id,
            "auto_reply_blocked",
            "warning",
            &reason,
            Some(&metadata),
        )
        .await;
        return Ok(AutomatedReplyOutcome::Blocked { reason });
    }

    let Some(lead) = db::find_lead_by_post(db, user_id, &item.post.id).await? else {
        return Ok(AutomatedReplyOutcome::Skipped);
    };
    let Some(detail) = db::get_lead_detail(db, user_id, &lead.id).await? else {
        return Ok(AutomatedReplyOutcome::Skipped);
    };
    if detail.replies.iter().any(|reply| reply.sent_at.is_some()) {
        return Ok(AutomatedReplyOutcome::Skipped);
    }
    if !is_sendable_lead_status(&detail.lead.status) {
        return Ok(AutomatedReplyOutcome::Skipped);
    }

    let readiness =
        reply_service::get_reply_send_readiness_for_user(env, db, user_id, &item.post).await?;
    if !readiness.ready {
        if readiness.post_sendable {
            if let Some(reason) = readiness.reason {
                let metadata = json!({ "postId": item.post.id, "leadId": lead.id });
                record_event_safe(
                    db,
                    user_id,
                    "auto_reply_blocked",
                    "warning",
                    &reason,
                    Some(&metadata),
                )
                .await;
                return Ok(AutomatedReplyOutcome::Blocked { reason });
            }
        }
        return Ok(AutomatedReplyOutcome::Skipped);
    }

    let created_at_ms = now_ms();
    let claim_now_iso = date_iso_from_ms(created_at_ms);
    let job_lease_ms = 2.0 * 60_000.0;
    let payload = json!({ "leadId": lead.id, "historyId": history.id });
    let queued_result = db::enqueue_automation_job(
        db,
        db::EnqueueAutomationJobInput {
            user_id,
            job_type: "reply",
            dedupe_key: &format!("reply:{}:{}", history.id, item.post.id),
            max_attempts: Some(3),
            available_at: Some(&claim_now_iso),
            payload: &payload,
        },
    )
    .await;
    let reply_job_id: Option<String> = if let Ok(queued) = queued_result {
        if queued.status == "completed" || queued.status == "dead_letter" {
            return Ok(AutomatedReplyOutcome::Skipped);
        }
        let lease_iso = date_iso_from_ms(created_at_ms + job_lease_ms);
        match db::claim_automation_job(
            db,
            user_id,
            &claim_now_iso,
            &lease_iso,
            Some(&["reply"]),
            Some(&queued.id),
        )
        .await
        {
            Ok(Some(claimed)) => Some(claimed.id),
            Ok(None) => return Ok(AutomatedReplyOutcome::Skipped),
            Err(_) => None,
        }
    } else {
        None
    };

    let claim_lease_iso = date_iso_from_ms(created_at_ms + 2.0 * 60_000.0);
    let mut claimed_reply = match db::claim_automation_reply(
        db,
        user_id,
        &item.post.id,
        &lead.id,
        &history.id,
        &claim_now_iso,
        &claim_lease_iso,
    )
    .await
    {
        Ok(Some(_)) => true,
        Ok(None) => {
            retry_reply_job(db, user_id, reply_job_id.as_deref()).await;
            return Ok(AutomatedReplyOutcome::Skipped);
        }
        Err(error) => {
            let message =
                safe_error_from_api(&error, "Could not lock this post for an automated reply.");
            fail_reply_job(db, user_id, reply_job_id.as_deref(), &message, false).await;
            let metadata = json!({ "postId": item.post.id, "leadId": lead.id });
            record_event_safe(
                db,
                user_id,
                "auto_reply_claim_error",
                "error",
                &message,
                Some(&metadata),
            )
            .await;
            return Ok(AutomatedReplyOutcome::Error { message });
        }
    };

    // Prepare the draft, reusing an existing unsent draft while it is fresh.
    let mut draft = detail
        .replies
        .iter()
        .find(|reply| reply.sent_at.is_none())
        .cloned();
    if let Some(existing) = draft.as_ref() {
        if reply_quality::is_reply_draft_stale_for_feedback(db, user_id, &existing.created_at).await
        {
            draft = None;
        }
    }
    let draft = match draft {
        Some(draft) => draft,
        None => match lead_service::generate_draft_reply_for_lead(
            env,
            db,
            user_id,
            &lead.id,
            Some(now_ms()),
            Some(deadline_at),
        )
        .await
        {
            Ok(draft) => draft,
            Err(error) => {
                return Ok(handle_attempt_error(
                    db,
                    user_id,
                    item,
                    &lead.id,
                    trigger,
                    deadline_at,
                    reply_job_id.as_deref(),
                    &mut claimed_reply,
                    ReplySendError::Api(error),
                )
                .await);
            }
        },
    };
    if now_ms() >= deadline_at {
        if claimed_reply {
            release_reply_claim(db, user_id, &item.post.id).await;
        }
        retry_reply_job(db, user_id, reply_job_id.as_deref()).await;
        return Ok(AutomatedReplyOutcome::Incomplete);
    }
    let send_source = if trigger == "hourly" {
        "hourly_automation"
    } else {
        "manual_automation"
    };
    let sent = match reply_service::send_reply_for_user(
        env,
        db,
        user_id,
        &draft.id,
        &draft.generated_content,
        Some(now_ms()),
        Some(deadline_at),
        send_source,
    )
    .await
    {
        Ok(sent) => sent,
        Err(error) => {
            return Ok(handle_attempt_error(
                db,
                user_id,
                item,
                &lead.id,
                trigger,
                deadline_at,
                reply_job_id.as_deref(),
                &mut claimed_reply,
                error,
            )
            .await);
        }
    };

    let _ = db::update_lead(db, user_id, &lead.id, Some("Contacted"), None).await;
    let _ = db::complete_automation_reply(
        db,
        user_id,
        &item.post.id,
        Some(Some(sent.id.as_str())),
    )
    .await;
    complete_reply_job(db, user_id, reply_job_id.as_deref()).await;
    let _ = db::upsert_reply_outcome(
            db,
            db::ReplyOutcomeInput {
                user_id,
                reply_id: &sent.id,
                lead_id: &lead.id,
                sent_at: sent.sent_at.as_deref(),
                evaluation: "pending",
                rejection_reason: None,
                rejection_notes: None,
                model_provider: &draft.model_provider,
                prompt_version: detail.analysis.prompt_version.as_deref(),
                lead_score: Some(detail.analysis.score),
                lead_category: Some(detail.analysis.classification.as_str()),
            },
        )
        .await;
    let metadata = json!({
        "postId": item.post.id,
        "leadId": lead.id,
        "replyId": sent.id,
        "trigger": trigger,
        "score": detail.analysis.score,
    });
    record_event_safe(
        db,
        user_id,
        "auto_reply_sent",
        "info",
        "Automated reply sent.",
        Some(&metadata),
    )
    .await;
    if count_recent_auto_reply_errors(db, user_id).await < RECURRING_REPLY_ERROR_THRESHOLD {
        resolve_alert_safe(db, user_id, "auto_reply_recurring_error").await;
    }
    resolve_alert_safe(db, user_id, "auto_reply_global_error").await;
    Ok(AutomatedReplyOutcome::Sent)
}

pub fn record_automation_outcome(
    state: &AutomationSendStateRef,
    outcome: &AutomatedReplyOutcome,
) {
    let mut state = state.lock().expect("automation state poisoned");
    match outcome {
        AutomatedReplyOutcome::Sent => state.replied += 1,
        AutomatedReplyOutcome::Blocked { reason } => {
            add_blocked_reason(&mut state, reason.clone())
        }
        AutomatedReplyOutcome::Error { message } => state.errors.push(message.clone()),
        AutomatedReplyOutcome::GlobalError { message } => {
            state.errors.push(message.clone());
            state.halted = true;
        }
        AutomatedReplyOutcome::Incomplete => state.incomplete = true,
        AutomatedReplyOutcome::Skipped => {}
    }
}

async fn complete_analysis_job(db: &EngineDatabase, user_id: &str, job_id: Option<&str>) {
    let Some(job_id) = job_id else {
        return;
    };
    let _ = db::complete_automation_job(db, user_id, job_id).await;
}

async fn fail_analysis_job(db: &EngineDatabase, user_id: &str, job_id: Option<&str>, message: &str) {
    let Some(job_id) = job_id else {
        return;
    };
    let _ = db::fail_automation_job(
        db,
        user_id,
        job_id,
        db::FailAutomationJobInput {
            error: message,
            retry_delay_ms: None,
            now_iso: None,
            dead_letter: None,
        },
    )
    .await;
}

/// Saves a matching scheduled lead as soon as its analysis completes and, when
/// auto-send is enabled, sends the reply in the same moment instead of waiting
/// for the next scheduled automation pass. Mirrors `handleScheduledAnalysisItem`.
pub async fn handle_scheduled_analysis_item(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    item: &SearchResultItem,
    context: &ImmediateAutomationContext,
) -> ApiResult<()> {
    let history = &context.history;
    let schedule = &context.schedule;
    let current_ms = now_ms();
    if !is_in_schedule_freshness_window(item.post.published_at.as_deref(), current_ms) {
        return Ok(());
    }
    let Some(analysis) = item.analysis.as_ref() else {
        return Ok(());
    };
    if !analysis_matches_schedule_goal(analysis, schedule) {
        return Ok(());
    }

    let mut analysis_job_id: Option<String> = None;
    let payload = json!({ "historyId": history.id, "postId": item.post.id });
    let available_at = date_iso_from_ms(current_ms);
    if let Ok(queued) = db::enqueue_automation_job(
        db,
        db::EnqueueAutomationJobInput {
            user_id,
            job_type: "analysis",
            dedupe_key: &format!("analysis:{}:{}", history.id, item.post.id),
            max_attempts: Some(3),
            available_at: Some(&available_at),
            payload: &payload,
        },
    )
    .await
    {
        if queued.status == "completed" || queued.status == "dead_letter" {
            return Ok(());
        }
        let lease_iso = date_iso_from_ms(current_ms + 120_000.0);
        match db::claim_automation_job(
            db,
            user_id,
            &available_at,
            &lease_iso,
            Some(&["analysis"]),
            Some(&queued.id),
        )
        .await
        {
            Ok(Some(claimed)) => analysis_job_id = Some(claimed.id),
            Ok(None) => return Ok(()),
            Err(_) => analysis_job_id = None,
        }
    }

    let lead = match db::find_lead_by_post(db, user_id, &item.post.id).await? {
        Some(lead) => lead,
        None => match lead_service::save_lead_for_user(
            db,
            user_id,
            &item.post.id,
            Some(&analysis.id),
        )
        .await
        {
            Ok(lead) => {
                context.state.lock().expect("automation state poisoned").leads_saved += 1;
                lead
            }
            Err(error) => {
                let message = safe_error_from_api(&error, "Could not save a scheduled lead.");
                context.state.lock().expect("automation state poisoned").errors.push(message.clone());
                fail_analysis_job(db, user_id, analysis_job_id.as_deref(), &message).await;
                let metadata = json!({ "postId": item.post.id, "historyId": history.id });
                record_event_safe(
                    db,
                    user_id,
                    "scheduled_lead_save_failed",
                    "error",
                    &message,
                    Some(&metadata),
                )
                .await;
                return Ok(());
            }
        },
    };
    let _ = lead;

    let (halted, budget_done) = {
        let state = context.state.lock().expect("automation state poisoned");
        (state.halted, state.replied >= state.max_replies)
    };
    if halted || budget_done {
        complete_analysis_job(db, user_id, analysis_job_id.as_deref()).await;
        return Ok(());
    }
    let outcome = send_automated_reply_for_scheduled_item(
        env,
        db,
        user_id,
        history,
        item,
        schedule,
        &context.trigger,
        context.allow_disabled_schedule,
        context.deadline_at,
    )
    .await?;
    record_automation_outcome(&context.state, &outcome);
    complete_analysis_job(db, user_id, analysis_job_id.as_deref()).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::LeadAnalysis;

    fn schedule_with(goal: &str, keywords: Value) -> SearchSchedule {
        SearchSchedule {
            user_id: "user-1".to_string(),
            enabled: true,
            goal: goal.to_string(),
            keywords,
            source: "threads".to_string(),
            language: "all".to_string(),
            limit: 3,
            auto_reply: true,
            max_replies_per_run: 2,
            community_ids: json!([]),
            last_run_at: None,
            last_run_status: None,
            last_run_error: None,
            last_fetched_count: 0,
            last_replied_count: 0,
            created_at: "2027-01-01T00:00:00.000Z".to_string(),
            updated_at: "2027-01-01T00:00:00.000Z".to_string(),
        }
    }

    fn analysis_with(
        provider: &str,
        goal_match: Option<bool>,
        goal_text: Option<&str>,
    ) -> LeadAnalysis {
        LeadAnalysis {
            id: "analysis-1".to_string(),
            post_id: "post-1".to_string(),
            user_id: "user-1".to_string(),
            is_relevant: true,
            classification: "Website Development Needed".to_string(),
            intent: "Needs a new business website".to_string(),
            business_context: None,
            requirements: json!([]),
            intent_score: 80,
            relevance_score: 85,
            specificity_score: 70,
            opportunity_score: 75,
            score: 82,
            priority: "High".to_string(),
            explanation: "The author asks for help building a website.".to_string(),
            suggested_reply: Some("Happy to help with your bakery website.".to_string()),
            model_provider: provider.to_string(),
            model_name: Some("test-model".to_string()),
            prompt_version: Some(crate::ai::AI_PROMPT_VERSION.to_string()),
            goal_match,
            goal_match_reason: Some("Test verdict.".to_string()),
            goal_text: goal_text.map(str::to_string),
            post_intent: Some("needs_service".to_string()),
            topics: json!(["website"]),
            feedback: None,
            feedback_updated_at: None,
            created_at: "2027-01-01T00:00:00.000Z".to_string(),
        }
    }

    #[test]
    fn schedule_goal_text_uses_canonical_goal_or_keywords() {
        let explicit = schedule_with("  cari   umkm butuh website ", json!(["website"]));
        assert_eq!(
            schedule_goal_text(&explicit).as_deref(),
            Some("cari umkm butuh website")
        );
        let keyword_only = schedule_with("   ", json!(["website", " butuh   website ", ""]));
        assert_eq!(
            schedule_goal_text(&keyword_only).as_deref(),
            Some("website, butuh website")
        );
        let empty = schedule_with("", json!([]));
        assert_eq!(schedule_goal_text(&empty), None);
    }

    #[test]
    fn semantic_auto_send_gate_requires_llm_verdict_bound_to_schedule_goal() {
        let schedule = schedule_with("butuh website", json!(["website"]));
        let matched = analysis_with("groq:test-model", Some(true), Some("butuh website"));
        assert!(analysis_matches_schedule_goal(&matched, &schedule));
        let heuristic = analysis_with("demo-heuristic", Some(true), Some("butuh website"));
        assert!(!analysis_matches_schedule_goal(&heuristic, &schedule));
        let missing = analysis_with("groq:test-model", None, Some("butuh website"));
        assert!(!analysis_matches_schedule_goal(&missing, &schedule));
        let mismatch = analysis_with("groq:test-model", Some(true), Some("butuh desain logo"));
        assert!(!analysis_matches_schedule_goal(&mismatch, &schedule));
        let keyword_schedule = schedule_with("", json!(["website"]));
        let keyword_match = analysis_with("groq:test-model", Some(true), Some("website"));
        assert!(analysis_matches_schedule_goal(
            &keyword_match,
            &keyword_schedule
        ));
    }
}

#[allow(dead_code)]
fn _keep_types(_: &Post, _: &ApiError) {}
