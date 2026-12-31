//! Lead auto-reply eligibility checks and manual retry flow.
//! Mirrors `lib/services/auto-reply-eligibility.ts`.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::json;
use worker::{EngineDatabase, Env};

use crate::api::{date_iso_from_ms, now_ms, ApiError, ApiResult};
use crate::automation_reply::{
    history_matches_schedule_scope, is_in_schedule_freshness_window, is_sendable_lead_status,
    load_scheduled_automation_send_state, matches_schedule_goal_strictly,
    send_automated_reply_for_scheduled_item, AutomatedReplyOutcome, AUTO_REPLY_MIN_SCORE,
};
use crate::db;
use crate::models::{
    AutomationReplyClaim, LeadDetail, ReplySuggestion, SearchHistoryRecord, SearchResultItem,
    SearchSchedule,
};
use crate::observability::record_event_safe;
use crate::reply_service;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoReplyEligibilityCheck {
    pub id: String,
    pub label: String,
    pub passed: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadAutoReplyEligibility {
    pub lead_id: String,
    pub post_id: String,
    pub eligible: bool,
    pub schedule_configured: bool,
    pub schedule_enabled: bool,
    pub remaining_replies: Option<i64>,
    pub max_replies_per_run: Option<i64>,
    pub active_claim: Option<AutomationReplyClaim>,
    pub checked_at: String,
    pub summary: String,
    pub checks: Vec<AutoReplyEligibilityCheck>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RetryAutoReplyResult {
    pub outcome: AutomatedReplyOutcome,
    pub reply: Option<ReplySuggestion>,
    pub eligibility: LeadAutoReplyEligibility,
}

struct EligibilityEvaluation {
    eligibility: LeadAutoReplyEligibility,
    lead: LeadDetail,
    schedule: Option<SearchSchedule>,
    history: Option<SearchHistoryRecord>,
    item: Option<SearchResultItem>,
}

fn candidate_item(lead: &LeadDetail) -> SearchResultItem {
    SearchResultItem {
        post: lead.post.clone(),
        analysis: Some(lead.analysis.clone()),
        analysis_error: None,
        analysis_error_code: None,
        analysis_status: "completed".to_string(),
        analysis_attempts: 0,
        analysis_deferred: false,
        analysis_lease_expires_at: None,
        lead_id: Some(lead.lead.id.clone()),
    }
}

fn check(id: &str, label: &str, passed: bool, detail: impl Into<String>) -> AutoReplyEligibilityCheck {
    AutoReplyEligibilityCheck {
        id: id.to_string(),
        label: label.to_string(),
        passed,
        detail: detail.into(),
    }
}

async fn evaluate_lead_auto_reply_eligibility(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    now_ms_value: f64,
) -> ApiResult<EligibilityEvaluation> {
    let Some(lead) = db::get_lead_detail(db, user_id, lead_id).await? else {
        return Err(ApiError::new("NOT_FOUND", "Lead not found.", 404));
    };
    let schedule = db::get_search_schedule(db, user_id).await?;
    let histories = db::list_search_history(db, user_id, 200, 0).await?;

    let mut matching_history: Option<SearchHistoryRecord> = None;
    let mut goal_matched = false;
    if let Some(schedule) = schedule.as_ref() {
        let scoped_histories: Vec<SearchHistoryRecord> = histories
            .into_iter()
            .filter(|history| {
                history.parameters.get("schedule").and_then(|value| value.as_bool()) == Some(true)
                    && history_matches_schedule_scope(schedule, history)
            })
            .collect();
        if !scoped_histories.is_empty() {
            let scoped_ids: Vec<String> = scoped_histories
                .iter()
                .map(|history| history.id.clone())
                .collect();
            let links = db::find_search_result_history_links(
                db,
                user_id,
                &scoped_ids,
                &[lead.lead.post_id.clone()],
            )
            .await?;
            let scoped_by_id: HashMap<String, SearchHistoryRecord> = scoped_histories
                .into_iter()
                .map(|history| (history.id.clone(), history))
                .collect();
            for link in links {
                let Some(history) = scoped_by_id.get(&link.history_id) else {
                    continue;
                };
                let candidate = candidate_item(&lead);
                if matches_schedule_goal_strictly(history, &candidate)
                    && crate::heuristic::detect_non_buyer_guard(&lead.post.content).is_none()
                {
                    matching_history = Some(history.clone());
                    goal_matched = true;
                    break;
                }
                if matching_history.is_none() {
                    matching_history = Some(history.clone());
                }
            }
        }
    }

    let item: Option<SearchResultItem> = matching_history.as_ref().map(|_| candidate_item(&lead));

    let freshness_ok = is_in_schedule_freshness_window(lead.post.published_at.as_deref(), now_ms_value);
    let score_ok = lead.analysis.is_relevant && lead.analysis.score >= AUTO_REPLY_MIN_SCORE;
    let lead_status_ok = is_sendable_lead_status(&lead.lead.status);
    let sent_replies = lead
        .replies
        .iter()
        .filter(|reply| reply.sent_at.as_deref().map(|value| !value.is_empty()).unwrap_or(false))
        .count();
    let no_sent_reply = sent_replies == 0;
    let readiness =
        reply_service::get_reply_send_readiness_for_user(env, db, user_id, &lead.post).await?;

    let active_claim = db::get_automation_reply_claim(db, user_id, &lead.lead.post_id)
        .await
        .ok()
        .flatten();
    let lease_expires_ms = active_claim
        .as_ref()
        .and_then(|claim| claim.lease_expires_at.as_deref())
        .and_then(crate::http_client::parse_time_ms)
        .unwrap_or(f64::NAN);
    let claim_active = active_claim.as_ref().is_some_and(|claim| {
        claim.status == "sent"
            || (claim.status == "claimed"
                && lease_expires_ms.is_finite()
                && lease_expires_ms > now_ms_value)
    });

    let mut remaining_replies: Option<i64> = None;
    let mut max_replies_per_run: Option<i64> =
        schedule.as_ref().map(|schedule| schedule.max_replies_per_run);
    let mut budget_ok = false;
    if let Some(schedule) = schedule.as_ref() {
        match load_scheduled_automation_send_state(db, schedule, now_ms_value).await {
            Ok(state) => {
                let remaining = (state.max_replies - state.replied).max(0);
                remaining_replies = Some(remaining);
                max_replies_per_run = Some(state.max_replies);
                budget_ok = state.max_replies > 0 && remaining > 0;
            }
            Err(_) => {
                remaining_replies = None;
                budget_ok = false;
            }
        }
    }

    let auto_send_ok = schedule.as_ref().map(|s| s.auto_reply).unwrap_or(false);
    let auto_send_detail = match schedule.as_ref() {
        None => "Set up scheduled automation in Settings first.".to_string(),
        Some(schedule) if schedule.auto_reply => {
            "Auto-send is turned on in the saved schedule.".to_string()
        }
        Some(_) => "Turn on auto-send in Settings to let automation send replies.".to_string(),
    };

    let matching_history_present = matching_history.is_some();
    let claim_status_sent = active_claim
        .as_ref()
        .map(|claim| claim.status == "sent")
        .unwrap_or(false);

    let checks = vec![
        check(
            "auto_send_setting",
            "Auto-send is enabled",
            auto_send_ok,
            auto_send_detail,
        ),
        check(
            "scheduled_search",
            "Post came from a scheduled search",
            matching_history_present,
            if matching_history_present {
                "This lead was found by a search created by your automation schedule."
            } else {
                "Only posts found by your saved schedule are eligible for auto-reply."
            },
        ),
        check(
            "goal_match",
            "Post matches the saved goal",
            goal_matched,
            if goal_matched {
                "The post satisfies the saved schedule goal's search plan."
            } else {
                "This post does not match the saved schedule goal, so auto-send will not reply to it."
            },
        ),
        check(
            "freshness",
            "Published within the last 7 days (WIB)",
            freshness_ok,
            if freshness_ok {
                "The post is inside the fresh 7-day search window."
            } else {
                "The post is older than the 7-day window, so auto-send skips it."
            },
        ),
        check(
            "score_threshold",
            &format!("High priority lead scoring {AUTO_REPLY_MIN_SCORE}+"),
            score_ok,
            if lead.analysis.is_relevant {
                format!(
                    "Score {}/100. Auto-send requires a relevant post scoring at least {AUTO_REPLY_MIN_SCORE}.",
                    lead.analysis.score
                )
            } else {
                "The analysis marked this post as not relevant, so it is not auto-replied."
                    .to_string()
            },
        ),
        check(
            "lead_status",
            "Lead is open for contact",
            lead_status_ok,
            if lead_status_ok {
                format!("Current lead status: {}.", lead.lead.status)
            } else {
                format!(
                    "Current lead status is {}. Contacted, Converted, and Not Interested leads are not auto-replied again.",
                    lead.lead.status
                )
            },
        ),
        check(
            "no_sent_reply",
            "No reply has been sent yet",
            no_sent_reply,
            if no_sent_reply {
                "No sent reply exists on this lead yet."
            } else {
                "A reply was already sent for this lead, so a new automated reply will not be published."
            },
        ),
        check(
            "threads_send_ready",
            "Threads sending is ready",
            readiness.ready,
            readiness
                .reason
                .clone()
                .unwrap_or_else(|| "Your connected Threads account is ready to publish replies.".to_string()),
        ),
        check(
            "claim_available",
            "No active reply lock",
            !claim_active,
            if claim_status_sent {
                "An automated reply claim was already completed for this post."
            } else if claim_active {
                "Another automation worker currently holds the reply lock for this post. Try again after its lease expires."
            } else {
                "No other worker is replying to this post right now."
            },
        ),
        check(
            "reply_budget",
            "Auto-reply budget remains for this run",
            budget_ok,
            match (schedule.as_ref(), max_replies_per_run) {
                (Some(_), Some(max)) => match remaining_replies {
                    Some(remaining) => format!(
                        "{remaining} of {max} auto-replies remain in this run's budget (maxRepliesPerRun)."
                    ),
                    None => "Could not read this run's auto-reply usage.".to_string(),
                },
                _ => "Save an automation schedule to set maxRepliesPerRun.".to_string(),
            },
        ),
    ];

    let first_failure = checks.iter().find(|item| !item.passed);
    let eligible = first_failure.is_none();
    let summary = if eligible {
        "This lead meets every auto-send rule and can be sent by clicking Retry auto-reply.".to_string()
    } else {
        let failure = first_failure.expect("first failure exists when not eligible");
        format!(
            "Retry auto-reply is unavailable: {}. {}",
            failure.label, failure.detail
        )
        .trim()
        .to_string()
    };

    let eligibility = LeadAutoReplyEligibility {
        lead_id: lead.lead.id.clone(),
        post_id: lead.lead.post_id.clone(),
        eligible,
        schedule_configured: schedule.is_some(),
        schedule_enabled: schedule.as_ref().map(|s| s.enabled).unwrap_or(false),
        remaining_replies,
        max_replies_per_run,
        active_claim,
        checked_at: date_iso_from_ms(now_ms_value),
        summary,
        checks,
    };

    Ok(EligibilityEvaluation {
        eligibility,
        lead,
        schedule,
        history: matching_history,
        item,
    })
}

pub async fn get_lead_auto_reply_eligibility(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    now_ms_value: Option<f64>,
) -> ApiResult<LeadAutoReplyEligibility> {
    let now_value = now_ms_value.unwrap_or_else(now_ms);
    Ok(
        evaluate_lead_auto_reply_eligibility(env, db, user_id, lead_id, now_value)
            .await?
            .eligibility,
    )
}

/// Manual retry from the lead page. Uses the exact same eligibility gates as
/// scheduled auto-send and the same atomic per-post claim + durable reply job, so
/// overlapping workers can still never duplicate a reply.
pub async fn retry_automated_reply_for_lead(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    now_ms_override: Option<f64>,
    deadline_override: Option<f64>,
    trigger: Option<&str>,
) -> ApiResult<RetryAutoReplyResult> {
    let now_value = now_ms_override.unwrap_or_else(now_ms);
    let evaluation =
        evaluate_lead_auto_reply_eligibility(env, db, user_id, lead_id, now_value).await?;
    let EligibilityEvaluation {
        eligibility,
        lead,
        schedule,
        history,
        item,
    } = evaluation;
    let (Some(schedule), Some(history), Some(item)) = (schedule, history, item) else {
        return Err(ApiError::new(
            "AUTO_REPLY_NOT_ELIGIBLE",
            eligibility.summary,
            409,
        ));
    };
    if !eligibility.eligible {
        return Err(ApiError::new(
            "AUTO_REPLY_NOT_ELIGIBLE",
            eligibility.summary,
            409,
        ));
    }

    // A previously dead-lettered reply job must be made claimable again before
    // the send helper enqueues with the same dedupe key.
    let reply_dedupe_key = format!("reply:{}:{}", history.id, item.post.id);
    if let Ok(jobs) = db::list_automation_jobs_paged(db, user_id, 200, 0, None, Some("reply")).await
    {
        if let Some(existing) = jobs.iter().find(|job| job.dedupe_key == reply_dedupe_key) {
            if existing.status == "dead_letter" {
                let _ = db::retry_automation_job_at(
                    db,
                    user_id,
                    &existing.id,
                    Some(&date_iso_from_ms(now_value)),
                )
                .await;
            }
        }
    }

    let deadline_at = deadline_override.unwrap_or(now_value + 30_000.0);
    let outcome = send_automated_reply_for_scheduled_item(
        env,
        db,
        user_id,
        &history,
        &item,
        &schedule,
        trigger.unwrap_or("manual"),
        true,
        deadline_at,
    )
    .await?;

    let kind = outcome.kind();
    let message = match &outcome {
        AutomatedReplyOutcome::Sent => "Manual retry sent the automated reply.".to_string(),
        AutomatedReplyOutcome::Blocked { reason } => reason.clone(),
        AutomatedReplyOutcome::Skipped => {
            "Manual retry was skipped because the lead no longer qualifies or is locked.".to_string()
        }
        AutomatedReplyOutcome::Incomplete => {
            "Manual retry ran out of time before sending.".to_string()
        }
        AutomatedReplyOutcome::Error { message } | AutomatedReplyOutcome::GlobalError { message } => {
            message.clone()
        }
    };
    let level = if matches!(outcome, AutomatedReplyOutcome::Sent) {
        "info"
    } else {
        "warning"
    };
    let metadata = json!({
        "leadId": lead.lead.id,
        "postId": lead.lead.post_id,
        "outcome": kind,
    });
    record_event_safe(
        db,
        user_id,
        "auto_reply_manual_retry",
        level,
        &message,
        Some(&metadata),
    )
    .await;

    match &outcome {
        AutomatedReplyOutcome::Blocked { reason } => {
            return Err(ApiError::new("AUTO_REPLY_BLOCKED", reason.clone(), 409));
        }
        AutomatedReplyOutcome::Skipped => {
            return Err(ApiError::new(
                "AUTO_REPLY_SKIPPED",
                "Auto-reply was skipped because the lead was already handled or another worker is replying to it.",
                409,
            ));
        }
        AutomatedReplyOutcome::Incomplete => {
            return Err(ApiError::new(
                "AUTO_REPLY_INCOMPLETE",
                "Auto-reply ran out of time before sending. Try again.",
                503,
            ));
        }
        AutomatedReplyOutcome::Error { message }
        | AutomatedReplyOutcome::GlobalError { message } => {
            return Err(ApiError::new("AUTO_REPLY_FAILED", message.clone(), 502));
        }
        AutomatedReplyOutcome::Sent => {}
    }

    let refreshed = db::get_lead_detail(db, user_id, &lead.lead.id).await.ok().flatten();
    let mut sent_replies: Vec<ReplySuggestion> = refreshed
        .map(|detail| {
            detail
                .replies
                .into_iter()
                .filter(|reply| {
                    reply
                        .sent_at
                        .as_deref()
                        .map(|value| !value.is_empty())
                        .unwrap_or(false)
                })
                .collect()
        })
        .unwrap_or_default();
    sent_replies.sort_by(|left, right| {
        let left_sent = left.sent_at.as_deref().unwrap_or("");
        let right_sent = right.sent_at.as_deref().unwrap_or("");
        right_sent.cmp(left_sent)
    });
    let reply = sent_replies.into_iter().next();
    let refreshed_eligibility =
        get_lead_auto_reply_eligibility(env, db, user_id, &lead.lead.id, Some(now_value)).await?;
    Ok(RetryAutoReplyResult {
        outcome,
        reply,
        eligibility: refreshed_eligibility,
    })
}
