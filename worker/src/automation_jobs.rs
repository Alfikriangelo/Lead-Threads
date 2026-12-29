use crate::http_client::parse_time_ms;
use crate::models::AutomationJob;

/// Pending jobs due for at least this long are treated as orphaned.
pub const STALE_PENDING_AUTOMATION_JOB_MS: f64 = 5.0 * 60_000.0;

/// Mirrors `isOrphanedAutomationJob` from `lib/automation-jobs.ts`.
pub fn is_orphaned_automation_job(
    job: &AutomationJob,
    now_ms: f64,
    stale_pending_ms: Option<f64>,
) -> bool {
    let stale = stale_pending_ms
        .unwrap_or(STALE_PENDING_AUTOMATION_JOB_MS)
        .max(0.0);
    if job.status == "pending" {
        return parse_time_ms(&job.available_at)
            .map(|available| available <= now_ms - stale)
            .unwrap_or(false);
    }
    if job.status != "running" {
        return false;
    }
    if let Some(lease) = job.lease_expires_at.as_deref() {
        if let Some(lease_ms) = parse_time_ms(lease) {
            return lease_ms <= now_ms;
        }
    }
    parse_time_ms(&job.updated_at)
        .map(|updated| updated <= now_ms - stale)
        .unwrap_or(false)
}

/// Mirrors `isRetryableAutomationJob` from `lib/automation-jobs.ts`.
pub fn is_retryable_automation_job(job: &AutomationJob, now_ms: f64) -> bool {
    if job.status == "dead_letter" {
        return true;
    }
    if job.job_type != "analysis" && job.job_type != "discovery" {
        return false;
    }
    if job.status != "pending" && job.status != "running" {
        return false;
    }
    is_orphaned_automation_job(job, now_ms, None)
}

/// Mirrors `prioritizeAutomationJobsForDisplay`.
pub fn prioritize_automation_jobs_for_display(
    jobs: &[AutomationJob],
    now_ms: f64,
    limit: Option<i64>,
) -> Vec<AutomationJob> {
    let limit = limit.unwrap_or(12).max(0) as usize;
    let mut seen = std::collections::HashSet::new();
    let mut unique: Vec<AutomationJob> = Vec::new();
    for job in jobs {
        if seen.insert(job.id.clone()) {
            unique.push(job.clone());
        }
    }
    let mut retryable: Vec<AutomationJob> = unique
        .iter()
        .filter(|job| is_retryable_automation_job(job, now_ms))
        .cloned()
        .collect();
    retryable.sort_by(|a, b| {
        let a_ms = parse_time_ms(&a.updated_at).filter(|v| v.is_finite()).unwrap_or(0.0);
        let b_ms = parse_time_ms(&b.updated_at).filter(|v| v.is_finite()).unwrap_or(0.0);
        b_ms.partial_cmp(&a_ms).unwrap_or(std::cmp::Ordering::Equal)
    });
    let recent: Vec<AutomationJob> = unique
        .into_iter()
        .filter(|job| !is_retryable_automation_job(job, now_ms))
        .collect();
    let remaining_slots = limit.saturating_sub(retryable.len());
    let mut out = retryable;
    out.extend(recent.into_iter().take(remaining_slots));
    out
}
