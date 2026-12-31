use worker::EngineDatabase;

use crate::automation_run_status::present_automation_run;
use crate::db;
use crate::http_client::parse_time_ms;
use crate::models::{SearchHistoryRecord, SearchScheduleRun};

pub const RECENT_RUN_RECONCILE_LIMIT: i64 = 25;

async fn reconcile_schedule_summary(
    db: &EngineDatabase,
    user_id: &str,
    run: &SearchScheduleRun,
    history: &SearchHistoryRecord,
    replied_count: i64,
) {
    let Ok(Some(schedule)) = db::get_search_schedule(db, user_id).await else {
        return;
    };
    let last_run_ms = schedule
        .last_run_at
        .as_deref()
        .and_then(parse_time_ms)
        .unwrap_or(f64::NAN);
    let run_ms = parse_time_ms(&run.finished_at).unwrap_or(f64::NAN);
    if last_run_ms.is_finite() && run_ms.is_finite() && last_run_ms > run_ms {
        return;
    }
    let view = present_automation_run(
        &run.status,
        run.analysis_pending,
        run.error_message.as_deref(),
        Some(history),
        None,
    );
    let next_replied = schedule.last_replied_count.max(replied_count);
    let same_timestamp = schedule.last_run_at.as_deref() == Some(run.finished_at.as_str());
    if schedule.last_run_status.as_deref() == Some(view.status.as_str())
        && schedule.last_run_error == view.error_message
        && schedule.last_replied_count == next_replied
        && same_timestamp
    {
        return;
    }
    let last_run_at = if same_timestamp {
        schedule
            .last_run_at
            .clone()
            .unwrap_or_else(|| run.finished_at.clone())
    } else {
        run.finished_at.clone()
    };
    let _ = db::update_search_schedule_run(
        db,
        user_id,
        db::UpdateSearchScheduleRunPatch {
            last_run_at: Some(last_run_at.as_str()),
            last_run_status: Some(view.status.as_str()),
            last_run_error: Some(view.error_message.as_deref()),
            last_fetched_count: Some(schedule.last_fetched_count),
            last_replied_count: Some(next_replied),
        },
    )
    .await;
}

async fn reconcile_schedule_runs_for_history_with_runs(
    db: &EngineDatabase,
    user_id: &str,
    history: &SearchHistoryRecord,
    include_resolved: bool,
    runs: &[SearchScheduleRun],
) {
    let linked: Vec<SearchScheduleRun> = runs
        .iter()
        .filter(|run| {
            run.search_history_id.as_deref() == Some(history.id.as_str())
                && (run.analysis_pending || include_resolved)
        })
        .cloned()
        .collect();
    let latest_for_history = runs
        .iter()
        .find(|run| run.search_history_id.as_deref() == Some(history.id.as_str()))
        .cloned();
    if linked.is_empty() && latest_for_history.is_none() {
        return;
    }
    let Ok(counts) =
        db::count_search_history_automation_outcomes(db, user_id, &history.id).await
    else {
        return;
    };
    for run in linked {
        let view = present_automation_run(
            &run.status,
            run.analysis_pending,
            run.error_message.as_deref(),
            Some(history),
            None,
        );
        let next_leads = run.leads_saved_count.max(counts.leads_saved_count);
        let next_replied = run.replied_count.max(counts.replied_count);
        let resolved = run.analysis_pending && view.analysis_resolved;
        if next_leads == run.leads_saved_count
            && next_replied == run.replied_count
            && !resolved
        {
            continue;
        }
        let patch = if resolved {
            db::ScheduleRunRecordPatch {
                status: Some(view.status.as_str()),
                leads_saved_count: Some(next_leads),
                replied_count: Some(next_replied),
                analysis_pending: Some(false),
                error_message: Some(view.error_message.as_deref()),
            }
        } else {
            db::ScheduleRunRecordPatch {
                status: None,
                leads_saved_count: Some(next_leads),
                replied_count: Some(next_replied),
                analysis_pending: None,
                error_message: None,
            }
        };
        let _ = db::update_search_schedule_run_record(db, user_id, &run.id, patch).await;
    }
    if let Some(latest) = latest_for_history {
        reconcile_schedule_summary(
            db,
            user_id,
            &latest,
            history,
            latest.replied_count.max(counts.replied_count),
        )
        .await;
    }
}

/// Mirrors `reconcileScheduleRunsForHistory`.
pub async fn reconcile_schedule_runs_for_history(
    db: &EngineDatabase,
    user_id: &str,
    history: &SearchHistoryRecord,
    include_resolved: bool,
) {
    let Ok(runs) = db::list_search_schedule_runs(db, user_id, RECENT_RUN_RECONCILE_LIMIT, 0).await
    else {
        return;
    };
    reconcile_schedule_runs_for_history_with_runs(
        db,
        user_id,
        history,
        include_resolved,
        &runs,
    )
    .await;
}

/// Mirrors `reconcilePendingScheduleRunsForUser`.
pub async fn reconcile_pending_schedule_runs_for_user(
    db: &EngineDatabase,
    user_id: &str,
    limit: Option<i64>,
) {
    let Ok(runs) =
        db::list_search_schedule_runs(db, user_id, limit.unwrap_or(RECENT_RUN_RECONCILE_LIMIT), 0)
            .await
    else {
        return;
    };
    let mut history_ids: Vec<String> = Vec::new();
    let mut push_unique = |id: &str| {
        if !id.is_empty() && !history_ids.iter().any(|existing| existing == id) {
            history_ids.push(id.to_string());
        }
    };
    for run in &runs {
        if run.analysis_pending {
            if let Some(id) = run.search_history_id.as_deref() {
                push_unique(id);
            }
        }
    }
    if let Some(first) = runs.first() {
        if let Some(id) = first.search_history_id.as_deref() {
            push_unique(id);
        }
    }
    for history_id in history_ids {
        let Ok(Some(history)) = db::get_search_history(db, user_id, &history_id).await else {
            continue;
        };
        if limit.is_none() || limit == Some(RECENT_RUN_RECONCILE_LIMIT) {
            reconcile_schedule_runs_for_history_with_runs(
                db,
                user_id,
                &history,
                false,
                &runs,
            )
            .await;
        } else {
            reconcile_schedule_runs_for_history(db, user_id, &history, false).await;
        }
    }
}
