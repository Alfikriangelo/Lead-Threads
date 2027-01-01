//! Tech content automation (Phases 1-3).
//!
//! Generates, approves, publishes, measures, and learns from standalone tech
//! Threads posts. The scheduler always plans two posts per WIB day. Until
//! enough insight data exists it uses the 09:00 and 19:00 WIB defaults, then
//! selects learned publication hours from actual views/engagement grouped by
//! WIB publish hour with Bayesian smoothing.

use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveDate, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::api::{date_iso_from_ms, iso_from_ms, new_id, now_iso, now_ms, ApiError, ApiResult};
use crate::db;
use crate::models::de_bool;
use crate::observability::{raise_alert_safe, record_event_safe, resolve_alert_safe, AlertInput};
use crate::threads::{self, ThreadsPostMetrics, TrendingTopic};

pub const DEFAULT_SLOT_HOURS_WIB: [i64; 2] = [9, 19];
pub const SUPPORTED_TREND_REGIONS: [&str; 5] = ["BR", "JP", "TW", "US", "VN"];
pub const CONTENT_MAX_CHARS: usize = 500;
/// How early before a slot a draft may be generated so it can be reviewed.
const PRE_GENERATE_MINUTES: i64 = 45;
/// Missed slots are skipped after this window instead of publishing late.
const PUBLISH_CATCHUP_MINUTES: i64 = 90;
const STALE_PUBLISHING_MINUTES: i64 = 15;
const TREND_CACHE_MINUTES: i64 = 60;
const MIN_SLOT_SAMPLES: i64 = 4;
const LEARNED_SLOT_SAMPLES: i64 = 8;
const SLOT_PRIOR_WEIGHT: f64 = 2.0;
/// Minimum circular separation (WIB hours) between the two selected slots so
/// two posts never land in back-to-back hours with the same audience.
const MIN_SLOT_SEPARATION: i64 = 5;

/// Relative Threads-audience demand per WIB hour (1.0 = average). Peaks line
/// up with Indonesian usage patterns: morning commute, lunch break, and the
/// 19:00-22:00 evening prime window. Insight data is blended on top of this
/// prior, so real account performance always has the final say once enough
/// samples exist.
const DEMAND_WEIGHTS_WIB: [f64; 24] = [
    0.50, 0.45, 0.40, 0.40, 0.45, 0.50, 0.70, 1.20, 1.30, 1.20, 1.00, 1.10, 1.45, 1.40, 1.00,
    0.95, 1.05, 1.15, 1.25, 1.55, 1.60, 1.55, 1.35, 0.90,
];

fn demand_weight(hour: i64) -> f64 {
    DEMAND_WEIGHTS_WIB[hour.rem_euclid(24) as usize]
}

fn circular_hour_distance(a: i64, b: i64) -> i64 {
    let diff = (a - b).abs() % 24;
    diff.min(24 - diff)
}
const MAX_INSIGHT_ATTEMPTS: i64 = 4;
const MAX_INSIGHTS_PER_USER_TICK: usize = 4;
const MAX_RECENT_POSTS_FOR_GENERATION: i64 = 30;
const RECENT_WINDOW_FOR_DUPLICATES: usize = 30;
const MAX_AI_DRAFT_ATTEMPTS: usize = 2;

pub const PILLARS: [&str; 5] = [
    "tips",
    "explainer",
    "tools_workflow",
    "light_opinion",
    "tech_update",
];
pub const FORMATS: [&str; 5] = [
    "short_list",
    "how_to",
    "one_liner",
    "myth_vs_fact",
    "question",
];

const INSIGHT_STAGES: [(&str, i64); 3] = [("1h", 60), ("24h", 24 * 60), ("72h", 72 * 60)];

const HARD_SELL_PHRASES: [&str; 16] = [
    "hire me",
    "dm me",
    "dm us",
    "contact us",
    "our services",
    "book a call",
    "limited offer",
    "jasa website",
    "jasa pembuatan",
    "hubungi kami",
    "dm kami",
    "layanan kami",
    "klik link",
    "promo spesial",
    "harga spesial",
    "open commission",
];

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSchedule {
    pub user_id: String,
    #[serde(deserialize_with = "de_bool")]
    pub enabled: bool,
    #[serde(deserialize_with = "de_bool")]
    pub auto_publish: bool,
    pub region: String,
    pub language: String,
    pub topic_focus: String,
    pub tone: String,
    pub writing_style: String,
    pub technical_depth: String,
    pub max_characters: i64,
    #[serde(deserialize_with = "de_bool")]
    pub auto_revision: bool,
    pub max_revision: i64,
    #[serde(deserialize_with = "de_bool")]
    pub duplicate_detection: bool,
    #[serde(deserialize_with = "de_bool")]
    pub human_approval: bool,
    pub primary_audience: String,
    pub secondary_audience: String,
    pub writing_personality: String,
    pub last_run_at: Option<String>,
    pub last_run_status: Option<String>,
    pub last_run_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl ContentSchedule {
    pub fn defaults(user_id: &str) -> Self {
        let now = now_iso();
        Self {
            user_id: user_id.to_string(),
            enabled: false,
            auto_publish: false,
            region: "US".to_string(),
            language: "id".to_string(),
            topic_focus: String::new(),
            tone: "casual".to_string(),
            writing_style: "conversational".to_string(),
            technical_depth: "intermediate".to_string(),
            max_characters: 500,
            auto_revision: true,
            max_revision: 2,
            duplicate_detection: true,
            human_approval: true,
            primary_audience: "Software developers".to_string(),
            secondary_audience:
                "Tech enthusiasts, freelancers, startup founders, business owners, digital product builders"
                    .to_string(),
            writing_personality: "Hands-on builder sharing practical observations".to_string(),
            last_run_at: None,
            last_run_status: None,
            last_run_error: None,
            created_at: now.clone(),
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPost {
    pub id: String,
    pub user_id: String,
    pub slot_key: String,
    pub scheduled_for: String,
    pub wib_date: String,
    pub wib_hour: i64,
    pub pillar: String,
    pub format: String,
    pub topic: String,
    pub content: String,
    pub rationale: String,
    pub model_provider: String,
    pub model_name: String,
    pub prompt_version: String,
    pub source_trend_id: Option<String>,
    pub source_trend_title: Option<String>,
    pub status: String,
    pub attempts: i64,
    pub remote_post_id: Option<String>,
    pub permalink: Option<String>,
    pub published_at: Option<String>,
    pub error_message: Option<String>,
    pub delete_error: Option<String>,
    pub deleted_at: Option<String>,
    pub publish_claimed_at: Option<String>,
    pub topic_category: String,
    pub audience: String,
    pub content_angle: String,
    pub angle_type: String,
    pub objective: String,
    pub key_message: String,
    pub pain_point: String,
    pub content_brief: String,
    pub brief_id: Option<String>,
    pub generation_id: Option<String>,
    pub hook: String,
    pub hook_type: String,
    pub hooks_json: String,
    pub quality_score: Option<f64>,
    pub quality_tier: String,
    pub revision_count: i64,
    pub duplicate_info: String,
    #[serde(deserialize_with = "de_bool")]
    pub is_publishable: bool,
    pub image_url: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPostInsight {
    pub id: String,
    pub user_id: String,
    pub content_post_id: String,
    pub remote_post_id: String,
    pub stage: String,
    pub views: i64,
    pub likes: i64,
    pub replies: i64,
    pub reposts: i64,
    pub quotes: i64,
    pub shares: i64,
    pub engagement: i64,
    pub fetched_at: Option<String>,
    pub attempts: i64,
    pub next_attempt_at: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentTrend {
    pub id: String,
    pub user_id: String,
    pub region: String,
    pub title: String,
    pub description: String,
    pub trend_id: Option<String>,
    pub source: String,
    pub rank: i64,
    pub fetched_at: String,
    pub expires_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPostView {
    #[serde(flatten)]
    pub post: ContentPost,
    pub insights: Vec<ContentPostInsight>,
    pub latest_insight: Option<ContentPostInsight>,
    pub brief: Option<crate::content_ai::ContentBrief>,
    pub reviews: Vec<crate::content_ai::ContentReview>,
    pub duplicate_matches: Vec<crate::content_ai::DuplicateMatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HourStat {
    pub hour: i64,
    pub posts: i64,
    pub average_views: f64,
    pub average_engagement: f64,
    pub smoothed_score: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotSelection {
    pub hours: Vec<i64>,
    /// `default` until enough insight data exists, then `learned`.
    pub source: String,
    /// `default`, `learning`, or `learned`.
    pub confidence: String,
    pub sample_size: i64,
    pub distinct_hours: i64,
    pub minimum_samples: i64,
    pub explanation: String,
    pub hour_stats: Vec<HourStat>,
}

impl SlotSelection {
    fn defaults(explanation: String, sample_size: i64, hour_stats: Vec<HourStat>) -> Self {
        Self {
            hours: DEFAULT_SLOT_HOURS_WIB.to_vec(),
            source: "default".to_string(),
            confidence: "default".to_string(),
            sample_size,
            distinct_hours: hour_stats.len() as i64,
            minimum_samples: MIN_SLOT_SAMPLES,
            explanation,
            hour_stats,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendSnapshot {
    pub region: String,
    pub source: String,
    pub fetched_at: String,
    pub reason: Option<String>,
    pub items: Vec<ContentTrend>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentGroupMetric {
    pub key: String,
    pub posts: i64,
    pub views: i64,
    pub engagement: i64,
    pub average_views: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BestContentPost {
    pub id: String,
    pub topic: String,
    pub excerpt: String,
    pub pillar: String,
    pub format: String,
    pub wib_hour: i64,
    pub views: i64,
    pub engagement: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPerformanceSummary {
    pub total_posts: i64,
    pub published_posts: i64,
    pub draft_posts: i64,
    pub scheduled_posts: i64,
    pub failed_posts: i64,
    pub deleted_posts: i64,
    pub approved_posts: i64,
    pub needs_review_posts: i64,
    pub average_quality_score: f64,
    pub generation_success_rate: f64,
    pub insights_collected: i64,
    pub total_views: i64,
    pub total_engagement: i64,
    pub average_views: f64,
    pub average_engagement: f64,
    pub best_post: Option<BestContentPost>,
    pub by_pillar: Vec<ContentGroupMetric>,
    pub by_format: Vec<ContentGroupMetric>,
    pub by_hour: Vec<HourStat>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentTickSummary {
    pub schedules_enabled: i64,
    pub users_processed: i64,
    pub posts_generated: i64,
    pub posts_published: i64,
    pub posts_skipped: i64,
    pub insights_collected: i64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSettingsInput {
    pub enabled: bool,
    pub auto_publish: bool,
    pub region: String,
    pub language: String,
    pub topic_focus: String,
    pub tone: String,
    pub writing_style: String,
    pub technical_depth: String,
    pub max_characters: i64,
    pub auto_revision: bool,
    pub max_revision: i64,
    pub duplicate_detection: bool,
    pub human_approval: bool,
    pub primary_audience: String,
    pub secondary_audience: String,
    pub writing_personality: String,
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

fn js_str(value: &str) -> JsValue {
    JsValue::from_str(value)
}

fn js_opt(value: Option<&str>) -> JsValue {
    match value {
        Some(value) => JsValue::from_str(value),
        None => JsValue::null(),
    }
}

fn js_int(value: i64) -> JsValue {
    JsValue::from_f64(value as f64)
}

fn parse_iso_ms(value: &str) -> Option<i64> {
    crate::domain::parse_published_time(value)
}

fn wib_parts_from_ms(ms: f64) -> Option<(String, i64)> {
    let epoch = ms.trunc() as i64;
    let dt = chrono::DateTime::<Utc>::from_timestamp_millis(epoch.checked_add(7 * 3600 * 1000)?)?;
    Some((dt.format("%Y-%m-%d").to_string(), dt.hour() as i64))
}

fn wib_slot_ms(date: &str, hour: i64) -> Option<f64> {
    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let naive = day.and_hms_opt(hour.clamp(0, 23) as u32, 0, 0)?;
    let utc = chrono::DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc);
    Some((utc.timestamp_millis() - 7 * 3600 * 1000) as f64)
}

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn normalize_topic_key(value: &str) -> String {
    let mut out = String::new();
    let mut last_space = true;
    for ch in value.chars() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_string()
}

fn content_tokens(value: &str) -> HashSet<String> {
    value
        .split(|ch: char| !ch.is_alphanumeric())
        .map(|part| part.to_lowercase())
        .filter(|part| part.chars().count() >= 3)
        .collect()
}

fn content_similarity(left: &str, right: &str) -> f64 {
    let a = content_tokens(left);
    let b = content_tokens(right);
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let intersection = a.intersection(&b).count() as f64;
    let union = a.union(&b).count() as f64;
    if union <= 0.0 {
        0.0
    } else {
        intersection / union
    }
}

pub fn is_duplicate_content(candidate: &str, recent: &[String]) -> bool {
    let normalized = normalize_topic_key(candidate);
    recent.iter().any(|existing| {
        normalize_topic_key(existing) == normalized || content_similarity(candidate, existing) >= 0.68
    })
}

pub fn is_hard_sell_content(candidate: &str) -> bool {
    let lower = candidate.to_lowercase();
    HARD_SELL_PHRASES.iter().any(|phrase| lower.contains(phrase))
}

fn truncate_content_naturally(value: &str, max: usize) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= max {
        return value.to_string();
    }
    let limit = max.saturating_sub(1).max(1);
    let prefix = &chars[..limit];
    let min_keep = limit * 55 / 100;

    let mut sentence_cut = None;
    for index in (0..prefix.len()).rev() {
        let ch = prefix[index];
        let next_is_boundary = index + 1 == chars.len() || chars[index + 1].is_whitespace();
        if matches!(ch, '.' | '!' | '?' | '…') && next_is_boundary {
            if index + 1 >= min_keep {
                sentence_cut = Some(index + 1);
            }
            break;
        }
    }
    if let Some(cut) = sentence_cut {
        return chars[..cut].iter().collect::<String>().trim_end().to_string();
    }

    let newline_cut = prefix
        .iter()
        .rposition(|ch| *ch == '\n')
        .filter(|index| *index >= min_keep);
    let whitespace_cut = prefix
        .iter()
        .rposition(|ch| ch.is_whitespace())
        .filter(|index| *index >= min_keep);
    let cut = newline_cut.or(whitespace_cut).unwrap_or(limit);
    let mut result = chars[..cut].iter().collect::<String>();
    while result.ends_with(char::is_whitespace) {
        result.pop();
    }
    let already_ended = result
        .chars()
        .last()
        .map(|ch| matches!(ch, '.' | '!' | '?' | '…'))
        .unwrap_or(false);
    if !already_ended {
        result.push('…');
    }
    result.chars().take(max).collect()
}

fn strip_line_list_marker(line: &str) -> &str {
    let trimmed = line.trim_start();
    for prefix in ["•", "·", "▪", "◦"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            let rest = rest.trim_start();
            if rest.len() != trimmed.len() {
                return rest;
            }
        }
    }
    for prefix in ["- ", "* ", "– ", "— "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.trim_start();
        }
    }
    if let Some(rest) = trimmed.strip_prefix('(') {
        let digits = rest.chars().take_while(|ch| ch.is_ascii_digit()).count();
        if (1..=2).contains(&digits) {
            let after = &rest[digits..];
            if let Some(after) = after.strip_prefix(')') {
                return after.trim_start();
            }
        }
    }
    let digits = trimmed
        .chars()
        .take_while(|ch| ch.is_ascii_digit())
        .count();
    if (1..=2).contains(&digits) {
        let rest = &trimmed[digits..];
        if rest.starts_with('.') || rest.starts_with(')') {
            let after = &rest[1..];
            if after.is_empty() || after.starts_with(char::is_whitespace) {
                return after.trim_start();
            }
        }
    }
    trimmed
}

pub fn sanitize_content_text_with_limit(value: &str, max_chars: usize) -> String {
    let normalized = value.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned = normalized
        .lines()
        .map(|line| {
            strip_line_list_marker(line)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();
    truncate_content_naturally(&cleaned, max_chars.clamp(120, CONTENT_MAX_CHARS))
}

pub fn sanitize_content_text(value: &str) -> String {
    sanitize_content_text_with_limit(value, CONTENT_MAX_CHARS)
}

// ---------------------------------------------------------------------------
// Pure selection / learning logic
// ---------------------------------------------------------------------------

fn insight_stage_rank(stage: &str) -> i64 {
    match stage {
        "72h" => 4,
        "24h" => 3,
        "1h" => 2,
        "manual" => 5,
        _ => 1,
    }
}

fn best_insight_for_post<'a>(
    insights: &'a [ContentPostInsight],
) -> Option<&'a ContentPostInsight> {
    insights
        .iter()
        .filter(|insight| insight.fetched_at.is_some())
        .max_by(|a, b| {
            let a_rank = insight_stage_rank(&a.stage);
            let b_rank = insight_stage_rank(&b.stage);
            let a_time = a.fetched_at.as_deref().and_then(parse_iso_ms).unwrap_or(0);
            let b_time = b.fetched_at.as_deref().and_then(parse_iso_ms).unwrap_or(0);
            (a_rank, a_time)
                .cmp(&(b_rank, b_time))
                .then_with(|| a.id.cmp(&b.id))
        })
}

fn post_score(insight: &ContentPostInsight) -> f64 {
    insight.views as f64 + 5.0 * insight.engagement as f64
}

/// Chooses the two WIB publication hours. Ranks every hour by
/// `smoothed insight score × audience demand weight`, so posting lands in
/// high-demand windows even before the account has insight history, then
/// shifts to real per-hour performance once at least `MIN_SLOT_SAMPLES`
/// published posts have fetched insights across 2+ distinct hours.
pub fn select_slot_hours(posts: &[ContentPost], insights: &[ContentPostInsight]) -> SlotSelection {
    let mut insights_by_post: HashMap<&str, Vec<&ContentPostInsight>> = HashMap::new();
    for insight in insights.iter().filter(|item| item.fetched_at.is_some()) {
        insights_by_post
            .entry(insight.content_post_id.as_str())
            .or_default()
            .push(insight);
    }

    let mut samples: Vec<(i64, f64, i64, i64)> = Vec::new(); // hour, score, views, engagement
    for post in posts.iter().filter(|post| post.status == "published") {
        let Some(items) = insights_by_post.get(post.id.as_str()) else {
            continue;
        };
        let owned: Vec<ContentPostInsight> = items.iter().map(|item| (*item).clone()).collect();
        let Some(best) = best_insight_for_post(&owned) else {
            continue;
        };
        let hour = post.wib_hour.rem_euclid(24);
        samples.push((hour, post_score(best), best.views, best.engagement));
    }

    let sample_size = samples.len() as i64;
    let mut grouped: HashMap<i64, (i64, f64, f64, f64)> = HashMap::new();
    let mut total_score = 0.0;
    for (hour, score, views, engagement) in &samples {
        total_score += *score;
        let entry = grouped.entry(*hour).or_insert((0, 0.0, 0.0, 0.0));
        entry.0 += 1;
        entry.1 += *score;
        entry.2 += *views as f64;
        entry.3 += *engagement as f64;
    }
    let global_mean = if sample_size > 0 {
        total_score / sample_size as f64
    } else {
        0.0
    };
    let mut hour_stats: Vec<HourStat> = grouped
        .iter()
        .map(|(hour, (count, score_sum, views, engagement))| {
            let count_f = *count as f64;
            HourStat {
                hour: *hour,
                posts: *count,
                average_views: views / count_f,
                average_engagement: engagement / count_f,
                smoothed_score: (score_sum + SLOT_PRIOR_WEIGHT * global_mean)
                    / (count_f + SLOT_PRIOR_WEIGHT),
            }
        })
        .collect();
    hour_stats.sort_by(|a, b| {
        b.smoothed_score
            .partial_cmp(&a.smoothed_score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.hour.cmp(&b.hour))
    });

    if sample_size < MIN_SLOT_SAMPLES || grouped.len() < 2 {
        let explanation = if sample_size == 0 {
            "Selected the two highest-demand WIB windows for a Threads audience. Publish posts and collect insights so your account's real performance takes over the schedule.".to_string()
        } else {
            format!(
                "Selected the highest-demand WIB windows, blended with {} of {} published posts with insights; need at least {} samples across 2+ hours before your account's performance fully drives the schedule.",
                sample_size, MIN_SLOT_SAMPLES, MIN_SLOT_SAMPLES
            )
        };
        let confidence = if sample_size > 0 {
            "learning"
        } else {
            "default"
        };
        let mut hours = top_demand_hours(&hour_stats, global_mean, false);
        hours.sort_unstable();
        hours.dedup();
        return SlotSelection {
            hours: if hours.len() == 2 {
                hours
            } else {
                DEFAULT_SLOT_HOURS_WIB.to_vec()
            },
            source: "demand_prior".to_string(),
            confidence: confidence.to_string(),
            sample_size,
            distinct_hours: grouped.len() as i64,
            minimum_samples: MIN_SLOT_SAMPLES,
            explanation,
            hour_stats,
        };
    }

    let top_two = top_demand_hours(&hour_stats, global_mean, true);
    let mut hours = top_two;
    if hours.len() < 2 {
        // Fewer than two well-separated sampled hours: fill the remaining
        // slot from the demand prior instead of clustering both posts into
        // adjacent hours.
        hours = top_demand_hours(&hour_stats, global_mean, false);
    }
    hours.sort_unstable();
    hours.dedup();
    if hours.len() < 2 {
        return SlotSelection::defaults(
            "Not enough distinct WIB hours with performance data yet. Keep the 09:00 and 19:00 WIB defaults.".to_string(),
            sample_size,
            hour_stats,
        );
    }
    let confidence = if sample_size >= LEARNED_SLOT_SAMPLES {
        "learned"
    } else {
        "learning"
    };
    let explanation = format!(
        "Selected {:02}:00 and {:02}:00 WIB from {} published posts with insights, weighted toward views and engagement plus audience demand so posts land in high-traffic windows.",
        hours[0], hours[1], sample_size
    );
    SlotSelection {
        hours,
        source: "learned".to_string(),
        confidence: confidence.to_string(),
        sample_size,
        distinct_hours: grouped.len() as i64,
        minimum_samples: MIN_SLOT_SAMPLES,
        explanation,
        hour_stats,
    }
}

/// Ranks WIB hours by demand-adjusted performance and greedily picks two
/// hours that are far enough apart. With `sampled_only`, only hours that
/// actually have insight samples compete (the learned path); otherwise
/// unsampled hours inherit the smoothed global mean so the audience-demand
/// prior decides the ranking until real insight data accumulates.
fn top_demand_hours(hour_stats: &[HourStat], global_mean: f64, sampled_only: bool) -> Vec<i64> {
    let mut ranked: Vec<(f64, f64, i64)> = (0..24)
        .map(|hour| {
            let stat = hour_stats.iter().find(|stat| stat.hour == hour);
            let adjusted = match stat {
                Some(stat) => stat.smoothed_score * demand_weight(hour),
                None if sampled_only => f64::NEG_INFINITY,
                None => global_mean * demand_weight(hour),
            };
            (adjusted, demand_weight(hour), hour)
        })
        .collect();
    ranked.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.2.cmp(&b.2))
    });

    let mut picked: Vec<i64> = Vec::new();
    for (_, _, hour) in ranked {
        if picked
            .iter()
            .any(|picked_hour| circular_hour_distance(*picked_hour, hour) < MIN_SLOT_SEPARATION)
        {
            continue;
        }
        picked.push(hour);
        if picked.len() == 2 {
            break;
        }
    }
    picked
}

fn pick_pillar(posts: &[ContentPost]) -> &'static str {
    let recent: Vec<&ContentPost> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .take(10)
        .collect();
    let mut counts: HashMap<&str, i64> = PILLARS.iter().map(|pillar| (*pillar, 0)).collect();
    for post in &recent {
        if let Some(count) = counts.get_mut(post.pillar.as_str()) {
            *count += 1;
        }
    }
    let last_index = recent
        .first()
        .and_then(|post| PILLARS.iter().position(|pillar| *pillar == post.pillar))
        .map(|index| index as i64)
        .unwrap_or(-1);
    let mut best_index = 0usize;
    let mut best_count = i64::MAX;
    for offset in 1..=PILLARS.len() {
        let index = ((last_index + offset as i64).rem_euclid(PILLARS.len() as i64)) as usize;
        let count = *counts.get(PILLARS[index]).unwrap_or(&0);
        if count < best_count {
            best_count = count;
            best_index = index;
        }
    }
    PILLARS[best_index]
}

fn pick_format(posts: &[ContentPost], pillar: &str) -> &'static str {
    let recent: Vec<&ContentPost> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .take(10)
        .collect();
    let mut counts: HashMap<&str, i64> = FORMATS.iter().map(|format| (*format, 0)).collect();
    for post in &recent {
        if let Some(count) = counts.get_mut(post.format.as_str()) {
            *count += 1;
        }
    }
    let last_format = recent.first().map(|post| post.format.as_str());
    if let Some(last) = recent
        .iter()
        .find(|post| post.pillar == pillar)
        .map(|post| post.format.as_str())
    {
        let _ = last;
    }
    let pillar_seed = PILLARS
        .iter()
        .position(|item| *item == pillar)
        .unwrap_or(0);
    FORMATS
        .iter()
        .enumerate()
        .filter(|(_, format)| Some(**format) != last_format)
        .min_by_key(|(index, format)| {
            let count = *counts.get(*format).unwrap_or(&0);
            (count, (*index as i64 - pillar_seed as i64).rem_euclid(FORMATS.len() as i64))
        })
        .map(|(_, format)| *format)
        .unwrap_or(FORMATS[0])
}

fn topic_recently_used(topic: &str, recent_topics: &[String]) -> bool {
    let key = normalize_topic_key(topic);
    if key.is_empty() {
        return true;
    }
    recent_topics.iter().any(|existing| {
        let existing_key = normalize_topic_key(existing);
        if existing_key.is_empty() {
            return false;
        }
        existing_key == key
            || (existing_key.len() >= 5 && key.contains(&existing_key))
            || (key.len() >= 5 && existing_key.contains(&key))
    })
}

fn curated_topics(language: &str) -> Vec<TrendingTopic> {
    let items: &[(&str, &str)] = if language == "id" {
        &[
            ("Asisten AI buat coding", "Dipakai buat bikin draft fungsi, baca error yang membingungkan, atau nulis test sebelum refactor."),
            ("Passkey dan login tanpa password", "Pakai sidik jari atau Face ID buat login, jadi nggak ada lagi password yang dipakai ulang di banyak akun."),
            ("Otomasi alur kerja kecil", "Contohnya form masuk ke spreadsheet, lalu kirim notifikasi ke grup tanpa copy-paste manual."),
            ("Aplikasi local-first", "Tetep bisa dipakai pas internet mati, lalu data disinkronkan begitu koneksi balik."),
            ("DevTools di browser", "Panel Network dan Performance sering nunjukin request besar atau script yang bikin halaman berat."),
            ("Backup 3-2-1", "Tiga salinan data, dua jenis media, dan satu disimpan di lokasi yang berbeda."),
            ("API yang rapi", "Dokumentasi jelas, nama field konsisten, dan rate limit yang bisa diprediksi bikin integrasi nggak gampang rusak."),
            ("Biaya cloud", "Cek resource yang nganggur, snapshot lama, dan log yang terus membesar sebelum tagihan naik."),
            ("Aksesibilitas web", "Kontras warna, urutan fokus keyboard, dan label tombol yang jelas bikin produk lebih nyaman dipakai semua orang."),
            ("Tools open source", "Banyak alternatif open source yang cukup buat kebutuhan harian tim kecil, dari catatan sampai otomasi."),
            ("Keamanan akun", "Aktifkan 2FA, pakai password manager, dan bersihkan izin aplikasi yang sudah nggak dipakai."),
            ("Dokumentasi teknis", "Catatan singkat soal keputusan, cara jalankan project, dan hal yang sering bikin bingung anggota tim baru."),
        ]
    } else {
        &[
            ("AI coding assistants", "With AI you can draft a function, untangle an error message, or write tests before a refactor."),
            ("Passkeys and passwordless login", "Use a fingerprint or Face ID to sign in, so you are not reusing the same password across accounts."),
            ("Small workflow automation", "For example, a form goes into a spreadsheet and sends a notification to the group without manual copy-paste."),
            ("Local-first apps", "It keeps working when the internet drops, then syncs the data once the connection is back."),
            ("Browser DevTools", "The Network and Performance panels often reveal big requests or scripts that make a page slow."),
            ("3-2-1 backups", "Keep three copies of your data, use two media types, and store one of them off-site."),
            ("Clean API design", "Clear docs, consistent field names, and predictable rate limits keep integrations from breaking easily."),
            ("Cloud cost hygiene", "Check idle resources, old snapshots, and logs that keep growing before the invoice climbs."),
            ("Web accessibility", "Color contrast, keyboard focus order, and clear button labels make a product easier for everyone to use."),
            ("Open-source tools", "There are plenty of open-source alternatives for small teams, from notes to automation."),
            ("Account security basics", "Turn on 2FA, use a password manager, and review the app permissions you no longer need."),
            ("Technical documentation", "Short notes on decisions, how to run the project, and the things that confuse the next teammate."),
        ]
    };
    items
        .iter()
        .map(|(title, description)| TrendingTopic {
            title: (*title).to_string(),
            description: (*description).to_string(),
            trend_id: None,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

const SCHEDULE_COLUMNS: &str = "user_id AS userId, enabled, auto_publish AS autoPublish, \
    region, language, topic_focus AS topicFocus, tone, writing_style AS writingStyle, \
    technical_depth AS technicalDepth, max_characters AS maxCharacters, \
    auto_revision AS autoRevision, max_revision AS maxRevision, \
    duplicate_detection AS duplicateDetection, human_approval AS humanApproval, \
    primary_audience AS primaryAudience, secondary_audience AS secondaryAudience, \
    writing_personality AS writingPersonality, last_run_at AS lastRunAt, \
    last_run_status AS lastRunStatus, last_run_error AS lastRunError, \
    created_at AS createdAt, updated_at AS updatedAt";

const POST_COLUMNS: &str = "id, user_id AS userId, slot_key AS slotKey, \
    scheduled_for AS scheduledFor, wib_date AS wibDate, wib_hour AS wibHour, \
    pillar, format, topic, content, rationale, model_provider AS modelProvider, \
    model_name AS modelName, prompt_version AS promptVersion, \
    source_trend_id AS sourceTrendId, source_trend_title AS sourceTrendTitle, \
    status, attempts, remote_post_id AS remotePostId, permalink, \
    published_at AS publishedAt, error_message AS errorMessage, \
    delete_error AS deleteError, deleted_at AS deletedAt, \
    publish_claimed_at AS publishClaimedAt, topic_category AS topicCategory, \
    audience, content_angle AS contentAngle, angle_type AS angleType, \
    objective, key_message AS keyMessage, pain_point AS painPoint, \
    content_brief AS contentBrief, brief_id AS briefId, \
    generation_id AS generationId, hook, hook_type AS hookType, \
    hooks_json AS hooksJson, quality_score AS qualityScore, \
    quality_tier AS qualityTier, revision_count AS revisionCount, \
    duplicate_info AS duplicateInfo, is_publishable AS isPublishable, \
    image_url AS imageUrl, created_at AS createdAt, updated_at AS updatedAt";

const INSIGHT_COLUMNS: &str = "id, user_id AS userId, content_post_id AS contentPostId, \
    remote_post_id AS remotePostId, stage, views, likes, replies, reposts, quotes, \
    shares, engagement, fetched_at AS fetchedAt, attempts, \
    next_attempt_at AS nextAttemptAt, last_error AS lastError, \
    created_at AS createdAt, updated_at AS updatedAt";

const TREND_COLUMNS: &str = "id, user_id AS userId, region, title, description, \
    trend_id AS trendId, source, rank, fetched_at AS fetchedAt, \
    expires_at AS expiresAt, created_at AS createdAt";

async fn get_schedule(db: &EngineDatabase, user_id: &str) -> ApiResult<Option<ContentSchedule>> {
    db::query_first(
        db,
        &format!("SELECT {SCHEDULE_COLUMNS} FROM content_schedules WHERE user_id = ? LIMIT 1"),
        &[js_str(user_id)],
    )
    .await
}

pub async fn get_effective_schedule(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<ContentSchedule> {
    Ok(get_schedule(db, user_id)
        .await?
        .unwrap_or_else(|| ContentSchedule::defaults(user_id)))
}

pub async fn save_schedule(
    db: &EngineDatabase,
    user_id: &str,
    input: &ContentSettingsInput,
) -> ApiResult<ContentSchedule> {
    let now = now_iso();
    db::execute(
        db,
        "INSERT INTO content_schedules \
         (user_id, enabled, auto_publish, region, language, topic_focus, tone, \
          writing_style, technical_depth, max_characters, auto_revision, max_revision, \
          duplicate_detection, human_approval, primary_audience, secondary_audience, \
          writing_personality, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, \
         auto_publish = excluded.auto_publish, region = excluded.region, \
         language = excluded.language, topic_focus = excluded.topic_focus, \
         tone = excluded.tone, writing_style = excluded.writing_style, \
         technical_depth = excluded.technical_depth, \
         max_characters = excluded.max_characters, \
         auto_revision = excluded.auto_revision, max_revision = excluded.max_revision, \
         duplicate_detection = excluded.duplicate_detection, \
         human_approval = excluded.human_approval, \
         primary_audience = excluded.primary_audience, \
         secondary_audience = excluded.secondary_audience, \
         writing_personality = excluded.writing_personality, \
         updated_at = excluded.updated_at",
        &[
            js_str(user_id),
            js_int(if input.enabled { 1 } else { 0 }),
            js_int(if input.auto_publish { 1 } else { 0 }),
            js_str(&input.region),
            js_str(&input.language),
            js_str(&input.topic_focus),
            js_str(&input.tone),
            js_str(&input.writing_style),
            js_str(&input.technical_depth),
            js_int(input.max_characters),
            js_int(if input.auto_revision { 1 } else { 0 }),
            js_int(input.max_revision),
            js_int(if input.duplicate_detection { 1 } else { 0 }),
            js_int(if input.human_approval { 1 } else { 0 }),
            js_str(&input.primary_audience),
            js_str(&input.secondary_audience),
            js_str(&input.writing_personality),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    get_effective_schedule(db, user_id).await
}

async fn list_enabled_schedules(db: &EngineDatabase, limit: i64) -> ApiResult<Vec<ContentSchedule>> {
    db::query_all(
        db,
        &format!(
            "SELECT {SCHEDULE_COLUMNS} FROM content_schedules WHERE enabled = 1 \
             ORDER BY COALESCE(last_run_at, '') ASC, updated_at ASC LIMIT ?"
        ),
        &[js_int(limit.clamp(1, 500))],
    )
    .await
}

async fn update_schedule_run(
    db: &EngineDatabase,
    user_id: &str,
    status: &str,
    error: Option<&str>,
) {
    let now = now_iso();
    let _ = db::execute(
        db,
        "UPDATE content_schedules SET last_run_at = ?, last_run_status = ?, \
         last_run_error = ?, updated_at = ? WHERE user_id = ?",
        &[
            js_str(&now),
            js_str(status),
            js_opt(error),
            js_str(&now),
            js_str(user_id),
        ],
    )
    .await;
}

pub async fn list_posts(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
    status: Option<&str>,
) -> ApiResult<Vec<ContentPost>> {
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    let mut sql = format!("SELECT {POST_COLUMNS} FROM content_posts WHERE user_id = ?");
    let mut values = vec![js_str(user_id)];
    if let Some(status) = status {
        sql.push_str(" AND status = ?");
        values.push(js_str(status));
    }
    sql.push_str(" ORDER BY scheduled_for DESC, created_at DESC LIMIT ? OFFSET ?");
    values.push(js_int(limit));
    values.push(js_int(offset));
    db::query_all(db, &sql, &values).await
}

pub async fn count_posts(
    db: &EngineDatabase,
    user_id: &str,
    status: Option<&str>,
) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let mut sql = String::from("SELECT COUNT(*) AS count FROM content_posts WHERE user_id = ?");
    let mut values = vec![js_str(user_id)];
    if let Some(status) = status {
        sql.push_str(" AND status = ?");
        values.push(js_str(status));
    }
    Ok(db::query_first::<CountRow>(db, &sql, &values)
        .await?
        .map(|row| row.count)
        .unwrap_or(0))
}

pub async fn get_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Option<ContentPost>> {
    db::query_first(
        db,
        &format!(
            "SELECT {POST_COLUMNS} FROM content_posts WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(post_id), js_str(user_id)],
    )
    .await
}

async fn find_post_by_slot(
    db: &EngineDatabase,
    user_id: &str,
    slot_key: &str,
) -> ApiResult<Option<ContentPost>> {
    db::query_first(
        db,
        &format!(
            "SELECT {POST_COLUMNS} FROM content_posts \
             WHERE user_id = ? AND slot_key = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(slot_key)],
    )
    .await
}

pub async fn list_insights_for_user(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Vec<ContentPostInsight>> {
    db::query_all(
        db,
        &format!(
            "SELECT {INSIGHT_COLUMNS} FROM content_post_insights \
             WHERE user_id = ? ORDER BY created_at ASC, stage ASC LIMIT 1000"
        ),
        &[js_str(user_id)],
    )
    .await
}

pub async fn list_insights_for_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Vec<ContentPostInsight>> {
    db::query_all(
        db,
        &format!(
            "SELECT {INSIGHT_COLUMNS} FROM content_post_insights \
             WHERE user_id = ? AND content_post_id = ? \
             ORDER BY created_at ASC, stage ASC"
        ),
        &[js_str(user_id), js_str(post_id)],
    )
    .await
}

fn attach_insights(
    posts: Vec<ContentPost>,
    insights: &[ContentPostInsight],
) -> Vec<ContentPostView> {
    let mut by_post: HashMap<&str, Vec<ContentPostInsight>> = HashMap::new();
    for insight in insights {
        by_post
            .entry(insight.content_post_id.as_str())
            .or_default()
            .push(insight.clone());
    }
    posts
        .into_iter()
        .map(|post| {
            let mut items = by_post.remove(post.id.as_str()).unwrap_or_default();
            items.sort_by(|a, b| {
                let a_time = a
                    .fetched_at
                    .as_deref()
                    .and_then(parse_iso_ms)
                    .unwrap_or(i64::MIN);
                let b_time = b
                    .fetched_at
                    .as_deref()
                    .and_then(parse_iso_ms)
                    .unwrap_or(i64::MIN);
                a_time.cmp(&b_time).then_with(|| a.stage.cmp(&b.stage))
            });
            let latest_insight = best_insight_for_post(&items).cloned();
            let brief = serde_json::from_str::<crate::content_ai::ContentBrief>(&post.content_brief).ok();
            let duplicate_matches = serde_json::from_str::<Vec<crate::content_ai::DuplicateMatch>>(
                &post.duplicate_info,
            )
            .unwrap_or_default();
            ContentPostView {
                post,
                insights: items,
                latest_insight,
                brief,
                reviews: Vec::new(),
                duplicate_matches,
            }
        })
        .collect()
}

fn attach_reviews_to_views(
    mut views: Vec<ContentPostView>,
    reviews: &[crate::content_ai::ContentReview],
) -> Vec<ContentPostView> {
    let mut by_post: HashMap<&str, Vec<crate::content_ai::ContentReview>> = HashMap::new();
    for review in reviews {
        if let Some(post_id) = review.content_post_id.as_deref() {
            by_post.entry(post_id).or_default().push(review.clone());
        }
    }
    for view in &mut views {
        if let Some(items) = by_post.remove(view.post.id.as_str()) {
            view.reviews = items;
        }
    }
    views
}

pub async fn get_post_view(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Option<ContentPostView>> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Ok(None);
    };
    let insights = list_insights_for_post(db, user_id, post_id).await?;
    let latest_insight = best_insight_for_post(&insights).cloned();
    let brief = serde_json::from_str::<crate::content_ai::ContentBrief>(&post.content_brief).ok();
    let duplicate_matches = serde_json::from_str::<Vec<crate::content_ai::DuplicateMatch>>(
        &post.duplicate_info,
    )
    .unwrap_or_default();
    let reviews = crate::content_ai::list_reviews_for_user(db, user_id)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|review| review.content_post_id.as_deref() == Some(post_id))
        .collect();
    Ok(Some(ContentPostView {
        post,
        insights,
        latest_insight,
        brief,
        reviews,
        duplicate_matches,
    }))
}

pub async fn list_post_views(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
    status: Option<&str>,
) -> ApiResult<(Vec<ContentPostView>, i64)> {
    let posts = list_posts(db, user_id, limit, offset, status).await?;
    let total = count_posts(db, user_id, status).await?;
    let insights = list_insights_for_user(db, user_id).await?;
    let reviews = crate::content_ai::list_reviews_for_user(db, user_id)
        .await
        .unwrap_or_default();
    let views = attach_reviews_to_views(attach_insights(posts, &insights), &reviews);
    Ok((views, total))
}

pub async fn update_post_content(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    content: &str,
) -> ApiResult<ContentPost> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if !matches!(
        post.status.as_str(),
        "draft" | "needs_review" | "approved" | "scheduled" | "failed"
    ) {
        return Err(ApiError::conflict(
            "CONTENT_NOT_EDITABLE",
            "Only drafts waiting to be published can be edited.",
        ));
    }
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err(ApiError::validation("Post content cannot be empty."));
    }
    if trimmed.chars().count() > CONTENT_MAX_CHARS {
        return Err(ApiError::validation(format!(
            "Keep the post under {CONTENT_MAX_CHARS} characters."
        )));
    }
    if is_hard_sell_content(trimmed) {
        return Err(ApiError::validation(
            "Keep tech posts educational and remove hard-selling or service-promotion wording.",
        ));
    }
    let now = now_iso();
    let result = db::execute(
        db,
        "UPDATE content_posts SET content = ?, updated_at = ? \
         WHERE id = ? AND user_id = ? AND status IN ('draft', 'needs_review', 'approved', 'scheduled', 'failed')",
        &[
            js_str(trimmed),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    if result
        .meta()
        .ok()
        .flatten()
        .and_then(|meta| meta.changes)
        .unwrap_or(0)
        == 0
    {
        return Err(ApiError::conflict(
            "CONTENT_NOT_EDITABLE",
            "This post changed while you were editing it. Refresh and try again.",
        ));
    }
    get_post(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

/// Generates an AI image for a content post and attaches its public URL.
/// Regenerating replaces the previous image.
pub async fn generate_post_image(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<ContentPostView> {
    let post = get_post(db, user_id, post_id).await?.ok_or_else(|| {
        ApiError::not_found("Content post not found.")
    })?;
    if !matches!(
        post.status.as_str(),
        "draft" | "needs_review" | "failed" | "approved" | "scheduled"
    ) {
        return Err(ApiError::conflict(
            "CONTENT_IMAGE_NOT_ALLOWED",
            "Images can only be attached to drafts waiting to be published.",
        ));
    }
    let deadline_at = now_ms() + 55_000.0;
    let prompt =
        crate::ai::craft_content_image_prompt(env, &post.topic, &post.content, Some(deadline_at))
            .await;
    let bytes = crate::image_gen::generate_image(env, &prompt, Some(deadline_at)).await?;
    let image_url =
        crate::image_gen::upload_to_storage(env, user_id, post_id, &bytes).await?;
    update_post_image_url(db, user_id, post_id, Some(&image_url)).await?;
    get_post_view(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

async fn update_post_image_url(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    image_url: Option<&str>,
) -> ApiResult<()> {
    let now = now_iso();
    db::execute(
        db,
        "UPDATE content_posts SET image_url = ?, updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[
            js_opt(image_url),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    Ok(())
}

pub async fn approve_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<ContentPostView> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if matches!(post.status.as_str(), "approved" | "scheduled") {
        return get_post_view(db, user_id, post_id)
            .await?
            .ok_or_else(|| ApiError::not_found("Content post not found."));
    }
    if !matches!(post.status.as_str(), "draft" | "needs_review" | "failed") {
        return Err(ApiError::conflict(
            "CONTENT_NOT_APPROVABLE",
            "Only draft, failed, or needs-review posts can be approved.",
        ));
    }
    let now = now_iso();
    db::execute(
        db,
        "UPDATE content_posts SET status = 'approved', updated_at = ? \
         WHERE id = ? AND user_id = ? AND status IN ('draft', 'needs_review', 'failed')",
        &[js_str(&now), js_str(post_id), js_str(user_id)],
    )
    .await?;
    record_event_safe(
        db,
        user_id,
        "content_approved",
        "info",
        "Content draft approved for its scheduled slot.",
        Some(&json!({ "postId": post_id, "slotKey": post.slot_key })),
    )
    .await;
    get_post_view(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

async fn list_latest_trends(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
) -> ApiResult<Vec<ContentTrend>> {
    db::query_all(
        db,
        &format!(
            "SELECT {TREND_COLUMNS} FROM content_trends WHERE user_id = ? \
             ORDER BY fetched_at DESC, rank ASC LIMIT ?"
        ),
        &[js_str(user_id), js_int(limit.clamp(1, 100))],
    )
    .await
}

async fn store_trend_snapshot(
    db: &EngineDatabase,
    user_id: &str,
    region: &str,
    source: &str,
    topics: &[TrendingTopic],
) -> ApiResult<String> {
    let fetched_at = now_iso();
    let expires_at = iso_from_ms(now_ms() + (TREND_CACHE_MINUTES as f64) * 60_000.0);
    let created_at = now_iso();
    // Keep only recent snapshots per user so trend history stays bounded.
    let retention_cutoff = date_iso_from_ms(now_ms() - 7.0 * 24.0 * 3600_000.0);
    let _ = db::execute(
        db,
        "DELETE FROM content_trends WHERE user_id = ? AND fetched_at < ?",
        &[js_str(user_id), js_str(&retention_cutoff)],
    )
    .await;
    for (index, topic) in topics.iter().enumerate() {
        let id = new_id();
        db::execute(
            db,
            "INSERT INTO content_trends \
             (id, user_id, region, title, description, trend_id, source, rank, \
              fetched_at, expires_at, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            &[
                js_str(&id),
                js_str(user_id),
                js_str(region),
                js_str(&topic.title),
                js_str(&topic.description),
                js_opt(topic.trend_id.as_deref()),
                js_str(source),
                js_int(index as i64),
                js_str(&fetched_at),
                js_opt(expires_at.as_deref()),
                js_str(&created_at),
            ],
        )
        .await?;
    }
    Ok(fetched_at)
}

pub async fn refresh_trends(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    region: &str,
    language: &str,
    force: bool,
) -> ApiResult<TrendSnapshot> {
    let region = region.trim().to_uppercase();
    let existing = list_latest_trends(db, user_id, 25).await?;
    if !force {
        if let Some(first) = existing.first() {
            let fresh = parse_iso_ms(&first.fetched_at)
                .map(|fetched_ms| {
                    now_ms() - (fetched_ms as f64) < (TREND_CACHE_MINUTES as f64) * 60_000.0
                })
                .unwrap_or(false);
            if fresh && first.region.eq_ignore_ascii_case(&region) {
                let first_fetched = first.fetched_at.clone();
                let first_source = first.source.clone();
                let items = existing
                    .into_iter()
                    .filter(|item| item.fetched_at == first_fetched && item.region == region)
                    .collect::<Vec<_>>();
                return Ok(TrendSnapshot {
                    region,
                    source: first_source,
                    fetched_at: first_fetched,
                    reason: None,
                    items,
                });
            }
        }
    }

    let supported = SUPPORTED_TREND_REGIONS.contains(&region.as_str());
    let mut source = "fallback".to_string();
    let mut reason: Option<String> = None;
    let mut topics: Vec<TrendingTopic> = Vec::new();
    if supported {
        match threads::fetch_threads_trending_topics(env, &region).await {
            Ok(items) if !items.is_empty() => {
                topics = items;
                source = "meta".to_string();
            }
            Ok(_) => {
                reason = Some("Threads returned no trending topics; using curated tech topics.".to_string());
            }
            Err(error) => {
                reason = Some(error.message.clone());
            }
        }
    } else {
        reason = Some(format!(
            "Threads Trending Topics is unavailable for region {region}; using curated tech topics."
        ));
    }
    if topics.is_empty() {
        topics = curated_topics(language);
        source = "fallback".to_string();
    }
    let fetched_at = store_trend_snapshot(db, user_id, &region, &source, &topics).await?;
    if let Some(message) = &reason {
        record_event_safe(
            db,
            user_id,
            "content_trends_fallback",
            "info",
            "Curated tech topics are being used for content generation.",
            Some(&json!({
                "region": region,
                "supported": supported,
                "reason": truncate_chars(message, 200),
            })),
        )
        .await;
    }
    let items = list_latest_trends(db, user_id, 25)
        .await?
        .into_iter()
        .filter(|item| item.fetched_at == fetched_at)
        .collect();
    Ok(TrendSnapshot {
        region,
        source,
        fetched_at,
        reason,
        items,
    })
}

// ---------------------------------------------------------------------------
// Content generation
// ---------------------------------------------------------------------------

fn pick_trend_candidate(
    trends: &[ContentTrend],
    recent_posts: &[ContentPost],
    recent_topics: &[String],
) -> Option<(String, String, Option<String>, Option<String>)> {
    if trends.is_empty() {
        return None;
    }
    let start = recent_posts.len() % trends.len();
    for offset in 0..trends.len() {
        let item = &trends[(start + offset) % trends.len()];
        let title = if item.title.trim().is_empty() {
            item.topic_fallback_title()
        } else {
            item.title.trim().to_string()
        };
        if !topic_recently_used(&title, recent_topics) {
            return Some((
                truncate_chars(&title, 120),
                truncate_chars(&item.description, 300),
                item.trend_id.clone(),
                Some(truncate_chars(&item.title, 160)),
            ));
        }
    }
    let item = &trends[start];
    Some((
        truncate_chars(&item.title, 120),
        truncate_chars(&item.description, 300),
        item.trend_id.clone(),
        Some(truncate_chars(&item.title, 160)),
    ))
}

impl ContentTrend {
    fn topic_fallback_title(&self) -> String {
        if self.title.trim().is_empty() {
            "Technology".to_string()
        } else {
            self.title.clone()
        }
    }
}

async fn insert_generated_post(
    db: &EngineDatabase,
    user_id: &str,
    slot_key: &str,
    scheduled_for: &str,
    wib_date: &str,
    wib_hour: i64,
    draft: &GeneratedDraft,
) -> ApiResult<ContentPost> {
    let id = new_id();
    let now = now_iso();
    let pipeline = &draft.pipeline;
    let brief_json = serde_json::to_string(&pipeline.brief).unwrap_or_else(|_| "{}".to_string());
    let hooks_json = serde_json::to_string(&pipeline.hooks).unwrap_or_else(|_| "[]".to_string());
    let duplicates_json =
        serde_json::to_string(&pipeline.duplicates).unwrap_or_else(|_| "[]".to_string());
    let insert_result = db::execute(
        db,
        "INSERT INTO content_posts \
         (id, user_id, slot_key, scheduled_for, wib_date, wib_hour, pillar, format, \
          topic, content, rationale, model_provider, model_name, prompt_version, \
          source_trend_id, source_trend_title, status, created_at, updated_at, \
          topic_category, audience, content_angle, angle_type, objective, key_message, \
          pain_point, content_brief, brief_id, generation_id, hook, hook_type, \
          hooks_json, quality_score, quality_tier, revision_count, duplicate_info, \
          is_publishable) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(slot_key),
            js_str(scheduled_for),
            js_str(wib_date),
            js_int(wib_hour),
            js_str(&pipeline.brief.pillar),
            js_str(&pipeline.brief.format),
            js_str(&pipeline.topic),
            js_str(&pipeline.content),
            js_str(&pipeline.rationale),
            js_str(&pipeline.model_provider),
            js_str(&pipeline.model_name),
            js_str(&pipeline.prompt_version),
            js_opt(draft.source_trend_id.as_deref()),
            js_opt(draft.source_trend_title.as_deref()),
            js_str(&pipeline.status),
            js_str(&now),
            js_str(&now),
            js_str(&pipeline.topic_analysis.category),
            js_str(&pipeline.brief.audience),
            js_str(&pipeline.selected_angle.angle),
            js_str(&pipeline.selected_angle.angle_type),
            js_str(&pipeline.brief.objective),
            js_str(&pipeline.brief.key_message),
            js_str(&pipeline.brief.pain_point),
            js_str(&brief_json),
            js_opt(Some(&pipeline.brief_id)),
            js_opt(Some(&pipeline.generation_id)),
            js_str(&pipeline.hook),
            js_str(&pipeline.hook_type),
            js_str(&hooks_json),
            JsValue::from_f64(pipeline.quality_score),
            js_str(&pipeline.quality_tier),
            js_int(pipeline.revision_count),
            js_str(&duplicates_json),
            js_int(if pipeline.is_publishable { 1 } else { 0 }),
        ],
    )
    .await;
    if let Err(error) = insert_result {
        crate::content_ai::mark_generation_failed_after_pipeline(
            db,
            user_id,
            &pipeline.generation_id,
            &error.code,
            &error.message,
        )
        .await;
        return Err(error);
    }
    crate::content_ai::attach_pipeline_to_post(db, user_id, &id, pipeline).await?;
    get_post(db, user_id, &id)
        .await?
        .ok_or_else(|| ApiError::internal("content post missing after insert"))
}

struct GeneratedDraft {
    pipeline: crate::content_ai::PipelineResult,
    source_trend_id: Option<String>,
    source_trend_title: Option<String>,
}

async fn generate_draft_content(
    env: &Env,
    db: &EngineDatabase,
    schedule: &ContentSchedule,
    recent_posts: &[ContentPost],
    deadline_at: f64,
    trigger: &str,
    slot_key: Option<&str>,
    request_id: Option<&str>,
) -> ApiResult<GeneratedDraft> {
    let recent_topics = recent_posts
        .iter()
        .filter(|post| post.status != "skipped")
        .map(|post| post.topic.clone())
        .collect::<Vec<_>>();
    let snapshot = refresh_trends(
        env,
        db,
        &schedule.user_id,
        &schedule.region,
        &schedule.language,
        false,
    )
    .await?;
    let mut trends = snapshot.items;
    if trends.is_empty() {
        let curated = curated_topics(&schedule.language);
        // Use in-memory curated topics without extra DB writes.
        trends = curated
            .into_iter()
            .enumerate()
            .map(|(index, topic)| ContentTrend {
                id: format!("curated-{index}"),
                user_id: schedule.user_id.clone(),
                region: schedule.region.clone(),
                title: topic.title,
                description: topic.description,
                trend_id: topic.trend_id,
                source: "fallback".to_string(),
                rank: index as i64,
                fetched_at: snapshot.fetched_at.clone(),
                expires_at: None,
                created_at: snapshot.fetched_at.clone(),
            })
            .collect();
    }
    let (mut topic, trend_description, trend_id, trend_title) =
        pick_trend_candidate(&trends, recent_posts, &recent_topics).unwrap_or_else(|| {
            let focus = schedule.topic_focus.trim();
            (
                if focus.is_empty() {
                    "practical technology".to_string()
                } else {
                    truncate_chars(focus, 120)
                },
                String::new(),
                None,
                None,
            )
        });
    if topic_recently_used(&topic, &recent_topics) {
        let angle = match schedule.language.as_str() {
            "id" => "sudut pandang praktis",
            _ => "a practical angle",
        };
        topic = format!("{} ({})", truncate_chars(&topic, 90), angle);
    }
    // Drafts are AI-only. The pipeline runs Topic Intelligence -> Angles ->
    // Brief -> Writer/Hooks -> Reviewer -> bounded automatic revision ->
    // duplicate detection. Failures are surfaced and audited instead of
    // persisting deterministic template posts.
    let options = crate::content_ai::GenerationOptions {
        topic,
        description: trend_description,
        trend_id: trend_id.clone(),
        trend_title: trend_title.clone(),
        allow_reused_topic: false,
        trigger: if trigger.is_empty() {
            "manual".to_string()
        } else {
            trigger.to_string()
        },
        slot_key: slot_key.map(str::to_string),
        request_id: request_id.map(str::to_string),
        ..Default::default()
    };
    let pipeline = crate::content_ai::run_content_pipeline(
        env,
        db,
        schedule,
        recent_posts,
        &options,
        deadline_at,
    )
    .await?;
    Ok(GeneratedDraft {
        pipeline,
        source_trend_id: trend_id,
        source_trend_title: trend_title,
    })
}

async fn generate_post_for_slot(
    env: &Env,
    db: &EngineDatabase,
    schedule: &ContentSchedule,
    wib_date: &str,
    hour: i64,
    slot_index: usize,
    scheduled_for_ms: f64,
    deadline_at: f64,
) -> ApiResult<ContentPost> {
    let slot_key = format!("{wib_date}|slot-{}", slot_index + 1);
    if let Some(existing) = find_post_by_slot(db, &schedule.user_id, &slot_key).await? {
        return Ok(existing);
    }
    let recent_posts = list_posts(
        db,
        &schedule.user_id,
        MAX_RECENT_POSTS_FOR_GENERATION,
        0,
        None,
    )
    .await?;
    let draft = generate_draft_content(
        env,
        db,
        schedule,
        &recent_posts,
        deadline_at,
        "scheduled",
        Some(&slot_key),
        None,
    )
    .await?;
    let scheduled_for = date_iso_from_ms(scheduled_for_ms);
    let post = insert_generated_post(
        db,
        &schedule.user_id,
        &slot_key,
        &scheduled_for,
        wib_date,
        hour,
        &draft,
    )
    .await?;
    record_event_safe(
        db,
        &schedule.user_id,
        "content_draft_generated",
        "info",
        "Generated a tech content draft for a scheduled slot.",
        Some(&json!({
            "postId": post.id,
            "slotKey": slot_key,
            "pillar": post.pillar,
            "format": post.format,
            "scheduledFor": scheduled_for,
            "qualityScore": post.quality_score,
            "qualityTier": post.quality_tier,
            "status": post.status,
        })),
    )
    .await;
    Ok(post)
}

pub async fn generate_manual_draft(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<ContentPostView> {
    generate_manual_draft_with_request(env, db, user_id, None).await
}

pub async fn generate_manual_draft_with_request(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    request_id: Option<&str>,
) -> ApiResult<ContentPostView> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let recent_posts = list_posts(
        db,
        user_id,
        MAX_RECENT_POSTS_FOR_GENERATION,
        0,
        None,
    )
    .await?;
    let deadline = now_ms() + 110_000.0;
    let slot_key = format!("manual|{}", new_id());
    let draft = generate_draft_content(
        env,
        db,
        &schedule,
        &recent_posts,
        deadline,
        "manual",
        Some(&slot_key),
        request_id,
    )
    .await?;
    let now_ms_value = now_ms();
    let (wib_date, wib_hour) = wib_parts_from_ms(now_ms_value).unwrap_or_else(|| {
        (
            crate::api::wib_date_string_from_ms(now_ms_value),
            0,
        )
    });
    let scheduled_for = now_iso();
    let post = insert_generated_post(
        db,
        user_id,
        &slot_key,
        &scheduled_for,
        &wib_date,
        wib_hour,
        &draft,
    )
    .await?;
    record_event_safe(
        db,
        user_id,
        "content_draft_generated",
        "info",
        "Generated a manual tech content draft.",
        Some(&json!({
            "postId": post.id,
            "trigger": "manual",
            "qualityScore": post.quality_score,
            "qualityTier": post.quality_tier,
            "status": post.status,
        })),
    )
    .await;
    get_post_view(db, user_id, &post.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

pub async fn analyze_topic_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    topic: &str,
    description: &str,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let posts = list_posts(db, user_id, MAX_RECENT_POSTS_FOR_GENERATION, 0, None).await?;
    let recent_topics: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.topic.clone())
        .take(12)
        .collect();
    let deadline = now_ms() + 45_000.0;
    let (analysis, meta) = crate::content_ai::analyze_topic_endpoint(
        env,
        &schedule,
        topic,
        description,
        &recent_topics,
        deadline,
    )
    .await?;
    Ok(json!({
        "analysis": analysis,
        "modelProvider": "groq",
        "modelName": meta.model,
        "promptTokens": meta.usage.prompt_tokens,
        "completionTokens": meta.usage.completion_tokens,
        "totalTokens": meta.usage.total(),
        "estimatedCostUsd": crate::content_ai::estimate_post_cost_usd(env, meta.usage),
        "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
    }))
}

pub async fn generate_angles_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    analysis: crate::content_ai::TopicAnalysis,
    topic: Option<&str>,
    description: &str,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let posts = list_posts(db, user_id, MAX_RECENT_POSTS_FOR_GENERATION, 0, None).await?;
    let recent_angles: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted" && !post.content_angle.trim().is_empty())
        .map(|post| post.content_angle.clone())
        .take(12)
        .collect();
    let recent_angle_types: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted" && !post.angle_type.trim().is_empty())
        .map(|post| post.angle_type.clone())
        .take(12)
        .collect();
    let deadline = now_ms() + 45_000.0;
    let (angles, meta) = crate::content_ai::generate_angles_endpoint(
        env,
        &schedule,
        &analysis,
        &recent_angles,
        &recent_angle_types,
        deadline,
    )
    .await?;
    let _ = (topic, description);
    Ok(json!({
        "angles": angles,
        "modelProvider": "groq",
        "modelName": meta.model,
        "totalTokens": meta.usage.total(),
        "estimatedCostUsd": crate::content_ai::estimate_post_cost_usd(env, meta.usage),
        "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
    }))
}

pub async fn generate_brief_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    analysis: crate::content_ai::TopicAnalysis,
    angle: crate::content_ai::ContentAngle,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let posts = list_posts(db, user_id, MAX_RECENT_POSTS_FOR_GENERATION, 0, None).await?;
    let recent_pillars: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.pillar.clone())
        .take(10)
        .collect();
    let recent_formats: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.format.clone())
        .take(10)
        .collect();
    let recent_topics: Vec<String> = posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.topic.clone())
        .take(12)
        .collect();
    let deadline = now_ms() + 45_000.0;
    let (mut brief, meta) = crate::content_ai::generate_brief_endpoint(
        env,
        &schedule,
        &analysis,
        &angle,
        &recent_pillars,
        &recent_formats,
        &recent_topics,
        deadline,
    )
    .await?;
    brief.angle = angle.angle.clone();
    brief.angle_type = angle.angle_type.clone();
    if let Err(message) = crate::content_ai::validate_content_brief(&brief) {
        return Err(ApiError::new(
            "AI_INVALID_RESPONSE",
            format!("AI could not produce a valid content brief: {message}"),
            502,
        ));
    }
    Ok(json!({
        "brief": brief,
        "modelProvider": "groq",
        "modelName": meta.model,
        "totalTokens": meta.usage.total(),
        "estimatedCostUsd": crate::content_ai::estimate_post_cost_usd(env, meta.usage),
        "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
    }))
}

pub async fn check_duplicates_for_user(
    db: &EngineDatabase,
    user_id: &str,
    content: &str,
    topic: &str,
    angle: &str,
    angle_type: &str,
    exclude_post_id: Option<&str>,
) -> ApiResult<Value> {
    let posts = list_posts(db, user_id, 60, 0, None).await?;
    let recent: Vec<(String, String, String, String, String, String, String)> = posts
        .iter()
        .filter(|post| post.status != "deleted" && post.status != "skipped")
        .filter(|post| exclude_post_id.map(|id| id != post.id).unwrap_or(true))
        .filter(|post| !post.content.trim().is_empty())
        .take(40)
        .map(|post| {
            (
                post.id.clone(),
                post.topic.clone(),
                post.content.clone(),
                post.pillar.clone(),
                post.format.clone(),
                post.content_angle.clone(),
                post.angle_type.clone(),
            )
        })
        .collect();
    let matches = crate::content_ai::detect_duplicates(
        content,
        topic,
        angle,
        angle_type,
        &recent,
        exclude_post_id,
    );
    let high = crate::content_ai::has_high_duplicate(&matches);
    Ok(json!({
        "duplicate": high,
        "highSimilarity": high,
        "matches": matches,
        "checkedPosts": recent.len(),
        "note": "Duplicate detection never deletes content; you can still continue with generation.",
    }))
}

pub async fn get_content_insights_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Value> {
    let posts = list_posts(db, user_id, 200, 0, None).await?;
    let insights = list_insights_for_user(db, user_id).await?;
    let mut performance = compute_performance(&posts, &insights);
    #[derive(Deserialize)]
    struct GenerationSuccessRow {
        total: i64,
        completed: i64,
    }
    if let Ok(Some(row)) = db::query_first::<GenerationSuccessRow>(
        db,
        "SELECT COUNT(*) AS total, \
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed \
         FROM content_generations WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await
    {
        if row.total > 0 {
            performance.generation_success_rate =
                (row.completed as f64 / row.total as f64 * 1000.0).round() / 10.0;
        }
    }
    let intelligence = compute_content_insights(&posts, &insights);
    let _ = env;
    Ok(json!({
        "performance": performance,
        "insights": intelligence,
        "generatedAt": now_iso(),
    }))
}

fn review_status_for_post(current_status: &str, publishable: bool, score: f64) -> String {
    if matches!(current_status, "draft" | "needs_review") {
        if publishable && score >= crate::content_ai::QUALITY_PUBLISH_THRESHOLD {
            "draft".to_string()
        } else {
            "needs_review".to_string()
        }
    } else {
        current_status.to_string()
    }
}

pub async fn review_content_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: Option<&str>,
    content: Option<&str>,
    brief_value: Option<&Value>,
    analysis_value: Option<&Value>,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    if let Some(post_id) = post_id {
        let Some(post) = get_post(db, user_id, post_id).await? else {
            return Err(ApiError::not_found("Content post not found."));
        };
        let content = content.map(str::trim).filter(|value| !value.is_empty()).unwrap_or(post.content.trim());
        if content.is_empty() {
            return Err(ApiError::validation("Post content cannot be empty."));
        }
        if content.chars().count() > CONTENT_MAX_CHARS {
            return Err(ApiError::validation(format!(
                "Keep the post under {CONTENT_MAX_CHARS} characters."
            )));
        }
        let deadline = now_ms() + 45_000.0;
        let (review, meta) = crate::content_ai::review_existing_content(
            env,
            &schedule,
            &post,
            content,
            deadline,
        )
        .await?;
        crate::content_ai::persist_review(db, user_id, post_id, post.generation_id.as_deref(), &review)
            .await;
        let status = review_status_for_post(&post.status, review.is_publishable, review.quality_score);
        let now = now_iso();
        let _ = db::execute(
            db,
            "UPDATE content_posts SET quality_score = ?, quality_tier = ?, is_publishable = ?, \
             status = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            &[
                JsValue::from_f64(review.quality_score),
                js_str(&review.quality_tier),
                js_int(if review.is_publishable { 1 } else { 0 }),
                js_str(&status),
                js_str(&now),
                js_str(post_id),
                js_str(user_id),
            ],
        )
        .await;
        let post_view = get_post_view(db, user_id, post_id).await?;
        return Ok(json!({
            "review": review,
            "post": post_view,
            "modelProvider": "groq",
            "modelName": meta.model,
            "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
        }));
    }
    let Some(content) = content.map(str::trim).filter(|value| !value.is_empty()) else {
        return Err(ApiError::validation("Provide content or a postId to review."));
    };
    if content.chars().count() > CONTENT_MAX_CHARS {
        return Err(ApiError::validation(format!(
            "Keep the post under {CONTENT_MAX_CHARS} characters."
        )));
    }
    let brief = match brief_value {
        Some(value) => serde_json::from_value::<crate::content_ai::ContentBrief>(value.clone())
            .map_err(|_| ApiError::validation("Provide a valid content brief."))?,
        None => {
            return Err(ApiError::validation(
                "Provide a brief (or a postId) to review content.",
            ))
        }
    };
    crate::content_ai::validate_content_brief(&brief)
        .map_err(|message| ApiError::validation(message))?;
    let analysis = match analysis_value {
        Some(value) => serde_json::from_value::<crate::content_ai::TopicAnalysis>(value.clone())
            .map_err(|_| ApiError::validation("Provide a valid topic analysis."))?,
        None => crate::content_ai::TopicAnalysis {
            topic: brief.topic.clone(),
            category: brief.category.clone(),
            context: brief.angle.clone(),
            target_audience: vec![brief.audience.clone()],
            pain_points: vec![brief.pain_point.clone()],
            content_opportunities: vec![brief.key_message.clone()],
        },
    };
    let deadline = now_ms() + 45_000.0;
    let (review, meta) = crate::content_ai::review_ad_hoc_content(
        env,
        &schedule,
        &brief,
        &analysis,
        content,
        deadline,
    )
    .await?;
    Ok(json!({
        "review": review,
        "modelProvider": "groq",
        "modelName": meta.model,
        "totalTokens": meta.usage.total(),
        "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
    }))
}

pub async fn revise_content_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    instructions: Option<&str>,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if matches!(post.status.as_str(), "published" | "publishing" | "deleted") {
        return Err(ApiError::conflict(
            "CONTENT_NOT_REVISABLE",
            "Published or deleted posts cannot be revised.",
        ));
    }
    let Some(brief) = crate::content_ai::parse_brief_from_post(&post) else {
        return Err(ApiError::conflict(
            "CONTENT_BRIEF_MISSING",
            "This post has no content brief to revise against.",
        ));
    };
    let audience = crate::content_ai::AudienceContext {
        language: schedule.language.clone(),
        tone: schedule.tone.clone(),
        writing_style: schedule.writing_style.clone(),
        technical_depth: schedule.technical_depth.clone(),
        max_characters: schedule.max_characters.clamp(120, 500),
        primary_audience: schedule.primary_audience.clone(),
        secondary_audience: schedule.secondary_audience.clone(),
        writing_personality: schedule.writing_personality.clone(),
        topic_focus: schedule.topic_focus.clone(),
    };
    let analysis = crate::content_ai::fallback_analysis_from_post(&post, &brief);
    let reviews = crate::content_ai::list_reviews_for_user(db, user_id)
        .await
        .unwrap_or_default();
    let last_review = reviews
        .iter()
        .rev()
        .find(|review| review.content_post_id.as_deref() == Some(post_id))
        .cloned();
    let (summary, issues) = match &last_review {
        Some(review) => (
            format!(
                "Score {:.1}/100 ({}). {}",
                review.quality_score, review.quality_tier, review.summary
            ),
            review.issues.clone(),
        ),
        None => (
            "No prior review. Improve clarity, naturalness, and relevance.".to_string(),
            Vec::new(),
        ),
    };
    let summary = match instructions.map(str::trim).filter(|value| !value.is_empty()) {
        Some(extra) => format!("{summary} Additional instruction: {}", truncate_chars(extra, 400)),
        None => summary,
    };
    let hooks: Vec<crate::content_ai::HookOption> =
        serde_json::from_str(&post.hooks_json).unwrap_or_default();
    let deadline = now_ms() + 80_000.0;
    let (revision, meta) = crate::ai::revise_content_draft(
        env,
        &audience,
        &brief,
        &summary,
        &post.hook,
        &post.content,
        &hooks,
        &summary,
        &issues,
        &[],
        Some(deadline),
    )
    .await
    .map_err(crate::ai::ai_error_to_api)?;
    let mut content = sanitize_content_text_with_limit(
        &revision.content,
        brief.max_characters.clamp(120, CONTENT_MAX_CHARS as i64) as usize,
    );
    if content.chars().count() < 40 {
        content = post.content.clone();
    }
    let hook_type = revision
        .hook_type
        .as_deref()
        .and_then(crate::content_ai::normalize_hook_type)
        .map(str::to_string)
        .unwrap_or_else(|| {
            if post.hook_type.trim().is_empty() {
                "direct_statement".to_string()
            } else {
                post.hook_type.clone()
            }
        });
    let hook = revision
        .hook
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| truncate_chars(value, 220))
        .unwrap_or_else(|| post.hook.clone());
    let mut new_hooks = hooks.clone();
    if !hook.is_empty()
        && !new_hooks
            .iter()
            .any(|item| crate::content_ai::normalize_text(&item.text) == crate::content_ai::normalize_text(&hook))
    {
        new_hooks.insert(
            0,
            crate::content_ai::HookOption {
                hook_type: hook_type.clone(),
                text: hook.clone(),
            },
        );
        new_hooks.truncate(5);
    }
    let (reviewer, meta_review) = crate::ai::review_content_draft(
        env,
        &audience,
        &brief,
        &analysis,
        &new_hooks,
        &content,
        Some(deadline),
    )
    .await
    .map_err(crate::ai::ai_error_to_api)?;
    let review = crate::content_ai::build_review_from_reviewer(
        post.revision_count + 1,
        &reviewer,
        &content,
        &brief,
        is_hard_sell_content(&content),
        "groq",
        &meta_review.model,
    );
    crate::content_ai::persist_review(db, user_id, post_id, post.generation_id.as_deref(), &review)
        .await;
    let status = review_status_for_post(&post.status, review.is_publishable, review.quality_score);
    let now = now_iso();
    let hooks_json = serde_json::to_string(&new_hooks).unwrap_or_else(|_| "[]".to_string());
    let rationale = if revision.rationale.trim().is_empty() {
        post.rationale.clone()
    } else {
        truncate_chars(&revision.rationale, 400)
    };
    db::execute(
        db,
        "UPDATE content_posts SET content = ?, hook = ?, hook_type = ?, hooks_json = ?, \
         rationale = ?, quality_score = ?, quality_tier = ?, revision_count = ?, \
         is_publishable = ?, status = ?, model_provider = ?, model_name = ?, \
         prompt_version = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(&content),
            js_str(&hook),
            js_str(&hook_type),
            js_str(&hooks_json),
            js_str(&rationale),
            JsValue::from_f64(review.quality_score),
            js_str(&review.quality_tier),
            js_int(post.revision_count + 1),
            js_int(if review.is_publishable { 1 } else { 0 }),
            js_str(&status),
            js_str(&format!("{}:{}", crate::ai::active_provider_kind(env), meta.model)),
            js_str(&meta.model),
            js_str(crate::content_ai::CONTENT_PROMPT_VERSION),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    let post_view = get_post_view(db, user_id, post_id).await?;
    Ok(json!({
        "post": post_view,
        "review": review,
        "modelProvider": "groq",
        "modelName": meta_review.model,
        "promptVersion": crate::content_ai::CONTENT_PROMPT_VERSION,
    }))
}

pub async fn regenerate_post_content(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    requested_angle: Option<&str>,
    trigger: &str,
    keep_pillar_format: bool,
) -> ApiResult<ContentPostView> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let Some(old_post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if matches!(
        old_post.status.as_str(),
        "publishing" | "deleted" | "archived" | "published"
    ) {
        return Err(ApiError::conflict(
            "CONTENT_NOT_REGENERABLE",
            "This post cannot be regenerated in its current state.",
        ));
    }
    let recent_posts = list_posts(db, user_id, MAX_RECENT_POSTS_FOR_GENERATION, 0, None).await?;
    let deadline = now_ms() + 110_000.0;
    let options = crate::content_ai::GenerationOptions {
        topic: old_post.topic.clone(),
        description: old_post.key_message.clone(),
        trend_id: old_post.source_trend_id.clone(),
        trend_title: old_post.source_trend_title.clone(),
        requested_angle: requested_angle.map(str::to_string),
        requested_pillar: if keep_pillar_format {
            Some(old_post.pillar.clone())
        } else {
            None
        },
        requested_format: if keep_pillar_format {
            Some(old_post.format.clone())
        } else {
            None
        },
        exclude_post_id: Some(old_post.id.clone()),
        avoid_angles: vec![old_post.content_angle.clone()],
        avoid_angle_types: vec![old_post.angle_type.clone()],
        allow_reused_topic: true,
        trigger: trigger.to_string(),
        slot_key: None,
        request_id: None,
    };
    let pipeline = crate::content_ai::run_content_pipeline(
        env,
        db,
        &schedule,
        &recent_posts,
        &options,
        deadline,
    )
    .await?;
    let now_ms_value = now_ms();
    let (wib_date, wib_hour) = wib_parts_from_ms(now_ms_value).unwrap_or_else(|| {
        (
            crate::api::wib_date_string_from_ms(now_ms_value),
            old_post.wib_hour,
        )
    });
    let slot_key = format!("manual|{}", new_id());
    let scheduled_for = now_iso();
    let draft = GeneratedDraft {
        pipeline,
        source_trend_id: old_post.source_trend_id.clone(),
        source_trend_title: old_post.source_trend_title.clone(),
    };
    let new_post = insert_generated_post(
        db,
        user_id,
        &slot_key,
        &scheduled_for,
        &wib_date,
        wib_hour,
        &draft,
    )
    .await?;
    if matches!(
        old_post.status.as_str(),
        "draft" | "needs_review" | "approved" | "failed" | "scheduled"
    ) {
        let now = now_iso();
        let _ = db::execute(
            db,
            "UPDATE content_posts SET status = 'archived', updated_at = ? \
             WHERE id = ? AND user_id = ? AND status IN ('draft','needs_review','approved','failed','scheduled')",
            &[js_str(&now), js_str(post_id), js_str(user_id)],
        )
        .await;
    }
    record_event_safe(
        db,
        user_id,
        "content_draft_regenerated",
        "info",
        "Regenerated a tech content draft with AI Content Intelligence.",
        Some(&json!({
            "previousPostId": post_id,
            "postId": new_post.id,
            "trigger": trigger,
            "qualityScore": new_post.quality_score,
        })),
    )
    .await;
    get_post_view(db, user_id, &new_post.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

pub async fn change_post_hook(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    hook_text: Option<&str>,
    hook_type: Option<&str>,
) -> ApiResult<ContentPostView> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if matches!(
        post.status.as_str(),
        "publishing" | "deleted" | "archived" | "published"
    ) {
        return Err(ApiError::conflict(
            "CONTENT_NOT_EDITABLE",
            "This post cannot change its hook in its current state.",
        ));
    }
    let hooks: Vec<crate::content_ai::HookOption> =
        serde_json::from_str(&post.hooks_json).unwrap_or_default();
    let requested_type = hook_type.and_then(crate::content_ai::normalize_hook_type);
    let selected = if let Some(text) = hook_text.map(str::trim).filter(|value| !value.is_empty()) {
        hooks
            .iter()
            .find(|item| crate::content_ai::normalize_text(&item.text) == crate::content_ai::normalize_text(text))
            .cloned()
            .unwrap_or_else(|| crate::content_ai::HookOption {
                hook_type: requested_type.unwrap_or("direct_statement").to_string(),
                text: truncate_chars(text, 220),
            })
    } else if let Some(kind) = requested_type {
        hooks
            .iter()
            .find(|item| item.hook_type == kind)
            .cloned()
            .or_else(|| {
                hooks
                    .iter()
                    .find(|item| crate::content_ai::normalize_text(&item.text) != crate::content_ai::normalize_text(&post.hook))
                    .cloned()
            })
            .ok_or_else(|| {
                ApiError::validation("Generate a new draft to get more hook alternatives.")
            })?
    } else {
        hooks
            .iter()
            .find(|item| crate::content_ai::normalize_text(&item.text) != crate::content_ai::normalize_text(&post.hook))
            .cloned()
            .ok_or_else(|| {
                ApiError::validation("Generate a new draft or provide a hook to use.")
            })?
    };
    let recent_posts = list_posts(db, user_id, MAX_RECENT_POSTS_FOR_GENERATION, 0, None).await?;
    let deadline = now_ms() + 90_000.0;
    let pipeline = crate::content_ai::run_hook_change_pipeline(
        env,
        db,
        &schedule,
        &post,
        &selected,
        &recent_posts,
        deadline,
    )
    .await?;
    let brief_json = serde_json::to_string(&pipeline.brief).unwrap_or_else(|_| "{}".to_string());
    let hooks_json = serde_json::to_string(&pipeline.hooks).unwrap_or_else(|_| "[]".to_string());
    let duplicates_json = serde_json::to_string(&pipeline.duplicates).unwrap_or_else(|_| "[]".to_string());
    let review = pipeline.reviews.last();
    let now = now_iso();
    let status = pipeline.status.clone();
    db::execute(
        db,
        "UPDATE content_posts SET content = ?, hook = ?, hook_type = ?, hooks_json = ?, \
         rationale = ?, content_brief = ?, quality_score = ?, quality_tier = ?, \
         is_publishable = ?, status = ?, duplicate_info = ?, model_provider = ?, \
         model_name = ?, prompt_version = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(&pipeline.content),
            js_str(&pipeline.hook),
            js_str(&pipeline.hook_type),
            js_str(&hooks_json),
            js_str(&pipeline.rationale),
            js_str(&brief_json),
            JsValue::from_f64(pipeline.quality_score),
            js_str(&pipeline.quality_tier),
            js_int(if pipeline.is_publishable { 1 } else { 0 }),
            js_str(&status),
            js_str(&duplicates_json),
            js_str(&pipeline.model_provider),
            js_str(&pipeline.model_name),
            js_str(&pipeline.prompt_version),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    if let Some(review) = review {
        crate::content_ai::persist_review(
            db,
            user_id,
            post_id,
            Some(&pipeline.generation_id),
            review,
        )
        .await;
    }
    record_event_safe(
        db,
        user_id,
        "content_hook_changed",
        "info",
        "Changed the hook of a tech content post.",
        Some(&json!({
            "postId": post_id,
            "hookType": pipeline.hook_type,
            "qualityScore": pipeline.quality_score,
        })),
    )
    .await;
    get_post_view(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

// ---------------------------------------------------------------------------
// Publishing / deleting / insights
// ---------------------------------------------------------------------------

struct ThreadsAccount {
    connection: db::ConnectionRow,
    access_token: String,
}

async fn resolve_threads_account(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<ThreadsAccount> {
    if !threads::is_threads_configured(env) {
        return Err(ApiError::new(
            "SOURCE_DISABLED",
            "Threads publishing is not configured right now.",
            409,
        ));
    }
    let Some(connection) = db::get_connection(db, user_id, "threads").await? else {
        return Err(ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Connect your Threads account in Settings before publishing content.",
            403,
        ));
    };
    if connection.connection_status == "disconnected" {
        return Err(ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Connect your Threads account in Settings before publishing content.",
            403,
        ));
    }
    let expired = connection
        .token_expires_at
        .as_deref()
        .and_then(parse_iso_ms)
        .map(|expires| (expires as f64) <= now_ms())
        .unwrap_or(false);
    if connection.connection_status == "expired" || expired {
        return Err(ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Your Threads connection has expired. Reconnect Threads in Settings.",
            403,
        ));
    }
    let config = threads::get_threads_config(env);
    let Some(encryption_key) = config.encryption_key else {
        return Err(ApiError::new(
            "SOURCE_DISABLED",
            "Threads publishing is not configured right now.",
            409,
        ));
    };
    let access_token = crate::crypto::decrypt_secret(
        &connection.access_token_encrypted,
        &encryption_key,
    )
    .map_err(|_| {
        ApiError::new(
            "SOURCE_NOT_AUTHORIZED",
            "Your Threads connection could not be read. Reconnect Threads in Settings.",
            403,
        )
    })?;
    Ok(ThreadsAccount {
        connection,
        access_token,
    })
}

async fn claim_for_publish(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    allow_failed: bool,
) -> ApiResult<bool> {
    let now = now_iso();
    let statuses = if allow_failed {
        "('draft', 'needs_review', 'approved', 'scheduled', 'failed', 'skipped')"
    } else {
        "('draft', 'approved', 'scheduled')"
    };
    let result = db::execute(
        db,
        &format!(
            "UPDATE content_posts SET status = 'publishing', publish_claimed_at = ?, \
             attempts = attempts + 1, error_message = NULL, updated_at = ? \
             WHERE id = ? AND user_id = ? AND status IN {statuses}"
        ),
        &[
            js_str(&now),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    Ok(result
        .meta()
        .ok()
        .flatten()
        .and_then(|meta| meta.changes)
        .unwrap_or(0)
        > 0)
}

async fn mark_publish_failed(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    message: &str,
) {
    let now = now_iso();
    let _ = db::execute(
        db,
        "UPDATE content_posts SET status = 'failed', error_message = ?, updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[
            js_str(truncate_chars(message, 320).as_str()),
            js_str(&now),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await;
}

async fn ensure_insight_rows(
    db: &EngineDatabase,
    post: &ContentPost,
    published_ms: f64,
) -> ApiResult<()> {
    let remote_id = post.remote_post_id.as_deref().unwrap_or("");
    if remote_id.is_empty() {
        return Ok(());
    }
    let now = now_iso();
    for (stage, delay_minutes) in INSIGHT_STAGES {
        let id = new_id();
        let next_attempt = iso_from_ms(published_ms + (delay_minutes as f64) * 60_000.0)
            .unwrap_or_else(now_iso);
        db::execute(
            db,
            "INSERT INTO content_post_insights \
             (id, user_id, content_post_id, remote_post_id, stage, next_attempt_at, \
              created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT (content_post_id, stage) DO NOTHING",
            &[
                js_str(&id),
                js_str(&post.user_id),
                js_str(&post.id),
                js_str(remote_id),
                js_str(stage),
                js_str(&next_attempt),
                js_str(&now),
                js_str(&now),
            ],
        )
        .await?;
    }
    Ok(())
}

pub async fn publish_post_now(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    trigger: &str,
) -> ApiResult<ContentPostView> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if post.status == "published" {
        return Err(ApiError::conflict(
            "CONTENT_ALREADY_PUBLISHED",
            "This content post is already published.",
        ));
    }
    if post.status == "publishing" {
        return Err(ApiError::conflict(
            "CONTENT_ALREADY_PUBLISHING",
            "This content post is already being published.",
        ));
    }
    if post.status == "deleted" {
        return Err(ApiError::conflict(
            "CONTENT_DELETED",
            "This content post was deleted.",
        ));
    }
    if post.status == "skipped" && trigger == "auto" {
        return Err(ApiError::conflict(
            "CONTENT_SLOT_SKIPPED",
            "This scheduled slot was skipped.",
        ));
    }
    if post.model_provider == "demo-fallback" {
        return Err(ApiError::conflict(
            "CONTENT_FALLBACK_UNSUPPORTED",
            "This draft came from the old deterministic fallback. Delete it and generate a new AI draft before publishing.",
        ));
    }
    let text = post.content.trim();
    if text.is_empty() {
        return Err(ApiError::validation("Post content cannot be empty."));
    }
    if text.chars().count() > CONTENT_MAX_CHARS {
        return Err(ApiError::validation(format!(
            "Keep the post under {CONTENT_MAX_CHARS} characters."
        )));
    }
    let allow_failed = trigger != "auto";
    if !claim_for_publish(db, user_id, post_id, allow_failed).await? {
        return Err(ApiError::conflict(
            "CONTENT_STATE_CHANGED",
            "This content post changed state. Refresh and try again.",
        ));
    }

    let publish_result: ApiResult<()> = async {
        let account = resolve_threads_account(env, db, user_id).await?;
        let deadline = now_ms() + 25_000.0;
        let image_url = post.image_url.as_deref().map(str::trim).filter(|v| !v.is_empty());
        let remote_post_id = match image_url {
            Some(url) => {
                threads::publish_threads_post_with_image(
                    &account.connection.provider_user_id,
                    &account.access_token,
                    text,
                    url,
                    Some(deadline),
                )
                .await
            }
            None => {
                threads::publish_threads_text(
                    &account.connection.provider_user_id,
                    &account.access_token,
                    text,
                    Some(deadline),
                )
                .await
            }
        }
        .map_err(|error| {
            let api_error = threads::connector_error_to_api(&error);
            ApiError::new(&api_error.code, api_error.message, api_error.status)
        })?;
        let published_ms = now_ms();
        let (wib_date, wib_hour) = wib_parts_from_ms(published_ms).unwrap_or_else(|| {
            (
                crate::api::wib_date_string_from_ms(published_ms),
                post.wib_hour,
            )
        });
        let permalink = threads::fetch_threads_post_permalink(&remote_post_id, &account.access_token)
            .await;
        let published_at = date_iso_from_ms(published_ms);
        let updated_at = now_iso();
        db::execute(
            db,
            "UPDATE content_posts SET status = 'published', remote_post_id = ?, \
             permalink = ?, published_at = ?, wib_date = ?, wib_hour = ?, \
             error_message = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
            &[
                js_str(&remote_post_id),
                js_opt(permalink.as_deref()),
                js_str(&published_at),
                js_str(&wib_date),
                js_int(wib_hour),
                js_str(&updated_at),
                js_str(post_id),
                js_str(user_id),
            ],
        )
        .await?;
        if let Some(updated) = get_post(db, user_id, post_id).await? {
            ensure_insight_rows(db, &updated, published_ms).await?;
        }
        record_event_safe(
            db,
            user_id,
            "content_published",
            "info",
            "Published a tech content post to Threads.",
            Some(&json!({
                "postId": post_id,
                "slotKey": post.slot_key,
                "trigger": trigger,
                "remotePostId": remote_post_id,
                "pillar": post.pillar,
                "format": post.format,
            })),
        )
        .await;
        resolve_alert_safe(db, user_id, "content_publish_error").await;
        Ok(())
    }
    .await;

    if let Err(error) = publish_result {
        mark_publish_failed(db, user_id, post_id, &error.message).await;
        record_event_safe(
            db,
            user_id,
            "content_publish_failed",
            "error",
            "Publishing a tech content post failed.",
            Some(&json!({
                "postId": post_id,
                "slotKey": post.slot_key,
                "trigger": trigger,
                "error": truncate_chars(&error.message, 200),
            })),
        )
        .await;
        raise_alert_safe(
            db,
            user_id,
            AlertInput {
                alert_key: "content_publish_error",
                severity: "warning",
                title: "A tech content post failed to publish",
                message: &error.message,
                metadata: Some(&json!({ "postId": post_id })),
            },
        )
        .await;
        return Err(error);
    }

    get_post_view(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

pub async fn delete_post(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Value> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if post.status == "deleted" {
        return Ok(json!({
            "deleted": true,
            "id": post.id,
            "remoteDeleted": false,
            "alreadyDeleted": true,
        }));
    }
    if post.status == "publishing" {
        return Err(ApiError::conflict(
            "CONTENT_ALREADY_PUBLISHING",
            "Wait for this post to finish publishing before deleting it.",
        ));
    }
    let remote_post_id = post.remote_post_id.clone();
    let mut remote_deleted = false;
    if let Some(remote_id) = remote_post_id.as_deref() {
        if !remote_id.is_empty() {
            let account_result = resolve_threads_account(env, db, user_id).await;
            let delete_result = match account_result {
                Ok(account) => threads::delete_threads_post(
                    remote_id,
                    &account.access_token,
                    Some(now_ms() + 20_000.0),
                )
                .await
                .map_err(|error| {
                    let api_error = threads::connector_error_to_api(&error);
                    ApiError::new(&api_error.code, api_error.message, api_error.status)
                }),
                Err(error) => Err(error),
            };
            if let Err(error) = delete_result {
                let now = now_iso();
                let _ = db::execute(
                    db,
                    "UPDATE content_posts SET delete_error = ?, updated_at = ? \
                     WHERE id = ? AND user_id = ?",
                    &[
                        js_str(&truncate_chars(&error.message, 320)),
                        js_str(&now),
                        js_str(post_id),
                        js_str(user_id),
                    ],
                )
                .await;
                record_event_safe(
                    db,
                    user_id,
                    "content_delete_failed",
                    "error",
                    "Deleting a published Threads content post failed.",
                    Some(&json!({
                        "postId": post_id,
                        "remotePostId": remote_id,
                        "error": truncate_chars(&error.message, 200),
                    })),
                )
                .await;
                return Err(error);
            }
            remote_deleted = true;
        }
    }
    let now = now_iso();
    if remote_post_id.is_some() {
        db::execute(
            db,
            "UPDATE content_posts SET status = 'deleted', deleted_at = ?, \
             delete_error = NULL, error_message = NULL, updated_at = ? \
             WHERE id = ? AND user_id = ?",
            &[
                js_str(&now),
                js_str(&now),
                js_str(post_id),
                js_str(user_id),
            ],
        )
        .await?;
    } else {
        db::execute(
            db,
            "DELETE FROM content_posts WHERE id = ? AND user_id = ?",
            &[js_str(post_id), js_str(user_id)],
        )
        .await?;
    }
    record_event_safe(
        db,
        user_id,
        if remote_deleted {
            "content_deleted"
        } else {
            "content_draft_deleted"
        },
        "info",
        if remote_deleted {
            "Deleted a published Threads content post."
        } else {
            "Deleted a local content draft."
        },
        Some(&json!({
            "postId": post_id,
            "slotKey": post.slot_key,
            "remoteDeleted": remote_deleted,
        })),
    )
    .await;
    Ok(json!({
        "deleted": true,
        "id": post_id,
        "remoteDeleted": remote_deleted,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DueInsightRow {
    id: String,
    content_post_id: String,
    remote_post_id: String,
    stage: String,
    attempts: i64,
}

async fn list_due_insights(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
) -> ApiResult<Vec<DueInsightRow>> {
    let now = now_iso();
    db::query_all(
        db,
        "SELECT id, content_post_id AS contentPostId, remote_post_id AS remotePostId, \
         stage, attempts FROM content_post_insights \
         WHERE user_id = ? AND fetched_at IS NULL AND attempts < ? \
         AND (next_attempt_at IS NULL OR next_attempt_at <= ?) \
         ORDER BY COALESCE(next_attempt_at, '') ASC, created_at ASC LIMIT ?",
        &[
            js_str(user_id),
            js_int(MAX_INSIGHT_ATTEMPTS),
            js_str(&now),
            js_int(limit),
        ],
    )
    .await
}

async fn save_insight_success(
    db: &EngineDatabase,
    insight_id: &str,
    metrics: &ThreadsPostMetrics,
) -> ApiResult<()> {
    let now = now_iso();
    let engagement = metrics.engagement();
    db::execute(
        db,
        "UPDATE content_post_insights SET views = ?, likes = ?, replies = ?, \
         reposts = ?, quotes = ?, shares = ?, engagement = ?, fetched_at = ?, \
         attempts = attempts + 1, next_attempt_at = NULL, last_error = NULL, \
         updated_at = ? WHERE id = ?",
        &[
            js_int(metrics.views),
            js_int(metrics.likes),
            js_int(metrics.replies),
            js_int(metrics.reposts),
            js_int(metrics.quotes),
            js_int(metrics.shares),
            js_int(engagement),
            js_str(&now),
            js_str(&now),
            js_str(insight_id),
        ],
    )
    .await?;
    Ok(())
}

async fn save_insight_failure(
    db: &EngineDatabase,
    insight_id: &str,
    attempts_before: i64,
    message: &str,
) -> ApiResult<()> {
    let now_ms_value = now_ms();
    let next_attempt = if attempts_before + 1 >= MAX_INSIGHT_ATTEMPTS {
        None
    } else {
        let delay_minutes = match attempts_before {
            0 => 5,
            1 => 15,
            _ => 60,
        };
        iso_from_ms(now_ms_value + (delay_minutes as f64) * 60_000.0)
    };
    let now = now_iso();
    db::execute(
        db,
        "UPDATE content_post_insights SET attempts = attempts + 1, last_error = ?, \
         next_attempt_at = ?, updated_at = ? WHERE id = ?",
        &[
            js_str(&truncate_chars(message, 320)),
            js_opt(next_attempt.as_deref()),
            js_str(&now),
            js_str(insight_id),
        ],
    )
    .await?;
    Ok(())
}

async fn save_manual_insight(
    db: &EngineDatabase,
    post: &ContentPost,
    metrics: &ThreadsPostMetrics,
) -> ApiResult<()> {
    let now = now_iso();
    let id = new_id();
    let remote_id = post.remote_post_id.as_deref().unwrap_or("");
    db::execute(
        db,
        "INSERT INTO content_post_insights \
         (id, user_id, content_post_id, remote_post_id, stage, views, likes, replies, \
          reposts, quotes, shares, engagement, fetched_at, attempts, next_attempt_at, \
          last_error, created_at, updated_at) \
         VALUES (?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?) \
         ON CONFLICT (content_post_id, stage) DO UPDATE SET \
          views = excluded.views, likes = excluded.likes, replies = excluded.replies, \
          reposts = excluded.reposts, quotes = excluded.quotes, shares = excluded.shares, \
          engagement = excluded.engagement, fetched_at = excluded.fetched_at, \
          attempts = content_post_insights.attempts + 1, next_attempt_at = NULL, \
          last_error = NULL, updated_at = excluded.updated_at",
        &[
            js_str(&id),
            js_str(&post.user_id),
            js_str(&post.id),
            js_str(remote_id),
            js_int(metrics.views),
            js_int(metrics.likes),
            js_int(metrics.replies),
            js_int(metrics.reposts),
            js_int(metrics.quotes),
            js_int(metrics.shares),
            js_int(metrics.engagement()),
            js_str(&now),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    Ok(())
}

pub async fn refresh_post_insights_now(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<ContentPostView> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if post.status != "published" {
        return Err(ApiError::conflict(
            "CONTENT_NOT_PUBLISHED",
            "Insights are available after a post is published.",
        ));
    }
    let Some(remote_id) = post.remote_post_id.as_deref().filter(|value| !value.is_empty()) else {
        return Err(ApiError::conflict(
            "CONTENT_NOT_PUBLISHED",
            "This post is missing its Threads post id.",
        ));
    };
    let account = resolve_threads_account(env, db, user_id).await;
    let fetch_result = match account {
        Ok(account) => threads::fetch_threads_post_insights(
            remote_id,
            &account.access_token,
            Some(now_ms() + 15_000.0),
        )
        .await
        .map_err(|error| {
            let api_error = threads::connector_error_to_api(&error);
            ApiError::new(&api_error.code, api_error.message, api_error.status)
        }),
        Err(error) => Err(error),
    };
    match fetch_result {
        Ok(metrics) => {
            save_manual_insight(db, &post, &metrics).await?;
            record_event_safe(
                db,
                user_id,
                "content_insight_collected",
                "info",
                "Refreshed Threads insights for a content post.",
                Some(&json!({
                    "postId": post_id,
                    "stage": "manual",
                    "views": metrics.views,
                    "engagement": metrics.engagement(),
                })),
            )
            .await;
        }
        Err(error) => {
            record_event_safe(
                db,
                user_id,
                "content_insight_failed",
                "warning",
                "Refreshing Threads insights failed.",
                Some(&json!({
                    "postId": post_id,
                    "stage": "manual",
                    "error": truncate_chars(&error.message, 200),
                })),
            )
            .await;
            return Err(error);
        }
    }
    get_post_view(db, user_id, post_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Content post not found."))
}

async fn collect_due_insights(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    deadline_at: f64,
) -> ApiResult<(i64, Vec<String>)> {
    let due = list_due_insights(db, user_id, MAX_INSIGHTS_PER_USER_TICK as i64).await?;
    if due.is_empty() {
        return Ok((0, Vec::new()));
    }
    let mut collected = 0i64;
    let mut errors = Vec::new();
    let account_result = resolve_threads_account(env, db, user_id).await;
    let account = match account_result {
        Ok(account) => account,
        Err(error) => {
            for row in &due {
                let message = truncate_chars(&error.message, 250);
                let _ = save_insight_failure(db, &row.id, row.attempts, &message).await;
                record_event_safe(
                    db,
                    user_id,
                    "content_insight_failed",
                    "warning",
                    "Could not collect Threads insights for a content post.",
                    Some(&json!({
                        "postId": row.content_post_id,
                        "stage": row.stage,
                        "attempt": row.attempts + 1,
                        "error": truncate_chars(&message, 200),
                    })),
                )
                .await;
            }
            errors.push(error.message);
            return Ok((0, errors));
        }
    };
    for row in due {
        if now_ms() >= deadline_at {
            break;
        }
        let result = threads::fetch_threads_post_insights(
            &row.remote_post_id,
            &account.access_token,
            Some(deadline_at),
        )
        .await;
        match result {
            Ok(metrics) => {
                save_insight_success(db, &row.id, &metrics).await?;
                collected += 1;
                record_event_safe(
                    db,
                    user_id,
                    "content_insight_collected",
                    "info",
                    "Collected Threads insights for a content post.",
                    Some(&json!({
                        "postId": row.content_post_id,
                        "stage": row.stage,
                        "views": metrics.views,
                        "engagement": metrics.engagement(),
                    })),
                )
                .await;
            }
            Err(error) => {
                let message = truncate_chars(&error.message, 250);
                save_insight_failure(db, &row.id, row.attempts, &message).await?;
                record_event_safe(
                    db,
                    user_id,
                    "content_insight_failed",
                    if row.attempts + 1 >= MAX_INSIGHT_ATTEMPTS {
                        "error"
                    } else {
                        "warning"
                    },
                    "Could not collect Threads insights for a content post.",
                    Some(&json!({
                        "postId": row.content_post_id,
                        "stage": row.stage,
                        "attempt": row.attempts + 1,
                        "error": truncate_chars(&message, 200),
                    })),
                )
                .await;
                if row.attempts + 1 >= MAX_INSIGHT_ATTEMPTS {
                    errors.push(format!(
                        "Insights for post {} stopped after {} attempts: {}",
                        row.content_post_id,
                        MAX_INSIGHT_ATTEMPTS,
                        truncate_chars(&message, 160)
                    ));
                }
            }
        }
    }
    Ok((collected, errors))
}

// ---------------------------------------------------------------------------
// Scheduling tick
// ---------------------------------------------------------------------------

async fn recover_stale_publishing(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<i64> {
    let cutoff_ms = now_ms() - (STALE_PUBLISHING_MINUTES as f64) * 60_000.0;
    let cutoff_iso = date_iso_from_ms(cutoff_ms);
    let stale = db::query_all::<ContentPost>(
        db,
        &format!(
            "SELECT {POST_COLUMNS} FROM content_posts \
             WHERE user_id = ? AND status = 'publishing' \
             AND publish_claimed_at IS NOT NULL AND publish_claimed_at < ?"
        ),
        &[js_str(user_id), js_str(&cutoff_iso)],
    )
    .await?;
    let mut recovered = 0i64;
    for post in stale {
        let now = now_iso();
        let message = "Publishing timed out before Threads confirmed the post. Check your Threads profile before retrying; it was not retried automatically to avoid duplicates.";
        let result = db::execute(
            db,
            "UPDATE content_posts SET status = 'failed', error_message = ?, updated_at = ? \
             WHERE id = ? AND user_id = ? AND status = 'publishing'",
            &[
                js_str(message),
                js_str(&now),
                js_str(&post.id),
                js_str(user_id),
            ],
        )
        .await?;
        if result
            .meta()
            .ok()
            .flatten()
            .and_then(|meta| meta.changes)
            .unwrap_or(0)
            > 0
        {
            recovered += 1;
            record_event_safe(
                db,
                user_id,
                "content_publish_stale_recovered",
                "error",
                message,
                Some(&json!({
                    "postId": post.id,
                    "slotKey": post.slot_key,
                    "claimedAt": post.publish_claimed_at,
                })),
            )
            .await;
            raise_alert_safe(
                db,
                user_id,
                AlertInput {
                    alert_key: "content_publish_error",
                    severity: "warning",
                    title: "A content post stopped mid-publish",
                    message,
                    metadata: Some(&json!({ "postId": post.id })),
                },
            )
            .await;
        }
    }
    Ok(recovered)
}

async fn mark_slot_skipped(
    db: &EngineDatabase,
    user_id: &str,
    slot_key: &str,
    scheduled_for: &str,
    wib_date: &str,
    wib_hour: i64,
    reason: &str,
) -> ApiResult<bool> {
    if find_post_by_slot(db, user_id, slot_key).await?.is_some() {
        return Ok(false);
    }
    let id = new_id();
    let now = now_iso();
    let result = db::execute(
        db,
        "INSERT INTO content_posts \
         (id, user_id, slot_key, scheduled_for, wib_date, wib_hour, pillar, format, \
          topic, content, rationale, model_provider, status, error_message, \
          created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, 'skipped', 'skipped', ?, '', ?, 'system', \
                 'skipped', NULL, ?, ?) \
         ON CONFLICT (user_id, slot_key) DO NOTHING",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(slot_key),
            js_str(scheduled_for),
            js_str(wib_date),
            js_int(wib_hour),
            js_str("Missed slot"),
            js_str(reason),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    let inserted = result
        .meta()
        .ok()
        .flatten()
        .and_then(|meta| meta.changes)
        .unwrap_or(0)
        > 0;
    if inserted {
        record_event_safe(
            db,
            user_id,
            "content_slot_skipped",
            "warning",
            "Skipped a content slot instead of publishing late.",
            Some(&json!({
                "slotKey": slot_key,
                "scheduledFor": scheduled_for,
                "reason": reason,
            })),
        )
        .await;
    }
    Ok(inserted)
}

async fn process_user_content_tick(
    env: &Env,
    db: &EngineDatabase,
    schedule: &ContentSchedule,
    deadline_at: f64,
) -> ApiResult<(i64, i64, i64, i64)> {
    // Returns (generated, published, skipped, insights).
    let mut generated = 0i64;
    let mut published = 0i64;
    let mut skipped = 0i64;
    let mut insights = 0i64;

    let recovered = recover_stale_publishing(db, &schedule.user_id).await?;
    if recovered > 0 {
        // Stale publishing recovery is already audited; keep processing.
    }

    let posts = list_posts(db, &schedule.user_id, 200, 0, None).await?;
    let all_insights = list_insights_for_user(db, &schedule.user_id).await?;
    let selection = select_slot_hours(&posts, &all_insights);
    let now_ms_value = now_ms();
    let (wib_date, _) = wib_parts_from_ms(now_ms_value).unwrap_or_else(|| {
        (
            crate::api::wib_date_string_from_ms(now_ms_value),
            0,
        )
    });

    for (index, selected_hour) in selection.hours.iter().enumerate() {
        if now_ms() >= deadline_at {
            break;
        }
        let slot_key = format!("{wib_date}|slot-{}", index + 1);
        let existing = find_post_by_slot(db, &schedule.user_id, &slot_key).await?;
        // Existing drafts keep the schedule they were generated for, even if
        // the learned hours change before publication.
        let hour = existing
            .as_ref()
            .map(|post| post.wib_hour.rem_euclid(24))
            .unwrap_or_else(|| selected_hour.rem_euclid(24));
        let scheduled_ms = existing
            .as_ref()
            .and_then(|post| parse_iso_ms(&post.scheduled_for))
            .map(|value| value as f64)
            .or_else(|| wib_slot_ms(&wib_date, hour));
        let Some(scheduled_ms) = scheduled_ms else {
            continue;
        };
        let scheduled_for = date_iso_from_ms(scheduled_ms);
        let pregen_start = scheduled_ms - (PRE_GENERATE_MINUTES as f64) * 60_000.0;
        let catchup_end = scheduled_ms + (PUBLISH_CATCHUP_MINUTES as f64) * 60_000.0;

        if existing.is_none() {
            if now_ms_value >= pregen_start && now_ms_value <= catchup_end {
                let post = match generate_post_for_slot(
                    env,
                    db,
                    schedule,
                    &wib_date,
                    hour,
                    index,
                    scheduled_ms,
                    deadline_at,
                )
                .await
                {
                    Ok(post) => post,
                    Err(error) if error.code == "CONTENT_GENERATION_IN_PROGRESS" => continue,
                    Err(error) => return Err(error),
                };
                generated += 1;
                if now_ms_value >= scheduled_ms
                    && schedule.auto_publish
                    && !schedule.human_approval
                    && (post.status == "approved" || post.status == "draft")
                {
                    match publish_post_now(env, db, &schedule.user_id, &post.id, "auto").await {
                        Ok(_) => published += 1,
                        Err(_) => {
                            // Failure is audited inside publish_post_now.
                        }
                    }
                }
            } else if now_ms_value > catchup_end && now_ms_value < catchup_end + 24.0 * 3600_000.0 {
                if mark_slot_skipped(
                    db,
                    &schedule.user_id,
                    &slot_key,
                    &scheduled_for,
                    &wib_date,
                    hour,
                    "Slot passed without a generated draft before the publish window closed.",
                )
                .await?
                {
                    skipped += 1;
                }
            }
            continue;
        }

        let post = existing.unwrap_or_else(|| unreachable!());
        if matches!(post.status.as_str(), "draft" | "approved" | "scheduled") {
            if now_ms_value >= scheduled_ms && now_ms_value <= catchup_end {
                let should_publish = post.status == "approved"
                    || post.status == "scheduled"
                    || (post.status == "draft"
                        && schedule.auto_publish
                        && !schedule.human_approval);
                if should_publish {
                    match publish_post_now(env, db, &schedule.user_id, &post.id, "auto").await {
                        Ok(_) => published += 1,
                        Err(_) => {}
                    }
                }
            } else if now_ms_value > catchup_end {
                let reason = if post.status == "approved" {
                    "Slot passed before the approved post could be published in its window."
                } else if schedule.auto_publish {
                    "Slot passed before the draft could be auto-published in its window."
                } else {
                    "Slot passed without approval before the publish window closed."
                };
                let now = now_iso();
                let result = db::execute(
                    db,
                    "UPDATE content_posts SET status = 'skipped', \
                     error_message = ?, updated_at = ? \
                     WHERE id = ? AND user_id = ? AND status IN ('draft', 'approved', 'scheduled')",
                    &[
                        js_str(reason),
                        js_str(&now),
                        js_str(&post.id),
                        js_str(&schedule.user_id),
                    ],
                )
                .await?;
                if result
                    .meta()
                    .ok()
                    .flatten()
                    .and_then(|meta| meta.changes)
                    .unwrap_or(0)
                    > 0
                {
                    skipped += 1;
                    record_event_safe(
                        db,
                        &schedule.user_id,
                        "content_slot_skipped",
                        "warning",
                        reason,
                        Some(&json!({ "postId": post.id, "slotKey": slot_key })),
                    )
                    .await;
                }
            }
        }
    }

    let (collected, _insight_errors) =
        collect_due_insights(env, db, &schedule.user_id, deadline_at).await?;
    insights += collected;
    Ok((generated, published, skipped, insights))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DueInsightUserRow {
    user_id: String,
}

async fn list_users_with_due_insights(
    db: &EngineDatabase,
    limit: i64,
) -> ApiResult<Vec<String>> {
    let now = now_iso();
    let rows: Vec<DueInsightUserRow> = db::query_all(
        db,
        "SELECT DISTINCT user_id AS userId FROM content_post_insights \
         WHERE fetched_at IS NULL AND attempts < ? \
         AND (next_attempt_at IS NULL OR next_attempt_at <= ?) \
         ORDER BY user_id ASC LIMIT ?",
        &[
            js_int(MAX_INSIGHT_ATTEMPTS),
            js_str(&now),
            js_int(limit.clamp(1, 500)),
        ],
    )
    .await?;
    Ok(rows.into_iter().map(|row| row.user_id).collect())
}

pub async fn run_scheduled_content(env: &Env) -> ApiResult<ContentTickSummary> {
    let db = env.db().map_err(ApiError::internal)?;
    let schedules = list_enabled_schedules(&db, 500).await?;
    let schedules_enabled = schedules.len() as i64;
    let started = now_ms();
    let deadline = started + 110_000.0;
    let mut summary = ContentTickSummary {
        schedules_enabled,
        users_processed: 0,
        posts_generated: 0,
        posts_published: 0,
        posts_skipped: 0,
        insights_collected: 0,
        errors: Vec::new(),
    };
    let mut processed_users: HashSet<String> = HashSet::new();
    for schedule in schedules {
        processed_users.insert(schedule.user_id.clone());
        if now_ms() >= deadline {
            summary
                .errors
                .push("Content automation time budget reached; remaining users continue on the next tick.".to_string());
            break;
        }
        let user_deadline = deadline.min(now_ms() + 100_000.0);
        let result = process_user_content_tick(env, &db, &schedule, user_deadline).await;
        summary.users_processed += 1;
        match result {
            Ok((generated, published, skipped, insights)) => {
                summary.posts_generated += generated;
                summary.posts_published += published;
                summary.posts_skipped += skipped;
                summary.insights_collected += insights;
                update_schedule_run(&db, &schedule.user_id, "success", None).await;
            }
            Err(error) => {
                let message = truncate_chars(&error.message, 240);
                summary.errors.push(format!("{}: {}", schedule.user_id, message));
                update_schedule_run(&db, &schedule.user_id, "failed", Some(&message)).await;
                record_event_safe(
                    &db,
                    &schedule.user_id,
                    "content_tick_failed",
                    "error",
                    "Content automation tick failed.",
                    Some(&json!({ "error": message })),
                )
                .await;
            }
        }
    }

    // Insight snapshots continue even if a user later paused content automation.
    if now_ms() < deadline {
        if let Ok(due_users) = list_users_with_due_insights(&db, 100).await {
            for user_id in due_users {
                if now_ms() >= deadline {
                    break;
                }
                if processed_users.contains(&user_id) {
                    continue;
                }
                let user_deadline = deadline.min(now_ms() + 10_000.0);
                match collect_due_insights(env, &db, &user_id, user_deadline).await {
                    Ok((collected, errors)) => {
                        summary.insights_collected += collected;
                        for error in errors {
                            summary.errors.push(format!("{user_id}: {error}"));
                        }
                    }
                    Err(error) => {
                        summary.errors.push(format!(
                            "{user_id}: {}",
                            truncate_chars(&error.message, 200)
                        ));
                    }
                }
            }
        }
    }
    Ok(summary)
}

pub async fn run_user_content_now(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<ContentTickSummary> {
    let schedule = get_effective_schedule(db, user_id).await?;
    if !schedule.enabled {
        return Err(ApiError::new(
            "CONTENT_DISABLED",
            "Enable tech content automation before running it.",
            409,
        ));
    }
    let deadline = now_ms() + 110_000.0;
    let (generated, published, skipped, insights) =
        process_user_content_tick(env, db, &schedule, deadline).await?;
    update_schedule_run(db, user_id, "success", None).await;
    Ok(ContentTickSummary {
        schedules_enabled: 1,
        users_processed: 1,
        posts_generated: generated,
        posts_published: published,
        posts_skipped: skipped,
        insights_collected: insights,
        errors: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// Performance + dashboard views
// ---------------------------------------------------------------------------

pub fn compute_performance(
    posts: &[ContentPost],
    insights: &[ContentPostInsight],
) -> ContentPerformanceSummary {
    let mut insights_by_post: HashMap<&str, Vec<&ContentPostInsight>> = HashMap::new();
    for insight in insights.iter().filter(|item| item.fetched_at.is_some()) {
        insights_by_post
            .entry(insight.content_post_id.as_str())
            .or_default()
            .push(insight);
    }
    let mut total_views = 0i64;
    let mut total_engagement = 0i64;
    let mut measured_posts = 0i64;
    let mut best: Option<(i64, i64, ContentPost)> = None;
    let mut pillar_map: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut format_map: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut published_posts = 0i64;
    let mut draft_posts = 0i64;
    let mut scheduled_posts = 0i64;
    let mut failed_posts = 0i64;
    let mut deleted_posts = 0i64;
    let mut approved_posts = 0i64;
    let mut needs_review_posts = 0i64;
    let mut quality_sum = 0.0f64;
    let mut quality_count = 0i64;

    for post in posts {
        match post.status.as_str() {
            "published" => published_posts += 1,
            "draft" => draft_posts += 1,
            "needs_review" => needs_review_posts += 1,
            "approved" | "scheduled" => {
                scheduled_posts += 1;
                approved_posts += 1;
            }
            "failed" | "publishing" => failed_posts += 1,
            "deleted" | "archived" => deleted_posts += 1,
            _ => {}
        }
        if post.status != "deleted" {
            if let Some(score) = post.quality_score {
                if score.is_finite() && score > 0.0 {
                    quality_sum += score;
                    quality_count += 1;
                }
            }
        }
        let Some(items) = insights_by_post.get(post.id.as_str()) else {
            continue;
        };
        let owned: Vec<ContentPostInsight> = items.iter().map(|item| (*item).clone()).collect();
        let Some(best_insight) = best_insight_for_post(&owned) else {
            continue;
        };
        measured_posts += 1;
        total_views += best_insight.views;
        total_engagement += best_insight.engagement;
        let pillar = pillar_map
            .entry(post.pillar.clone())
            .or_insert((0, 0, 0));
        pillar.0 += 1;
        pillar.1 += best_insight.views;
        pillar.2 += best_insight.engagement;
        let format = format_map
            .entry(post.format.clone())
            .or_insert((0, 0, 0));
        format.0 += 1;
        format.1 += best_insight.views;
        format.2 += best_insight.engagement;
        let replace = match &best {
            Some((views, engagement, _)) => {
                (best_insight.views, best_insight.engagement) > (*views, *engagement)
            }
            None => true,
        };
        if replace {
            best = Some((
                best_insight.views,
                best_insight.engagement,
                post.clone(),
            ));
        }
    }
    let group_metrics = |map: HashMap<String, (i64, i64, i64)>| -> Vec<ContentGroupMetric> {
        let mut items: Vec<ContentGroupMetric> = map
            .into_iter()
            .map(|(key, (posts, views, engagement))| ContentGroupMetric {
                key,
                posts,
                views,
                engagement,
                average_views: if posts > 0 {
                    views as f64 / posts as f64
                } else {
                    0.0
                },
            })
            .collect();
        items.sort_by(|a, b| {
            b.average_views
                .partial_cmp(&a.average_views)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.key.cmp(&b.key))
        });
        items
    };
    let slot_selection = select_slot_hours(posts, insights);
    let best_post = best.map(|(views, engagement, post)| BestContentPost {
        id: post.id,
        topic: post.topic,
        excerpt: truncate_chars(&post.content, 160),
        pillar: post.pillar,
        format: post.format,
        wib_hour: post.wib_hour,
        views,
        engagement,
    });
    ContentPerformanceSummary {
        total_posts: posts.len() as i64,
        published_posts,
        draft_posts,
        scheduled_posts,
        failed_posts,
        deleted_posts,
        approved_posts,
        needs_review_posts,
        average_quality_score: if quality_count > 0 {
            (quality_sum / quality_count as f64 * 10.0).round() / 10.0
        } else {
            0.0
        },
        generation_success_rate: if (published_posts + draft_posts + scheduled_posts + needs_review_posts) > 0 {
            ((published_posts + approved_posts + draft_posts + needs_review_posts) as f64
                / (published_posts + approved_posts + draft_posts + needs_review_posts + failed_posts)
                    as f64
                * 1000.0)
                .round()
                / 10.0
        } else {
            0.0
        },
        insights_collected: measured_posts,
        total_views,
        total_engagement,
        average_views: if measured_posts > 0 {
            total_views as f64 / measured_posts as f64
        } else {
            0.0
        },
        average_engagement: if measured_posts > 0 {
            total_engagement as f64 / measured_posts as f64
        } else {
            0.0
        },
        best_post,
        by_pillar: group_metrics(pillar_map),
        by_format: group_metrics(format_map),
        by_hour: slot_selection.hour_stats.clone(),
    }
}

/// Non-causal performance observations derived strictly from measured posts.
/// The output never claims that a pillar/format/hook/time caused the result.
pub fn compute_content_insights(posts: &[ContentPost], insights: &[ContentPostInsight]) -> Value {
    let mut insights_by_post: HashMap<&str, Vec<&ContentPostInsight>> = HashMap::new();
    for insight in insights.iter().filter(|item| item.fetched_at.is_some()) {
        insights_by_post
            .entry(insight.content_post_id.as_str())
            .or_default()
            .push(insight);
    }
    let mut pillar: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut format: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut hook: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut topic: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut hour: HashMap<i64, (i64, i64, i64)> = HashMap::new();
    let mut measured = 0i64;
    for post in posts {
        if post.status == "deleted" {
            continue;
        }
        let Some(items) = insights_by_post.get(post.id.as_str()) else {
            continue;
        };
        let owned: Vec<ContentPostInsight> = items.iter().map(|item| (*item).clone()).collect();
        let Some(best) = best_insight_for_post(&owned) else {
            continue;
        };
        measured += 1;
        let bump = |map: &mut HashMap<String, (i64, i64, i64)>, key: &str| {
            let entry = map.entry(key.to_string()).or_insert((0, 0, 0));
            entry.0 += 1;
            entry.1 += best.views;
            entry.2 += best.engagement;
        };
        bump(&mut pillar, &post.pillar);
        bump(&mut format, &post.format);
        let hook_key = if post.hook_type.trim().is_empty() {
            "unknown"
        } else {
            post.hook_type.trim()
        };
        bump(&mut hook, hook_key);
        bump(&mut topic, &post.topic);
        let entry = hour.entry(post.wib_hour.rem_euclid(24)).or_insert((0, 0, 0));
        entry.0 += 1;
        entry.1 += best.views;
        entry.2 += best.engagement;
    }
    let summarize = |map: HashMap<String, (i64, i64, i64)>, kind: &str| -> Vec<Value> {
        let mut rows: Vec<(String, i64, i64, i64)> = map
            .into_iter()
            .map(|(key, (count, views, engagement))| (key, count, views, engagement))
            .collect();
        rows.sort_by(|a, b| {
            (b.2 as f64 / b.1.max(1) as f64)
                .partial_cmp(&(a.2 as f64 / a.1.max(1) as f64))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
        rows.into_iter()
            .map(|(key, count, views, engagement)| {
                json!({
                    "kind": kind,
                    "key": key,
                    "posts": count,
                    "totalViews": views,
                    "totalEngagement": engagement,
                    "averageViews": if count > 0 { views as f64 / count as f64 } else { 0.0 },
                    "averageEngagement": if count > 0 { engagement as f64 / count as f64 } else { 0.0 },
                })
            })
            .collect()
    };
    let pillar_rows = summarize(pillar, "pillar");
    let format_rows = summarize(format, "format");
    let hook_rows = summarize(hook, "hook");
    let topic_rows = summarize(topic, "topic");
    let mut hour_rows: Vec<(i64, i64, i64, i64)> = hour
        .into_iter()
        .map(|(hour, (count, views, engagement))| (hour, count, views, engagement))
        .collect();
    hour_rows.sort_by(|a, b| {
        (b.2 as f64 / b.1.max(1) as f64)
            .partial_cmp(&(a.2 as f64 / a.1.max(1) as f64))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    let hour_json: Vec<Value> = hour_rows
        .into_iter()
        .map(|(hour, count, views, engagement)| {
            json!({
                "kind": "hour",
                "key": hour,
                "posts": count,
                "totalViews": views,
                "totalEngagement": engagement,
                "averageViews": if count > 0 { views as f64 / count as f64 } else { 0.0 },
                "averageEngagement": if count > 0 { engagement as f64 / count as f64 } else { 0.0 },
            })
        })
        .collect();
    let mut highlights: Vec<Value> = Vec::new();
    let mut push_top = |rows: &[Value], kind: &str, label: &str| {
        if let Some(top) = rows.iter().find(|row| {
            row.get("posts").and_then(Value::as_i64).unwrap_or(0) >= 1
        }) {
            let key = top.get("key").and_then(Value::as_str).unwrap_or("");
            let posts_n = top.get("posts").and_then(Value::as_i64).unwrap_or(0);
            let avg = top.get("averageViews").and_then(Value::as_f64).unwrap_or(0.0);
            highlights.push(json!({
                "kind": kind,
                "label": label,
                "key": key,
                "sampleSize": posts_n,
                "averageViews": avg,
                "note": format!(
                    "Among measured posts, {} with the highest average views had {:.0} average views (n={}). This is an observed correlation using available Threads data, not proof of causation.",
                    label, avg, posts_n
                ),
            }));
        }
    };
    push_top(&pillar_rows, "pillar", "top content pillar");
    push_top(&format_rows, "format", "top content format");
    push_top(&hook_rows, "hook", "top hook type");
    push_top(&topic_rows, "topic", "top topic");
    push_top(&hour_json, "hour", "top WIB publish hour");
    let low: Vec<Value> = pillar_rows
        .iter()
        .rev()
        .filter(|row| row.get("posts").and_then(Value::as_i64).unwrap_or(0) >= 2)
        .take(1)
        .cloned()
        .collect();
    json!({
        "available": measured > 0,
        "sampleSize": measured,
        "note": "Insights are descriptive summaries of measured posts. Correlation is not causation and small samples can be noisy.",
        "highlights": highlights,
        "lowPerformingPillars": low,
        "byPillar": pillar_rows,
        "byFormat": format_rows,
        "byHook": hook_rows,
        "byTopic": topic_rows,
        "byHour": hour_json,
    })
}

pub async fn get_dashboard(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let posts = list_posts(db, user_id, 200, 0, None).await?;
    let insights = list_insights_for_user(db, user_id).await?;
    let slot_selection = select_slot_hours(&posts, &insights);
    let mut performance = compute_performance(&posts, &insights);
    #[derive(Deserialize)]
    struct GenerationSuccessRow {
        total: i64,
        completed: i64,
    }
    if let Ok(Some(row)) = db::query_first::<GenerationSuccessRow>(
        db,
        "SELECT COUNT(*) AS total, \
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed \
         FROM content_generations WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await
    {
        if row.total > 0 {
            performance.generation_success_rate =
                (row.completed as f64 / row.total as f64 * 1000.0).round() / 10.0;
        }
    }
    let trend_snapshot = refresh_trends(
        env,
        db,
        user_id,
        &schedule.region,
        &schedule.language,
        false,
    )
    .await?;
    let recent_posts = posts.clone().into_iter().take(60).collect::<Vec<_>>();
    let reviews = crate::content_ai::list_reviews_for_user(db, user_id)
        .await
        .unwrap_or_default();
    let post_views =
        attach_reviews_to_views(attach_insights(recent_posts, &insights), &reviews);
    let intelligence_insights = compute_content_insights(&posts, &insights);
    let connection = db::get_connection(db, user_id, "threads").await?;
    let connection_status = connection
        .as_ref()
        .map(|row| row.connection_status.clone())
        .unwrap_or_else(|| "not_connected".to_string());
    Ok(json!({
        "settings": schedule,
        "slotSelection": slot_selection,
        "defaultSlotHours": DEFAULT_SLOT_HOURS_WIB,
        "supportedRegions": SUPPORTED_TREND_REGIONS,
        "performance": performance,
        "insights": intelligence_insights,
        "posts": post_views,
        "trends": trend_snapshot,
        "connectionStatus": connection_status,
        "wibTimezone": "Asia/Jakarta (UTC+7)",
        "maxChars": CONTENT_MAX_CHARS,
    }))
}

pub async fn get_trends_snapshot(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    force: bool,
) -> ApiResult<TrendSnapshot> {
    let schedule = get_effective_schedule(db, user_id).await?;
    refresh_trends(
        env,
        db,
        user_id,
        &schedule.region,
        &schedule.language,
        force,
    )
    .await
}

pub fn validate_settings_body(body: &Value) -> ApiResult<ContentSettingsInput> {
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let unknown = crate::domain::find_unknown_keys(
        object,
        &[
            "enabled",
            "autoPublish",
            "region",
            "language",
            "topicFocus",
            "tone",
            "writingStyle",
            "technicalDepth",
            "maxCharacters",
            "autoRevision",
            "maxRevision",
            "duplicateDetection",
            "humanApproval",
            "primaryAudience",
            "secondaryAudience",
            "writingPersonality",
        ],
    );
    if !unknown.is_empty() {
        let quoted = unknown
            .iter()
            .map(|key| format!("\"{key}\""))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(ApiError::validation(format!(
            "Unrecognized {}: {quoted}",
            if unknown.len() == 1 { "key" } else { "keys" }
        )));
    }
    let bool_field = |key: &str, default: bool| -> ApiResult<bool> {
        match object.get(key) {
            None => Ok(default),
            Some(Value::Bool(value)) => Ok(*value),
            Some(_) => Err(ApiError::validation(format!(
                "{} must be true or false.",
                key
            ))),
        }
    };
    let text_field = |key: &str, default: &str, max: usize| -> ApiResult<String> {
        match object.get(key) {
            None => Ok(default.to_string()),
            Some(Value::String(value)) => {
                let trimmed = value.trim();
                if trimmed.chars().count() > max {
                    return Err(ApiError::validation(format!(
                        "Keep {} under {max} characters.",
                        key
                    )));
                }
                Ok(trimmed.to_string())
            }
            Some(_) => Err(ApiError::validation(format!("{key} must be text."))),
        }
    };
    let enabled = bool_field("enabled", false)?;
    let auto_publish = bool_field("autoPublish", false)?;
    let region = match object.get("region") {
        None => "US".to_string(),
        Some(Value::String(value)) => {
            let normalized = value.trim().to_uppercase();
            if normalized.len() != 2 || !normalized.chars().all(|ch| ch.is_ascii_alphabetic()) {
                return Err(ApiError::validation("Region must be a 2-letter country code."));
            }
            normalized
        }
        Some(_) => return Err(ApiError::validation("Region must be text.")),
    };
    let language = match object.get("language") {
        None => "id".to_string(),
        Some(Value::String(value)) if value.trim() == "en" || value.trim() == "id" => {
            value.trim().to_string()
        }
        Some(_) => return Err(ApiError::validation("Choose English or Indonesian.")),
    };
    let topic_focus = text_field("topicFocus", "", 200)?;
    let tone = text_field("tone", "casual", 40)?.to_lowercase();
    if !["casual", "professional", "friendly", "educational", "witty"].contains(&tone.as_str()) {
        return Err(ApiError::validation(
            "Tone must be casual, professional, friendly, educational, or witty.",
        ));
    }
    let writing_style = text_field("writingStyle", "conversational", 40)?.to_lowercase();
    if !["conversational", "storytelling", "analytical", "direct", "informative"]
        .contains(&writing_style.as_str())
    {
        return Err(ApiError::validation(
            "Writing style must be conversational, storytelling, analytical, direct, or informative.",
        ));
    }
    let technical_depth = text_field("technicalDepth", "intermediate", 20)?.to_lowercase();
    if !["beginner", "intermediate", "advanced"].contains(&technical_depth.as_str()) {
        return Err(ApiError::validation(
            "Technical depth must be beginner, intermediate, or advanced.",
        ));
    }
    let max_characters = match object.get("maxCharacters") {
        None => 500,
        Some(value) => value
            .as_i64()
            .or_else(|| value.as_f64().map(|number| number.round() as i64))
            .ok_or_else(|| ApiError::validation("Max characters must be a number."))?,
    };
    if !(120..=500).contains(&max_characters) {
        return Err(ApiError::validation(
            "Max characters must be between 120 and 500.",
        ));
    }
    let auto_revision = bool_field("autoRevision", true)?;
    let max_revision = match object.get("maxRevision") {
        None => 2,
        Some(value) => value
            .as_i64()
            .or_else(|| value.as_f64().map(|number| number.round() as i64))
            .ok_or_else(|| ApiError::validation("Max revision must be a number."))?,
    };
    if !(0..=2).contains(&max_revision) {
        return Err(ApiError::validation(
            "Max automatic revisions must be between 0 and 2.",
        ));
    }
    let duplicate_detection = bool_field("duplicateDetection", true)?;
    let human_approval = bool_field("humanApproval", true)?;
    let primary_audience = text_field(
        "primaryAudience",
        "Software developers",
        200,
    )?;
    if primary_audience.is_empty() {
        return Err(ApiError::validation("Primary audience cannot be empty."));
    }
    let secondary_audience = text_field(
        "secondaryAudience",
        "Tech enthusiasts, freelancers, startup founders, business owners, digital product builders",
        300,
    )?;
    let writing_personality = text_field(
        "writingPersonality",
        "Hands-on builder sharing practical observations",
        300,
    )?;
    Ok(ContentSettingsInput {
        enabled,
        auto_publish,
        region,
        language,
        topic_focus,
        tone,
        writing_style,
        technical_depth,
        max_characters,
        auto_revision,
        max_revision,
        duplicate_detection,
        human_approval,
        primary_audience,
        secondary_audience,
        writing_personality,
    })
}

// Keep Datelike imported for chrono format helpers on all targets.
#[allow(dead_code)]
fn _chrono_marker(date: NaiveDate) -> u32 {
    date.year() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_post(id: &str, hour: i64) -> ContentPost {
        ContentPost {
            id: id.to_string(),
            user_id: "u1".to_string(),
            slot_key: format!("2027-01-01|slot-{}", id),
            scheduled_for: "2027-01-01T00:00:00.000Z".to_string(),
            wib_date: "2027-01-01".to_string(),
            wib_hour: hour,
            pillar: "tips".to_string(),
            format: "how_to".to_string(),
            topic: "topic".to_string(),
            content: "content".to_string(),
            rationale: String::new(),
            model_provider: "test".to_string(),
            model_name: String::new(),
            prompt_version: String::new(),
            source_trend_id: None,
            source_trend_title: None,
            status: "published".to_string(),
            attempts: 1,
            remote_post_id: Some(format!("remote-{id}")),
            permalink: None,
            published_at: Some("2027-01-01T00:00:00.000Z".to_string()),
            error_message: None,
            delete_error: None,
            deleted_at: None,
            publish_claimed_at: None,
            topic_category: String::new(),
            audience: String::new(),
            content_angle: String::new(),
            angle_type: String::new(),
            objective: String::new(),
            key_message: String::new(),
            pain_point: String::new(),
            content_brief: "{}".to_string(),
            brief_id: None,
            generation_id: None,
            hook: String::new(),
            hook_type: String::new(),
            hooks_json: "[]".to_string(),
            quality_score: None,
            quality_tier: String::new(),
            revision_count: 0,
            duplicate_info: "[]".to_string(),
            is_publishable: true,
            image_url: None,
            created_at: "2027-01-01T00:00:00.000Z".to_string(),
            updated_at: "2027-01-01T00:00:00.000Z".to_string(),
        }
    }

    fn sample_insight(post_id: &str, views: i64, likes: i64) -> ContentPostInsight {
        ContentPostInsight {
            id: format!("ins-{post_id}"),
            user_id: "u1".to_string(),
            content_post_id: post_id.to_string(),
            remote_post_id: format!("remote-{post_id}"),
            stage: "24h".to_string(),
            views,
            likes,
            replies: 0,
            reposts: 0,
            quotes: 0,
            shares: 0,
            engagement: likes,
            fetched_at: Some("2027-01-02T00:00:00.000Z".to_string()),
            attempts: 1,
            next_attempt_at: None,
            last_error: None,
            created_at: "2027-01-01T00:00:00.000Z".to_string(),
            updated_at: "2027-01-02T00:00:00.000Z".to_string(),
        }
    }

    #[test]
    fn slot_selection_falls_back_to_demand_peaks_until_enough_samples() {
        let posts = vec![sample_post("a", 9), sample_post("b", 19)];
        let insights = vec![
            sample_insight("a", 1000, 10),
            sample_insight("b", 100, 1),
        ];
        let selection = select_slot_hours(&posts, &insights);
        // Blended: the strongly-performing sampled hour (09:00) keeps its
        // slot, while the weak hour is replaced by the evening demand peak.
        assert_eq!(selection.hours, vec![9, 20]);
        assert_eq!(selection.source, "demand_prior");
        assert_eq!(selection.confidence, "learning");
        assert_eq!(selection.sample_size, 2);
        // The insight sample for 09:00 still shows up in the hour stats.
        assert!(selection.hour_stats.iter().any(|stat| stat.hour == 9));
    }

    #[test]
    fn slot_selection_without_insights_uses_demand_peaks() {
        let posts = vec![sample_post("a", 3)];
        let selection = select_slot_hours(&posts, &[]);
        assert_eq!(selection.hours, vec![12, 20]);
        assert_eq!(selection.source, "demand_prior");
        assert_eq!(selection.confidence, "default");
        assert_eq!(selection.sample_size, 0);
    }

    #[test]
    fn slot_selection_learns_best_two_wib_hours() {
        let posts = vec![
            sample_post("a", 9),
            sample_post("b", 9),
            sample_post("c", 12),
            sample_post("d", 12),
            sample_post("e", 19),
            sample_post("f", 19),
        ];
        let insights = vec![
            sample_insight("a", 100, 2),
            sample_insight("b", 120, 2),
            sample_insight("c", 9000, 100),
            sample_insight("d", 8000, 90),
            sample_insight("e", 200, 4),
            sample_insight("f", 300, 5),
        ];
        let selection = select_slot_hours(&posts, &insights);
        assert_eq!(selection.source, "learned");
        assert_eq!(selection.hours, vec![12, 19]);
        assert_eq!(selection.confidence, "learning");
    }

    #[test]
    fn duplicate_and_hard_sell_checks() {
        let recent = vec!["Quick tech tip on backups: start small and measure.".to_string()];
        assert!(is_duplicate_content(
            "Quick tech tip on backups: start small and measure.",
            &recent
        ));
        assert!(!is_duplicate_content(
            "A different post about clean API design and clear documentation.",
            &recent
        ));
        assert!(is_hard_sell_content("Need a website? DM us for our services."));
        assert!(!is_hard_sell_content("A practical guide to clean API design."));
    }

    #[test]
    fn sanitize_content_text_honors_custom_character_limit() {
        let long = "a".repeat(700);
        let cleaned = sanitize_content_text_with_limit(&long, 300);
        assert!(cleaned.chars().count() <= 300);
        assert!(cleaned.chars().count() >= 120);
    }

    #[test]
    fn performance_and_insights_are_non_causal() {
        let mut posts = vec![sample_post("a", 9), sample_post("b", 19)];
        posts[0].quality_score = Some(86.0);
        posts[1].quality_score = Some(72.0);
        let insights = vec![
            sample_insight("a", 1000, 10),
            sample_insight("b", 100, 2),
        ];
        let performance = compute_performance(&posts, &insights);
        assert_eq!(performance.approved_posts, 0);
        assert!((performance.average_quality_score - 79.0).abs() < 0.01);
        let derived = compute_content_insights(&posts, &insights);
        assert_eq!(derived["available"], serde_json::json!(true));
        assert_eq!(derived["sampleSize"], serde_json::json!(2));
        let note = derived["highlights"][0]["note"].as_str().unwrap_or("");
        assert!(note.contains("not proof of causation"));
    }

    #[test]
    fn validate_settings_body_accepts_prd_defaults_and_custom_values() {
        let defaults = validate_settings_body(&json!({})).expect("defaults");
        assert_eq!(defaults.language, "id");
        assert_eq!(defaults.tone, "casual");
        assert_eq!(defaults.writing_style, "conversational");
        assert_eq!(defaults.technical_depth, "intermediate");
        assert_eq!(defaults.max_characters, 500);
        assert!(defaults.auto_revision);
        assert_eq!(defaults.max_revision, 2);
        assert!(defaults.duplicate_detection);
        assert!(defaults.human_approval);
        let custom = validate_settings_body(&json!({
            "language": "en",
            "tone": "witty",
            "writingStyle": "storytelling",
            "technicalDepth": "advanced",
            "maxCharacters": 320,
            "autoRevision": false,
            "maxRevision": 1,
            "duplicateDetection": false,
            "humanApproval": false,
            "primaryAudience": "Backend engineers",
            "secondaryAudience": "Founders",
            "writingPersonality": "Direct and practical",
        }))
        .expect("custom");
        assert_eq!(custom.max_characters, 320);
        assert_eq!(custom.max_revision, 1);
        assert!(!custom.human_approval);
        assert!(validate_settings_body(&json!({ "maxCharacters": 100 })).is_err());
        assert!(validate_settings_body(&json!({ "maxRevision": 5 })).is_err());
        assert!(validate_settings_body(&json!({ "unknown": 1 })).is_err());
    }

    #[test]
    fn sanitize_content_text_removes_numbering_and_bullets() {
        let cleaned = sanitize_content_text(
            "Coba ini:\r\n1. satu\r\n2) dua\r\n• tiga\r\n- empat\r\n\nlocal-first tetap ada",
        );
        assert_eq!(cleaned, "Coba ini:\nsatu\ndua\ntiga\nempat\n\nlocal-first tetap ada");
    }
}
