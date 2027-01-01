use futures_util::future::join_all;
use serde::Serialize;
use serde_json::Value;
use worker::{EngineDatabase, Env};

use crate::ai::{self, AiError, AnalyzeOutput};
use crate::api::{date_iso_from_ms, now_iso, now_ms, ApiError, ApiResult};
use crate::automation_reply::{
    self, history_matches_schedule_scope, load_scheduled_automation_send_state,
    AutomationSendStateRef, ImmediateAutomationContext,
};
use crate::automation_run_reconcile;
use crate::db;
use crate::domain::summarize_search_analysis;
use crate::heuristic::{apply_content_aware_guards, prefilter_non_relevant};
use crate::lead_service;
use crate::learning;
use crate::models::{Post, SearchHistoryRecord, SearchResultItem};
use crate::reply_quality;

pub const DEFAULT_ANALYSIS_BATCH_BUDGET_MS: f64 = 45_000.0;
pub const ANALYSIS_ITEM_LEASE_MS: f64 = 120_000.0;
pub const ANALYSIS_MIN_ITEM_BUDGET_FLOOR_MS: f64 = 10_000.0;
pub const AUTOMATION_SEND_DEADLINE_HEADROOM_MS: f64 = 12_000.0;
pub const DEFAULT_ANALYSIS_BATCH_CONCURRENCY: i64 = 3;
/// Consecutive rate-limited items that trip the batch circuit breaker. When
/// the provider keeps returning 429, further claims stop and the remaining
/// queue is deferred to the next run instead of burning more retries inside
/// this batch.
pub const ANALYSIS_RATE_LIMIT_BREAK_THRESHOLD: i64 = 2;

fn record_analysis_rate_limit_circuit_break() {
    worker::console_log!("analysis_rate_limit_circuit_break_total");
}
pub const MAX_ANALYSIS_BATCH_CONCURRENCY: i64 = 8;

#[derive(Clone)]
pub struct ScheduledAutomationOptions {
    pub trigger: String,
    pub allow_disabled_schedule: bool,
    pub deadline_at: Option<f64>,
    pub state: Option<AutomationSendStateRef>,
}

#[derive(Default, Clone)]
pub struct ProcessSearchAnalysisOptions {
    pub budget_ms: Option<f64>,
    pub min_item_budget_ms: Option<f64>,
    pub lease_ms: Option<f64>,
    pub concurrency: Option<i64>,
    pub now_ms: Option<f64>,
    pub automation: Option<ScheduledAutomationOptions>,
    /// Hard cap on claimed items per invocation so a single request or cron
    /// tick never exceeds serverless invocation CPU/subrequest budgets.
    pub max_items: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchAnalysisBatchResult {
    pub history: SearchHistoryRecord,
    pub items: Vec<SearchResultItem>,
    pub metrics: Value,
    pub processed: i64,
    pub remaining: i64,
    pub done: bool,
    pub deferred: bool,
    pub backlog_eta_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextSearchAnalysisBatchResult {
    pub history: Option<SearchHistoryRecord>,
    pub processed: i64,
    pub remaining: i64,
    pub done: bool,
    pub has_active: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchAnalysisRetryResult {
    pub history: SearchHistoryRecord,
    pub eligible: i64,
    pub queued: bool,
    pub already_running: bool,
}

/// Establishes how many posts are still waiting for AI analysis. Local
/// prefiltered posts finish faster, so this is a conservative upper bound.
pub fn estimate_analysis_backlog_eta_ms(
    remaining: i64,
    requests_per_min: i64,
    min_interval_ms: i64,
) -> Option<i64> {
    let count = remaining.max(0);
    if count == 0 {
        return None;
    }
    let requests_per_min = requests_per_min.max(1);
    let min_interval_ms = min_interval_ms.max(0);
    let per_item_ms = min_interval_ms.max((60_000 + requests_per_min - 1) / requests_per_min);
    Some(count.saturating_mul(per_item_ms))
}

pub fn effective_analysis_status(item: &SearchResultItem) -> &str {
    if !item.analysis_status.is_empty() {
        item.analysis_status.as_str()
    } else if item.analysis.is_some() {
        "completed"
    } else if item.analysis_error.is_some() {
        "failed"
    } else {
        "pending"
    }
}

fn to_result_new(item: &SearchResultItem) -> db::SearchResultNew<'_> {
    let status = effective_analysis_status(item);
    let deferred_pending = item.analysis_deferred && status == "pending";
    db::SearchResultNew {
        post_id: &item.post.id,
        analysis_status: status,
        analysis_error_code: item.analysis_error_code.as_deref(),
        analysis_error_message: item.analysis_error.as_deref(),
        analysis_attempts: item.analysis_attempts,
        analysis_deferred: item.analysis_deferred,
        seen: !deferred_pending,
    }
}

pub fn apply_analysis_filters(
    items: Vec<SearchResultItem>,
    parameters: &Value,
) -> Vec<SearchResultItem> {
    let mut results = items;
    if let Some(category) = parameters.get("category").and_then(Value::as_str) {
        results.retain(|item| {
            item.analysis
                .as_ref()
                .map(|analysis| analysis.classification == category)
                .unwrap_or(false)
        });
    }
    match parameters
        .get("analysisStatus")
        .and_then(Value::as_str)
        .unwrap_or("")
    {
        "relevant" => {
            results.retain(|item| {
                item.analysis
                    .as_ref()
                    .map(|analysis| analysis.is_relevant)
                    .unwrap_or(false)
            });
        }
        "not_relevant" => {
            results.retain(|item| {
                item.analysis
                    .as_ref()
                    .map(|analysis| !analysis.is_relevant)
                    .unwrap_or(false)
            });
        }
        _ => {}
    }
    results
}

fn normalize_error_message(message: &str, fallback: &str) -> String {
    let collapsed = message.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        // 600 chars keeps the provider's rate-limit diagnostics (limit kind,
        // remaining tokens, reset window) appended to 429 messages.
        trimmed.chars().take(600).collect()
    }
}

async fn reset_retryable_results(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    now_iso: &str,
) -> ApiResult<i64> {
    let items = db::get_search_history_results(db, user_id, history_id).await?;
    let mut reset = 0i64;
    for item in items {
        if item.analysis.is_some() {
            continue;
        }
        let status = effective_analysis_status(&item);
        let lease = item.analysis_lease_expires_at.as_deref();
        let stale_running = status == "running"
            && lease
                .map(|value| value <= now_iso)
                .unwrap_or(true);
        let legacy_cap_skip =
            status == "skipped" && item.analysis_error_code.as_deref() == Some("ANALYSIS_LIMIT");
        if status == "failed" || stale_running || legacy_cap_skip {
            db::update_search_result_status(
                db,
                user_id,
                history_id,
                &item.post.id,
                "pending",
                None,
                None,
                item.analysis_attempts,
                None,
            )
            .await?;
            reset += 1;
        }
    }
    Ok(reset)
}

enum ClaimFailure {
    Ai(AiError),
    Other(String),
}

impl ClaimFailure {
    fn code(&self) -> String {
        match self {
            ClaimFailure::Ai(error) => error.code().to_string(),
            ClaimFailure::Other(_) => "AI_ANALYSIS_FAILED".to_string(),
        }
    }

    fn message(&self, fallback: &str) -> String {
        match self {
            ClaimFailure::Ai(error) => normalize_error_message(&error.message(), fallback),
            ClaimFailure::Other(message) => normalize_error_message(message, fallback),
        }
    }

    fn deadline_exhausted(&self) -> bool {
        matches!(self, ClaimFailure::Ai(error) if error.deadline_exhausted())
    }
}

impl From<ApiError> for ClaimFailure {
    fn from(error: ApiError) -> Self {
        ClaimFailure::Other(error.message)
    }
}

/// Outcome of one claimed analysis item, used by the batch circuit breaker.
pub(crate) struct ClaimOutcome {
    /// True when the item was released back to pending for the next batch.
    pub deferred: bool,
    /// Failure code when the item was marked failed; None otherwise.
    pub failure_code: Option<String>,
}

/// Mirrors `buildImmediateAutomationContext` from `lib/services/search.ts`.
async fn build_immediate_automation_context(
    db: &EngineDatabase,
    user_id: &str,
    history: &SearchHistoryRecord,
    automation: Option<&ScheduledAutomationOptions>,
    now_value: f64,
    analysis_deadline_at: f64,
) -> ApiResult<Option<ImmediateAutomationContext>> {
    if history.parameters.get("schedule") != Some(&Value::Bool(true)) {
        return Ok(None);
    }
    let Some(schedule) = db::get_search_schedule(db, user_id).await? else {
        return Ok(None);
    };
    if !history_matches_schedule_scope(&schedule, history) {
        return Ok(None);
    }
    let trigger = automation
        .map(|options| options.trigger.clone())
        .unwrap_or_else(|| "hourly".to_string());
    let state = match automation.and_then(|options| options.state.clone()) {
        Some(state) => state,
        None => std::sync::Arc::new(std::sync::Mutex::new(
            load_scheduled_automation_send_state(db, &schedule, now_value).await?,
        )),
    };
    let allow_disabled_schedule = automation
        .map(|options| options.allow_disabled_schedule)
        .unwrap_or(false);
    let deadline_at = automation
        .and_then(|options| options.deadline_at)
        .unwrap_or(analysis_deadline_at + AUTOMATION_SEND_DEADLINE_HEADROOM_MS);
    Ok(Some(ImmediateAutomationContext {
        history: history.clone(),
        schedule,
        trigger,
        allow_disabled_schedule,
        deadline_at,
        state,
    }))
}

fn claimed_automation_item(
    post: &Post,
    analysis: crate::models::LeadAnalysis,
    attempts: i64,
) -> SearchResultItem {
    SearchResultItem {
        post: post.clone(),
        analysis: Some(analysis),
        analysis_error: None,
        analysis_error_code: None,
        analysis_status: "completed".to_string(),
        analysis_attempts: attempts,
        analysis_deferred: false,
        analysis_lease_expires_at: None,
        lead_id: None,
    }
}

#[allow(clippy::too_many_arguments)]
async fn process_claimed_inner(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    post: &Post,
    attempts: i64,
    deadline_at: f64,
    learning_preferences: Option<&Value>,
    quality_context: Option<&str>,
    automation: Option<&ImmediateAutomationContext>,
    goal_context: Option<&ai::GoalAnalysisContext>,
) -> Result<bool, ClaimFailure> {
    let existing = db::get_analysis_by_post(db, user_id, &post.id).await?;
    if let Some(existing) = existing {
        let needs_reanalysis = goal_context
            .map(|ctx| ai::analysis_needs_reanalysis(&existing, &ctx.goal))
            .unwrap_or(false);
        if !needs_reanalysis {
            if let Some(context) = automation {
                let item = claimed_automation_item(post, existing, attempts);
                let _ = automation_reply::handle_scheduled_analysis_item(
                    env, db, user_id, &item, context,
                )
                .await;
            }
            db::update_search_result_status(
                db,
                user_id,
                history_id,
                &post.id,
                "completed",
                None,
                None,
                attempts,
                None,
            )
            .await?;
            db::mark_post_seen(db, user_id, &post.id).await?;
            return Ok(false);
        }
    }

    let prefiltered = if goal_context.is_some() {
        None
    } else {
        prefilter_non_relevant(&post.content, post.author_identifier.as_deref())
    };
    if let Some(prefiltered) = prefiltered {
        let calibrated = apply_content_aware_guards(
            learning::calibrate_analysis_with_learning(
                prefiltered,
                &post.content,
                learning_preferences,
            ),
            &post.content,
        );
        if !calibrated.is_relevant {
            let output = AnalyzeOutput {
                analysis: calibrated,
                model_provider: "demo-heuristic".to_string(),
                model_name: "heuristic".to_string(),
                prompt_version: ai::AI_PROMPT_VERSION.to_string(),
            };
            lead_service::save_post_analysis(db, user_id, post, &output).await?;
            db::update_search_result_status(
                db,
                user_id,
                history_id,
                &post.id,
                "completed",
                None,
                None,
                attempts,
                None,
            )
            .await?;
            db::mark_post_seen(db, user_id, &post.id).await?;
            return Ok(false);
        }
    }

    let output = ai::analyze_post_for_goal(
        env,
        &post.content,
        post.author_identifier.as_deref(),
        post.published_at.as_deref(),
        learning_preferences,
        quality_context,
        false,
        Some(deadline_at),
        goal_context,
    )
    .await
    .map_err(ClaimFailure::Ai)?;
    let saved_analysis = lead_service::save_post_analysis(db, user_id, post, &output).await?;

    if let Some(context) = automation {
        let item = claimed_automation_item(post, saved_analysis, attempts);
        let _ =
            automation_reply::handle_scheduled_analysis_item(env, db, user_id, &item, context).await;
    }
    db::update_search_result_status(
        db,
        user_id,
        history_id,
        &post.id,
        "completed",
        None,
        None,
        attempts,
        None,
    )
    .await?;
    db::mark_post_seen(db, user_id, &post.id).await?;
    Ok(false)
}

#[allow(clippy::too_many_arguments)]
async fn process_claimed_item(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    post: Post,
    attempts: i64,
    deadline_at: f64,
    learning_preferences: Option<&Value>,
    quality_context: Option<&str>,
    automation: Option<&ImmediateAutomationContext>,
    goal_context: Option<&ai::GoalAnalysisContext>,
) -> ApiResult<ClaimOutcome> {
    let result = process_claimed_inner(
        env,
        db,
        user_id,
        history_id,
        &post,
        attempts,
        deadline_at,
        learning_preferences,
        quality_context,
        automation,
        goal_context,
    )
    .await;
    match result {
        Ok(deferred) => Ok(ClaimOutcome {
            deferred,
            failure_code: None,
        }),
        Err(failure) => {
            let code = failure.code();
            let message = failure.message("AI analysis failed for this post.");
            // A timeout caused by this invocation's own budget is not a real
            // provider failure. Release the item back to pending so the next
            // batch resumes it without forcing the user to click Retry.
            let budget_exhausted = code == "AI_TIMEOUT"
                && (failure.deadline_exhausted() || now_ms() >= deadline_at - 2_000.0);
            db::update_search_result_status(
                db,
                user_id,
                history_id,
                &post.id,
                if budget_exhausted { "pending" } else { "failed" },
                if budget_exhausted {
                    None
                } else {
                    Some(code.as_str())
                },
                if budget_exhausted {
                    None
                } else {
                    Some(message.as_str())
                },
                attempts,
                None,
            )
            .await?;
            Ok(ClaimOutcome {
                deferred: budget_exhausted,
                failure_code: if budget_exhausted {
                    None
                } else {
                    Some(code)
                },
            })
        }
    }
}

pub async fn process_search_analysis_batch(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    options: &ProcessSearchAnalysisOptions,
) -> ApiResult<Option<SearchAnalysisBatchResult>> {
    let Some(history) = db::get_search_history(db, user_id, history_id).await? else {
        return Ok(None);
    };
    let parameters = history.parameters.clone();

    if parameters.get("analyze") == Some(&Value::Bool(false)) {
        let items = db::get_search_history_results(db, user_id, history_id).await?;
        let filtered = apply_analysis_filters(items.clone(), &parameters);
        if filtered.len() != items.len() {
            let entries: Vec<db::SearchResultNew<'_>> =
                filtered.iter().map(to_result_new).collect();
            db::set_search_history_results(db, user_id, history_id, &entries).await?;
        }
        let status = if filtered.is_empty() {
            "empty"
        } else {
            "completed"
        };
        let mut updated = history.clone();
        if history.status == "queued"
            || history.status == "running"
            || history.completed_at.is_none()
        {
            let completed_at = now_iso();
            updated = db::update_search_history(
                db,
                user_id,
                history_id,
                status,
                filtered.len() as i64,
                None,
                None,
                Some(completed_at.as_str()),
            )
            .await?
            .unwrap_or(history);
        }
        if parameters.get("schedule") == Some(&Value::Bool(true)) {
            automation_run_reconcile::reconcile_schedule_runs_for_history(
                db, user_id, &updated, false,
            )
            .await;
        }
        let metrics = summarize_search_analysis(&filtered).to_json();
        return Ok(Some(SearchAnalysisBatchResult {
            history: updated,
            items: filtered,
            metrics,
            processed: 0,
            remaining: 0,
            done: true,
            deferred: false,
            backlog_eta_ms: None,
        }));
    }

    let learning_profile = db::get_learning_profile(db, user_id).await?;
    let learning_preferences = learning_profile
        .as_ref()
        .map(|profile| profile.preferences.clone());
    let quality_context = reply_quality::get_reply_quality_prompt_context(db, user_id)
        .await;
    let goal_context = ai::GoalAnalysisContext::from_parameters(&parameters);

    let current_time = || options.now_ms.unwrap_or_else(now_ms);
    let budget_ms = options
        .budget_ms
        .unwrap_or(DEFAULT_ANALYSIS_BATCH_BUDGET_MS)
        .max(0.0);
    let lease_ms = options
        .lease_ms
        .unwrap_or(ANALYSIS_ITEM_LEASE_MS)
        .max(1_000.0);
    let default_min_item_budget_ms = ai::get_ai_request_timeout_ms(env)
        .min(ANALYSIS_MIN_ITEM_BUDGET_FLOOR_MS.max(budget_ms));
    let min_item_budget_ms = options
        .min_item_budget_ms
        .unwrap_or(default_min_item_budget_ms)
        .max(0.0);
    let deadline_at = current_time() + budget_ms;
    let automation_context = build_immediate_automation_context(
        db,
        user_id,
        &history,
        options.automation.as_ref(),
        current_time(),
        deadline_at,
    )
    .await
    .unwrap_or(None);

    let current = db::get_search_history_results(db, user_id, history_id).await?;
    let mut reconciled_post_ids: Vec<String> = Vec::new();
    for item in &current {
        if let Some(analysis) = item.analysis.as_ref() {
            if let Some(ctx) = goal_context.as_ref() {
                if ai::analysis_needs_reanalysis(analysis, &ctx.goal) {
                    db::update_search_result_status(
                        db,
                        user_id,
                        history_id,
                        &item.post.id,
                        "pending",
                        None,
                        None,
                        item.analysis_attempts,
                        None,
                    )
                    .await?;
                    continue;
                }
            }
            if effective_analysis_status(item) != "completed" {
                db::update_search_result_status(
                    db,
                    user_id,
                    history_id,
                    &item.post.id,
                    "completed",
                    None,
                    None,
                    item.analysis_attempts,
                    None,
                )
                .await?;
                reconciled_post_ids.push(item.post.id.clone());
            }
        }
    }
    for post_id in &reconciled_post_ids {
        db::mark_post_seen(db, user_id, post_id).await?;
    }
    let mut processed = 0i64;
    let mut deferred = false;
    let mut rate_limit_streak = 0i64;
    let requested_concurrency = if automation_context.is_some() {
        1
    } else {
        options
            .concurrency
            .unwrap_or(DEFAULT_ANALYSIS_BATCH_CONCURRENCY)
    };
    let concurrency = requested_concurrency.clamp(1, MAX_ANALYSIS_BATCH_CONCURRENCY);
    let max_items = options.max_items.map(|value| value.max(0));

    while deadline_at - current_time() >= min_item_budget_ms {
        if let Some(max_items) = max_items {
            if processed >= max_items {
                break;
            }
        }
        let claim_slots = match max_items {
            Some(max_items) => (max_items - processed).clamp(0, concurrency) as usize,
            None => concurrency as usize,
        };
        let mut claimed: Vec<(Post, i64)> = Vec::new();
        for _ in 0..claim_slots {
            if deadline_at - current_time() < min_item_budget_ms {
                break;
            }
            let claimed_at = current_time();
            let claimed_now_iso = date_iso_from_ms(claimed_at);
            let lease_expires_at = date_iso_from_ms(claimed_at + lease_ms);
            match db::claim_next_search_result_analysis(
                db,
                user_id,
                history_id,
                &lease_expires_at,
                &claimed_now_iso,
            )
            .await?
            {
                Some(pair) => claimed.push(pair),
                None => break,
            }
        }
        if claimed.is_empty() {
            break;
        }
        processed += claimed.len() as i64;
        let outcomes = join_all(claimed.into_iter().map(|(post, attempts)| {
            let learning_preferences = learning_preferences.as_ref();
            let quality_context = quality_context.as_deref();
            let automation_context = automation_context.clone();
            let goal_context = goal_context.as_ref();
            async move {
                process_claimed_item(
                    env,
                    db,
                    user_id,
                    history_id,
                    post,
                    attempts,
                    deadline_at,
                    learning_preferences,
                    quality_context,
                    automation_context.as_ref(),
                    goal_context,
                )
                .await
            }
        }))
        .await;
        let mut any_deferred = false;
        let mut stop_batch = false;
        for outcome in outcomes {
            let outcome = outcome?;
            if outcome.deferred {
                any_deferred = true;
                stop_batch = true;
                break;
            }
            if outcome.failure_code.as_deref() == Some("AI_RATE_LIMIT") {
                rate_limit_streak += 1;
                if rate_limit_streak >= ANALYSIS_RATE_LIMIT_BREAK_THRESHOLD {
                    // The provider keeps rejecting requests: stop claiming more
                    // items and let the next scheduled run resume with a
                    // fresh quota window.
                    record_analysis_rate_limit_circuit_break();
                    any_deferred = true;
                    stop_batch = true;
                    break;
                }
            } else {
                rate_limit_streak = 0;
            }
        }
        if stop_batch {
            deferred = true;
            break;
        }
        if any_deferred {
            deferred = true;
            break;
        }
    }

    let refreshed = db::get_search_history_results(db, user_id, history_id).await?;
    let remaining = refreshed
        .iter()
        .filter(|item| matches!(effective_analysis_status(item), "pending" | "running"))
        .count() as i64;
    let done = remaining == 0;

    if !done {
        let mut updated = history.clone();
        let next_status = if processed > 0 {
            "running"
        } else {
            history.status.as_str()
        };
        if history.status != next_status
            || history.error_message.is_some()
            || history.error_code.is_some()
            || history.completed_at.is_some()
        {
            updated = db::update_search_history(
                db,
                user_id,
                history_id,
                next_status,
                history.result_count,
                None,
                None,
                None,
            )
            .await?
            .unwrap_or(history);
        }
        if parameters.get("schedule") == Some(&Value::Bool(true)) {
            automation_run_reconcile::reconcile_schedule_runs_for_history(
                db, user_id, &updated, false,
            )
            .await;
        }
        let config = ai::get_ai_rate_limit_config(env);
        let backlog_eta_ms = estimate_analysis_backlog_eta_ms(
            remaining,
            config.requests_per_min,
            config.min_interval_ms,
        );
        let metrics = summarize_search_analysis(&refreshed).to_json();
        return Ok(Some(SearchAnalysisBatchResult {
            history: updated,
            items: refreshed,
            metrics,
            processed,
            remaining,
            done: false,
            deferred,
            backlog_eta_ms,
        }));
    }

    let filtered = apply_analysis_filters(refreshed.clone(), &parameters);
    if filtered.len() != refreshed.len() {
        let entries: Vec<db::SearchResultNew<'_>> =
            filtered.iter().map(to_result_new).collect();
        db::set_search_history_results(db, user_id, history_id, &entries).await?;
    }

    let failures: Vec<&SearchResultItem> = filtered
        .iter()
        .filter(|item| effective_analysis_status(item) == "failed")
        .collect();
    let status = if filtered.is_empty() {
        "empty"
    } else if !failures.is_empty() {
        "partial"
    } else {
        "completed"
    };
    let mut error_code: Option<String> = None;
    let mut error_message: Option<String> = None;
    if status == "partial" {
        let rate_limited = failures
            .iter()
            .any(|item| item.analysis_error_code.as_deref() == Some("AI_RATE_LIMIT"));
        error_code = Some(if rate_limited {
            "AI_RATE_LIMIT".to_string()
        } else {
            "AI_ANALYSIS_PARTIAL".to_string()
        });
        let reason = if rate_limited {
            " because the AI provider is rate limiting requests"
        } else {
            ""
        };
        let post_word = if filtered.len() == 1 { "post" } else { "posts" };
        error_message = Some(format!(
            "AI analysis failed for {} of {} {}{}. Retry failed analyses to try again.",
            failures.len(),
            filtered.len(),
            post_word,
            reason
        ));
    }

    let completed_at = date_iso_from_ms(current_time());
    let updated = db::update_search_history(
        db,
        user_id,
        history_id,
        status,
        filtered.len() as i64,
        error_message.as_deref(),
        error_code.as_deref(),
        Some(completed_at.as_str()),
    )
    .await?;
    let final_history = updated.unwrap_or(history);
    if parameters.get("schedule") == Some(&Value::Bool(true)) {
        automation_run_reconcile::reconcile_schedule_runs_for_history(
            db,
            user_id,
            &final_history,
            false,
        )
        .await;
    }
    let metrics = summarize_search_analysis(&filtered).to_json();
    Ok(Some(SearchAnalysisBatchResult {
        history: final_history,
        items: filtered,
        metrics,
        processed,
        remaining: 0,
        done: true,
        deferred,
        backlog_eta_ms: None,
    }))
}

pub async fn process_next_search_analysis_batch(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    exclude_history_id: Option<&str>,
    options: &ProcessSearchAnalysisOptions,
) -> ApiResult<NextSearchAnalysisBatchResult> {
    let active =
        db::find_latest_active_search_history(db, user_id, exclude_history_id).await?;
    let Some(active) = active else {
        return Ok(NextSearchAnalysisBatchResult {
            history: None,
            processed: 0,
            remaining: 0,
            done: true,
            has_active: false,
        });
    };
    let Some(batch) =
        process_search_analysis_batch(env, db, user_id, &active.id, options).await?
    else {
        return Ok(NextSearchAnalysisBatchResult {
            history: None,
            processed: 0,
            remaining: 0,
            done: true,
            has_active: false,
        });
    };
    let next = db::find_latest_active_search_history(db, user_id, exclude_history_id).await?;
    Ok(NextSearchAnalysisBatchResult {
        history: Some(batch.history),
        processed: batch.processed,
        remaining: batch.remaining,
        done: batch.done,
        has_active: next.is_some(),
    })
}

pub async fn request_search_analysis_retry(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
) -> ApiResult<SearchAnalysisRetryResult> {
    let Some(history) = db::get_search_history(db, user_id, history_id).await? else {
        return Err(ApiError::not_found("Search history record not found."));
    };
    if history.parameters.get("analyze") == Some(&Value::Bool(false)) {
        return Err(ApiError::new(
            "ANALYSIS_DISABLED",
            "AI analysis was turned off for this search.",
            409,
        ));
    }

    let items = db::get_search_history_results(db, user_id, history_id).await?;
    let current_iso = now_iso();
    let active_running = items.iter().any(|item| {
        item.analysis.is_none()
            && effective_analysis_status(item) == "running"
            && item
                .analysis_lease_expires_at
                .as_deref()
                .map(|lease| !lease.is_empty() && lease > current_iso.as_str())
                .unwrap_or(false)
    });
    if active_running {
        return Ok(SearchAnalysisRetryResult {
            history,
            eligible: 0,
            queued: true,
            already_running: true,
        });
    }

    let eligible = items
        .iter()
        .filter(|item| {
            if item.analysis.is_some() {
                return false;
            }
            let status = effective_analysis_status(item);
            if status == "pending" || status == "failed" {
                return true;
            }
            if status == "skipped"
                && item.analysis_error_code.as_deref() == Some("ANALYSIS_LIMIT")
            {
                return true;
            }
            if status == "running" {
                return item
                    .analysis_lease_expires_at
                    .as_deref()
                    .map(|lease| lease.is_empty() || lease <= current_iso.as_str())
                    .unwrap_or(true);
            }
            false
        })
        .count() as i64;
    if eligible == 0 {
        return Ok(SearchAnalysisRetryResult {
            history,
            eligible: 0,
            queued: false,
            already_running: false,
        });
    }

    reset_retryable_results(db, user_id, history_id, &current_iso).await?;
    let updated = db::update_search_history(
        db,
        user_id,
        history_id,
        "queued",
        history.result_count,
        None,
        None,
        None,
    )
    .await?
    .unwrap_or(history);
    Ok(SearchAnalysisRetryResult {
        history: updated,
        eligible,
        queued: true,
        already_running: false,
    })
}
