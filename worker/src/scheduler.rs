//! Scheduled search automation, analysis queue worker, and run summaries.
//! Mirrors `lib/services/scheduler.ts`.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::{json, Map, Value};
use worker::{EngineDatabase, Env};

use crate::analysis_queue::{
    self, ProcessSearchAnalysisOptions, ScheduledAutomationOptions,
};
use crate::api::{date_iso_from_ms, now_ms, ApiError, ApiResult};
use crate::automation_job_recovery;
use crate::automation_reply::{
    self, history_matches_schedule_scope, is_in_schedule_freshness_window,
    is_sendable_lead_status, load_scheduled_automation_send_state, matches_schedule_goal_strictly,
    record_automation_outcome, send_automated_reply_for_scheduled_item, AutomationSendStateRef,
    AUTO_REPLY_MIN_SCORE,
};
use crate::automation_run_reconcile::{
    reconcile_pending_schedule_runs_for_user, reconcile_schedule_runs_for_history,
};
use crate::automation_run_status::{
    estimate_analysis_backlog_eta_ms, format_backlog_eta, summarize_analysis_progress,
    AnalysisProgressSnapshot, PENDING_ANALYSIS_NOTES,
};
use crate::db;
use crate::domain;
use crate::models::{SearchHistoryRecord, SearchResultItem, SearchSchedule, SearchScheduleRun};
use crate::observability::{
    raise_alert_safe, record_event_safe, resolve_alert_safe, safe_error_from_api, AlertInput,
};
use crate::search_date_range;

/// Stay safely inside the route's 60 second max duration.
pub const DEFAULT_SCHEDULE_RUN_BUDGET_MS: f64 = 48_000.0;
/// Background analysis drain budget; leaves headroom under the 60s route limit.
pub const DEFAULT_QUEUE_DRAIN_BUDGET_MS: f64 = 45_000.0;
const MIN_SEARCH_START_BUDGET_MS: f64 = 20_000.0;
/// Time kept after analysis so generated replies can be drafted and published.
const REPLY_RESERVE_MS: f64 = 18_000.0;
/// Bounded slice of the queue cron used to recover abandoned non-scheduled
/// searches (manual searches whose browser tab went away mid-analysis).
const GLOBAL_ANALYSIS_SWEEP_BUDGET_MS: f64 = 12_000.0;
/// Discovery stops early enough to save leads and send pending replies.
const SEARCH_REPLY_RESERVE_MS: f64 = 15_000.0;
/// Minimum time kept for the reply pass after saving leads.
const MIN_REPLY_SEND_BUDGET_MS: f64 = 10_000.0;
/// Do not claim an analysis item with less time than this left.
const MIN_ANALYSIS_ITEM_BUDGET_MS: f64 = 10_000.0;
/// Discovery leaves at least one analysis slot before the next background handoff.
const SEARCH_ANALYSIS_RESERVE_MS: f64 = MIN_ANALYSIS_ITEM_BUDGET_MS;
const RECENT_SCHEDULED_HISTORY_LIMIT: i64 = 100;
/// Scheduled automation cadence, matching the Supabase pg_cron sweep.
const AUTOMATION_INTERVAL_MS: f64 = 20.0 * 60_000.0;
/// Cron invocations process bounded slices inside their wall-clock budget and
/// leave any remainder for the next minute tick (pending result rows / active
/// histories / automation jobs). The item cap keeps a single Vercel Rust
/// invocation from fanning out unbounded work while still allowing the minute
/// queue worker to drain a multi-post backlog well inside the 45s budget.
const CRON_MAX_SCHEDULES_PER_RUN: usize = 1;
const CRON_ANALYSIS_ITEMS_PER_RUN: i64 = 10;
/// Reserve most of each queue tick for active scheduled histories so abandoned
/// manual searches cannot starve scheduled automation.
const CRON_MANUAL_SWEEP_ITEMS_PER_RUN: i64 = 4;
const CRON_MAX_REPLIES_PER_INVOCATION: i64 = 1;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRunResult {
    pub user_id: String,
    pub status: String,
    pub fetched_count: i64,
    pub leads_saved_count: i64,
    pub replied_count: i64,
    pub analysis_pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledSearchSummary {
    pub schedules_checked: i64,
    pub schedules_succeeded: i64,
    pub schedules_partial: i64,
    pub schedules_failed: i64,
    pub total_fetched: i64,
    pub total_replied: i64,
    pub results: Vec<ScheduleRunResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledQueueHistoryResult {
    pub user_id: String,
    pub history_id: String,
    pub processed: i64,
    pub remaining: i64,
    pub done: bool,
    pub replied: i64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledQueueSummary {
    pub schedules_checked: i64,
    pub histories_processed: i64,
    pub total_processed: i64,
    pub total_pending: i64,
    pub total_replied: i64,
    pub results: Vec<ScheduledQueueHistoryResult>,
}

struct RunProgress {
    fetched_count: i64,
    leads_saved_count: i64,
    replied_count: i64,
    analysis_pending: bool,
    search_history_id: Option<String>,
}

impl Default for RunProgress {
    fn default() -> Self {
        Self {
            fetched_count: 0,
            leads_saved_count: 0,
            replied_count: 0,
            analysis_pending: false,
            search_history_id: None,
        }
    }
}

fn string_list(value: &Value) -> Vec<String> {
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

fn join_errors(errors: &[String]) -> Option<String> {
    let mut unique: Vec<String> = Vec::new();
    for error in errors {
        let trimmed = error.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !unique.iter().any(|item| item == trimmed) {
            unique.push(trimmed.to_string());
        }
    }
    if unique.is_empty() {
        return None;
    }
    let joined = unique.join(" ");
    let truncated: String = joined.chars().take(320).collect();
    Some(truncated)
}

fn normalize_schedule_for_run(env: &Env, schedule: &SearchSchedule) -> SearchSchedule {
    let mut normalized = schedule.clone();
    normalized.keywords = json!(domain::normalize_keywords(&string_list(&schedule.keywords)));
    normalized.community_ids = json!(domain::normalize_threads_community_ids(&string_list(
        &schedule.community_ids
    )));
    if !domain::is_one_of(&normalized.language, &domain::SEARCH_POST_LANGUAGES) {
        normalized.language = "all".to_string();
    }
    if let Some(source) = domain::normalize_search_source(&normalized.source) {
        normalized.source = source.to_string();
    }
    let max_results = domain::search_max_results(env);
    let limit = if normalized.limit < 1 {
        1
    } else {
        normalized.limit.min(max_results)
    };
    normalized.limit = limit;
    if !(1..=20).contains(&normalized.max_replies_per_run) {
        normalized.max_replies_per_run = normalized.max_replies_per_run.clamp(1, 20);
    }
    normalized
}

fn is_active_history(history: &SearchHistoryRecord) -> bool {
    history.completed_at.is_none() || history.status == "queued" || history.status == "running"
}

fn is_analysis_deferral_note(message: &str) -> bool {
    PENDING_ANALYSIS_NOTES
        .iter()
        .any(|note| message.contains(note))
}

async fn save_schedule_run(
    db: &EngineDatabase,
    trigger: &str,
    schedule: &SearchSchedule,
    status: &str,
    started_at: f64,
    finished_at: f64,
    fetched_count: i64,
    leads_saved_count: i64,
    replied_count: i64,
    analysis_pending: bool,
    search_history_id: Option<&str>,
    error_message: Option<&str>,
) {
    let run = SearchScheduleRun {
        id: crate::api::new_id(),
        user_id: schedule.user_id.clone(),
        trigger: trigger.to_string(),
        status: status.to_string(),
        goal: schedule.goal.clone(),
        keywords: schedule.keywords.clone(),
        source: schedule.source.clone(),
        auto_reply: schedule.auto_reply,
        started_at: date_iso_from_ms(started_at),
        finished_at: date_iso_from_ms(finished_at),
        fetched_count,
        leads_saved_count,
        replied_count,
        analysis_pending,
        search_history_id: search_history_id.map(str::to_string),
        error_message: error_message.map(str::to_string),
    };
    let _ = db::create_search_schedule_run(db, &run).await;
}

async fn alert_for_queue_health(
    db: &EngineDatabase,
    user_id: &str,
    now_value: f64,
) {
    crate::automation_reply::reconcile_recurring_reply_error_alert(db, user_id, now_value).await;
    // Older permanent reply-target failures were dead-lettered. Retrying
    // cannot fix them, so complete them quietly and clear stale alerts.
    if let Ok(jobs) = db::list_automation_jobs(db, user_id, 200).await {
        for job in jobs.iter().filter(|job| {
            job.status == "dead_letter"
                && job.job_type == "reply"
                && crate::threads::is_permanent_threads_reply_error(job.last_error.as_deref())
        }) {
            if db::complete_automation_job(db, user_id, &job.id).await.is_ok() {
                let message = job.last_error.clone().unwrap_or_else(|| {
                    "Skipped a reply to a Threads post that is no longer available.".to_string()
                });
                let metadata = json!({ "jobId": job.id, "permanent": true });
                record_event_safe(
                    db,
                    user_id,
                    "auto_reply_blocked",
                    "warning",
                    &message,
                    Some(&metadata),
                )
                .await;
            }
        }
    }
    let Ok(counts) = db::automation_queue_health_counts(db, user_id, now_value).await else {
        return;
    };
    let dead_letter = counts.dead_letter;
    let stale_pending = counts.stale_pending;
    if dead_letter > 0 {
        let message = format!(
            "{dead_letter} automation {} dead-lettered. Retry them from the Automation page after fixing the cause.",
            if dead_letter == 1 {
                "job is"
            } else {
                "jobs are"
            }
        );
        let metadata = json!({ "count": dead_letter });
        raise_alert_safe(
            db,
            user_id,
            AlertInput {
                alert_key: "automation_jobs_dead_letter",
                severity: "warning",
                title: "Automation jobs need a retry",
                message: &message,
                metadata: Some(&metadata),
            },
        )
        .await;
    } else {
        resolve_alert_safe(db, user_id, "automation_jobs_dead_letter").await;
    }
    if stale_pending > 0 {
        let message = format!(
            "{stale_pending} automation {} stuck pending or past its lease for more than 5 minutes.",
            if stale_pending == 1 {
                "job has been"
            } else {
                "jobs have been"
            }
        );
        let metadata = json!({ "count": stale_pending });
        raise_alert_safe(
            db,
            user_id,
            AlertInput {
                alert_key: "automation_jobs_stale_pending",
                severity: "warning",
                title: "Automation jobs are stuck",
                message: &message,
                metadata: Some(&metadata),
            },
        )
        .await;
    } else {
        resolve_alert_safe(db, user_id, "automation_jobs_stale_pending").await;
    }
}

async fn list_scheduled_histories(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Vec<SearchHistoryRecord>> {
    let history = db::list_search_history(db, user_id, RECENT_SCHEDULED_HISTORY_LIMIT, 0).await?;
    Ok(history
        .into_iter()
        .filter(|item| item.parameters.get("schedule") == Some(&Value::Bool(true)))
        .collect())
}

struct DrainResult {
    done: bool,
    #[allow(dead_code)]
    processed: i64,
}

#[allow(clippy::too_many_arguments)]
async fn drain_history_analysis(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    deadline_ms: f64,
    automation_deadline_ms: f64,
    trigger: &str,
    automation_state: &AutomationSendStateRef,
    max_items: Option<i64>,
) -> ApiResult<DrainResult> {
    let mut processed = 0i64;
    let mut done = false;
    let mut items_left = max_items.unwrap_or(i64::MAX).max(0);
    loop {
        if items_left <= 0 {
            break;
        }
        let remaining = deadline_ms - now_ms();
        if remaining <= 0.0 {
            break;
        }
        let options = ProcessSearchAnalysisOptions {
            budget_ms: Some(remaining),
            min_item_budget_ms: Some(MIN_ANALYSIS_ITEM_BUDGET_MS),
            lease_ms: Some(120_000.0),
            concurrency: None,
            now_ms: None,
            automation: Some(ScheduledAutomationOptions {
                trigger: trigger.to_string(),
                allow_disabled_schedule: true,
                deadline_at: Some(automation_deadline_ms),
                state: Some(automation_state.clone()),
            }),
            max_items: Some(items_left),
        };
        let batch =
            analysis_queue::process_search_analysis_batch(env, db, user_id, history_id, &options)
                .await?;
        let Some(batch) = batch else {
            done = true;
            break;
        };
        processed += batch.processed;
        items_left -= batch.processed.max(0);
        if batch.done {
            done = true;
            break;
        }
        if batch.deferred || batch.processed == 0 || items_left <= 0 {
            break;
        }
    }
    if !done {
        done = match db::get_search_history(db, user_id, history_id).await? {
            Some(refreshed) => !is_active_history(&refreshed),
            None => true,
        };
    }
    Ok(DrainResult { done, processed })
}

fn build_schedule_search_input(
    env: &Env,
    schedule: &SearchSchedule,
    now_value: f64,
    community_ids: &[String],
) -> ApiResult<crate::routes::search::SearchInput> {
    let (date_from, date_to) = search_date_range::get_quick_search_date_range("1w", now_value);
    let max_results = domain::search_max_results(env);
    let mut body = Map::new();
    if !schedule.goal.is_empty() {
        body.insert("goal".to_string(), json!(schedule.goal));
    }
    body.insert("keywords".to_string(), schedule.keywords.clone());
    body.insert("source".to_string(), json!(schedule.source));
    body.insert(
        "limit".to_string(),
        json!(schedule.limit.min(max_results)),
    );
    body.insert("language".to_string(), json!(schedule.language));
    body.insert("dateFrom".to_string(), json!(date_from));
    body.insert("dateTo".to_string(), json!(date_to));
    body.insert("analyze".to_string(), json!(true));
    if !community_ids.is_empty() {
        body.insert("communityIds".to_string(), json!(community_ids));
    }
    crate::routes::search::parse_search_body(&Value::Object(body), &[], env)
}

async fn resolve_schedule_community_ids(
    env: &Env,
    schedule: &SearchSchedule,
    user_id: &str,
) -> Vec<String> {
    let explicit = string_list(&schedule.community_ids);
    if !explicit.is_empty() {
        return explicit;
    }
    if schedule.source != "ckelepel_threads" {
        return Vec::new();
    }
    match crate::auth::find_user_by_id(env, user_id).await {
        Ok(Some(user))
            if user.email.trim().to_lowercase()
                == domain::DEFAULT_OWNER_EMAIL.to_lowercase() =>
        {
            domain::default_threads_community_ids()
        }
        _ => Vec::new(),
    }
}

struct EnsureLeadsResult {
    new_leads: i64,
    errors: Vec<String>,
    incomplete: bool,
}

async fn ensure_relevant_leads(
    db: &EngineDatabase,
    user_id: &str,
    histories: &[SearchHistoryRecord],
    deadline_ms: f64,
) -> EnsureLeadsResult {
    let mut new_leads = 0i64;
    let mut errors: Vec<String> = Vec::new();
    let mut incomplete = false;
    let mut known_lead_post_ids: HashSet<String> = HashSet::new();
    match db::list_lead_post_ids(db, user_id).await {
        Ok(post_ids) => {
            for post_id in post_ids {
                known_lead_post_ids.insert(post_id);
            }
        }
        Err(error) => {
            errors.push(safe_error_from_api(
                &error,
                "Could not load existing leads for the schedule.",
            ));
        }
    }
    'outer: for history in histories {
        if now_ms() >= deadline_ms {
            incomplete = true;
            break;
        }
        let items = match db::get_search_history_results(db, user_id, &history.id).await {
            Ok(items) => items,
            Err(error) => {
                errors.push(safe_error_from_api(
                    &error,
                    "Could not load scheduled search results.",
                ));
                continue;
            }
        };
        for item in items {
            if now_ms() >= deadline_ms {
                incomplete = true;
                break 'outer;
            }
            if !is_in_schedule_freshness_window(item.post.published_at.as_deref(), now_ms()) {
                continue;
            }
            let Some(analysis) = item.analysis.as_ref() else {
                continue;
            };
            if !analysis.is_relevant {
                continue;
            }
            if crate::heuristic::detect_non_buyer_guard(&item.post.content).is_some() {
                continue;
            }
            if !matches_schedule_goal_strictly(history, &item) {
                continue;
            }
            if known_lead_post_ids.contains(&item.post.id) {
                continue;
            }
            match crate::lead_service::save_lead_for_user(
                db,
                user_id,
                &item.post.id,
                Some(analysis.id.as_str()),
            )
            .await
            {
                Ok(_) => {
                    known_lead_post_ids.insert(item.post.id.clone());
                    new_leads += 1;
                }
                Err(error) => {
                    errors.push(safe_error_from_api(&error, "Could not save a scheduled lead."));
                }
            }
        }
    }
    EnsureLeadsResult {
        new_leads,
        errors,
        incomplete,
    }
}

struct PendingReplyScope {
    histories: Vec<SearchHistoryRecord>,
    post_ids: HashSet<String>,
}

async fn find_pending_automation_reply_scope(
    db: &EngineDatabase,
    schedule: &SearchSchedule,
    histories: &[SearchHistoryRecord],
    now_value: f64,
) -> ApiResult<PendingReplyScope> {
    if histories.is_empty() {
        return Ok(PendingReplyScope {
            histories: Vec::new(),
            post_ids: HashSet::new(),
        });
    }
    let leads =
        db::list_sendable_qualified_leads(db, &schedule.user_id, AUTO_REPLY_MIN_SCORE).await?;
    let lead_by_post: HashMap<String, crate::models::LeadListItem> = leads
        .iter()
        .map(|lead| (lead.lead.post_id.clone(), lead.clone()))
        .collect();
    let mut candidate_post_ids: Vec<String> = Vec::new();
    for lead in &leads {
        if !is_sendable_lead_status(&lead.lead.status) {
            continue;
        }
        if !lead.analysis.is_relevant {
            continue;
        }
        if lead.analysis.score < AUTO_REPLY_MIN_SCORE {
            continue;
        }
        if !is_in_schedule_freshness_window(lead.post.published_at.as_deref(), now_value) {
            continue;
        }
        if crate::heuristic::detect_non_buyer_guard(&lead.post.content).is_some() {
            continue;
        }
        if !crate::threads::is_threads_reply_target(&lead.post.source, &lead.post.external_post_id)
        {
            continue;
        }
        candidate_post_ids.push(lead.lead.post_id.clone());
    }
    if candidate_post_ids.is_empty() {
        return Ok(PendingReplyScope {
            histories: Vec::new(),
            post_ids: HashSet::new(),
        });
    }
    let history_ids: Vec<String> = histories.iter().map(|history| history.id.clone()).collect();
    let links = db::find_search_result_history_links(
        db,
        &schedule.user_id,
        &history_ids,
        &candidate_post_ids,
    )
    .await?;
    let history_by_id: HashMap<String, SearchHistoryRecord> = histories
        .iter()
        .map(|history| (history.id.clone(), history.clone()))
        .collect();
    let mut post_ids: HashSet<String> = HashSet::new();
    let mut matched_history_ids: HashSet<String> = HashSet::new();
    for link in links {
        let Some(history) = history_by_id.get(&link.history_id) else {
            continue;
        };
        let Some(lead) = lead_by_post.get(&link.post_id) else {
            continue;
        };
        let item = SearchResultItem {
            post: lead.post.clone(),
            analysis: Some(lead.analysis.clone()),
            analysis_error: None,
            analysis_error_code: None,
            analysis_status: "completed".to_string(),
            analysis_attempts: 0,
            analysis_deferred: false,
            analysis_lease_expires_at: None,
            lead_id: Some(lead.lead.id.clone()),
        };
        if !matches_schedule_goal_strictly(history, &item) {
            continue;
        }
        post_ids.insert(link.post_id);
        matched_history_ids.insert(link.history_id);
    }
    Ok(PendingReplyScope {
        histories: histories
            .iter()
            .filter(|history| matched_history_ids.contains(&history.id))
            .cloned()
            .collect(),
        post_ids,
    })
}

#[allow(clippy::too_many_arguments)]
async fn send_scheduled_replies(
    env: &Env,
    db: &EngineDatabase,
    schedule: &SearchSchedule,
    trigger: &str,
    histories: &[SearchHistoryRecord],
    deadline_ms: f64,
    state: &AutomationSendStateRef,
    candidate_post_ids: Option<&HashSet<String>>,
) -> ApiResult<Vec<String>> {
    if !schedule.auto_reply {
        return Ok(Vec::new());
    }
    if !crate::threads::is_threads_configured(env) {
        return Ok(vec![
            "Auto-send is enabled, but sending replies is currently unavailable, so replies were not sent."
                .to_string(),
        ]);
    }
    let mut remaining_candidates = candidate_post_ids.cloned();
    if remaining_candidates
        .as_ref()
        .map(|set| set.is_empty())
        .unwrap_or(false)
    {
        return Ok(Vec::new());
    }

    'outer: for history in histories {
        let (replied, max_replies, halted) = {
            let guard = state.lock().expect("automation state poisoned");
            (guard.replied, guard.max_replies, guard.halted)
        };
        if replied >= max_replies || halted {
            break;
        }
        if remaining_candidates
            .as_ref()
            .map(|set| set.is_empty())
            .unwrap_or(false)
        {
            break;
        }
        if now_ms() >= deadline_ms {
            state.lock().expect("automation state poisoned").incomplete = true;
            break;
        }
        let items = match db::get_search_history_results(db, &schedule.user_id, &history.id).await {
            Ok(items) => items,
            Err(error) => {
                state.lock().expect("automation state poisoned").errors.push(safe_error_from_api(
                    &error,
                    "Could not load scheduled search results.",
                ));
                continue;
            }
        };
        for item in items {
            let (replied, max_replies, halted) = {
                let guard = state.lock().expect("automation state poisoned");
                (guard.replied, guard.max_replies, guard.halted)
            };
            if replied >= max_replies {
                break 'outer;
            }
            if halted {
                break 'outer;
            }
            if remaining_candidates
                .as_ref()
                .map(|set| set.is_empty())
                .unwrap_or(false)
            {
                break 'outer;
            }
            if now_ms() >= deadline_ms {
                state.lock().expect("automation state poisoned").incomplete = true;
                break 'outer;
            }
            if let Some(candidates) = &remaining_candidates {
                if !candidates.contains(&item.post.id) {
                    continue;
                }
            }
            if item.analysis_status == "running" || item.analysis_status == "pending" {
                continue;
            }
            if !is_in_schedule_freshness_window(item.post.published_at.as_deref(), now_ms()) {
                continue;
            }
            let Some(analysis) = item.analysis.as_ref() else {
                continue;
            };
            if !analysis.is_relevant {
                continue;
            }
            if crate::heuristic::detect_non_buyer_guard(&item.post.content).is_some() {
                continue;
            }
            if !matches_schedule_goal_strictly(history, &item) {
                continue;
            }
            if analysis.score < AUTO_REPLY_MIN_SCORE {
                continue;
            }
            let outcome = send_automated_reply_for_scheduled_item(
                env,
                db,
                &schedule.user_id,
                history,
                &item,
                schedule,
                trigger,
                true,
                deadline_ms,
            )
            .await?;
            record_automation_outcome(state, &outcome);
            let kind = outcome.kind();
            if let Some(candidates) = remaining_candidates.as_mut() {
                if kind != "incomplete" && kind != "global_error" {
                    candidates.remove(&item.post.id);
                }
            }
            if kind == "incomplete" || kind == "global_error" {
                break 'outer;
            }
        }
    }
    Ok(Vec::new())
}

async fn finish_discovery_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: Option<&str>,
    error_message: Option<&str>,
) {
    let Some(job_id) = job_id else {
        return;
    };
    if let Some(message) = error_message {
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
    } else {
        let _ = db::complete_automation_job(db, user_id, job_id).await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_one_schedule_inner(
    env: &Env,
    db: &EngineDatabase,
    schedule: &SearchSchedule,
    trigger: &str,
    started_at: f64,
    deadline_ms: f64,
    analysis_deadline_ms: f64,
    state: &AutomationSendStateRef,
    progress: &mut RunProgress,
    discovery_job_id: Option<&str>,
) -> ApiResult<ScheduleRunResult> {
    let user_id = schedule.user_id.as_str();
    let background_cron = trigger == "hourly";
    let effective_community_ids = resolve_schedule_community_ids(env, schedule, user_id).await;

    let mut had_active_history = false;
    if !background_cron {
        let _ = automation_job_recovery::recover_orphaned_automation_jobs_for_user(
            env,
            db,
            user_id,
            now_ms(),
            analysis_deadline_ms,
            Some(trigger),
            Some(state),
        )
        .await;

        let histories = list_scheduled_histories(db, user_id).await?;
        let active = histories
            .iter()
            .find(|history| is_active_history(history))
            .cloned();
        if let Some(active) = active {
            had_active_history = true;
            progress.search_history_id = Some(active.id.clone());
            let drained = drain_history_analysis(
                env,
                db,
                user_id,
                &active.id,
                analysis_deadline_ms,
                deadline_ms,
                trigger,
                state,
                Some(CRON_ANALYSIS_ITEMS_PER_RUN),
            )
            .await?;
            if !drained.done {
                progress.analysis_pending = true;
            }
        }
    }

    let mut queued_new_history_id: Option<String> = None;
    let search_deadline_ms = if schedule.auto_reply {
        deadline_ms - SEARCH_REPLY_RESERVE_MS
    } else {
        deadline_ms
    }
    .min(analysis_deadline_ms - SEARCH_ANALYSIS_RESERVE_MS);
    if now_ms() < deadline_ms - MIN_SEARCH_START_BUDGET_MS && now_ms() < search_deadline_ms {
        let search_start = now_ms();
        let rotation_seed = (search_start / AUTOMATION_INTERVAL_MS).floor() as i64;
        let search_deadline_at = now_ms() + (search_deadline_ms - search_start).max(0.0);
        let input =
            build_schedule_search_input(env, schedule, search_start, &effective_community_ids)?;
        let outcome = crate::routes::search::run_search_for_scheduler(
            env,
            user_id,
            &input,
            true,
            Some(rotation_seed),
            Some(search_deadline_at),
        )
        .await?;
        progress.fetched_count = outcome.items.len() as i64;
        progress.search_history_id = Some(outcome.history.id.clone());
        if outcome.status == "queued" || outcome.status == "running" {
            queued_new_history_id = Some(outcome.history.id.clone());
        }
    }

    let mut errors: Vec<String> = Vec::new();
    let mut reply_blocked_reasons: Vec<String> = Vec::new();
    let mut lead_result_new_leads = 0i64;
    if background_cron {
        // Scheduled cron only runs discovery; the per-minute queue drains pending
        // analyses and sends replies so this invocation stays inside free limits.
        if queued_new_history_id.is_some() || had_active_history {
            progress.analysis_pending = true;
        }
    } else {
        let histories = list_scheduled_histories(db, user_id).await?;
        let scoped_histories: Vec<SearchHistoryRecord> = histories
            .into_iter()
            .filter(|history| history_matches_schedule_scope(schedule, history))
            .collect();
        let lead_deadline_ms = if schedule.auto_reply {
            deadline_ms - MIN_REPLY_SEND_BUDGET_MS
        } else {
            deadline_ms
        };
        let lead_result =
            ensure_relevant_leads(db, user_id, &scoped_histories, lead_deadline_ms).await;
        lead_result_new_leads = lead_result.new_leads;
        errors.extend(lead_result.errors.clone());
        if lead_result.incomplete {
            errors.push(
                "Some leads will be saved automatically as analysis continues.".to_string(),
            );
        }

        reply_blocked_reasons = send_scheduled_replies(
            env,
            db,
            schedule,
            trigger,
            &scoped_histories,
            deadline_ms,
            state,
            None,
        )
        .await?;

        if let Some(history_id) = queued_new_history_id {
            if now_ms() < analysis_deadline_ms {
                let drained = drain_history_analysis(
                    env,
                    db,
                    user_id,
                    &history_id,
                    analysis_deadline_ms,
                    deadline_ms,
                    trigger,
                    state,
                    Some(CRON_ANALYSIS_ITEMS_PER_RUN),
                )
                .await?;
                if !drained.done {
                    progress.analysis_pending = true;
                }
            } else {
                progress.analysis_pending = true;
            }
        }
    }

    let (state_replied, state_leads_saved, state_errors, state_incomplete, state_blocked) = {
        let guard = state.lock().expect("automation state poisoned");
        (
            guard.replied,
            guard.leads_saved,
            guard.errors.clone(),
            guard.incomplete,
            guard.blocked_reasons.clone(),
        )
    };
    progress.leads_saved_count = state_leads_saved + lead_result_new_leads;
    progress.replied_count = state_replied;
    let state_errors_empty = state_errors.is_empty();
    errors.extend(state_errors);
    if state_incomplete {
        errors.push(
            "Auto-reply continues automatically as more posts finish analyzing.".to_string(),
        );
    }
    if state_replied == 0 && state_errors_empty {
        let first_blocked = reply_blocked_reasons
            .first()
            .cloned()
            .or_else(|| state_blocked.first().cloned());
        if let Some(reason) = first_blocked {
            errors.push(reason);
        }
    }
    if progress.analysis_pending {
        errors.push(
            "Some analyses are still queued and will continue automatically in the background."
                .to_string(),
        );
    }

    let status = if errors.is_empty() { "success" } else { "partial" };
    let error_message = join_errors(&errors);
    let analysis_only_deferral =
        status == "partial" && errors.iter().all(|message| is_analysis_deferral_note(message));
    let analysis_progress: Option<AnalysisProgressSnapshot> =
        if let Some(history_id) = progress.search_history_id.as_deref() {
            match db::get_search_history_results(db, user_id, history_id).await {
                Ok(items) => Some(summarize_analysis_progress(&items)),
                Err(_) => None,
            }
        } else {
            None
        };
    let backlog_remaining = analysis_progress
        .map(|progress| (progress.total - progress.completed).max(0))
        .unwrap_or(0);
    let config = crate::ai::get_ai_rate_limit_config(env);
    let backlog_eta_ms = if progress.analysis_pending && backlog_remaining > 0 {
        estimate_analysis_backlog_eta_ms(
            backlog_remaining as f64,
            Some(config.requests_per_min),
            Some(config.min_interval_ms),
        )
    } else {
        None
    };

    let finished_at = now_ms();
    let finished_iso = date_iso_from_ms(finished_at);
    db::update_search_schedule_run(
        db,
        user_id,
        db::UpdateSearchScheduleRunPatch {
            last_run_at: Some(&finished_iso),
            last_run_status: Some(status),
            last_run_error: Some(error_message.as_deref()),
            last_fetched_count: Some(progress.fetched_count),
            last_replied_count: Some(progress.replied_count),
        },
    )
    .await?;
    save_schedule_run(
        db,
        trigger,
        schedule,
        status,
        started_at,
        finished_at,
        progress.fetched_count,
        progress.leads_saved_count,
        progress.replied_count,
        progress.analysis_pending,
        progress.search_history_id.as_deref(),
        error_message.as_deref(),
    )
    .await;
    finish_discovery_job(db, user_id, discovery_job_id, None).await;

    let completed = analysis_progress.map(|value| value.completed).unwrap_or(0);
    let total = analysis_progress.map(|value| value.total).unwrap_or(0);
    let eta_suffix = match backlog_eta_ms {
        Some(eta) => format!(
            ", about {} remaining",
            format_backlog_eta(Some(eta as f64)).unwrap_or_default()
        ),
        None => String::new(),
    };
    let level = if analysis_only_deferral {
        "info"
    } else if status == "partial" {
        "warning"
    } else {
        "info"
    };
    let message = if analysis_only_deferral {
        format!("Background analysis continues ({completed}/{total} analyzed{eta_suffix}).")
    } else if let Some(error_message) = &error_message {
        format!("Automation run finished with notes: {error_message}")
    } else {
        "Scheduled automation run completed.".to_string()
    };
    let mut metadata = Map::new();
    metadata.insert("trigger".into(), json!(trigger));
    metadata.insert("status".into(), json!(status));
    metadata.insert("fetchedCount".into(), json!(progress.fetched_count));
    metadata.insert(
        "leadsSavedCount".into(),
        json!(progress.leads_saved_count),
    );
    metadata.insert("repliedCount".into(), json!(progress.replied_count));
    metadata.insert("analysisPending".into(), json!(progress.analysis_pending));
    metadata.insert(
        "analysisOnlyDeferral".into(),
        json!(analysis_only_deferral),
    );
    if let Some(progress_snapshot) = analysis_progress {
        metadata.insert("completed".into(), json!(progress_snapshot.completed));
        metadata.insert("total".into(), json!(progress_snapshot.total));
    }
    if let Some(eta) = backlog_eta_ms {
        metadata.insert("backlogRemaining".into(), json!(backlog_remaining));
        metadata.insert("backlogEtaMs".into(), json!(eta));
    }
    let metadata = Value::Object(metadata);
    record_event_safe(
        db,
        user_id,
        "scheduled_search_run",
        level,
        &message,
        Some(&metadata),
    )
    .await;
    resolve_alert_safe(db, user_id, "scheduled_search_failed").await;

    Ok(ScheduleRunResult {
        user_id: user_id.to_string(),
        status: status.to_string(),
        fetched_count: progress.fetched_count,
        leads_saved_count: progress.leads_saved_count,
        replied_count: progress.replied_count,
        analysis_pending: progress.analysis_pending,
        error_message,
    })
}

async fn run_one_schedule(
    env: &Env,
    db: &EngineDatabase,
    schedule: &SearchSchedule,
    trigger: &str,
    budget_ms: f64,
) -> ScheduleRunResult {
    let schedule = normalize_schedule_for_run(env, schedule);
    let user_id = schedule.user_id.clone();
    let started_at = now_ms();
    let deadline_ms = started_at + budget_ms;
    let analysis_deadline_ms =
        deadline_ms - if schedule.auto_reply { REPLY_RESERVE_MS } else { 0.0 };
    let mut progress = RunProgress::default();

    let started_iso = date_iso_from_ms(started_at);
    let updated_at = if schedule.updated_at.trim().is_empty() {
        "default".to_string()
    } else {
        schedule.updated_at.clone()
    };
    let interval_bucket = (started_at / AUTOMATION_INTERVAL_MS).floor() as i64;
    // Scheduled automation is locked to one discovery job per 20-minute
    // interval so overlapping pg_cron/HTTP cron triggers cannot both execute
    // the same run. Manual runs keep their schedule revision in the key so an
    // owner can still trigger a fresh run after editing.
    let dedupe_key = if trigger == "hourly" {
        format!("discovery:{user_id}:{interval_bucket}")
    } else {
        format!("discovery:{user_id}:{updated_at}:{interval_bucket}")
    };
    let payload = json!({ "trigger": trigger });
    let mut discovery_job_id: Option<String> = None;
    let mut already_ran_this_interval = false;
    match db::enqueue_automation_job(
        db,
        db::EnqueueAutomationJobInput {
            user_id: &user_id,
            job_type: "discovery",
            dedupe_key: &dedupe_key,
            max_attempts: Some(3),
            available_at: Some(&started_iso),
            payload: &payload,
        },
    )
    .await
    {
        Ok(queued) => {
            if queued.status == "pending" || queued.status == "running" {
                let lease_iso =
                    date_iso_from_ms(started_at + budget_ms.max(60_000.0) + 60_000.0);
                match db::claim_automation_job(
                    db,
                    &user_id,
                    &started_iso,
                    &lease_iso,
                    Some(&["discovery"]),
                    Some(&queued.id),
                )
                .await
                {
                    Ok(Some(claimed)) => discovery_job_id = Some(claimed.id),
                    Ok(None) if trigger == "hourly" => already_ran_this_interval = true,
                    _ => {}
                }
            } else if trigger == "hourly" {
                // A completed or dead-lettered discovery job already exists
                // for this 20-minute interval, so this is a duplicate trigger.
                already_ran_this_interval = true;
            }
        }
        Err(_) => {
            // Durable job bookkeeping is best effort and must not block the
            // schedule from running.
        }
    }
    if already_ran_this_interval {
        return ScheduleRunResult {
            user_id,
            status: "skipped".to_string(),
            fetched_count: 0,
            leads_saved_count: 0,
            replied_count: 0,
            analysis_pending: false,
            error_message: None,
        };
    }

    let state = automation_reply::create_automation_send_state(schedule.max_replies_per_run);
    let outcome = run_one_schedule_inner(
        env,
        db,
        &schedule,
        trigger,
        started_at,
        deadline_ms,
        analysis_deadline_ms,
        &state,
        &mut progress,
        discovery_job_id.as_deref(),
    )
    .await;
    match outcome {
        Ok(result) => result,
        Err(error) => {
            let message = safe_error_from_api(&error, "Scheduled search failed.");
            let finished_at = now_ms();
            let finished_iso = date_iso_from_ms(finished_at);
            let _ = db::update_search_schedule_run(
                db,
                &user_id,
                db::UpdateSearchScheduleRunPatch {
                    last_run_at: Some(&finished_iso),
                    last_run_status: Some("failed"),
                    last_run_error: Some(Some(&message)),
                    last_fetched_count: Some(progress.fetched_count),
                    last_replied_count: Some(progress.replied_count),
                },
            )
            .await;
            save_schedule_run(
                db,
                trigger,
                &schedule,
                "failed",
                started_at,
                finished_at,
                progress.fetched_count,
                progress.leads_saved_count,
                progress.replied_count,
                progress.analysis_pending,
                progress.search_history_id.as_deref(),
                Some(&message),
            )
            .await;
            finish_discovery_job(db, &user_id, discovery_job_id.as_deref(), Some(&message)).await;
            let metadata = json!({ "trigger": trigger, "status": "failed" });
            record_event_safe(
                db,
                &user_id,
                "scheduled_search_run",
                "error",
                &message,
                Some(&metadata),
            )
            .await;
            let alert_metadata = json!({ "trigger": trigger });
            raise_alert_safe(
                db,
                &user_id,
                AlertInput {
                    alert_key: "scheduled_search_failed",
                    severity: "error",
                    title: "Automation run failed",
                    message: &message,
                    metadata: Some(&alert_metadata),
                },
            )
            .await;
            ScheduleRunResult {
                user_id,
                status: "failed".to_string(),
                fetched_count: progress.fetched_count,
                leads_saved_count: progress.leads_saved_count,
                replied_count: progress.replied_count,
                analysis_pending: progress.analysis_pending,
                error_message: Some(message),
            }
        }
    }
}

pub async fn run_search_schedule(
    env: &Env,
    schedule: &SearchSchedule,
    trigger: Option<&str>,
    budget_ms: Option<f64>,
) -> ApiResult<ScheduleRunResult> {
    let db = env.db().map_err(ApiError::internal)?;
    let budget = budget_ms
        .unwrap_or(DEFAULT_SCHEDULE_RUN_BUDGET_MS)
        .max(1_000.0);
    Ok(run_one_schedule(
        env,
        &db,
        schedule,
        trigger.unwrap_or("hourly"),
        budget,
    )
    .await)
}

const CRON_SCHEDULE_LOAD_LIMIT: i64 = 500;

pub async fn run_scheduled_searches(env: &Env) -> ApiResult<ScheduledSearchSummary> {
    let db = env.db().map_err(ApiError::internal)?;
    let schedules = db::list_schedules_for_cron(&db, CRON_SCHEDULE_LOAD_LIMIT).await?;
    let schedule_count = schedules.len() as i64;
    let sweep_budget_ms = DEFAULT_SCHEDULE_RUN_BUDGET_MS.max(1_000.0);
    let sweep_deadline_ms = now_ms() + sweep_budget_ms;
    let mut results: Vec<ScheduleRunResult> = Vec::new();
    for schedule in schedules.into_iter().take(CRON_MAX_SCHEDULES_PER_RUN) {
        let remaining_ms = sweep_deadline_ms - now_ms();
        if remaining_ms < 1_000.0 {
            // Leave the remaining schedule untouched (including updated_at)
            // so it stays at the front of the next scheduled cron tick.
            break;
        }
        results.push(
            run_one_schedule(
                env,
                &db,
                &schedule,
                "hourly",
                sweep_budget_ms.min(remaining_ms),
            )
            .await,
        );
    }
    Ok(ScheduledSearchSummary {
        schedules_checked: schedule_count,
        schedules_succeeded: results
            .iter()
            .filter(|item| item.status == "success")
            .count() as i64,
        schedules_partial: results
            .iter()
            .filter(|item| item.status == "partial")
            .count() as i64,
        schedules_failed: results
            .iter()
            .filter(|item| item.status == "failed")
            .count() as i64,
        total_fetched: results.iter().map(|item| item.fetched_count).sum(),
        total_replied: results.iter().map(|item| item.replied_count).sum(),
        results,
    })
}

async fn drain_generic_active_histories(
    env: &Env,
    db: &EngineDatabase,
    deadline_ms: f64,
    exclude_scheduled: bool,
    results: &mut Vec<ScheduledQueueHistoryResult>,
    total_processed: &mut i64,
    total_pending: &mut i64,
    remaining_items: &mut i64,
) {
    if *remaining_items <= 0 {
        return;
    }
    let histories = db::list_active_search_histories(db, 100)
        .await
        .unwrap_or_default();
    let mut histories: Vec<SearchHistoryRecord> = histories
        .into_iter()
        .filter(|history| {
            !(exclude_scheduled
                && history.parameters.get("schedule") == Some(&Value::Bool(true)))
        })
        .collect();
    if histories.is_empty() {
        return;
    }
    // Rotate by minute so one long-running history cannot starve the rest.
    let offset = ((now_ms() / 60_000.0).floor() as i64)
        .rem_euclid(histories.len() as i64) as usize;
    histories.rotate_left(offset);
    for history in histories.into_iter().take(1) {
        let remaining_ms = deadline_ms - now_ms();
        if remaining_ms <= 0.0 {
            break;
        }
        let options = ProcessSearchAnalysisOptions {
            budget_ms: Some(remaining_ms),
            min_item_budget_ms: Some(MIN_ANALYSIS_ITEM_BUDGET_MS),
            lease_ms: Some(120_000.0),
            concurrency: None,
            now_ms: None,
            automation: None,
            max_items: Some((*remaining_items).max(0)),
        };
        match analysis_queue::process_search_analysis_batch(
            env,
            db,
            &history.user_id,
            &history.id,
            &options,
        )
        .await
        {
            Ok(Some(batch)) => {
                *total_processed += batch.processed;
                *total_pending += batch.remaining;
                *remaining_items -= batch.processed.max(0);
                results.push(ScheduledQueueHistoryResult {
                    user_id: history.user_id.clone(),
                    history_id: history.id.clone(),
                    processed: batch.processed,
                    remaining: batch.remaining,
                    done: batch.done,
                    replied: 0,
                    errors: Vec::new(),
                });
                if batch.done && batch.processed > 0 {
                    let progress = summarize_analysis_progress(&batch.items);
                    let partial = batch.history.status == "partial";
                    let level = if partial { "warning" } else { "info" };
                    let message = if partial {
                        "Background analysis finished with failed posts. Review the search results to retry them.".to_string()
                    } else {
                        format!(
                            "Background analysis finished automatically for {} queued {}.",
                            batch.processed,
                            if batch.processed == 1 { "post" } else { "posts" }
                        )
                    };
                    let mut metadata = Map::new();
                    metadata.insert("historyId".into(), json!(history.id));
                    metadata.insert("processed".into(), json!(batch.processed));
                    metadata.insert("status".into(), json!(batch.history.status));
                    metadata.insert("completed".into(), json!(progress.completed));
                    metadata.insert("total".into(), json!(progress.total));
                    if let Some(eta) = batch.backlog_eta_ms {
                        metadata.insert("backlogEtaMs".into(), json!(eta));
                    }
                    record_event_safe(
                        db,
                        &history.user_id,
                        "background_analysis_completed",
                        level,
                        &message,
                        Some(&Value::Object(metadata)),
                    )
                    .await;
                }
            }
            Ok(None) => {}
            Err(error) => {
                results.push(ScheduledQueueHistoryResult {
                    user_id: history.user_id.clone(),
                    history_id: history.id.clone(),
                    processed: 0,
                    remaining: 0,
                    done: false,
                    replied: 0,
                    errors: vec![safe_error_from_api(
                        &error,
                        "Could not continue the queued analysis.",
                    )],
                });
            }
        }
    }
}

pub async fn run_scheduled_analysis_queue(env: &Env) -> ApiResult<ScheduledQueueSummary> {
    let db = env.db().map_err(ApiError::internal)?;
    let mut schedules = db::list_schedules_for_cron(&db, CRON_SCHEDULE_LOAD_LIMIT).await?;
    let schedule_count = schedules.len() as i64;
    let started_at = now_ms();
    if !schedules.is_empty() {
        // Queue ticks do not update search_schedules.updated_at, so rotate the
        // starting schedule every minute to share ticks fairly across users.
        let offset = ((started_at / 60_000.0).floor() as i64)
            .rem_euclid(schedules.len() as i64) as usize;
        schedules.rotate_left(offset);
    }
    let budget_ms = DEFAULT_QUEUE_DRAIN_BUDGET_MS.max(1_000.0);
    let deadline_ms = started_at + budget_ms;
    let analysis_deadline_ms = deadline_ms - REPLY_RESERVE_MS;
    let mut results: Vec<ScheduledQueueHistoryResult> = Vec::new();
    let mut total_processed = 0i64;
    let mut total_pending = 0i64;
    let mut total_replied = 0i64;

    let mut remaining_analysis_items = CRON_ANALYSIS_ITEMS_PER_RUN;
    // Recover abandoned manual searches first, but cap this pass so enabled
    // scheduled schedules always keep their analysis/reply budget.
    let manual_sweep_deadline_ms = (started_at + GLOBAL_ANALYSIS_SWEEP_BUDGET_MS)
        .min(analysis_deadline_ms);
    let mut manual_analysis_items =
        CRON_MANUAL_SWEEP_ITEMS_PER_RUN.min(remaining_analysis_items);
    let manual_items_before = manual_analysis_items;
    drain_generic_active_histories(
        env,
        &db,
        manual_sweep_deadline_ms,
        true,
        &mut results,
        &mut total_processed,
        &mut total_pending,
        &mut manual_analysis_items,
    )
    .await;
    remaining_analysis_items = (remaining_analysis_items
        - (manual_items_before - manual_analysis_items).max(0))
    .max(0);

    'outer: for schedule in schedules.into_iter().take(CRON_MAX_SCHEDULES_PER_RUN) {
        if now_ms() >= analysis_deadline_ms {
            break;
        }
        let replied_since = date_iso_from_ms(now_ms());

        alert_for_queue_health(&db, &schedule.user_id, now_ms()).await;
        let recovery = automation_job_recovery::recover_orphaned_automation_jobs_for_user(
            env,
            &db,
            &schedule.user_id,
            now_ms(),
            analysis_deadline_ms,
            Some("hourly"),
            None,
        )
        .await;
        if recovery.analysis_executed > 0 {
            // A recovered job may already have saved a lead / sent a reply;
            // leave remaining queue work for the next minute tick.
            remaining_analysis_items = 0;
        }

        let histories = match list_scheduled_histories(&db, &schedule.user_id).await {
            Ok(histories) => histories,
            Err(error) => {
                results.push(ScheduledQueueHistoryResult {
                    user_id: schedule.user_id.clone(),
                    history_id: String::new(),
                    processed: 0,
                    remaining: 0,
                    done: false,
                    replied: 0,
                    errors: vec![safe_error_from_api(
                        &error,
                        "Could not load scheduled search histories.",
                    )],
                });
                continue;
            }
        };
        let scoped_histories: Vec<SearchHistoryRecord> = histories
            .into_iter()
            .filter(|history| history_matches_schedule_scope(&schedule, history))
            .collect();

        let mut skip_analyses_for_reply_priority = false;
        let mut reply_reconciled_histories: Vec<SearchHistoryRecord> = Vec::new();
        if schedule.auto_reply
            && crate::threads::is_threads_configured(env)
            && remaining_analysis_items > 0
            && now_ms() < analysis_deadline_ms
        {
            let reply_priority: ApiResult<()> = async {
                let mut reply_state =
                    load_scheduled_automation_send_state(&db, &schedule, now_ms()).await?;
                if reply_state.replied < reply_state.max_replies {
                    // Send at most one reply per minute tick so each invocation
                    // stays well under serverless CPU/subrequest limits.
                    reply_state.max_replies = (reply_state.replied
                        + CRON_MAX_REPLIES_PER_INVOCATION)
                        .min(reply_state.max_replies);
                }
                if reply_state.max_replies > 0 && reply_state.replied < reply_state.max_replies {
                    let pending = find_pending_automation_reply_scope(
                        &db,
                        &schedule,
                        &scoped_histories,
                        now_ms(),
                    )
                    .await?;
                    if !pending.post_ids.is_empty() {
                        let state_ref = std::sync::Arc::new(std::sync::Mutex::new(reply_state));
                        let replied_before_send = state_ref.lock().expect("automation state poisoned").replied;
                        send_scheduled_replies(
                            env,
                            &db,
                            &schedule,
                            "hourly",
                            &pending.histories,
                            deadline_ms,
                            &state_ref,
                            Some(&pending.post_ids),
                        )
                        .await?;
                        let (replied_now, incomplete, halted) = {
                            let guard = state_ref.lock().expect("automation state poisoned");
                            (guard.replied, guard.incomplete, guard.halted)
                        };
                        if replied_now > replied_before_send {
                            reply_reconciled_histories.extend(pending.histories);
                            // One send per tick is enough work for a free-tier
                            // invocation; analyze new items on the next minute.
                            skip_analyses_for_reply_priority = true;
                            remaining_analysis_items = 0;
                        }
                        if incomplete || halted {
                            skip_analyses_for_reply_priority = true;
                            remaining_analysis_items = 0;
                        }
                    }
                }
                Ok(())
            }
            .await;
            let _ = reply_priority;
        }

        let active: Vec<SearchHistoryRecord> = if skip_analyses_for_reply_priority {
            Vec::new()
        } else {
            scoped_histories
                .iter()
                .filter(|history| is_active_history(history))
                .cloned()
                .collect()
        };
        for history in active.into_iter().take(1) {
            if remaining_analysis_items <= 0 {
                break;
            }
            let remaining_ms = analysis_deadline_ms - now_ms();
            if remaining_ms <= 0.0 {
                break 'outer;
            }
            let options = ProcessSearchAnalysisOptions {
                budget_ms: Some(remaining_ms),
                min_item_budget_ms: Some(MIN_ANALYSIS_ITEM_BUDGET_MS),
                lease_ms: Some(120_000.0),
                concurrency: None,
                now_ms: None,
                automation: Some(ScheduledAutomationOptions {
                    trigger: "hourly".to_string(),
                    allow_disabled_schedule: true,
                    deadline_at: Some(deadline_ms),
                    state: None,
                }),
                max_items: Some(remaining_analysis_items),
            };
            match analysis_queue::process_search_analysis_batch(
                env,
                &db,
                &schedule.user_id,
                &history.id,
                &options,
            )
            .await
            {
                Ok(None) => continue,
                Ok(Some(batch)) => {
                    total_processed += batch.processed;
                    total_pending += batch.remaining;
                    remaining_analysis_items -= batch.processed.max(0);
                    results.push(ScheduledQueueHistoryResult {
                        user_id: schedule.user_id.clone(),
                        history_id: history.id.clone(),
                        processed: batch.processed,
                        remaining: batch.remaining,
                        done: batch.done,
                        replied: 0,
                        errors: Vec::new(),
                    });
                    if batch.done && batch.processed > 0 {
                        let progress = summarize_analysis_progress(&batch.items);
                        let partial = batch.history.status == "partial";
                        let level = if partial { "warning" } else { "info" };
                        let message = if partial {
                            "Background analysis finished with failed posts. Review the search results to retry them.".to_string()
                        } else {
                            format!(
                                "Background analysis finished automatically for {} queued {}.",
                                batch.processed,
                                if batch.processed == 1 { "post" } else { "posts" }
                            )
                        };
                        let mut metadata = Map::new();
                        metadata.insert("historyId".into(), json!(history.id));
                        metadata.insert("processed".into(), json!(batch.processed));
                        metadata.insert("status".into(), json!(batch.history.status));
                        metadata.insert("completed".into(), json!(progress.completed));
                        metadata.insert("total".into(), json!(progress.total));
                        if let Some(eta) = batch.backlog_eta_ms {
                            metadata.insert("backlogEtaMs".into(), json!(eta));
                        }
                        let metadata = Value::Object(metadata);
                        record_event_safe(
                            &db,
                            &schedule.user_id,
                            "scheduled_analysis_completed",
                            level,
                            &message,
                            Some(&metadata),
                        )
                        .await;
                    }
                }
                Err(error) => {
                    results.push(ScheduledQueueHistoryResult {
                        user_id: schedule.user_id.clone(),
                        history_id: history.id.clone(),
                        processed: 0,
                        remaining: 0,
                        done: false,
                        replied: 0,
                        errors: vec![safe_error_from_api(
                            &error,
                            "Could not continue the queued scheduled analysis.",
                        )],
                    });
                }
            }
        }

        if schedule.auto_reply {
            let replied = db::count_automation_sent_replies_since(
                &db,
                &schedule.user_id,
                &replied_since,
                "hourly",
            )
            .await
            .unwrap_or(0);
            if replied > 0 {
                total_replied += replied;
                if let Some(target) = results.iter_mut().find(|item| {
                    item.user_id == schedule.user_id && item.errors.is_empty()
                }) {
                    target.replied = replied;
                }
            }
        }

        for history in reply_reconciled_histories {
            reconcile_schedule_runs_for_history(&db, &schedule.user_id, &history, true).await;
        }
        reconcile_pending_schedule_runs_for_user(&db, &schedule.user_id, None).await;
    }

    if now_ms() < analysis_deadline_ms && remaining_analysis_items > 0 {
        // Pick up anything still active, including scheduled histories whose
        // schedule was disabled or deleted while their analysis was running.
        drain_generic_active_histories(
            env,
            &db,
            analysis_deadline_ms,
            false,
            &mut results,
            &mut total_processed,
            &mut total_pending,
            &mut remaining_analysis_items,
        )
        .await;
    }

    Ok(ScheduledQueueSummary {
        schedules_checked: schedule_count,
        histories_processed: results
            .iter()
            .filter(|item| item.processed > 0)
            .count() as i64,
        total_processed,
        total_pending,
        total_replied,
        results,
    })
}
