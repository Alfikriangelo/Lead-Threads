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
const MAX_INSIGHT_ATTEMPTS: i64 = 4;
const MAX_INSIGHTS_PER_USER_TICK: usize = 4;
const MAX_RECENT_POSTS_FOR_GENERATION: i64 = 30;
const RECENT_WINDOW_FOR_DUPLICATES: usize = 30;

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
            language: "en".to_string(),
            topic_focus: String::new(),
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

pub fn sanitize_content_text(value: &str) -> String {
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
    truncate_content_naturally(&cleaned, CONTENT_MAX_CHARS)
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

/// Chooses the two WIB publication hours. Uses actual per-post insight data
/// grouped by WIB publish hour once at least `MIN_SLOT_SAMPLES` published posts
/// have fetched insights; otherwise returns the 09:00/19:00 defaults.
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
            "Using the 09:00 and 19:00 WIB defaults. Publish a few posts and collect insights so schedule times can be learned from actual performance.".to_string()
        } else {
            format!(
                "Using the 09:00 and 19:00 WIB defaults. {} of {} published posts with insights are available across {} hours; need at least {} samples across 2+ hours before learning.",
                sample_size,
                MIN_SLOT_SAMPLES,
                grouped.len(),
                MIN_SLOT_SAMPLES
            )
        };
        return SlotSelection::defaults(explanation, sample_size, hour_stats);
    }

    let top_two = hour_stats.iter().take(2).map(|stat| stat.hour).collect::<Vec<_>>();
    let mut hours = top_two;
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
        "Selected {:02}:00 and {:02}:00 WIB from {} published posts with insights, weighted toward views and engagement with smoothing so small samples do not overfit.",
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

fn lowercase_first_safe(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() >= 2 && chars[0].is_uppercase() && chars[1].is_lowercase() {
        let mut out = String::new();
        for (index, ch) in chars.into_iter().enumerate() {
            if index == 0 {
                out.extend(ch.to_lowercase());
            } else {
                out.push(ch);
            }
        }
        out
    } else {
        value.to_string()
    }
}

fn looks_like_language(language: &str, text: &str) -> bool {
    let tokens: HashSet<String> = text
        .split(|ch: char| !ch.is_alphabetic())
        .filter(|part| !part.is_empty())
        .map(|part| part.to_lowercase())
        .collect();
    let hits = if language == "id" {
        [
            "yang", "dan", "untuk", "dengan", "bisa", "tidak", "dari", "atau", "biar", "kamu",
            "pakai", "supaya", "bikin", "nggak", "ini", "jadi", "lebih", "soal",
        ]
        .iter()
        .filter(|word| tokens.contains(**word))
        .count()
    } else {
        [
            "the", "and", "for", "with", "that", "this", "your", "before", "from", "when",
            "keep", "into", "what", "not", "once",
        ]
        .iter()
        .filter(|word| tokens.contains(**word))
        .count()
    };
    hits >= 2
}

fn description_context(language: &str, topic: &str, description: &str) -> String {
    let raw = description.trim();
    if raw.is_empty() || !looks_like_language(language, raw) {
        return String::new();
    }
    let trimmed = raw.trim_end_matches(|ch| matches!(ch, '.' | '!' | '?'));
    if trimmed.trim().is_empty() || normalize_topic_key(trimmed) == normalize_topic_key(topic) {
        return String::new();
    }
    let mut clipped: String = trimmed.chars().take(120).collect();
    if trimmed.chars().count() > 120 {
        if let Some(space) = clipped.rfind(' ') {
            clipped.truncate(space);
        }
    }
    format!("{}. ", lowercase_first_safe(clipped.trim()))
}

fn fallback_content(
    language: &str,
    pillar: &str,
    format: &str,
    topic: &str,
    description: &str,
    variant: usize,
) -> String {
    let topic = truncate_chars(topic.trim(), 80);
    let topic = if topic.is_empty() {
        if language == "id" {
            "teknologi".to_string()
        } else {
            "technology".to_string()
        }
    } else {
        topic
    };
    let topic_inline = lowercase_first_safe(&topic);
    let variant = variant % 3;
    let context = description_context(language, &topic, description);

    let content = if language == "id" {
        let (insight, steps, myth, fact, question): (String, [String; 3], String, String, String) =
            match pillar {
                "tips" => (
                    format!(
                        "Kalau {topic_inline} cuma jadi tool yang kebuka terus tapi jarang dipakai, coba batasi ke satu tugas dulu. Pilih satu hal yang paling sering bikin waktu habis, rapikan langkahnya, lalu ukur apakah waktunya benar-benar berkurang."
                    ),
                    [
                        "pilih satu tugas yang paling sering bikin macet".to_string(),
                        "rapikan jadi dua atau tiga langkah yang jelas".to_string(),
                        "catat waktu atau error yang berkurang sebelum nambah tool".to_string(),
                    ],
                    format!(
                        "Mitos: {topic_inline} cuma berguna kalau setup-nya lengkap dari awal."
                    ),
                    "Satu perbaikan kecil di langkah yang paling sering diulang biasanya lebih kerasa daripada pasang banyak tool sekaligus.".to_string(),
                    format!(
                        "Kalau kamu pakai {topic_inline} buat kerja harian, satu langkah mana yang paling pengen kamu hapus dari rutinitas?"
                    ),
                ),
                "explainer" => (
                    format!(
                        "{topic} sebenarnya bisa dijelaskan tanpa istilah rumit: lihat dulu data apa yang masuk, diolah jadi apa, lalu keluar ke mana. Kalau alurnya sudah kebayang, pilihan tool jadi lebih gampang."
                    ),
                    [
                        "tulis input dan output yang diharapkan".to_string(),
                        "tandai bagian yang paling sering berubah".to_string(),
                        "pilih cara paling sederhana yang masih gampang dirawat".to_string(),
                    ],
                    format!(
                        "Mitos: {topic_inline} harus langsung pakai tool atau arsitektur paling canggih."
                    ),
                    "Kalau alurnya sudah jelas, solusi sederhana biasanya lebih gampang di-debug dan dirawat.".to_string(),
                    format!(
                        "Bagian mana dari {topic_inline} yang masih paling bikin bingung: input, proses, atau output-nya?"
                    ),
                ),
                "tools_workflow" => (
                    format!(
                        "Alur kerja yang enak buat {topic_inline}: jangan mulai dari tool, mulai dari langkah yang paling sering diulang. Setelah itu baru pilih alat yang bikin handoff-nya lebih jelas."
                    ),
                    [
                        "kumpulkan semua input di satu tempat".to_string(),
                        "otomatiskan langkah yang pasti berulang".to_string(),
                        "simpan cadangan dan cara balikin kalau ada yang salah".to_string(),
                    ],
                    format!(
                        "Mitos: makin banyak tool di alur {topic_inline}, makin cepat kerjaan selesai."
                    ),
                    "Tiap tool nambah satu titik gagal. Yang penting handoff antar langkahnya jelas dan gampang dicek.".to_string(),
                    format!(
                        "Bagian mana dari alur {topic_inline} yang paling sering bikin kamu copy-paste manual?"
                    ),
                ),
                "light_opinion" => (
                    format!(
                        "Opini yang mungkin nggak populer soal {topic_inline}: solusi yang membosankan tapi jalan terus biasanya lebih berguna daripada yang kelihatan pintar tapi rapuh."
                    ),
                    [
                        "cek apakah langkahnya benar-benar berkurang".to_string(),
                        "pastikan orang lain bisa pakai tanpa penjelasan panjang".to_string(),
                        "jangan ganti tool cuma karena lagi ramai dibahas".to_string(),
                    ],
                    format!(
                        "Mitos: {topic_inline} yang bagus harus selalu pakai pendekatan paling baru."
                    ),
                    "Yang biasanya menang justru alur sederhana yang gampang dibenerin saat ada masalah.".to_string(),
                    format!(
                        "Kalau harus pilih, kamu lebih butuh {topic_inline} yang sederhana atau yang fiturnya paling lengkap?"
                    ),
                ),
                _ => (
                    format!(
                        "Lagi rame soal {topic_inline}, tapi pertanyaan yang lebih penting: apa ini beneran menghapus satu langkah dari kerjaan kamu? Kalau belum, mungkin cukup dipantau dulu."
                    ),
                    [
                        "coba di satu tugas kecil dulu".to_string(),
                        "bandingkan hasilnya dengan cara lama".to_string(),
                        "catat apa yang benar-benar berubah sebelum dipakai luas".to_string(),
                    ],
                    format!(
                        "Mitos: setiap update soal {topic_inline} harus langsung diadopsi."
                    ),
                    "Banyak update bagus justru baru kerasa setelah dicoba di satu kasus nyata dan dibandingkan dengan cara lama.".to_string(),
                    format!(
                        "Kalau ada satu update soal {topic_inline} yang bisa langsung bantu kerjaan kamu, kamu pengennya yang seperti apa?"
                    ),
                ),
            };

        match format {
            "short_list" => {
                let intro = match variant {
                    0 => format!("Coba cek tiga hal ini biar {topic_inline} beneran kepakai:"),
                    1 => format!("Biar nggak cuma jadi tool yang kebuka terus, ini yang biasa aku cek buat {topic_inline}:"),
                    _ => format!("Catatan praktis soal {topic_inline}:"),
                };
                let base = format!(
                    "{context}{intro}\n{}\n{}\n{}",
                    steps[0], steps[1], steps[2]
                );
                let closing = match variant {
                    0 => "Satu perbaikan kecil yang rutin biasanya lebih kerasa daripada setup lengkap yang cuma dipakai sekali.",
                    1 => "Mulai dari langkah paling kecil, lalu lihat apakah waktunya benar-benar berkurang.",
                    _ => "Yang penting alurnya gampang dicek dan dibenerin kalau ada yang meleset.",
                };
                if base.chars().count() + closing.chars().count() + 2 <= CONTENT_MAX_CHARS {
                    format!("{base}\n\n{closing}")
                } else {
                    base
                }
            }
            "how_to" => {
                let opener = match variant {
                    0 => format!("Cara praktis buat mulai pakai {topic_inline} tanpa bikin ribet:"),
                    1 => format!("Urutan yang biasanya berhasil buat {topic_inline}:"),
                    _ => format!("Kalau baru mau coba {topic_inline}, ini alur paling aman:"),
                };
                format!(
                    "{context}{opener}\nMulai dari satu bagian kecil: {}. Setelah itu {}. Terakhir, {}.",
                    steps[0], steps[1], steps[2]
                )
            }
            "myth_vs_fact" => format!("{context}{myth}\nFaktanya: {fact}"),
            "question" => format!("{context}{insight}\n\n{question}"),
            "one_liner" => match variant {
                1 => format!("{insight} Mulai dari satu hal: {}.", steps[0]),
                2 => format!(
                    "{insight} Versi pertamanya cukup menghapus satu langkah yang paling ngeselin."
                ),
                _ => insight,
            },
            _ => insight,
        }
    } else {
        let (insight, steps, myth, fact, question): (String, [String; 3], String, String, String) =
            match pillar {
                "tips" => (
                    format!(
                        "If {topic_inline} is just another tab you keep open, start with the one task that eats the most time instead of rebuilding your whole setup. Pick one thing, tighten the steps, and see if the time actually drops."
                    ),
                    [
                        "pick the one task that keeps slowing you down".to_string(),
                        "cut it down to two or three clear steps".to_string(),
                        "measure the time or errors that disappear before adding another tool".to_string(),
                    ],
                    format!(
                        "Myth: {topic_inline} only works if you set up every feature from day one."
                    ),
                    "One small fix to a step you repeat every day usually beats installing five new tools at once.".to_string(),
                    format!(
                        "If you use {topic_inline} in your daily work, which single step would you remove first?"
                    ),
                ),
                "explainer" => (
                    format!(
                        "{topic} is easier to understand without the jargon: look at what goes in, what changes, and where the result goes. Once that flow is clear, picking the tool gets much less dramatic."
                    ),
                    [
                        "write down the input and the expected output".to_string(),
                        "mark the part that changes most often".to_string(),
                        "pick the simplest option you can still maintain".to_string(),
                    ],
                    format!(
                        "Myth: {topic_inline} needs the most advanced tool or architecture right away."
                    ),
                    "Once the flow is clear, a simpler setup is usually easier to debug and maintain.".to_string(),
                    format!(
                        "Which part of {topic_inline} still feels fuzzy: the input, the process, or the output?"
                    ),
                ),
                "tools_workflow" => (
                    format!(
                        "A workflow that works for {topic_inline}: start from the step you repeat most, not from the tool. Then pick the simplest thing that makes the handoff between steps obvious."
                    ),
                    [
                        "keep every input in one place".to_string(),
                        "automate the step that always repeats".to_string(),
                        "keep a backup and a way to roll back".to_string(),
                    ],
                    format!(
                        "Myth: more tools in your {topic_inline} workflow means faster work."
                    ),
                    "Every extra tool adds a failure point. Clear handoffs and easy checks matter more than a long stack.".to_string(),
                    format!(
                        "Which part of your {topic_inline} workflow still makes you copy-paste by hand?"
                    ),
                ),
                "light_opinion" => (
                    format!(
                        "Unpopular opinion about {topic_inline}: the boring setup that keeps working usually beats the clever one that falls apart. Fewer moving parts means fewer surprises on a busy day."
                    ),
                    [
                        "check whether it actually removes a step".to_string(),
                        "make sure someone else can use it without a long explanation".to_string(),
                        "don't switch tools just because everyone else is talking about them".to_string(),
                    ],
                    format!(
                        "Myth: good {topic_inline} always means using the newest approach."
                    ),
                    "The setup that wins is usually the simple one you can fix quickly when something breaks.".to_string(),
                    format!(
                        "If you had to choose, would you rather have {topic_inline} that is simple or one with every feature?"
                    ),
                ),
                _ => (
                    format!(
                        "Lots of chatter about {topic_inline} right now, but the better question is whether it removes a step from your actual work. If not, it can wait."
                    ),
                    [
                        "try it on one small task first".to_string(),
                        "compare the result with your current way".to_string(),
                        "note what really changed before rolling it out".to_string(),
                    ],
                    format!(
                        "Myth: every update around {topic_inline} needs to be adopted right away."
                    ),
                    "Plenty of useful updates only prove themselves after one real task and a fair comparison with the old way.".to_string(),
                    format!(
                        "If one update around {topic_inline} could help your work right now, what would it need to do?"
                    ),
                ),
            };

        match format {
            "short_list" => {
                let intro = match variant {
                    0 => format!("Three things worth checking before {topic_inline} becomes part of your routine:"),
                    1 => format!("So {topic_inline} doesn't end up as another tab you never close, start with these:"),
                    _ => format!("Short version for {topic_inline}:"),
                };
                let base = format!(
                    "{context}{intro}\n{}\n{}\n{}",
                    steps[0], steps[1], steps[2]
                );
                let closing = match variant {
                    0 => "One small fix you repeat daily usually beats a full setup you try once.",
                    1 => "Start with the smallest step and see if the time actually drops.",
                    _ => "The main thing is keeping the flow easy to check and easy to fix.",
                };
                if base.chars().count() + closing.chars().count() + 2 <= CONTENT_MAX_CHARS {
                    format!("{base}\n\n{closing}")
                } else {
                    base
                }
            }
            "how_to" => {
                let opener = match variant {
                    0 => format!("A practical way to start with {topic_inline} without overcomplicating it:"),
                    1 => format!("The order that usually works for {topic_inline}:"),
                    _ => format!("If you're trying {topic_inline} for the first time, keep it boring:"),
                };
                format!(
                    "{context}{opener}\nStart with one small piece: {}. Once that works, {}. Last step: {}.",
                    steps[0], steps[1], steps[2]
                )
            }
            "myth_vs_fact" => format!("{context}{myth}\nReality: {fact}"),
            "question" => format!("{context}{insight}\n\n{question}"),
            "one_liner" => match variant {
                1 => format!("{insight} Start with one thing: {}.", steps[0]),
                2 => format!("{insight} The first version only needs to remove one annoying step."),
                _ => insight,
            },
            _ => insight,
        }
    };
    sanitize_content_text(&content)
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

const SCHEDULE_COLUMNS: &str = "user_id AS userId, enabled, auto_publish AS autoPublish, \
    region, language, topic_focus AS topicFocus, last_run_at AS lastRunAt, \
    last_run_status AS lastRunStatus, last_run_error AS lastRunError, \
    created_at AS createdAt, updated_at AS updatedAt";

const POST_COLUMNS: &str = "id, user_id AS userId, slot_key AS slotKey, \
    scheduled_for AS scheduledFor, wib_date AS wibDate, wib_hour AS wibHour, \
    pillar, format, topic, content, rationale, model_provider AS modelProvider, \
    source_trend_id AS sourceTrendId, source_trend_title AS sourceTrendTitle, \
    status, attempts, remote_post_id AS remotePostId, permalink, \
    published_at AS publishedAt, error_message AS errorMessage, \
    delete_error AS deleteError, deleted_at AS deletedAt, \
    publish_claimed_at AS publishClaimedAt, created_at AS createdAt, \
    updated_at AS updatedAt";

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
         (user_id, enabled, auto_publish, region, language, topic_focus, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, \
         auto_publish = excluded.auto_publish, region = excluded.region, \
         language = excluded.language, topic_focus = excluded.topic_focus, \
         updated_at = excluded.updated_at",
        &[
            js_str(user_id),
            js_int(if input.enabled { 1 } else { 0 }),
            js_int(if input.auto_publish { 1 } else { 0 }),
            js_str(&input.region),
            js_str(&input.language),
            js_str(&input.topic_focus),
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
            ContentPostView {
                post,
                insights: items,
                latest_insight,
            }
        })
        .collect()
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
    Ok(Some(ContentPostView {
        post,
        insights,
        latest_insight,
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
    Ok((attach_insights(posts, &insights), total))
}

struct NewPostInput<'a> {
    user_id: &'a str,
    slot_key: &'a str,
    scheduled_for: &'a str,
    wib_date: &'a str,
    wib_hour: i64,
    pillar: &'a str,
    format: &'a str,
    topic: &'a str,
    content: &'a str,
    rationale: &'a str,
    model_provider: &'a str,
    source_trend_id: Option<&'a str>,
    source_trend_title: Option<&'a str>,
    status: &'a str,
}

async fn insert_post(db: &EngineDatabase, input: &NewPostInput<'_>) -> ApiResult<ContentPost> {
    let id = new_id();
    let now = now_iso();
    db::execute(
        db,
        "INSERT INTO content_posts \
         (id, user_id, slot_key, scheduled_for, wib_date, wib_hour, pillar, format, \
          topic, content, rationale, model_provider, source_trend_id, \
          source_trend_title, status, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(input.user_id),
            js_str(input.slot_key),
            js_str(input.scheduled_for),
            js_str(input.wib_date),
            js_int(input.wib_hour),
            js_str(input.pillar),
            js_str(input.format),
            js_str(input.topic),
            js_str(input.content),
            js_str(input.rationale),
            js_str(input.model_provider),
            js_opt(input.source_trend_id),
            js_opt(input.source_trend_title),
            js_str(input.status),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    get_post(db, input.user_id, &id)
        .await?
        .ok_or_else(|| ApiError::internal("content post missing after insert"))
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
    if !matches!(post.status.as_str(), "draft" | "approved" | "failed") {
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
         WHERE id = ? AND user_id = ? AND status IN ('draft', 'approved', 'failed')",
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

pub async fn approve_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<ContentPostView> {
    let Some(post) = get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found("Content post not found."));
    };
    if post.status == "approved" {
        return get_post_view(db, user_id, post_id)
            .await?
            .ok_or_else(|| ApiError::not_found("Content post not found."));
    }
    if post.status != "draft" {
        return Err(ApiError::conflict(
            "CONTENT_NOT_APPROVABLE",
            "Only draft posts can be approved.",
        ));
    }
    let now = now_iso();
    db::execute(
        db,
        "UPDATE content_posts SET status = 'approved', updated_at = ? \
         WHERE id = ? AND user_id = ? AND status = 'draft'",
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

struct GeneratedDraft {
    topic: String,
    content: String,
    rationale: String,
    model_provider: String,
    pillar: String,
    format: String,
    source_trend_id: Option<String>,
    source_trend_title: Option<String>,
}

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

async fn generate_draft_content(
    env: &Env,
    db: &EngineDatabase,
    schedule: &ContentSchedule,
    recent_posts: &[ContentPost],
    deadline_at: f64,
) -> ApiResult<GeneratedDraft> {
    let recent_topics = recent_posts
        .iter()
        .filter(|post| post.status != "skipped")
        .map(|post| post.topic.clone())
        .collect::<Vec<_>>();
    let recent_content = recent_posts
        .iter()
        .filter(|post| !post.content.trim().is_empty())
        .map(|post| post.content.clone())
        .take(8)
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
    let (mut topic, mut trend_description, trend_id, trend_title) =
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
    let pillar = pick_pillar(recent_posts);
    let format = pick_format(recent_posts, pillar);
    let pillar_number = PILLARS
        .iter()
        .position(|item| *item == pillar)
        .unwrap_or(0);
    let format_number = FORMATS
        .iter()
        .position(|item| *item == format)
        .unwrap_or(0);
    let mut pillar = pillar.to_string();
    let mut format = format.to_string();
    let mut varied = format!(
        "{}-{}",
        schedule.topic_focus.trim(),
        recent_posts.len()
    );
    if varied.trim() == "-0" || varied.len() < 3 {
        varied = format!("tech-{}", recent_posts.len());
    }
    let _ = (pillar_number, format_number);

    // Prefer AI-generated content, then fall back to deterministic templates.
    let mut generated: Option<GeneratedDraft> = None;
    match crate::ai::generate_tech_post(
        env,
        &schedule.language,
        &pillar,
        &format,
        &trend_title.clone().unwrap_or_else(|| topic.clone()),
        &trend_description,
        &schedule.topic_focus,
        &recent_topics
            .iter()
            .take(12)
            .cloned()
            .collect::<Vec<_>>(),
        &recent_content
            .iter()
            .take(4)
            .cloned()
            .collect::<Vec<_>>(),
        Some(deadline_at),
    )
    .await
    {
        Ok((content, ai_topic, rationale, provider)) => {
            let content = sanitize_content_text(&content);
            let topic_label = if ai_topic.trim().is_empty() || topic_recently_used(&ai_topic, &recent_topics) {
                topic.clone()
            } else {
                truncate_chars(ai_topic.trim(), 120)
            };
            if content.chars().count() >= 40
                && !is_duplicate_content(&content, &recent_content)
                && !is_hard_sell_content(&content)
            {
                generated = Some(GeneratedDraft {
                    topic: topic_label,
                    content,
                    rationale,
                    model_provider: provider,
                    pillar: pillar.clone(),
                    format: format.clone(),
                    source_trend_id: trend_id.clone(),
                    source_trend_title: trend_title.clone(),
                });
            }
        }
        Err(_) => {}
    }

    if generated.is_none() {
        let base_topic = topic.clone();
        let mut attempts = 0usize;
        loop {
            let variant_seed = recent_posts.len() + attempts;
            let candidate = fallback_content(
                &schedule.language,
                &pillar,
                &format,
                &base_topic,
                &trend_description,
                variant_seed,
            );
            if !is_duplicate_content(&candidate, &recent_content) || attempts >= 5 {
                let rationale = if schedule.language == "id" {
                    "Draft dari topik kurasi karena AI writer sedang tidak tersedia atau hasilnya belum valid."
                        .to_string()
                } else {
                    "Curated-topic draft because the AI writer was unavailable or returned an invalid draft."
                        .to_string()
                };
                generated = Some(GeneratedDraft {
                    topic: truncate_chars(&base_topic, 120),
                    content: candidate,
                    rationale,
                    model_provider: "demo-fallback".to_string(),
                    pillar: pillar.clone(),
                    format: format.clone(),
                    source_trend_id: trend_id.clone(),
                    source_trend_title: trend_title.clone(),
                });
                break;
            }
            attempts += 1;
            if attempts > 5 {
                // Rotate pillar and format to force a fresh angle.
                let next_pillar_index =
                    (PILLARS.iter().position(|item| *item == pillar).unwrap_or(0) + 1)
                        % PILLARS.len();
                pillar = PILLARS[next_pillar_index].to_string();
                format = FORMATS[(format_number + attempts) % FORMATS.len()].to_string();
            }
        }
    }
    let _ = (pillar_number, varied);
    generated.ok_or_else(|| ApiError::internal("Could not generate content draft."))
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
    let draft = generate_draft_content(env, db, schedule, &recent_posts, deadline_at).await?;
    let scheduled_for = date_iso_from_ms(scheduled_for_ms);
    let post = insert_post(
        db,
        &NewPostInput {
            user_id: &schedule.user_id,
            slot_key: &slot_key,
            scheduled_for: &scheduled_for,
            wib_date,
            wib_hour: hour,
            pillar: &draft.pillar,
            format: &draft.format,
            topic: &draft.topic,
            content: &draft.content,
            rationale: &draft.rationale,
            model_provider: &draft.model_provider,
            source_trend_id: draft.source_trend_id.as_deref(),
            source_trend_title: draft.source_trend_title.as_deref(),
            status: "draft",
        },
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
    let schedule = get_effective_schedule(db, user_id).await?;
    let recent_posts = list_posts(
        db,
        user_id,
        MAX_RECENT_POSTS_FOR_GENERATION,
        0,
        None,
    )
    .await?;
    let deadline = now_ms() + 35_000.0;
    let draft = generate_draft_content(env, db, &schedule, &recent_posts, deadline).await?;
    let now_ms_value = now_ms();
    let (wib_date, wib_hour) = wib_parts_from_ms(now_ms_value).unwrap_or_else(|| {
        (
            crate::api::wib_date_string_from_ms(now_ms_value),
            0,
        )
    });
    let slot_key = format!("manual|{}", new_id());
    let scheduled_for = now_iso();
    let post = insert_post(
        db,
        &NewPostInput {
            user_id,
            slot_key: &slot_key,
            scheduled_for: &scheduled_for,
            wib_date: &wib_date,
            wib_hour,
            pillar: &draft.pillar,
            format: &draft.format,
            topic: &draft.topic,
            content: &draft.content,
            rationale: &draft.rationale,
            model_provider: &draft.model_provider,
            source_trend_id: draft.source_trend_id.as_deref(),
            source_trend_title: draft.source_trend_title.as_deref(),
            status: "draft",
        },
    )
    .await?;
    record_event_safe(
        db,
        user_id,
        "content_draft_generated",
        "info",
        "Generated a manual tech content draft.",
        Some(&json!({ "postId": post.id, "trigger": "manual" })),
    )
    .await;
    get_post_view(db, user_id, &post.id)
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
        "('draft', 'approved', 'failed')"
    } else {
        "('draft', 'approved')"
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
        let remote_post_id = threads::publish_threads_text(
            &account.connection.provider_user_id,
            &account.access_token,
            text,
            Some(deadline),
        )
        .await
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
                 'skipped', ?, ?, ?) \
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
                let post = generate_post_for_slot(
                    env,
                    db,
                    schedule,
                    &wib_date,
                    hour,
                    index,
                    scheduled_ms,
                    deadline_at,
                )
                .await?;
                generated += 1;
                if now_ms_value >= scheduled_ms && schedule.auto_publish {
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
        if post.status == "draft" || post.status == "approved" {
            if now_ms_value >= scheduled_ms && now_ms_value <= catchup_end {
                let should_publish =
                    post.status == "approved" || (post.status == "draft" && schedule.auto_publish);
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
                     WHERE id = ? AND user_id = ? AND status IN ('draft', 'approved')",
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
    let deadline = started + 45_000.0;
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
        let user_deadline = deadline.min(now_ms() + 30_000.0);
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
    let deadline = now_ms() + 35_000.0;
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

    for post in posts {
        match post.status.as_str() {
            "published" => published_posts += 1,
            "draft" => draft_posts += 1,
            "approved" => scheduled_posts += 1,
            "failed" | "publishing" => failed_posts += 1,
            "deleted" => deleted_posts += 1,
            _ => {}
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

pub async fn get_dashboard(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Value> {
    let schedule = get_effective_schedule(db, user_id).await?;
    let posts = list_posts(db, user_id, 200, 0, None).await?;
    let insights = list_insights_for_user(db, user_id).await?;
    let slot_selection = select_slot_hours(&posts, &insights);
    let performance = compute_performance(&posts, &insights);
    let trend_snapshot = refresh_trends(
        env,
        db,
        user_id,
        &schedule.region,
        &schedule.language,
        false,
    )
    .await?;
    let recent_posts = posts.into_iter().take(60).collect::<Vec<_>>();
    let post_views = attach_insights(recent_posts, &insights);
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
        &["enabled", "autoPublish", "region", "language", "topicFocus"],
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
    let enabled = match object.get("enabled") {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(ApiError::validation("Enabled must be true or false.")),
    };
    let auto_publish = match object.get("autoPublish") {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            return Err(ApiError::validation(
                "Auto publish must be true or false.",
            ))
        }
    };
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
        None => "en".to_string(),
        Some(Value::String(value)) if value.trim() == "en" || value.trim() == "id" => {
            value.trim().to_string()
        }
        Some(_) => return Err(ApiError::validation("Choose English or Indonesian.")),
    };
    let topic_focus = match object.get("topicFocus") {
        None => String::new(),
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            if trimmed.chars().count() > 200 {
                return Err(ApiError::validation("Keep topic focus under 200 characters."));
            }
            trimmed.to_string()
        }
        Some(_) => return Err(ApiError::validation("Topic focus must be text.")),
    };
    Ok(ContentSettingsInput {
        enabled,
        auto_publish,
        region,
        language,
        topic_focus,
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
    fn slot_selection_uses_defaults_until_enough_samples() {
        let posts = vec![sample_post("a", 9), sample_post("b", 19)];
        let insights = vec![
            sample_insight("a", 1000, 10),
            sample_insight("b", 100, 1),
        ];
        let selection = select_slot_hours(&posts, &insights);
        assert_eq!(selection.hours, vec![9, 19]);
        assert_eq!(selection.source, "default");
        assert_eq!(selection.sample_size, 2);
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
    fn fallback_content_is_under_limit_and_not_hard_sell() {
        let long_description = "Dipakai buat bikin draft fungsi, baca error yang membingungkan, atau nulis test sebelum refactor di project yang sudah besar dan punya banyak kontributor.";
        for language in ["en", "id"] {
            for pillar in PILLARS {
                for format in FORMATS {
                    for variant in 0..3 {
                        let content = fallback_content(
                            language,
                            pillar,
                            format,
                            "API design",
                            long_description,
                            variant,
                        );
                        assert!(!content.is_empty());
                        assert!(content.chars().count() <= CONTENT_MAX_CHARS);
                        assert!(content.chars().count() >= 80);
                        assert!(!is_hard_sell_content(&content));
                        for banned in [
                            "Tips teknologi singkat",
                            "Quick tech tip on",
                            "Yang penting konsisten",
                            "Worth watching in tech",
                            "di era digital",
                        ] {
                            assert!(!content.to_lowercase().contains(&banned.to_lowercase()));
                        }
                        for line in content.lines() {
                            let trimmed = line.trim_start();
                            let numbered = trimmed
                                .split_once(['.', ')'])
                                .map(|(prefix, rest)| {
                                    !prefix.is_empty()
                                        && prefix.len() <= 2
                                        && prefix.chars().all(|ch| ch.is_ascii_digit())
                                        && (rest.is_empty() || rest.starts_with(char::is_whitespace))
                                })
                                .unwrap_or(false);
                            assert!(!numbered, "fallback should not number lines: {content}");
                            assert!(!trimmed.starts_with("- "), "fallback should not use dashes as bullets: {content}");
                            assert!(!trimmed.starts_with("* "), "fallback should not use asterisks as bullets: {content}");
                            assert!(!trimmed.starts_with("• "), "fallback should not use bullets: {content}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn fallback_content_uses_format_structure_and_curated_context() {
        let id_myth = fallback_content(
            "id",
            "tips",
            "myth_vs_fact",
            "Asisten AI buat coding",
            "Dipakai buat bikin draft fungsi, baca error yang membingungkan, atau nulis test sebelum refactor.",
            0,
        );
        assert!(id_myth.contains("Mitos:"));
        assert!(id_myth.contains("Faktanya:"));
        assert!(id_myth.contains("dipakai buat bikin draft fungsi"));

        let en_list = fallback_content(
            "en",
            "tools_workflow",
            "short_list",
            "Clean API design",
            "Clear docs, consistent field names, and predictable rate limits keep integrations from breaking easily.",
            0,
        );
        assert!(en_list.contains("keep every input in one place"));
        assert!(en_list.contains("automate the step that always repeats"));
        assert!(!en_list.contains("1."));
        assert!(!en_list.contains("2."));
        assert!(!en_list.contains("3."));
        assert!(!en_list.lines().any(|line| {
            let trimmed = line.trim_start();
            trimmed.starts_with("- ")
                || trimmed.starts_with("* ")
                || trimmed.starts_with("• ")
                || trimmed.starts_with(char::is_numeric)
        }));
        assert!(en_list.chars().count() > 300);
        assert!(!en_list.contains("Tips teknologi"));
    }

    #[test]
    fn sanitize_content_text_removes_numbering_and_bullets() {
        let cleaned = sanitize_content_text(
            "Coba ini:\r\n1. satu\r\n2) dua\r\n• tiga\r\n- empat\r\n\nlocal-first tetap ada",
        );
        assert_eq!(cleaned, "Coba ini:\nsatu\ndua\ntiga\nempat\n\nlocal-first tetap ada");
    }
}
