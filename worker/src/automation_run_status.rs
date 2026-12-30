use serde::Serialize;

use crate::models::{SearchHistoryRecord, SearchResultItem};

pub const ANALYSIS_DEFERRED_NOTE: &str =
    "Background analysis continues automatically for queued posts.";

pub const PENDING_ANALYSIS_NOTES: [&str; 4] = [
    "Some leads will be saved automatically as analysis continues.",
    "Auto-reply continues automatically as more posts finish analyzing.",
    "Some analyses are still queued and will continue automatically in the background.",
    ANALYSIS_DEFERRED_NOTE,
];

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisProgressSnapshot {
    pub completed: i64,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunView {
    pub status: String,
    pub error_message: Option<String>,
    pub analysis_progress: String,
    pub analysis_note: Option<String>,
    pub analysis_progress_text: Option<String>,
    pub analysis_eta_text: Option<String>,
    pub analysis_resolved: bool,
}

/// Counts terminal analyses for the real `completed/total` run progress.
pub fn summarize_analysis_progress(items: &[SearchResultItem]) -> AnalysisProgressSnapshot {
    let total = items.len() as i64;
    let completed = items
        .iter()
        .filter(|item| item.analysis.is_some() || item.analysis_status == "completed")
        .count() as i64;
    AnalysisProgressSnapshot { completed, total }
}

fn format_progress_text(progress: Option<AnalysisProgressSnapshot>) -> Option<String> {
    let progress = progress?;
    if progress.total <= 0 {
        return None;
    }
    Some(format!("{}/{} analyzed", progress.completed, progress.total))
}

pub fn estimate_analysis_backlog_eta_ms(
    remaining: f64,
    requests_per_min: Option<i64>,
    min_interval_ms: Option<i64>,
) -> Option<i64> {
    let count = remaining.ceil().max(0.0);
    if count == 0.0 {
        return None;
    }
    let requests_per_min = requests_per_min.unwrap_or(10).max(1);
    let min_interval_ms = min_interval_ms.unwrap_or(6_000).max(0);
    let per_item_ms = min_interval_ms.max((60_000 + requests_per_min - 1) / requests_per_min);
    Some((count * per_item_ms as f64) as i64)
}

pub fn format_backlog_eta(ms: Option<f64>) -> Option<String> {
    let ms = ms?;
    if !ms.is_finite() || ms <= 0.0 {
        return None;
    }
    if ms < 60_000.0 {
        return Some("<1m".to_string());
    }
    let total_minutes = ((ms / 60_000.0).ceil() as i64).max(1);
    if total_minutes < 60 {
        return Some(format!("{total_minutes}m"));
    }
    let hours = total_minutes / 60;
    let minutes = total_minutes % 60;
    if minutes > 0 {
        Some(format!("{hours}h {minutes}m"))
    } else {
        Some(format!("{hours}h"))
    }
}

fn is_active_history(history: &SearchHistoryRecord) -> bool {
    history.status == "queued" || history.status == "running"
}

fn strip_pending_analysis_notes(message: Option<&str>) -> Option<String> {
    let message = message?;
    if message.is_empty() {
        return None;
    }
    let mut cleaned = message.to_string();
    for note in PENDING_ANALYSIS_NOTES {
        cleaned = cleaned.replace(note, " ");
    }
    let normalized = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        None
    } else {
        Some(normalized)
    }
}

fn combine_messages(messages: &[Option<&str>]) -> Option<String> {
    let mut unique: Vec<String> = Vec::new();
    for message in messages {
        let Some(message) = message else { continue };
        let trimmed = message.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !unique.iter().any(|item| item == trimmed) {
            unique.push(trimmed.to_string());
        }
    }
    if unique.is_empty() {
        None
    } else {
        Some(unique.join(" "))
    }
}

/// Resolves the static analysis-pending snapshot recorded when a run ended
/// against the live search history. Mirrors `presentAutomationRun`.
pub fn present_automation_run(
    run_status: &str,
    analysis_pending: bool,
    run_error_message: Option<&str>,
    history: Option<&SearchHistoryRecord>,
    progress: Option<AnalysisProgressSnapshot>,
) -> AutomationRunView {
    let analysis_progress_text = format_progress_text(progress);
    let remaining = progress
        .map(|progress| (progress.total - progress.completed).max(0))
        .unwrap_or(0);
    let analysis_eta_text = if analysis_pending && remaining > 0 {
        format_backlog_eta(
            estimate_analysis_backlog_eta_ms(remaining as f64, None, None).map(|ms| ms as f64),
        )
    } else {
        None
    };
    if !analysis_pending {
        return AutomationRunView {
            status: run_status.to_string(),
            error_message: run_error_message.map(str::to_string),
            analysis_progress: "inline".to_string(),
            analysis_note: None,
            analysis_progress_text,
            analysis_eta_text: None,
            analysis_resolved: false,
        };
    }

    let active = match history {
        None => true,
        Some(history) => is_active_history(history),
    };
    if active {
        return AutomationRunView {
            status: run_status.to_string(),
            error_message: run_error_message.map(str::to_string),
            analysis_progress: "pending".to_string(),
            analysis_note: Some(
                "Background analysis in progress. Continues automatically in the background."
                    .to_string(),
            ),
            analysis_progress_text,
            analysis_eta_text,
            analysis_resolved: false,
        };
    }

    let history = history.expect("terminal history present");
    let stripped = strip_pending_analysis_notes(run_error_message);
    if matches!(
        history.status.as_str(),
        "partial" | "failed" | "rate_limited"
    ) {
        let history_error = history
            .error_message
            .as_deref()
            .unwrap_or("Background analysis finished with failed posts. Review the search results to retry them.");
        let combined = combine_messages(&[stripped.as_deref(), Some(history_error)]);
        return AutomationRunView {
            status: "partial".to_string(),
            error_message: combined,
            analysis_progress: "finished_with_errors".to_string(),
            analysis_note: Some("Background analysis finished with warnings".to_string()),
            analysis_progress_text,
            analysis_eta_text: None,
            analysis_resolved: true,
        };
    }

    AutomationRunView {
        status: if run_status == "partial" && stripped.is_none() {
            "success".to_string()
        } else {
            run_status.to_string()
        },
        error_message: stripped,
        analysis_progress: "finished".to_string(),
        analysis_note: Some("Background analysis finished".to_string()),
        analysis_progress_text,
        analysis_eta_text: None,
        analysis_resolved: true,
    }
}
