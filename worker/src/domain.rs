use chrono::{DateTime, NaiveDateTime, Utc};
use serde_json::{Map, Value};
use std::collections::HashSet;
use worker::Env;

use crate::models::{LeadAnalysis, LeadListItem, SearchResultItem, User};

pub const LEAD_STATUSES: [&str; 5] = [
    "New",
    "Qualified",
    "Contacted",
    "Converted",
    "Not Interested",
];
pub const LEAD_CATEGORIES: [&str; 8] = [
    "Website Development Needed",
    "Website Redesign Needed",
    "E-commerce Website Needed",
    "Web Application Needed",
    "Looking for Web Developer",
    "Goal Match",
    "General Business Discussion",
    "Not Relevant",
];
pub const PRIORITIES: [&str; 3] = ["High", "Medium", "Low"];
pub const SEARCH_POST_LANGUAGES: [&str; 3] = ["all", "id", "en"];
pub const SEARCH_SOURCES: [&str; 4] = ["demo", "threads", "ckelepel_threads", "threads_home_feed"];
pub const THREADS_COMMUNITY_IDS: [&str; 3] = [
    "18399895213044171",
    "18385410463067787",
    "18277495162083069",
];
pub const DEFAULT_OWNER_EMAIL: &str = "alfikriwork@gmail.com";

pub fn is_one_of(value: &str, allowed: &[&str]) -> bool {
    allowed.iter().any(|item| *item == value)
}

pub fn default_threads_community_ids() -> Vec<String> {
    THREADS_COMMUNITY_IDS
        .iter()
        .map(|value| value.to_string())
        .collect()
}

pub fn normalize_threads_community_ids(values: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if is_one_of(trimmed, &THREADS_COMMUNITY_IDS) && seen.insert(trimmed.to_string()) {
            normalized.push(trimmed.to_string());
        }
    }
    normalized
}

pub fn normalize_data_source(value: &str) -> Option<&'static str> {
    let key = value.trim().to_lowercase();
    match key.as_str() {
        "mock" | "demo" => Some("demo"),
        "threads_authorized_api" | "threads" => Some("threads"),
        "ckelepel_threads" | "ckpelel_threads" => Some("ckelepel_threads"),
        "threads_home_feed" | "threads_homefeed" | "home_feed" => Some("threads_home_feed"),
        "manual_import" | "manual" => Some("manual"),
        _ => None,
    }
}

pub fn normalize_search_source(value: &str) -> Option<&'static str> {
    let source = normalize_data_source(value)?;
    if source == "threads_home_feed" {
        return Some("ckelepel_threads");
    }
    if is_one_of(source, &["demo", "threads", "ckelepel_threads"]) {
        Some(source)
    } else {
        None
    }
}

pub fn is_owner(user: &User, _env: &Env) -> bool {
    user.email.trim().to_lowercase() == DEFAULT_OWNER_EMAIL
}

fn read_positive_int_clamped(
    env: &Env,
    key: &str,
    fallback: i64,
    min: i64,
    max: i64,
) -> i64 {
    let Some(value) = env
        .var(key)
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    else {
        return fallback;
    };
    if !value.chars().all(|ch| ch.is_ascii_digit()) {
        return fallback;
    }
    match value.parse::<i64>() {
        Ok(parsed) if parsed <= 9_007_199_254_740_991 => parsed.clamp(min, max),
        _ => fallback,
    }
}

pub fn search_max_keywords(env: &Env) -> i64 {
    read_positive_int_clamped(env, "SEARCH_MAX_KEYWORDS", 20, 1, 20)
}

pub fn search_max_results(env: &Env) -> i64 {
    read_positive_int_clamped(env, "SEARCH_MAX_RESULTS", 60, 1, 200)
}

pub fn normalize_email(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    if email.is_empty() || email.chars().count() > 254 {
        return None;
    }
    if email
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let mut parts = email.split('@');
    let local = parts.next()?;
    let domain = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if local.is_empty() || local.starts_with('.') || local.ends_with('.') || local.contains("..") {
        return None;
    }
    if domain.is_empty()
        || !domain.contains('.')
        || domain.starts_with('.')
        || domain.ends_with('.')
        || domain.contains("..")
    {
        return None;
    }
    if domain
        .split('.')
        .any(|label| label.is_empty() || label.starts_with('-') || label.ends_with('-'))
    {
        return None;
    }
    Some(email)
}

pub fn normalize_keywords(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut keywords = Vec::new();
    for item in raw {
        let keyword = item.trim().split_whitespace().collect::<Vec<_>>().join(" ");
        if keyword.is_empty() {
            continue;
        }
        let key = keyword.to_lowercase();
        if seen.insert(key) {
            keywords.push(keyword);
        }
    }
    keywords
}

pub fn is_valid_keyword_char(c: char) -> bool {
    c.is_alphanumeric()
        || matches!(
            c,
            ' ' | '\'' | '&' | '.' | ',' | '+' | '-' | '#' | '@' | '_' | '/' | '(' | ')'
        )
        || ('\u{0300}'..='\u{036F}').contains(&c)
}

pub fn is_valid_keyword(value: &str) -> bool {
    let trimmed = value.trim();
    let count = trimmed.chars().count();
    (2..=100).contains(&count) && trimmed.chars().all(is_valid_keyword_char)
}

pub fn coerce_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(number) => {
            if let Some(v) = number.as_i64() {
                return Some(v);
            }
            number.as_f64().and_then(|v| {
                if v.is_finite() && v.fract() == 0.0 && v >= i64::MIN as f64 && v <= i64::MAX as f64 {
                    Some(v as i64)
                } else {
                    None
                }
            })
        }
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return Some(0);
            }
            trimmed.parse::<i64>().ok().or_else(|| {
                trimmed.parse::<f64>().ok().and_then(|v| {
                    if v.is_finite() && v.fract() == 0.0 {
                        Some(v as i64)
                    } else {
                        None
                    }
                })
            })
        }
        Value::Bool(flag) => Some(if *flag { 1 } else { 0 }),
        Value::Null => Some(0),
        _ => None,
    }
}

pub fn unsupported_keys_message(keys: &[&str]) -> String {
    format!("Unrecognized key(s) in object: {}", keys.join(", "))
}

pub fn find_unknown_keys(object: &Map<String, Value>, allowed: &[&str]) -> Vec<String> {
    object
        .keys()
        .filter(|key| !allowed.iter().any(|allowed| allowed == key))
        .cloned()
        .collect()
}

pub fn parse_published_time(value: &str) -> Option<i64> {
    if let Ok(parsed) = DateTime::parse_from_rfc3339(value) {
        return Some(parsed.timestamp_millis());
    }
    if let Ok(parsed) = NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f") {
        return Some(parsed.and_utc().timestamp_millis());
    }
    if let Ok(date) = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        return Some(date.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis());
    }
    None
}

pub fn sort_by_published_at_desc<F>(items: &mut [SearchResultItem], published_at: F)
where
    F: Fn(&SearchResultItem) -> Option<&str>,
{
    let times: Vec<Option<i64>> = items
        .iter()
        .map(|item| published_at(item).and_then(parse_published_time))
        .collect();
    let mut indices: Vec<usize> = (0..items.len()).collect();
    indices.sort_by(|a, b| {
        let ta = times[*a];
        let tb = times[*b];
        match (ta, tb) {
            (Some(va), Some(vb)) if va != vb => vb.cmp(&va),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            _ => a.cmp(b),
        }
    });
    let mut slots: Vec<Option<SearchResultItem>> = items.iter().cloned().map(Some).collect();
    for (target, source) in indices.into_iter().enumerate() {
        items[target] = slots[source].take().expect("unique source index");
    }
}

pub struct LeadFilters<'a> {
    pub status: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub category: Option<&'a str>,
    pub source: Option<&'a str>,
    pub query: Option<&'a str>,
}

pub fn apply_lead_filters(items: Vec<LeadListItem>, filters: &LeadFilters<'_>) -> Vec<LeadListItem> {
    let query = filters
        .query
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    items
        .into_iter()
        .filter(|item| {
            if let Some(status) = filters.status {
                if item.lead.status != status {
                    return false;
                }
            }
            if let Some(priority) = filters.priority {
                if item.analysis.priority != priority {
                    return false;
                }
            }
            if let Some(category) = filters.category {
                if item.analysis.classification != category {
                    return false;
                }
            }
            if let Some(source) = filters.source {
                if item.post.source != source {
                    return false;
                }
            }
            if let Some(query) = &query {
                let requirements = item
                    .analysis
                    .requirements
                    .as_array()
                    .map(|values| {
                        values
                            .iter()
                            .filter_map(|v| v.as_str())
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .unwrap_or_default();
                let haystack = format!(
                    "{} {} {} {} {} {} {}",
                    item.post.content,
                    item.post.author_identifier.clone().unwrap_or_default(),
                    item.lead.notes,
                    item.analysis.classification,
                    item.analysis.intent,
                    item.analysis.explanation,
                    requirements
                )
                .to_lowercase();
                if !haystack.contains(query) {
                    return false;
                }
            }
            true
        })
        .collect()
}

#[derive(Default)]
pub struct AnalysisMetrics {
    pub total: i64,
    pub completed: i64,
    pub failed: i64,
    pub pending: i64,
    pub running: i64,
    pub skipped: i64,
    pub attempts: i64,
    pub rate_limited: i64,
    pub heuristic: i64,
}

impl AnalysisMetrics {
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "total": self.total,
            "completed": self.completed,
            "failed": self.failed,
            "pending": self.pending,
            "running": self.running,
            "skipped": self.skipped,
            "attempts": self.attempts,
            "rateLimited": self.rate_limited,
            "heuristic": self.heuristic,
        })
    }
}

pub fn summarize_search_analysis(items: &[SearchResultItem]) -> AnalysisMetrics {
    let mut metrics = AnalysisMetrics::default();
    for item in items {
        metrics.total += 1;
        let status = if !item.analysis_status.is_empty() {
            item.analysis_status.as_str()
        } else if item.analysis.is_some() {
            "completed"
        } else if item.analysis_error.is_some() {
            "failed"
        } else {
            "pending"
        };
        match status {
            "completed" => metrics.completed += 1,
            "failed" => metrics.failed += 1,
            "running" => metrics.running += 1,
            "skipped" => metrics.skipped += 1,
            _ => metrics.pending += 1,
        }
        metrics.attempts += item.analysis_attempts;
        if item.analysis_error_code.as_deref() == Some("AI_RATE_LIMIT") {
            metrics.rate_limited += 1;
        }
        if item
            .analysis
            .as_ref()
            .map(|analysis| analysis.model_provider == "demo-heuristic")
            .unwrap_or(false)
        {
            metrics.heuristic += 1;
        }
    }
    metrics
}

pub fn clamp_score(value: i64) -> i64 {
    value.clamp(0, 100)
}

pub fn analysis_matches_filters(analysis: &LeadAnalysis) -> bool {
    !analysis.id.is_empty()
}

pub fn current_timestamp_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
