//! Orphaned automation job recovery and immediate analysis execution.
//! Mirrors `lib/services/automation-job-recovery.ts`.

use serde_json::json;
use worker::{EngineDatabase, Env};

use crate::api::date_iso_from_ms;
use crate::automation_reply::{
    create_automation_send_state, handle_scheduled_analysis_item, is_in_schedule_freshness_window,
    analysis_matches_schedule_goal, load_scheduled_automation_send_state, AutomationSendStateRef,
    ImmediateAutomationContext,
};
use crate::db;
use crate::models::AutomationJob;
use crate::observability::{record_event_safe, safe_error_from_api, safe_error_text};

/// Keep each engine invocation within serverless subrequest and CPU budgets.
/// Recover and execute at most one orphaned job per tick; remaining jobs keep
/// their expired lease and are picked up on the next cron tick.
const ORPHAN_RECOVERY_JOB_LIMIT: i64 = 1;

#[derive(Debug, Clone, Default)]
pub struct RecoveredAutomationJobsSummary {
    pub requeued: i64,
    pub dead_lettered: i64,
    pub cleaned: i64,
    pub analysis_jobs: Vec<AutomationJob>,
    pub analysis_executed: i64,
    pub analysis_failed: i64,
}

async fn complete_or_fail_safely(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
    error: Option<&str>,
) {
    if let Some(error) = error {
        let _ = db::fail_automation_job(
            db,
            user_id,
            job_id,
            db::FailAutomationJobInput {
                error,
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

async fn record_recovery_event(
    db: &EngineDatabase,
    user_id: &str,
    requeued: i64,
    dead_lettered: i64,
    cleaned: i64,
    analysis_jobs: usize,
    analysis_executed: i64,
    trigger: &str,
) {
    let total = requeued + dead_lettered + cleaned;
    if total == 0 {
        return;
    }
    let noun = if total == 1 { "job" } else { "jobs" };
    let message = format!("Recovered {total} orphaned automation {noun}.");
    let metadata = json!({
        "requeued": requeued,
        "deadLettered": dead_lettered,
        "cleaned": cleaned,
        "analysisJobs": analysis_jobs,
        "analysisExecuted": analysis_executed,
        "trigger": trigger,
    });
    record_event_safe(
        db,
        user_id,
        "automation_job_recovered",
        "info",
        &message,
        Some(&metadata),
    )
    .await;
}

/// Requeues orphaned automation jobs and immediately executes recovered
/// analysis jobs so their leads/replies do not wait for another analysis pass.
/// The caller's deadline is respected; unprocessed analysis jobs stay pending.
#[allow(clippy::too_many_arguments)]
pub async fn recover_orphaned_automation_jobs_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    now_ms_value: f64,
    deadline_at: f64,
    trigger: Option<&str>,
    shared_state: Option<&AutomationSendStateRef>,
) -> RecoveredAutomationJobsSummary {
    let mut summary = RecoveredAutomationJobsSummary::default();
    if now_ms_value >= deadline_at {
        return summary;
    }
    let now_iso = date_iso_from_ms(now_ms_value);
    let recovered = match db::recover_orphaned_automation_jobs(
        db,
        user_id,
        Some(&now_iso),
        None,
        Some(ORPHAN_RECOVERY_JOB_LIMIT),
    )
    .await
    {
        Ok(recovered) => recovered,
        Err(_) => return summary,
    };
    summary.requeued = recovered.requeued;
    summary.dead_lettered = recovered.dead_lettered;
    summary.cleaned = recovered.cleaned;
    summary.analysis_jobs = recovered.analysis_jobs;
    let trigger_name = trigger.unwrap_or("hourly");

    if summary.analysis_jobs.is_empty() {
        record_recovery_event(
            db,
            user_id,
            summary.requeued,
            summary.dead_lettered,
            summary.cleaned,
            summary.analysis_jobs.len(),
            summary.analysis_executed,
            trigger_name,
        )
        .await;
        return summary;
    }

    let schedule = db::get_search_schedule(db, user_id).await.ok().flatten();
    let Some(schedule) = schedule else {
        for job in summary
            .analysis_jobs
            .iter()
            .take(ORPHAN_RECOVERY_JOB_LIMIT as usize)
        {
            complete_or_fail_safely(db, user_id, &job.id, None).await;
        }
        record_recovery_event(
            db,
            user_id,
            summary.requeued,
            summary.dead_lettered,
            summary.cleaned,
            summary.analysis_jobs.len(),
            summary.analysis_executed,
            trigger_name,
        )
        .await;
        return summary;
    };

    let state = match shared_state {
        Some(state) => state.clone(),
        None => match load_scheduled_automation_send_state(db, &schedule, now_ms_value).await {
            Ok(state) => {
                // The loaded state is a snapshot; wrap it for shared outcome accounting.
                std::sync::Arc::new(std::sync::Mutex::new(state))
            }
            Err(_) => create_automation_send_state(schedule.max_replies_per_run),
        },
    };

    let jobs = summary.analysis_jobs.clone();
    for job in jobs.iter().take(ORPHAN_RECOVERY_JOB_LIMIT as usize) {
        if now_ms_value >= deadline_at {
            break;
        }
        let history_id = job
            .payload
            .get("historyId")
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let post_id = job
            .payload
            .get("postId")
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let (Some(history_id), Some(post_id)) = (history_id, post_id) else {
            complete_or_fail_safely(db, user_id, &job.id, None).await;
            continue;
        };
        let history = match db::get_search_history(db, user_id, &history_id).await {
            Ok(Some(history)) => history,
            Ok(None) => {
                complete_or_fail_safely(db, user_id, &job.id, None).await;
                continue;
            }
            Err(error) => {
                let message =
                    safe_error_from_api(&error, "Could not execute recovered analysis job.");
                summary.analysis_failed += 1;
                complete_or_fail_safely(db, user_id, &job.id, Some(&message)).await;
                continue;
            }
        };
        let items = match db::get_search_history_results(db, user_id, &history_id).await {
            Ok(items) => items,
            Err(error) => {
                let message =
                    safe_error_from_api(&error, "Could not execute recovered analysis job.");
                summary.analysis_failed += 1;
                complete_or_fail_safely(db, user_id, &job.id, Some(&message)).await;
                continue;
            }
        };
        let Some(item) = items.into_iter().find(|candidate| candidate.post.id == post_id) else {
            complete_or_fail_safely(db, user_id, &job.id, None).await;
            continue;
        };
        let goal_matched = item
            .analysis
            .as_ref()
            .map(|analysis| analysis_matches_schedule_goal(analysis, &schedule))
            .unwrap_or(false);
        if !goal_matched
            || !is_in_schedule_freshness_window(item.post.published_at.as_deref(), now_ms_value)
        {
            complete_or_fail_safely(db, user_id, &job.id, None).await;
            continue;
        }
        let context = ImmediateAutomationContext {
            history,
            schedule: schedule.clone(),
            trigger: trigger_name.to_string(),
            allow_disabled_schedule: true,
            deadline_at,
            state: state.clone(),
        };
        match handle_scheduled_analysis_item(env, db, user_id, &item, &context).await {
            Ok(()) => {
                summary.analysis_executed += 1;
            }
            Err(error) => {
                let message = safe_error_from_api(&error, "Could not execute recovered analysis job.");
                summary.analysis_failed += 1;
                complete_or_fail_safely(db, user_id, &job.id, Some(&message)).await;
            }
        }
    }
    record_recovery_event(
        db,
        user_id,
        summary.requeued,
        summary.dead_lettered,
        summary.cleaned,
        summary.analysis_jobs.len(),
        summary.analysis_executed,
        trigger_name,
    )
    .await;
    summary
}

#[allow(dead_code)]
fn _keep(_: &str) {
    let _ = safe_error_text(None, "");
}
