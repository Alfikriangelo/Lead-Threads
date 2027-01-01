//! AI Content Intelligence pipeline (PRD v1.0).
//!
//! Three logical AI components run in sequence:
//! Content Strategist (topic analysis -> angles -> brief), Content Writer
//! (hooks + draft + revisions), and Content Reviewer (weighted quality score,
//! issue feedback, automatic revision loop). Prompts live in `ai.rs`; this
//! module owns structured validation, pure scoring/duplicate logic, and the
//! generation-run / brief / review persistence.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::ai::{self, AiCallMeta, AiError, AiTokenUsage};
use crate::api::{new_id, now_iso, ApiError, ApiResult};
use crate::observability::{record_event_safe, raise_alert_safe, AlertInput};

pub const CONTENT_PROMPT_VERSION: &str = "v1.0";
pub const QUALITY_PUBLISH_THRESHOLD: f64 = 80.0;
pub const QUALITY_NEEDS_IMPROVEMENT: f64 = 70.0;
pub const MAX_AUTOMATIC_REVISIONS: i64 = 2;
pub const DEFAULT_MAX_CHARACTERS: i64 = 500;
const STALE_GENERATION_MINUTES: i64 = 10;

pub const PILLARS: [&str; 8] = [
    "educational",
    "opinion",
    "storytelling",
    "tech_insights",
    "problem_solution",
    "practical_tips",
    "discussion",
    "project_showcase",
];
pub const FORMATS: [&str; 9] = [
    "short_insight",
    "mini_tutorial",
    "problem_solution",
    "personal_observation",
    "comparison",
    "listicle",
    "question_discussion",
    "story_based",
    "lessons_learned",
];
pub const HOOK_TYPES: [&str; 7] = [
    "question",
    "problem",
    "observation",
    "contrarian",
    "curiosity",
    "experience",
    "direct_statement",
];
pub const ANGLE_TYPES: [&str; 7] = [
    "problem",
    "opinion",
    "educational",
    "experience",
    "comparison",
    "observation",
    "contrarian",
];
pub const BLOCKING_ISSUE_TYPES: [&str; 7] = [
    "topic_mismatch",
    "unsupported_claim",
    "hard_sell",
    "forced_cta",
    "over_limit",
    "invented_experience",
    "invented_statistic",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TopicAnalysis {
    pub topic: String,
    pub category: String,
    pub context: String,
    pub target_audience: Vec<String>,
    pub pain_points: Vec<String>,
    pub content_opportunities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContentAngle {
    pub angle_type: String,
    pub angle: String,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HookOption {
    pub hook_type: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WriterOutput {
    pub hooks: Vec<HookOption>,
    pub hook: String,
    pub hook_type: String,
    pub content: String,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WriterRevision {
    pub hook: Option<String>,
    pub hook_type: Option<String>,
    pub content: String,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReviewMetrics {
    pub coherence: i64,
    pub relevance: i64,
    pub naturalness: i64,
    pub readability: i64,
    pub originality: i64,
    pub accuracy: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReviewIssue {
    pub issue_type: String,
    pub metric: String,
    pub reason: String,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerOutput {
    pub metrics: ReviewMetrics,
    pub issues: Vec<ReviewIssue>,
    pub summary: String,
    pub reviewer_publishable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentBrief {
    pub topic: String,
    pub category: String,
    pub audience: String,
    pub pillar: String,
    pub format: String,
    pub angle: String,
    pub angle_type: String,
    pub pain_point: String,
    pub objective: String,
    pub key_message: String,
    pub tone: String,
    pub technical_depth: String,
    pub cta: String,
    pub max_characters: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentReview {
    pub id: String,
    pub content_post_id: Option<String>,
    pub review_round: i64,
    pub coherence_score: i64,
    pub relevance_score: i64,
    pub naturalness_score: i64,
    pub readability_score: i64,
    pub originality_score: i64,
    pub accuracy_score: i64,
    pub quality_score: f64,
    pub quality_tier: String,
    pub is_publishable: bool,
    pub summary: String,
    pub issues: Vec<ReviewIssue>,
    pub model_provider: String,
    pub model_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateMatch {
    pub post_id: String,
    pub topic: String,
    pub similarity: f64,
    pub method: String,
    pub reason: String,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineResult {
    pub generation_id: String,
    pub brief_id: String,
    pub topic: String,
    pub topic_analysis: TopicAnalysis,
    pub angles: Vec<ContentAngle>,
    pub selected_angle: ContentAngle,
    pub brief: ContentBrief,
    pub hooks: Vec<HookOption>,
    pub hook: String,
    pub hook_type: String,
    pub content: String,
    pub rationale: String,
    pub quality_score: f64,
    pub quality_tier: String,
    pub is_publishable: bool,
    pub revision_count: i64,
    pub duplicates: Vec<DuplicateMatch>,
    pub reviews: Vec<ContentReview>,
    pub model_provider: String,
    pub model_name: String,
    pub prompt_version: String,
    pub status: String,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub estimated_cost_usd: f64,
}

#[derive(Debug, Clone, Default)]
pub struct AudienceContext {
    pub language: String,
    pub tone: String,
    pub writing_style: String,
    pub technical_depth: String,
    pub max_characters: i64,
    pub primary_audience: String,
    pub secondary_audience: String,
    pub writing_personality: String,
    pub topic_focus: String,
}

impl AudienceContext {
    pub fn language_name(&self) -> &'static str {
        if self.language == "id" {
            "Indonesian (Bahasa Indonesia)"
        } else {
            "English"
        }
    }

    pub fn audience_summary(&self) -> String {
        let mut parts = Vec::new();
        if !self.primary_audience.trim().is_empty() {
            parts.push(format!("Primary audience: {}", self.primary_audience.trim()));
        }
        if !self.secondary_audience.trim().is_empty() {
            parts.push(format!("Secondary audience: {}", self.secondary_audience.trim()));
        }
        parts.join("; ")
    }
}

#[derive(Debug, Clone, Default)]
pub struct GenerationOptions {
    pub topic: String,
    pub description: String,
    pub trend_id: Option<String>,
    pub trend_title: Option<String>,
    pub requested_angle: Option<String>,
    pub requested_pillar: Option<String>,
    pub requested_format: Option<String>,
    pub exclude_post_id: Option<String>,
    pub avoid_angles: Vec<String>,
    pub avoid_angle_types: Vec<String>,
    pub allow_reused_topic: bool,
    pub trigger: String,
    pub slot_key: Option<String>,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationRecord {
    pub id: String,
    pub user_id: String,
    pub request_id: String,
    pub status: String,
    pub stage: String,
    pub content_post_id: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

// ---------------------------------------------------------------------------
// Pure validation / normalization helpers
// ---------------------------------------------------------------------------

fn slugify(value: &str) -> String {
    let mut out = String::new();
    let mut last_sep = false;
    for ch in value.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_sep = false;
        } else if !last_sep && !out.is_empty() {
            out.push('_');
            last_sep = true;
        }
    }
    out.trim_matches('_').to_string()
}

pub fn normalize_pillar(value: &str) -> Option<&'static str> {
    let slug = slugify(value);
    if let Some(found) = PILLARS.iter().find(|item| **item == slug) {
        return Some(*found);
    }
    let mapped = match slug.as_str() {
        "tips" | "tip" | "tips_tricks" | "tutorial" => "practical_tips",
        "explainer" | "education" | "educational_content" => "educational",
        "tools_workflow" | "tools" | "workflow" | "tool_workflow" => "practical_tips",
        "light_opinion" | "opinion_piece" => "opinion",
        "tech_update" | "tech_insight" | "tech_news" | "news" => "tech_insights",
        "problem_solution" | "problemsolution" | "problem" => "problem_solution",
        "story" | "storytelling_content" => "storytelling",
        "project" | "showcase" | "project_show" => "project_showcase",
        _ => return None,
    };
    Some(mapped)
}

pub fn normalize_format(value: &str) -> Option<&'static str> {
    let slug = slugify(value);
    if let Some(found) = FORMATS.iter().find(|item| **item == slug) {
        return Some(*found);
    }
    let mapped = match slug.as_str() {
        "short_list" | "one_liner" | "short_post" | "insight" => "short_insight",
        "how_to" | "tutorial" | "mini_tutorial" => "mini_tutorial",
        "myth_vs_fact" | "myth_fact" | "versus" | "problem_and_solution" => {
            if slug == "problem_and_solution" || slug == "problem_solution" {
                "problem_solution"
            } else {
                "comparison"
            }
        }
        "question" | "question_based" | "question_based_discussion" | "discussion" => {
            "question_discussion"
        }
        "personal_observation" | "observation" => "personal_observation",
        "story" | "story_based_content" => "story_based",
        "lesson" | "lessons" | "lessons_learned_content" => "lessons_learned",
        "list" | "listicle_content" => "listicle",
        _ => return None,
    };
    Some(mapped)
}

pub fn normalize_angle_type(value: &str) -> Option<&'static str> {
    let slug = slugify(value);
    if let Some(found) = ANGLE_TYPES.iter().find(|item| **item == slug) {
        return Some(*found);
    }
    let mapped = match slug.as_str() {
        "problem_based" | "pain_point" => "problem",
        "opinion_based" | "perspective" => "opinion",
        "educational" | "education" | "explainer" => "educational",
        "experience_based" | "story" | "personal" => "experience",
        "comparison_based" | "versus" => "comparison",
        "observation_based" | "insight" => "observation",
        "contrarian_based" | "contrarian_view" => "contrarian",
        _ => return None,
    };
    Some(mapped)
}

pub fn normalize_hook_type(value: &str) -> Option<&'static str> {
    let slug = slugify(value);
    if let Some(found) = HOOK_TYPES.iter().find(|item| **item == slug) {
        return Some(*found);
    }
    let mapped = match slug.as_str() {
        "question_hook" | "question_based" => "question",
        "problem_hook" | "problem_based" | "pain_point" => "problem",
        "observation_hook" | "observation_based" => "observation",
        "contrarian_hook" | "contrarian_view" => "contrarian",
        "curiosity_hook" | "curiosity_gap" => "curiosity",
        "experience_hook" | "experience_based" | "personal_experience" => "experience",
        "direct_statement_hook" | "direct" | "statement" => "direct_statement",
        _ => return None,
    };
    Some(mapped)
}

pub fn validate_content_brief(brief: &ContentBrief) -> Result<(), String> {
    let required = [
        ("topic", brief.topic.as_str()),
        ("audience", brief.audience.as_str()),
        ("pillar", brief.pillar.as_str()),
        ("format", brief.format.as_str()),
        ("angle", brief.angle.as_str()),
        ("pain_point", brief.pain_point.as_str()),
        ("objective", brief.objective.as_str()),
        ("key_message", brief.key_message.as_str()),
        ("tone", brief.tone.as_str()),
        ("technical_depth", brief.technical_depth.as_str()),
        ("cta", brief.cta.as_str()),
    ];
    for (name, value) in required {
        if value.trim().is_empty() {
            return Err(format!("Content brief is missing {name}."));
        }
    }
    if normalize_pillar(&brief.pillar).is_none() {
        return Err("Content brief has an invalid content pillar.".to_string());
    }
    if normalize_format(&brief.format).is_none() {
        return Err("Content brief has an invalid content format.".to_string());
    }
    if !["beginner", "intermediate", "advanced"].contains(&brief.technical_depth.as_str()) {
        return Err("Content brief has an invalid technical depth.".to_string());
    }
    if !(120..=500).contains(&brief.max_characters) {
        return Err("Content brief max characters must be between 120 and 500.".to_string());
    }
    if brief.key_message.chars().count() < 12 {
        return Err("Content brief key message is too short.".to_string());
    }
    if normalize_text(&brief.key_message) == normalize_text(&brief.topic) {
        return Err("Content brief key message repeats the topic instead of adding a message.".to_string());
    }
    // Lightweight logical link check: the key message or angle should share at
    // least one meaningful token with the topic/pain point. Very short topics
    // (single words) skip the token requirement and rely on the reviewer.
    let topic_tokens = content_tokens(&format!(
        "{} {} {}",
        brief.topic, brief.pain_point, brief.angle
    ));
    let message_tokens = content_tokens(&brief.key_message);
    if topic_tokens.len() >= 2
        && !message_tokens.is_empty()
        && topic_tokens.is_disjoint(&message_tokens)
    {
        // Allow Indonesian/English morphological differences by checking
        // substring overlap on token prefixes of length >= 4.
        let linked = topic_tokens.iter().any(|left| {
            message_tokens.iter().any(|right| {
                let a: String = left.chars().take(4).collect();
                let b: String = right.chars().take(4).collect();
                a.len() >= 4 && a == b
            })
        });
        if !linked {
            return Err(
                "Content brief key message is not logically linked to the topic/angle."
                    .to_string(),
            );
        }
    }
    Ok(())
}

pub fn weighted_quality_score(metrics: &ReviewMetrics) -> f64 {
    let clamp = |value: i64| value.clamp(0, 100) as f64;
    clamp(metrics.coherence) * 0.25
        + clamp(metrics.relevance) * 0.20
        + clamp(metrics.naturalness) * 0.20
        + clamp(metrics.readability) * 0.15
        + clamp(metrics.originality) * 0.10
        + clamp(metrics.accuracy) * 0.10
}

pub fn quality_tier(score: f64) -> &'static str {
    if score >= 90.0 {
        "excellent"
    } else if score >= 80.0 {
        "good"
    } else if score >= 70.0 {
        "needs_improvement"
    } else {
        "poor"
    }
}

pub fn normalize_text(value: &str) -> String {
    value
        .split(|ch: char| !ch.is_alphanumeric())
        .map(|part| part.to_lowercase())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn content_tokens(value: &str) -> HashSet<String> {
    value
        .split(|ch: char| !ch.is_alphanumeric())
        .map(|part| part.to_lowercase())
        .filter(|part| part.chars().count() >= 3)
        .collect()
}

pub fn token_similarity(left: &str, right: &str) -> f64 {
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

fn char_trigram_counts(value: &str) -> Vec<u32> {
    let normalized: String = normalize_text(value).chars().filter(|ch| !ch.is_whitespace()).collect();
    let chars: Vec<char> = normalized.chars().collect();
    let mut counts = vec![0u32; 26 * 26 * 26];
    if chars.len() < 3 {
        return counts;
    }
    for window in chars.windows(3) {
        let a = window[0] as usize;
        let b = window[1] as usize;
        let c = window[2] as usize;
        if a < 128 && b < 128 && c < 128 {
            let idx = (a % 26) * 26 * 26 + (b % 26) * 26 + (c % 26);
            counts[idx] = counts[idx].saturating_add(1);
        }
    }
    counts
}

/// Character-trigram cosine similarity. Used as a lightweight semantic-ish
/// check that still catches paraphrased/reordered text, not only exact tokens.
pub fn ngram_cosine_similarity(left: &str, right: &str) -> f64 {
    let a = char_trigram_counts(left);
    let b = char_trigram_counts(right);
    let mut dot = 0.0f64;
    let mut norm_a = 0.0f64;
    let mut norm_b = 0.0f64;
    for index in 0..a.len() {
        let x = a[index] as f64;
        let y = b[index] as f64;
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    if norm_a <= 0.0 || norm_b <= 0.0 {
        0.0
    } else {
        dot / (norm_a.sqrt() * norm_b.sqrt())
    }
}

fn first_opening(value: &str) -> String {
    value
        .trim()
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .chars()
        .take(180)
        .collect()
}

/// Detects duplicate / near-duplicate content across published posts, drafts,
/// and previously generated content. Never deletes or blocks persistence.
pub fn detect_duplicates(
    candidate_content: &str,
    candidate_topic: &str,
    candidate_angle: &str,
    candidate_angle_type: &str,
    recent: &[(String, String, String, String, String, String, String)],
    exclude_post_id: Option<&str>,
) -> Vec<DuplicateMatch> {
    // Tuple: (id, topic, content, pillar, format, angle, angle_type)
    let mut matches = Vec::new();
    let normalized_candidate = normalize_text(candidate_content);
    let candidate_opening = first_opening(candidate_content);
    for (id, topic, content, _pillar, _format, angle, angle_type) in recent {
        if exclude_post_id.map(|skip| skip == id).unwrap_or(false) {
            continue;
        }
        let mut best_similarity = 0.0f64;
        let mut best_method = "";
        let mut best_reason = String::new();
        let normalized_existing = normalize_text(content);
        if !normalized_candidate.is_empty() && normalized_candidate == normalized_existing {
            best_similarity = 1.0;
            best_method = "text_similarity";
            best_reason = "Exact same post text as an existing post.".to_string();
        }
        if best_method.is_empty() {
            let text_score = token_similarity(candidate_content, content);
            if text_score >= 0.66 {
                best_similarity = text_score;
                best_method = "text_similarity";
                best_reason = format!("Shares {:.0}% of wording with an existing post.", text_score * 100.0);
            }
            let semantic_score = ngram_cosine_similarity(candidate_content, content);
            if semantic_score >= 0.58 && semantic_score > best_similarity {
                best_similarity = semantic_score;
                best_method = "semantic_similarity";
                best_reason = format!(
                    "Phrasing is {:.0}% similar in character pattern to an existing post.",
                    semantic_score * 100.0
                );
            }
            let existing_opening = first_opening(content);
            let opening_score = if candidate_opening.is_empty() || existing_opening.is_empty() {
                0.0
            } else {
                token_similarity(&candidate_opening, &existing_opening)
                    .max(ngram_cosine_similarity(&candidate_opening, &existing_opening))
            };
            if opening_score >= 0.60 && opening_score > best_similarity {
                best_similarity = opening_score;
                best_method = "repeated_opening";
                best_reason = format!(
                    "Opening line is {:.0}% similar to an earlier post's opening.",
                    opening_score * 100.0
                );
            }
            let angle_text = format!("{candidate_topic} {candidate_angle}");
            let existing_angle_text = format!("{topic} {angle}");
            let angle_score = token_similarity(&angle_text, &existing_angle_text)
                .max(ngram_cosine_similarity(&angle_text, &existing_angle_text) * 0.9);
            let same_type = !candidate_angle_type.is_empty()
                && candidate_angle_type == angle_type
                && !candidate_topic.trim().is_empty()
                && token_similarity(candidate_topic, topic) >= 0.35;
            if (angle_score >= 0.58 || same_type) && angle_score.max(0.6) > best_similarity {
                best_similarity = angle_score.max(if same_type { 0.6 } else { 0.0 });
                best_method = "similar_angle";
                best_reason = if same_type {
                    "Uses the same angle type on a very similar topic.".to_string()
                } else {
                    format!("Topic and angle are {:.0}% similar to an existing post.", angle_score * 100.0)
                };
            }
        }
        if !best_method.is_empty() {
            let excerpt: String = content.chars().take(140).collect();
            matches.push(DuplicateMatch {
                post_id: id.clone(),
                topic: topic.clone(),
                similarity: (best_similarity * 100.0).round() / 100.0,
                method: best_method.to_string(),
                reason: best_reason,
                excerpt,
            });
        }
    }
    matches.sort_by(|a, b| {
        b.similarity
            .partial_cmp(&a.similarity)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.post_id.cmp(&b.post_id))
    });
    matches.truncate(5);
    matches
}

pub fn has_high_duplicate(matches: &[DuplicateMatch]) -> bool {
    matches.iter().any(|item| item.similarity >= 0.75)
}

pub fn choose_angle(
    angles: &[ContentAngle],
    recent_angles: &[String],
    recent_angle_types: &[String],
    requested_angle: Option<&str>,
) -> ContentAngle {
    if let Some(requested) = requested_angle.map(str::trim).filter(|value| !value.is_empty()) {
        let lower = requested.to_lowercase();
        if let Some(found) = angles.iter().find(|angle| {
            angle.angle.to_lowercase() == lower
                || angle.angle_type.to_lowercase() == lower
                || angle
                    .angle
                    .to_lowercase()
                    .contains(&lower)
        }) {
            return found.clone();
        }
    }
    let mut type_counts: HashMap<&str, i64> = HashMap::new();
    for angle_type in recent_angle_types {
        *type_counts.entry(angle_type.as_str()).or_insert(0) += 1;
    }
    let mut best_index = 0usize;
    let mut best_key = (f64::MAX, i64::MAX, 0usize);
    for (index, angle) in angles.iter().enumerate() {
        let max_similarity = recent_angles
            .iter()
            .map(|existing| {
                token_similarity(&angle.angle, existing)
                    .max(ngram_cosine_similarity(&angle.angle, existing) * 0.9)
            })
            .fold(0.0f64, f64::max);
        let type_count = *type_counts.get(angle.angle_type.as_str()).unwrap_or(&0);
        let key = (max_similarity, type_count, index);
        if key < best_key {
            best_key = key;
            best_index = index;
        }
    }
    angles
        .get(best_index)
        .cloned()
        .unwrap_or_else(|| ContentAngle {
            angle_type: "problem".to_string(),
            angle: "A practical angle".to_string(),
            rationale: String::new(),
        })
}

pub fn content_needs_revision(
    review: &ContentReview,
    duplicates: &[DuplicateMatch],
    duplicate_detection: bool,
) -> bool {
    if !review.is_publishable || review.quality_score < QUALITY_PUBLISH_THRESHOLD {
        return true;
    }
    if duplicates
        .first()
        .map(|item| item.similarity >= 0.66)
        .unwrap_or(false)
        && duplicate_detection
    {
        return true;
    }
    false
}

pub fn augment_review_issues(
    mut issues: Vec<ReviewIssue>,
    content: &str,
    brief: &ContentBrief,
    hard_sell: bool,
) -> Vec<ReviewIssue> {
    let char_count = content.chars().count();
    if char_count > brief.max_characters as usize {
        issues.push(ReviewIssue {
            issue_type: "over_limit".to_string(),
            metric: "readability".to_string(),
            reason: format!(
                "Post has {char_count} characters, above the {} character limit.",
                brief.max_characters
            ),
            recommendation: "Tighten the post so it fits within the limit.".to_string(),
        });
    }
    if char_count < 60 {
        issues.push(ReviewIssue {
            issue_type: "too_short".to_string(),
            metric: "relevance".to_string(),
            reason: "Post is too short to deliver the key message.".to_string(),
            recommendation: "Add one concrete detail or example from the brief.".to_string(),
        });
    }
    if hard_sell {
        issues.push(ReviewIssue {
            issue_type: "hard_sell".to_string(),
            metric: "naturalness".to_string(),
            reason: "Post contains hard-selling or service-promotion wording.".to_string(),
            recommendation: "Remove offers, DMs, portfolios, or service promotion.".to_string(),
        });
    }
    if has_repetitive_sentences(content) {
        issues.push(ReviewIssue {
            issue_type: "repetition".to_string(),
            metric: "readability".to_string(),
            reason: "Some sentences repeat the same wording or idea.".to_string(),
            recommendation: "Keep one clear sentence per idea and vary the phrasing.".to_string(),
        });
    }
    let mut seen = HashSet::new();
    issues.retain(|issue| {
        let key = format!("{}:{}", issue.issue_type, normalize_text(&issue.reason));
        seen.insert(key)
    });
    issues.truncate(12);
    issues
}

fn has_repetitive_sentences(content: &str) -> bool {
    let sentences: Vec<&str> = content
        .split(|ch: char| matches!(ch, '.' | '!' | '?' | '\n'))
        .map(str::trim)
        .filter(|sentence| sentence.chars().count() >= 24)
        .collect();
    for (index, left) in sentences.iter().enumerate() {
        for right in sentences.iter().skip(index + 1) {
            let similarity = token_similarity(left, right)
                .max(ngram_cosine_similarity(left, right) * 0.92);
            if similarity >= 0.70 {
                return true;
            }
        }
    }
    false
}

pub fn review_is_publishable(
    score: f64,
    reviewer_publishable: bool,
    issues: &[ReviewIssue],
) -> bool {
    if !reviewer_publishable || score < QUALITY_PUBLISH_THRESHOLD {
        return false;
    }
    !issues.iter().any(|issue| {
        BLOCKING_ISSUE_TYPES.contains(&issue.issue_type.as_str())
            || issue.issue_type == "too_short"
    })
}

pub fn build_review_from_reviewer(
    round: i64,
    reviewer: &ReviewerOutput,
    content: &str,
    brief: &ContentBrief,
    hard_sell: bool,
    model_provider: &str,
    model_name: &str,
) -> ContentReview {
    let metrics = &reviewer.metrics;
    let score = (weighted_quality_score(metrics) * 10.0).round() / 10.0;
    let issues = augment_review_issues(reviewer.issues.clone(), content, brief, hard_sell);
    let publishable = review_is_publishable(score, reviewer.reviewer_publishable, &issues);
    let tier = quality_tier(score).to_string();
    let summary = if reviewer.summary.trim().is_empty() {
        if publishable {
            "Content meets the quality bar.".to_string()
        } else {
            "Content needs revision before approval.".to_string()
        }
    } else {
        reviewer.summary.trim().chars().take(500).collect()
    };
    ContentReview {
        id: new_id(),
        content_post_id: None,
        review_round: round,
        coherence_score: metrics.coherence,
        relevance_score: metrics.relevance,
        naturalness_score: metrics.naturalness,
        readability_score: metrics.readability,
        originality_score: metrics.originality,
        accuracy_score: metrics.accuracy,
        quality_score: score,
        quality_tier: tier,
        is_publishable: publishable,
        summary,
        issues,
        model_provider: model_provider.to_string(),
        model_name: model_name.to_string(),
        created_at: now_iso(),
    }
}

// ---------------------------------------------------------------------------
// Persistence helpers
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

fn js_num(value: f64) -> JsValue {
    JsValue::from_f64(value)
}

fn iso_cutoff(minutes: i64) -> String {
    let now = crate::api::now_ms();
    crate::api::iso_from_ms(now - (minutes as f64) * 60_000.0).unwrap_or_else(now_iso)
}

async fn cleanup_stale_runs(db: &EngineDatabase, user_id: &str) {
    let cutoff = iso_cutoff(STALE_GENERATION_MINUTES);
    let now = now_iso();
    let _ = crate::db::execute(
        db,
        "UPDATE content_generations SET status = 'failed', stage = 'stale', \
         error_code = 'STALE_GENERATION', \
         error_message = 'Generation did not finish and was marked failed; start a new run.', \
         updated_at = ? WHERE user_id = ? AND status = 'running' AND updated_at < ?",
        &[js_str(&now), js_str(user_id), js_str(&cutoff)],
    )
    .await;
}

pub async fn find_generation_by_request(
    db: &EngineDatabase,
    user_id: &str,
    request_id: &str,
) -> ApiResult<Option<GenerationRecord>> {
    crate::db::query_first(
        db,
        "SELECT id, user_id AS userId, request_id AS requestId, status, stage, \
         content_post_id AS contentPostId, error_code AS errorCode, \
         error_message AS errorMessage FROM content_generations \
         WHERE user_id = ? AND request_id = ? LIMIT 1",
        &[js_str(user_id), js_str(request_id)],
    )
    .await
}

/// Returns the current persisted stage/status of a generation request for the
/// owning user so the UI can show progress without trusting client state.
pub async fn get_generation_status(
    db: &EngineDatabase,
    user_id: &str,
    request_id: &str,
) -> ApiResult<Option<GenerationRecord>> {
    find_generation_by_request(db, user_id, request_id).await
}

async fn start_generation_run(
    db: &EngineDatabase,
    user_id: &str,
    request_id: &str,
    options: &GenerationOptions,
) -> ApiResult<String> {
    cleanup_stale_runs(db, user_id).await;
    let existing = find_generation_by_request(db, user_id, request_id).await?;
    let running: Option<GenerationRecord> = crate::db::query_first(
        db,
        "SELECT id, user_id AS userId, request_id AS requestId, status, stage, \
         content_post_id AS contentPostId, error_code AS errorCode, \
         error_message AS errorMessage FROM content_generations \
         WHERE user_id = ? AND status = 'running' LIMIT 1",
        &[js_str(user_id)],
    )
    .await?;
    if let Some(run) = running {
        if existing.as_ref().map(|item| item.id.as_str()) != Some(run.id.as_str()) {
            return Err(ApiError::conflict(
                "CONTENT_GENERATION_IN_PROGRESS",
                "Another AI content generation is already running. Wait for it to finish and try again.",
            ));
        }
    }
    let now = now_iso();
    let id = if let Some(row) = existing {
        if row.status == "running" {
            return Err(ApiError::conflict(
                "CONTENT_GENERATION_IN_PROGRESS",
                "This content generation request is already running.",
            ));
        }
        if row.status == "completed" && row.content_post_id.is_some() {
            return Err(ApiError::conflict(
                "CONTENT_REQUEST_DUPLICATE",
                "This content generation request was already completed.",
            ));
        }
        crate::db::execute(
            db,
            "UPDATE content_generations SET status = 'running', stage = 'topic_analysis', \
             trigger = ?, slot_key = ?, topic_input = ?, topic_analysis = '', angles = '[]', \
             selected_angle = '', brief = '', draft = '', review = '', content_post_id = NULL, \
             error_code = NULL, error_message = NULL, prompt_tokens = 0, completion_tokens = 0, \
             total_tokens = 0, estimated_cost_usd = 0, updated_at = ? WHERE id = ? AND user_id = ?",
            &[
                js_str(if options.trigger.is_empty() { "manual" } else { &options.trigger }),
                js_opt(options.slot_key.as_deref()),
                js_str(&options.topic),
                js_str(&now),
                js_str(&row.id),
                js_str(user_id),
            ],
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "CONTENT_GENERATION_IN_PROGRESS",
                "Another AI content generation is already running. Wait for it to finish and try again.",
            )
        })?;
        row.id
    } else {
        let id = new_id();
        crate::db::execute(
            db,
            "INSERT INTO content_generations \
             (id, user_id, request_id, trigger, slot_key, status, stage, topic_input, \
              prompt_version, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, 'running', 'topic_analysis', ?, ?, ?, ?)",
            &[
                js_str(&id),
                js_str(user_id),
                js_str(request_id),
                js_str(if options.trigger.is_empty() { "manual" } else { &options.trigger }),
                js_opt(options.slot_key.as_deref()),
                js_str(&options.topic),
                js_str(CONTENT_PROMPT_VERSION),
                js_str(&now),
                js_str(&now),
            ],
        )
        .await?;
        id
    };
    Ok(id)
}

async fn save_generation_fields(
    db: &EngineDatabase,
    id: &str,
    assignments: &str,
    extra_values: &[JsValue],
) {
    let mut values = extra_values.to_vec();
    values.push(js_str(&now_iso()));
    values.push(js_str(id));
    let sql = format!(
        "UPDATE content_generations SET {assignments}, updated_at = ? WHERE id = ?"
    );
    let _ = crate::db::execute(db, &sql, &values).await;
}

async fn mark_generation_failed(
    db: &EngineDatabase,
    user_id: &str,
    id: &str,
    stage: &str,
    code: &str,
    message: &str,
) {
    let now = now_iso();
    let _ = crate::db::execute(
        db,
        "UPDATE content_generations SET status = 'failed', stage = ?, error_code = ?, \
         error_message = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(stage),
            js_str(code),
            js_str(message),
            js_str(&now),
            js_str(id),
            js_str(user_id),
        ],
    )
    .await;
}

async fn insert_brief_row(
    db: &EngineDatabase,
    user_id: &str,
    generation_id: &str,
    analysis: &TopicAnalysis,
    angles: &[ContentAngle],
    angle: &ContentAngle,
    brief: &ContentBrief,
    trend_id: Option<&str>,
) -> ApiResult<String> {
    cleanup_old_brief_drafts(db, user_id).await;
    let id = new_id();
    let now = now_iso();
    let analysis_json = serde_json::to_string(analysis).unwrap_or_else(|_| "{}".to_string());
    let angles_json = serde_json::to_string(angles).unwrap_or_else(|_| "[]".to_string());
    crate::db::execute(
        db,
        "INSERT INTO content_briefs \
         (id, user_id, generation_id, topic_id, topic, category, topic_analysis, audience, \
          pillar, format, angle, angle_type, angles_json, pain_point, objective, \
          key_message, tone, technical_depth, cta, max_characters, hook_alternatives, \
          status, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', \
                 'active', ?, ?)",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(generation_id),
            js_opt(trend_id),
            js_str(&brief.topic),
            js_str(&analysis.category),
            js_str(&analysis_json),
            js_str(&brief.audience),
            js_str(&brief.pillar),
            js_str(&brief.format),
            js_str(&brief.angle),
            js_str(&angle.angle_type),
            js_str(&angles_json),
            js_str(&brief.pain_point),
            js_str(&brief.objective),
            js_str(&brief.key_message),
            js_str(&brief.tone),
            js_str(&brief.technical_depth),
            js_str(&brief.cta),
            js_int(brief.max_characters),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    Ok(id)
}

async fn cleanup_old_brief_drafts(db: &EngineDatabase, user_id: &str) {
    // Orphan briefs from failed runs stay as audit rows; only drop rows older
    // than 30 days that never linked to a post.
    let cutoff = crate::api::date_iso_from_ms(crate::api::now_ms() - 30.0 * 24.0 * 3600_000.0);
    let _ = crate::db::execute(
        db,
        "DELETE FROM content_briefs WHERE user_id = ? AND content_post_id IS NULL AND created_at < ?",
        &[js_str(user_id), js_str(&cutoff)],
    )
    .await;
}

async fn update_brief_hooks(db: &EngineDatabase, brief_id: &str, hooks: &[HookOption]) {
    let hooks_json = serde_json::to_string(hooks).unwrap_or_else(|_| "[]".to_string());
    let now = now_iso();
    let _ = crate::db::execute(
        db,
        "UPDATE content_briefs SET hook_alternatives = ?, updated_at = ? WHERE id = ?",
        &[js_str(&hooks_json), js_str(&now), js_str(brief_id)],
    )
    .await;
}

pub async fn attach_pipeline_to_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    result: &PipelineResult,
) -> ApiResult<()> {
    let now = now_iso();
    let brief_json = serde_json::to_string(&result.brief).unwrap_or_else(|_| "{}".to_string());
    let hooks_json = serde_json::to_string(&result.hooks).unwrap_or_else(|_| "[]".to_string());
    let duplicates_json =
        serde_json::to_string(&result.duplicates).unwrap_or_else(|_| "[]".to_string());
    let _ = crate::db::execute(
        db,
        "UPDATE content_briefs SET content_post_id = ?, hook_alternatives = ?, updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[
            js_str(post_id),
            js_str(&hooks_json),
            js_str(&now),
            js_str(&result.brief_id),
            js_str(user_id),
        ],
    )
    .await;
    let _ = crate::db::execute(
        db,
        "UPDATE content_generations SET content_post_id = ?, brief = ?, draft = ?, \
         review = ?, status = 'completed', stage = 'final', selected_angle = ?, \
         angles = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(post_id),
            js_str(&brief_json),
            js_str(&serde_json::to_string(&json!({
                "hook": result.hook,
                "hookType": result.hook_type,
                "hooks": result.hooks,
                "content": result.content,
                "rationale": result.rationale,
            })).unwrap_or_else(|_| "{}".to_string())),
            js_str(&serde_json::to_string(&result.reviews.last()).unwrap_or_else(|_| "null".to_string())),
            js_str(&result.selected_angle.angle),
            js_str(&serde_json::to_string(&result.angles).unwrap_or_else(|_| "[]".to_string())),
            js_str(&now),
            js_str(&result.generation_id),
            js_str(user_id),
        ],
    )
    .await;
    let _ = &brief_json;
    let _ = &duplicates_json;
    for review in &result.reviews {
        insert_review_row(
            db,
            user_id,
            post_id,
            Some(&result.generation_id),
            review,
        )
        .await;
    }
    Ok(())
}

pub async fn persist_review(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    generation_id: Option<&str>,
    review: &ContentReview,
) {
    insert_review_row(db, user_id, post_id, generation_id, review).await;
}

pub async fn review_ad_hoc_content(
    env: &Env,
    schedule: &crate::content::ContentSchedule,
    brief: &ContentBrief,
    analysis: &TopicAnalysis,
    content: &str,
    deadline_at: f64,
) -> ApiResult<(ContentReview, AiCallMeta)> {
    let audience = build_audience(schedule);
    let (reviewer, meta) = ai::review_content_draft(
        env,
        &audience,
        brief,
        analysis,
        &[],
        content,
        Some(deadline_at),
    )
    .await
    .map_err(ai::ai_error_to_api)?;
    let review = build_review_from_reviewer(
        0,
        &reviewer,
        content,
        brief,
        crate::content::is_hard_sell_content(content),
        ai::active_provider_kind(env),
        &meta.model,
    );
    Ok((review, meta))
}

async fn insert_review_row(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    generation_id: Option<&str>,
    review: &ContentReview,
) {
    let feedback = serde_json::to_string(&json!({
        "summary": review.summary,
        "issues": review.issues,
    }))
    .unwrap_or_else(|_| "{}".to_string());
    let _ = crate::db::execute(
        db,
        "INSERT INTO content_reviews \
         (id, user_id, content_post_id, generation_id, review_round, coherence_score, \
          relevance_score, naturalness_score, readability_score, originality_score, \
          accuracy_score, quality_score, quality_tier, is_publishable, feedback, \
          prompt_version, model_provider, model_name, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&review.id),
            js_str(user_id),
            js_str(post_id),
            js_opt(generation_id),
            js_int(review.review_round),
            js_int(review.coherence_score),
            js_int(review.relevance_score),
            js_int(review.naturalness_score),
            js_int(review.readability_score),
            js_int(review.originality_score),
            js_int(review.accuracy_score),
            js_num(review.quality_score),
            js_str(&review.quality_tier),
            js_int(if review.is_publishable { 1 } else { 0 }),
            js_str(&feedback),
            js_str(CONTENT_PROMPT_VERSION),
            js_str(&review.model_provider),
            js_str(&review.model_name),
            js_str(&review.created_at),
        ],
    )
    .await;
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRow {
    id: String,
    content_post_id: String,
    review_round: i64,
    coherence_score: i64,
    relevance_score: i64,
    naturalness_score: i64,
    readability_score: i64,
    originality_score: i64,
    accuracy_score: i64,
    quality_score: f64,
    quality_tier: String,
    is_publishable: i64,
    feedback: String,
    model_provider: String,
    model_name: String,
    created_at: String,
}

fn parse_review_feedback(raw: &str) -> (String, Vec<ReviewIssue>) {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return (raw.to_string(), Vec::new());
    };
    let summary = value
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let issues = value
        .get("issues")
        .cloned()
        .and_then(|items| serde_json::from_value::<Vec<ReviewIssue>>(items).ok())
        .unwrap_or_default();
    (summary, issues)
}

pub async fn list_reviews_for_user(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Vec<ContentReview>> {
    let rows: Vec<ReviewRow> = crate::db::query_all(
        db,
        "SELECT id, content_post_id AS contentPostId, review_round AS reviewRound, \
         coherence_score AS coherenceScore, relevance_score AS relevanceScore, \
         naturalness_score AS naturalnessScore, readability_score AS readabilityScore, \
         originality_score AS originalityScore, accuracy_score AS accuracyScore, \
         quality_score AS qualityScore, quality_tier AS qualityTier, \
         is_publishable AS isPublishable, feedback, model_provider AS modelProvider, \
         model_name AS modelName, created_at AS createdAt \
         FROM content_reviews WHERE user_id = ? ORDER BY created_at ASC, review_round ASC \
         LIMIT 2000",
        &[js_str(user_id)],
    )
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let (summary, issues) = parse_review_feedback(&row.feedback);
            ContentReview {
                id: row.id,
                content_post_id: Some(row.content_post_id),
                review_round: row.review_round,
                coherence_score: row.coherence_score,
                relevance_score: row.relevance_score,
                naturalness_score: row.naturalness_score,
                readability_score: row.readability_score,
                originality_score: row.originality_score,
                accuracy_score: row.accuracy_score,
                quality_score: row.quality_score,
                quality_tier: row.quality_tier,
                is_publishable: row.is_publishable != 0,
                summary,
                issues,
                model_provider: row.model_provider,
                model_name: row.model_name,
                created_at: row.created_at,
            }
        })
        .collect())
}

pub fn parse_reviews_meta(raw: &str) -> Vec<ReviewIssue> {
    parse_review_feedback(raw).1
}

fn estimate_cost_usd(env: &Env, usage: &AiTokenUsage) -> f64 {
    let per_million = |key: &str| -> f64 {
        env.var(key)
            .ok()
            .map(|value| value.to_string())
            .and_then(|value| value.trim().parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value >= 0.0)
            .unwrap_or(0.0)
    };
    let input_rate = per_million("AI_INPUT_COST_PER_1M_USD");
    let output_rate = per_million("AI_OUTPUT_COST_PER_1M_USD");
    (usage.prompt_tokens as f64 / 1_000_000.0) * input_rate
        + (usage.completion_tokens as f64 / 1_000_000.0) * output_rate
}

#[derive(Default)]
struct UsageTotals {
    usage: AiTokenUsage,
    last_model: String,
}

impl UsageTotals {
    fn add(&mut self, meta: &AiCallMeta) {
        self.usage.prompt_tokens += meta.usage.prompt_tokens;
        self.usage.completion_tokens += meta.usage.completion_tokens;
        self.last_model = meta.model.clone();
    }
}

// ---------------------------------------------------------------------------
// Pipeline orchestration
// ---------------------------------------------------------------------------

fn build_audience(schedule: &crate::content::ContentSchedule) -> AudienceContext {
    AudienceContext {
        language: schedule.language.clone(),
        tone: schedule.tone.clone(),
        writing_style: schedule.writing_style.clone(),
        technical_depth: schedule.technical_depth.clone(),
        max_characters: schedule.max_characters.clamp(120, 500),
        primary_audience: schedule.primary_audience.clone(),
        secondary_audience: schedule.secondary_audience.clone(),
        writing_personality: schedule.writing_personality.clone(),
        topic_focus: schedule.topic_focus.clone(),
    }
}

fn recent_tuples(
    recent: &[crate::content::ContentPost],
    exclude_post_id: Option<&str>,
) -> Vec<(String, String, String, String, String, String, String)> {
    recent
        .iter()
        .filter(|post| post.status != "deleted" && post.status != "skipped")
        .filter(|post| exclude_post_id.map(|id| id != post.id).unwrap_or(true))
        .filter(|post| !post.content.trim().is_empty())
        .take(30)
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
        .collect()
}

async fn fail_generation(
    db: &EngineDatabase,
    user_id: &str,
    generation_id: &str,
    stage: &str,
    error: AiError,
) -> ApiError {
    let code = error.code();
    let message: String = error.message().chars().take(240).collect();
    let api_error = ai::ai_error_to_api(error);
    let failure = ApiError::new(&api_error.code, api_error.message.clone(), api_error.status);
    mark_generation_failed(db, user_id, generation_id, stage, code, &message).await;
    record_event_safe(
        db,
        user_id,
        "content_draft_failed",
        "error",
        "AI content draft generation failed.",
        Some(&json!({
            "generationId": generation_id,
            "stage": stage,
            "code": code,
            "error": message,
        })),
    )
    .await;
    failure
}

fn resolve_selected_hook(
    hooks: &mut Vec<HookOption>,
    preferred_hook: &str,
    preferred_type: &str,
    content: &str,
) -> (String, String) {
    let opening = first_opening(content);
    let opening_norm = normalize_text(&opening);
    let matches_content = |text: &str| -> bool {
        let norm = normalize_text(text);
        if norm.is_empty() || opening_norm.is_empty() {
            return false;
        }
        opening_norm.starts_with(&norm)
            || norm.starts_with(&opening_norm)
            || token_similarity(&opening, text) >= 0.55
            || ngram_cosine_similarity(&opening, text) >= 0.62
    };
    let preferred = preferred_hook.trim();
    let selected_from_list = hooks
        .iter()
        .find(|hook| !hook.text.trim().is_empty() && matches_content(&hook.text))
        .cloned();
    let (mut hook_text, mut hook_type) = if let Some(found) = selected_from_list {
        (found.text, found.hook_type)
    } else if !preferred.is_empty() && matches_content(preferred) {
        let normalized_type = normalize_hook_type(preferred_type)
            .unwrap_or("direct_statement")
            .to_string();
        (preferred.to_string(), normalized_type)
    } else if !opening.is_empty() {
        let normalized_type = normalize_hook_type(preferred_type)
            .unwrap_or("direct_statement")
            .to_string();
        (opening, normalized_type)
    } else if !preferred.is_empty() {
        let normalized_type = normalize_hook_type(preferred_type)
            .unwrap_or("direct_statement")
            .to_string();
        (preferred.to_string(), normalized_type)
    } else {
        hooks
            .first()
            .cloned()
            .unwrap_or_else(|| HookOption {
                hook_type: "direct_statement".to_string(),
                text: content.chars().take(120).collect(),
            })
            .into_pair()
    };
    if normalize_hook_type(&hook_type).is_none() {
        hook_type = "direct_statement".to_string();
    }
    // Keep the selected hook in the alternatives so the UI can show and switch it.
    let already_present = hooks.iter().any(|hook| {
        normalize_text(&hook.text) == normalize_text(&hook_text)
            || (!hook_text.is_empty()
                && (normalize_text(&hook.text).starts_with(&normalize_text(&hook_text))
                    || normalize_text(&hook_text).starts_with(&normalize_text(&hook.text))))
    });
    if !already_present && !hook_text.trim().is_empty() {
        hooks.insert(
            0,
            HookOption {
                hook_type: hook_type.clone(),
                text: hook_text.clone(),
            },
        );
    } else if let Some(existing) = hooks.iter_mut().find(|hook| {
        normalize_text(&hook.text) == normalize_text(&hook_text)
    }) {
        hook_text = existing.text.clone();
        existing.hook_type = hook_type.clone();
    }
    if hooks.len() > 5 {
        hooks.truncate(5);
    }
    (hook_text, hook_type)
}

trait HookPair {
    fn into_pair(self) -> (String, String);
}

impl HookPair for HookOption {
    fn into_pair(self) -> (String, String) {
        (self.text, self.hook_type)
    }
}

fn serialize_analysis(analysis: &TopicAnalysis) -> String {
    serde_json::to_string(analysis).unwrap_or_else(|_| "{}".to_string())
}

fn serialize_angles(angles: &[ContentAngle]) -> String {
    serde_json::to_string(angles).unwrap_or_else(|_| "[]".to_string())
}

fn serialize_brief(brief: &ContentBrief) -> String {
    serde_json::to_string(brief).unwrap_or_else(|_| "{}".to_string())
}

fn serialize_draft(
    hook: &str,
    hook_type: &str,
    hooks: &[HookOption],
    content: &str,
    rationale: &str,
) -> String {
    serde_json::to_string(&json!({
        "hook": hook,
        "hookType": hook_type,
        "hooks": hooks,
        "content": content,
        "rationale": rationale,
    }))
    .unwrap_or_else(|_| "{}".to_string())
}

fn serialize_latest_review(review: &ContentReview) -> String {
    serde_json::to_string(review).unwrap_or_else(|_| "null".to_string())
}

fn collect_duplicates(
    recent_posts: &[crate::content::ContentPost],
    exclude_post_id: Option<&str>,
    content: &str,
    topic: &str,
    angle: &str,
    angle_type: &str,
) -> Vec<DuplicateMatch> {
    let recent = recent_tuples(recent_posts, exclude_post_id);
    detect_duplicates(content, topic, angle, angle_type, &recent, exclude_post_id)
}

async fn invalid_brief_error(
    db: &EngineDatabase,
    user_id: &str,
    generation_id: &str,
    stage: &str,
    message: &str,
) -> ApiError {
    let code = "AI_INVALID_RESPONSE";
    mark_generation_failed(db, user_id, generation_id, stage, code, message).await;
    record_event_safe(
        db,
        user_id,
        "content_draft_failed",
        "error",
        "AI content draft generation failed.",
        Some(&json!({
            "generationId": generation_id,
            "stage": stage,
            "code": code,
            "error": message,
        })),
    )
    .await;
    let user_message = if stage == "content_brief" {
        "AI could not produce a valid content brief. Please try again."
    } else {
        "AI could not produce a valid content draft. Please try again."
    };
    ApiError::new(code, user_message, 502)
}

/// Marks a generation run failed after the AI stages finished but persistence
/// (creating/attaching the draft post) failed. Keeps staged AI results and
/// releases the per-user running-generation lock immediately.
pub async fn mark_generation_failed_after_pipeline(
    db: &EngineDatabase,
    user_id: &str,
    generation_id: &str,
    code: &str,
    message: &str,
) {
    let truncated: String = message.chars().take(240).collect();
    mark_generation_failed(db, user_id, generation_id, "persistence", code, &truncated).await;
    record_event_safe(
        db,
        user_id,
        "content_draft_failed",
        "error",
        "AI content draft could not be saved after generation.",
        Some(&json!({
            "generationId": generation_id,
            "stage": "persistence",
            "code": code,
            "error": truncated,
        })),
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
pub async fn run_content_pipeline(
    env: &Env,
    db: &EngineDatabase,
    schedule: &crate::content::ContentSchedule,
    recent_posts: &[crate::content::ContentPost],
    options: &GenerationOptions,
    deadline_at: f64,
) -> ApiResult<PipelineResult> {
    let audience = build_audience(schedule);
    let request_id = options
        .request_id
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(new_id);
    let generation_id = start_generation_run(db, &schedule.user_id, &request_id, options).await?;
    let mut usage = UsageTotals::default();

    let topic_input: String = options.topic.trim().chars().take(160).collect();
    let recent_topics: Vec<String> = recent_posts
        .iter()
        .filter(|post| options.exclude_post_id.as_deref() != Some(post.id.as_str()))
        .filter(|post| post.status != "deleted")
        .map(|post| post.topic.clone())
        .take(12)
        .collect();
    let recent_content: Vec<String> = recent_posts
        .iter()
        .filter(|post| options.exclude_post_id.as_deref() != Some(post.id.as_str()))
        .filter(|post| post.status != "deleted" && !post.content.trim().is_empty())
        .map(|post| post.content.clone())
        .take(8)
        .collect();
    let mut recent_angles: Vec<String> = recent_posts
        .iter()
        .filter(|post| options.exclude_post_id.as_deref() != Some(post.id.as_str()))
        .filter(|post| !post.content_angle.trim().is_empty())
        .map(|post| post.content_angle.clone())
        .take(12)
        .collect();
    recent_angles.extend(options.avoid_angles.iter().cloned());
    let mut recent_angle_types: Vec<String> = recent_posts
        .iter()
        .filter(|post| options.exclude_post_id.as_deref() != Some(post.id.as_str()))
        .filter(|post| !post.angle_type.trim().is_empty())
        .map(|post| post.angle_type.clone())
        .take(12)
        .collect();
    recent_angle_types.extend(options.avoid_angle_types.iter().cloned());
    let recent_pillars: Vec<String> = recent_posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.pillar.clone())
        .take(10)
        .collect();
    let recent_formats: Vec<String> = recent_posts
        .iter()
        .filter(|post| post.status != "deleted")
        .map(|post| post.format.clone())
        .take(10)
        .collect();

    // 1. Topic Intelligence
    let (analysis, meta) = match ai::analyze_content_topic(
        env,
        &audience,
        &topic_input,
        &options.description,
        &recent_topics,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "topic_analysis", error).await)
        }
    };
    usage.add(&meta);
    save_generation_fields(
        db,
        &generation_id,
        "topic_analysis = ?, stage = 'angles'",
        &[js_str(&serialize_analysis(&analysis))],
    )
    .await;

    // 2. Content Angles (minimum 3)
    let (angles, meta) = match ai::generate_content_angles(
        env,
        &audience,
        &analysis,
        &recent_angles,
        &recent_angle_types,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_angles", error).await)
        }
    };
    usage.add(&meta);
    let mut selected_angle = choose_angle(
        &angles,
        &recent_angles,
        &recent_angle_types,
        options.requested_angle.as_deref(),
    );
    save_generation_fields(
        db,
        &generation_id,
        "angles = ?, selected_angle = ?, stage = 'brief'",
        &[
            js_str(&serialize_angles(&angles)),
            js_str(&selected_angle.angle),
        ],
    )
    .await;

    // 3. Content Brief
    let (mut brief, meta) = match ai::generate_content_brief(
        env,
        &audience,
        &analysis,
        &selected_angle,
        &recent_pillars,
        &recent_formats,
        &recent_topics,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_brief", error).await)
        }
    };
    usage.add(&meta);
    if let Some(requested) = options.requested_pillar.as_deref().and_then(normalize_pillar) {
        brief.pillar = requested.to_string();
    }
    if let Some(requested) = options.requested_format.as_deref().and_then(normalize_format) {
        brief.format = requested.to_string();
    }
    brief.angle = selected_angle.angle.clone();
    brief.angle_type = selected_angle.angle_type.clone();
    if brief.topic.trim().is_empty() {
        brief.topic = analysis.topic.clone();
    }
    if brief.category.trim().is_empty() {
        brief.category = analysis.category.clone();
    }
    if brief.audience.trim().is_empty() {
        brief.audience = if audience.primary_audience.trim().is_empty() {
            "Tech enthusiasts".to_string()
        } else {
            audience.primary_audience.clone()
        };
    }
    if brief.tone.trim().is_empty() {
        brief.tone = audience.tone.clone();
    }
    if brief.technical_depth.trim().is_empty() {
        brief.technical_depth = audience.technical_depth.clone();
    }
    if brief.max_characters > audience.max_characters {
        brief.max_characters = audience.max_characters;
    }
    brief.max_characters = brief.max_characters.clamp(120, 500);
    if let Err(message) = validate_content_brief(&brief) {
        return Err(invalid_brief_error(
            db,
            &schedule.user_id,
            &generation_id,
            "content_brief",
            &message,
        )
        .await);
    }
    // Re-validate after fallback overrides; the angle stored in the brief must
    // remain the selected angle.
    selected_angle.angle = brief.angle.clone();
    selected_angle.angle_type = brief.angle_type.clone();
    save_generation_fields(
        db,
        &generation_id,
        "brief = ?, stage = 'drafting'",
        &[js_str(&serialize_brief(&brief))],
    )
    .await;
    let brief_id = match insert_brief_row(
        db,
        &schedule.user_id,
        &generation_id,
        &analysis,
        &angles,
        &selected_angle,
        &brief,
        options.trend_id.as_deref(),
    )
    .await
    {
        Ok(id) => id,
        Err(error) => {
            mark_generation_failed(
                db,
                &schedule.user_id,
                &generation_id,
                "content_brief",
                &error.code,
                &error.message,
            )
            .await;
            return Err(error);
        }
    };

    // 4. Content Writer: 3+ hook alternatives + full content using one hook
    let (writer, meta) = match ai::write_content_draft(
        env,
        &audience,
        &brief,
        &analysis,
        &recent_content,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_draft", error).await)
        }
    };
    usage.add(&meta);
    let mut hooks = writer.hooks.clone();
    let mut content = crate::content::sanitize_content_text_with_limit(
        &writer.content,
        brief.max_characters as usize,
    );
    if content.chars().count() < 40 {
        return Err(invalid_brief_error(
            db,
            &schedule.user_id,
            &generation_id,
            "content_draft",
            "AI draft was too short after normalization.",
        )
        .await);
    }
    let (mut hook, mut hook_type) =
        resolve_selected_hook(&mut hooks, &writer.hook, &writer.hook_type, &content);
    let mut rationale = writer.rationale.clone();
    save_generation_fields(
        db,
        &generation_id,
        "draft = ?, stage = 'reviewing'",
        &[js_str(&serialize_draft(
            &hook,
            &hook_type,
            &hooks,
            &content,
            &rationale,
        ))],
    )
    .await;

    // 5. Content Reviewer
    let (reviewer, meta) = match ai::review_content_draft(
        env,
        &audience,
        &brief,
        &analysis,
        &hooks,
        &content,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_review", error).await)
        }
    };
    usage.add(&meta);
    let mut reviews: Vec<ContentReview> = Vec::new();
    let provider = ai::active_provider_kind(env);
    let review = build_review_from_reviewer(
        0,
        &reviewer,
        &content,
        &brief,
        crate::content::is_hard_sell_content(&content),
        provider,
        &meta.model,
    );
    reviews.push(review);
    let duplicate_detection = schedule.duplicate_detection;
    let mut duplicates = if duplicate_detection {
        collect_duplicates(
            recent_posts,
            options.exclude_post_id.as_deref(),
            &content,
            &brief.topic,
            &brief.angle,
            &brief.angle_type,
        )
    } else {
        Vec::new()
    };
    save_generation_fields(
        db,
        &generation_id,
        "review = ?",
        &[js_str(&serialize_latest_review(
            reviews.last().expect("initial review"),
        ))],
    )
    .await;

    // 6. Automatic revision (bounded to max 2 attempts)
    let max_revisions = if schedule.auto_revision {
        schedule.max_revision.clamp(0, MAX_AUTOMATIC_REVISIONS)
    } else {
        0
    };
    let mut revision_count = 0i64;
    while revision_count < max_revisions {
        let current_review = reviews.last().expect("review available");
        if !content_needs_revision(current_review, &duplicates, duplicate_detection) {
            break;
        }
        if crate::api::now_ms() + 1_500.0 >= deadline_at {
            break;
        }
        save_generation_fields(db, &generation_id, "stage = 'revising'", &[]).await;
        let duplicate_notes: Vec<String> = duplicates
            .iter()
            .map(|item| format!("Existing post \"{}\": {}", item.topic, item.reason))
            .collect();
        let feedback_text = format!(
            "Previous quality score {:.1}/100 ({}). Summary: {}",
            current_review.quality_score,
            current_review.quality_tier,
            current_review.summary
        );
        let (revision, meta) = match ai::revise_content_draft(
            env,
            &audience,
            &brief,
            &current_review.summary,
            &hook,
            &content,
            &hooks,
            &feedback_text,
            &current_review.issues,
            &duplicate_notes,
            Some(deadline_at),
        )
        .await
        {
            Ok(value) => value,
            Err(error) => {
                return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_revision", error).await)
            }
        };
        usage.add(&meta);
        let revised_content = crate::content::sanitize_content_text_with_limit(
            &revision.content,
            brief.max_characters as usize,
        );
        if revised_content.chars().count() >= 40 {
            content = revised_content;
        }
        if let Some(new_hook) = revision.hook.as_deref().filter(|value| !value.trim().is_empty()) {
            let new_type = revision
                .hook_type
                .as_deref()
                .and_then(normalize_hook_type)
                .unwrap_or(&hook_type)
                .to_string();
            if !hooks
                .iter()
                .any(|item| normalize_text(&item.text) == normalize_text(new_hook))
            {
                hooks.insert(
                    0,
                    HookOption {
                        hook_type: new_type.clone(),
                        text: new_hook.to_string(),
                    },
                );
            }
            let (resolved_hook, resolved_type) =
                resolve_selected_hook(&mut hooks, new_hook, &new_type, &content);
            hook = resolved_hook;
            hook_type = resolved_type;
        } else {
            let (resolved_hook, resolved_type) =
                resolve_selected_hook(&mut hooks, &hook, &hook_type, &content);
            hook = resolved_hook;
            hook_type = resolved_type;
        }
        if !revision.rationale.trim().is_empty() {
            rationale = revision.rationale.chars().take(400).collect();
        }
        revision_count += 1;
        let (reviewer, meta) = match ai::review_content_draft(
            env,
            &audience,
            &brief,
            &analysis,
            &hooks,
            &content,
            Some(deadline_at),
        )
        .await
        {
            Ok(value) => value,
            Err(error) => {
                return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_review", error).await)
            }
        };
        usage.add(&meta);
        let review = build_review_from_reviewer(
            revision_count,
            &reviewer,
            &content,
            &brief,
            crate::content::is_hard_sell_content(&content),
            provider,
            &meta.model,
        );
        reviews.push(review);
        duplicates = if duplicate_detection {
            collect_duplicates(
                recent_posts,
                options.exclude_post_id.as_deref(),
                &content,
                &brief.topic,
                &brief.angle,
                &brief.angle_type,
            )
        } else {
            Vec::new()
        };
        save_generation_fields(
            db,
            &generation_id,
            "review = ?",
            &[js_str(&serialize_latest_review(
                reviews.last().expect("review available"),
            ))],
        )
        .await;
    }

    let final_review = reviews.last().cloned().expect("review available");
    let high_duplicate = duplicate_detection && has_high_duplicate(&duplicates);
    let needs_review = !final_review.is_publishable
        || final_review.quality_score < QUALITY_PUBLISH_THRESHOLD
        || high_duplicate;
    let mut status = if needs_review {
        "needs_review".to_string()
    } else {
        "draft".to_string()
    };
    if status == "draft" && !schedule.human_approval {
        status = "approved".to_string();
    }
    let model_name = if usage.last_model.trim().is_empty() {
        "unknown".to_string()
    } else {
        usage.last_model.clone()
    };
    let model_provider = format!("{}:{model_name}", ai::active_provider_kind(env));
    let estimated_cost_usd = estimate_cost_usd(env, &usage.usage);
    save_generation_fields(
        db,
        &generation_id,
        "brief = ?, draft = ?, review = ?, selected_angle = ?, angles = ?,          topic_analysis = ?, stage = 'final', model_provider = ?, model_name = ?,          prompt_tokens = ?, completion_tokens = ?, total_tokens = ?,          estimated_cost_usd = ?",
        &[
            js_str(&serialize_brief(&brief)),
            js_str(&serialize_draft(
                &hook,
                &hook_type,
                &hooks,
                &content,
                &rationale,
            )),
            js_str(&serialize_latest_review(&final_review)),
            js_str(&selected_angle.angle),
            js_str(&serialize_angles(&angles)),
            js_str(&serialize_analysis(&analysis)),
            js_str(&model_provider),
            js_str(&model_name),
            js_int(usage.usage.prompt_tokens),
            js_int(usage.usage.completion_tokens),
            js_int(usage.usage.total()),
            js_num(estimated_cost_usd),
        ],
    )
    .await;
    update_brief_hooks(db, &brief_id, &hooks).await;

    Ok(PipelineResult {
        generation_id,
        brief_id,
        topic: brief.topic.clone(),
        topic_analysis: analysis,
        angles,
        selected_angle,
        brief,
        hooks,
        hook,
        hook_type,
        content,
        rationale,
        quality_score: final_review.quality_score,
        quality_tier: final_review.quality_tier.clone(),
        is_publishable: !needs_review,
        revision_count,
        duplicates,
        reviews,
        model_provider,
        model_name,
        prompt_version: CONTENT_PROMPT_VERSION.to_string(),
        status,
        prompt_tokens: usage.usage.prompt_tokens,
        completion_tokens: usage.usage.completion_tokens,
        total_tokens: usage.usage.total(),
        estimated_cost_usd,
    })
}

pub fn parse_brief_from_post(post: &crate::content::ContentPost) -> Option<ContentBrief> {
    serde_json::from_str::<ContentBrief>(&post.content_brief).ok()
}

fn parse_hooks_from_post(post: &crate::content::ContentPost) -> Vec<HookOption> {
    let mut hooks = serde_json::from_str::<Vec<HookOption>>(&post.hooks_json).unwrap_or_default();
    if !post.hook.trim().is_empty()
        && !hooks
            .iter()
            .any(|item| normalize_text(&item.text) == normalize_text(&post.hook))
    {
        hooks.insert(
            0,
            HookOption {
                hook_type: if post.hook_type.trim().is_empty() {
                    "direct_statement".to_string()
                } else {
                    post.hook_type.clone()
                },
                text: post.hook.clone(),
            },
        );
    }
    hooks
}

pub fn fallback_analysis_from_post(post: &crate::content::ContentPost, brief: &ContentBrief) -> TopicAnalysis {
    TopicAnalysis {
        topic: brief.topic.clone(),
        category: if post.topic_category.trim().is_empty() {
            "Technology".to_string()
        } else {
            post.topic_category.clone()
        },
        context: brief.angle.clone(),
        target_audience: vec![brief.audience.clone()],
        pain_points: vec![brief.pain_point.clone()],
        content_opportunities: vec![brief.key_message.clone()],
    }
}

/// Rewrites only the opening hook with the selected alternative while keeping
/// the brief and the rest of the post intact, then re-reviews the result.
#[allow(clippy::too_many_arguments)]
pub async fn run_hook_change_pipeline(
    env: &Env,
    db: &EngineDatabase,
    schedule: &crate::content::ContentSchedule,
    post: &crate::content::ContentPost,
    selected_hook: &HookOption,
    recent_posts: &[crate::content::ContentPost],
    deadline_at: f64,
) -> ApiResult<PipelineResult> {
    let Some(brief) = parse_brief_from_post(post) else {
        return Err(ApiError::conflict(
            "CONTENT_BRIEF_MISSING",
            "Regenerate this draft with AI Content Intelligence before changing its hook.",
        ));
    };
    let audience = build_audience(schedule);
    let analysis = fallback_analysis_from_post(post, &brief);
    let request_id = new_id();
    let options = GenerationOptions {
        topic: brief.topic.clone(),
        trigger: "change_hook".to_string(),
        slot_key: Some(post.slot_key.clone()),
        request_id: Some(request_id.clone()),
        ..Default::default()
    };
    let generation_id = start_generation_run(db, &schedule.user_id, &request_id, &options).await?;
    let mut usage = UsageTotals::default();
    let mut hooks = parse_hooks_from_post(post);
    if !hooks
        .iter()
        .any(|item| normalize_text(&item.text) == normalize_text(&selected_hook.text))
    {
        hooks.insert(0, selected_hook.clone());
    }
    let hook_type = normalize_hook_type(&selected_hook.hook_type)
        .unwrap_or("direct_statement")
        .to_string();
    let selected = HookOption {
        hook_type,
        text: selected_hook.text.trim().to_string(),
    };
    let (revision, meta) = match ai::rewrite_content_hook(
        env,
        &audience,
        &brief,
        &post.content,
        &selected,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "change_hook", error).await)
        }
    };
    usage.add(&meta);
    let mut content = crate::content::sanitize_content_text_with_limit(
        &revision.content,
        brief.max_characters as usize,
    );
    if content.chars().count() < 40 {
        content = post.content.clone();
    }
    let (hook, hook_type) = resolve_selected_hook(
        &mut hooks,
        &selected.text,
        &selected.hook_type,
        &content,
    );
    let rationale = if revision.rationale.trim().is_empty() {
        post.rationale.clone()
    } else {
        revision.rationale.chars().take(400).collect()
    };
    let (reviewer, meta) = match ai::review_content_draft(
        env,
        &audience,
        &brief,
        &analysis,
        &hooks,
        &content,
        Some(deadline_at),
    )
    .await
    {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_generation(db, &schedule.user_id, &generation_id, "content_review", error).await)
        }
    };
    usage.add(&meta);
    let review = build_review_from_reviewer(
        0,
        &reviewer,
        &content,
        &brief,
        crate::content::is_hard_sell_content(&content),
        ai::active_provider_kind(env),
        &meta.model,
    );
    let duplicates = if schedule.duplicate_detection {
        collect_duplicates(
            recent_posts,
            Some(post.id.as_str()),
            &content,
            &brief.topic,
            &brief.angle,
            &brief.angle_type,
        )
    } else {
        Vec::new()
    };
    let high_duplicate = schedule.duplicate_detection && has_high_duplicate(&duplicates);
    let needs_review =
        !review.is_publishable || review.quality_score < QUALITY_PUBLISH_THRESHOLD || high_duplicate;
    let status = if needs_review {
        if post.status == "published" || post.status == "approved" || post.status == "scheduled" {
            post.status.clone()
        } else {
            "needs_review".to_string()
        }
    } else if matches!(post.status.as_str(), "approved" | "scheduled") {
        post.status.clone()
    } else {
        "draft".to_string()
    };
    let model_name = if usage.last_model.trim().is_empty() {
        "unknown".to_string()
    } else {
        usage.last_model.clone()
    };
    let model_provider = format!("{}:{model_name}", ai::active_provider_kind(env));
    let estimated_cost_usd = estimate_cost_usd(env, &usage.usage);
    let brief_id = post.brief_id.clone().unwrap_or_default();
    save_generation_fields(
        db,
        &generation_id,
        "topic_analysis = ?, angles = ?, selected_angle = ?, brief = ?, draft = ?,          review = ?, stage = 'final', model_provider = ?, model_name = ?,          prompt_tokens = ?, completion_tokens = ?, total_tokens = ?,          estimated_cost_usd = ?",
        &[
            js_str(&serialize_analysis(&analysis)),
            js_str(&serde_json::to_string(&vec![ContentAngle {
                angle_type: brief.angle_type.clone(),
                angle: brief.angle.clone(),
                rationale: String::new(),
            }])
            .unwrap_or_else(|_| "[]".to_string())),
            js_str(&brief.angle),
            js_str(&serialize_brief(&brief)),
            js_str(&serialize_draft(&hook, &hook_type, &hooks, &content, &rationale)),
            js_str(&serialize_latest_review(&review)),
            js_str(&model_provider),
            js_str(&model_name),
            js_int(usage.usage.prompt_tokens),
            js_int(usage.usage.completion_tokens),
            js_int(usage.usage.total()),
            js_num(estimated_cost_usd),
        ],
    )
    .await;
    let now_done = now_iso();
    let _ = crate::db::execute(
        db,
        "UPDATE content_generations SET content_post_id = ?, status = 'completed', \
         stage = 'final', updated_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(&post.id),
            js_str(&now_done),
            js_str(&generation_id),
            js_str(&schedule.user_id),
        ],
    )
    .await;
    if !brief_id.is_empty() {
        update_brief_hooks(db, &brief_id, &hooks).await;
        let now = now_iso();
        let _ = crate::db::execute(
            db,
            "UPDATE content_briefs SET content_post_id = ?, hook_alternatives = ?,              updated_at = ? WHERE id = ? AND user_id = ?",
            &[
                js_str(&post.id),
                js_str(&serde_json::to_string(&hooks).unwrap_or_else(|_| "[]".to_string())),
                js_str(&now),
                js_str(&brief_id),
                js_str(&schedule.user_id),
            ],
        )
        .await;
    }
    Ok(PipelineResult {
        generation_id,
        brief_id,
        topic: brief.topic.clone(),
        topic_analysis: analysis,
        angles: vec![ContentAngle {
            angle_type: brief.angle_type.clone(),
            angle: brief.angle.clone(),
            rationale: String::new(),
        }],
        selected_angle: ContentAngle {
            angle_type: brief.angle_type.clone(),
            angle: brief.angle.clone(),
            rationale: String::new(),
        },
        brief,
        hooks,
        hook,
        hook_type,
        content,
        rationale,
        quality_score: review.quality_score,
        quality_tier: review.quality_tier.clone(),
        is_publishable: !needs_review,
        revision_count: post.revision_count,
        duplicates,
        reviews: vec![review],
        model_provider,
        model_name,
        prompt_version: CONTENT_PROMPT_VERSION.to_string(),
        status,
        prompt_tokens: usage.usage.prompt_tokens,
        completion_tokens: usage.usage.completion_tokens,
        total_tokens: usage.usage.total(),
        estimated_cost_usd,
    })
}

/// Re-runs the reviewer for an existing post (used by the PRD /api/content/review
/// endpoint when a user wants a fresh structured evaluation after manual edits).
pub async fn review_existing_content(
    env: &Env,
    schedule: &crate::content::ContentSchedule,
    post: &crate::content::ContentPost,
    content: &str,
    deadline_at: f64,
) -> ApiResult<(ContentReview, AiCallMeta)> {
    let audience = build_audience(schedule);
    let brief = parse_brief_from_post(post).unwrap_or_else(|| ContentBrief {
        topic: post.topic.clone(),
        category: post.topic_category.clone(),
        audience: if post.audience.trim().is_empty() {
            audience.primary_audience.clone()
        } else {
            post.audience.clone()
        },
        pillar: post.pillar.clone(),
        format: post.format.clone(),
        angle: post.content_angle.clone(),
        angle_type: post.angle_type.clone(),
        pain_point: post.pain_point.clone(),
        objective: post.objective.clone(),
        key_message: post.key_message.clone(),
        tone: audience.tone.clone(),
        technical_depth: audience.technical_depth.clone(),
        cta: "None".to_string(),
        max_characters: audience.max_characters,
    });
    let analysis = fallback_analysis_from_post(post, &brief);
    let hooks = parse_hooks_from_post(post);
    let (reviewer, meta) = ai::review_content_draft(
        env,
        &audience,
        &brief,
        &analysis,
        &hooks,
        content,
        Some(deadline_at),
    )
    .await
    .map_err(ai::ai_error_to_api)?;
    let review = build_review_from_reviewer(
        0,
        &reviewer,
        content,
        &brief,
        crate::content::is_hard_sell_content(content),
        ai::active_provider_kind(env),
        &meta.model,
    );
    Ok((review, meta))
}

/// Public wrappers used by the intermediate PRD endpoints (analyze-topic,
/// generate-angles, generate-brief) so errors are consistently mapped.
pub async fn analyze_topic_endpoint(
    env: &Env,
    schedule: &crate::content::ContentSchedule,
    topic: &str,
    description: &str,
    recent_topics: &[String],
    deadline_at: f64,
) -> ApiResult<(TopicAnalysis, AiCallMeta)> {
    let audience = build_audience(schedule);
    ai::analyze_content_topic(
        env,
        &audience,
        topic,
        description,
        recent_topics,
        Some(deadline_at),
    )
    .await
    .map_err(ai::ai_error_to_api)
}

pub async fn generate_angles_endpoint(
    env: &Env,
    schedule: &crate::content::ContentSchedule,
    analysis: &TopicAnalysis,
    recent_angles: &[String],
    recent_angle_types: &[String],
    deadline_at: f64,
) -> ApiResult<(Vec<ContentAngle>, AiCallMeta)> {
    let audience = build_audience(schedule);
    ai::generate_content_angles(
        env,
        &audience,
        analysis,
        recent_angles,
        recent_angle_types,
        Some(deadline_at),
    )
    .await
    .map_err(ai::ai_error_to_api)
}

pub async fn generate_brief_endpoint(
    env: &Env,
    schedule: &crate::content::ContentSchedule,
    analysis: &TopicAnalysis,
    angle: &ContentAngle,
    recent_pillars: &[String],
    recent_formats: &[String],
    recent_topics: &[String],
    deadline_at: f64,
) -> ApiResult<(ContentBrief, AiCallMeta)> {
    let audience = build_audience(schedule);
    ai::generate_content_brief(
        env,
        &audience,
        analysis,
        angle,
        recent_pillars,
        recent_formats,
        recent_topics,
        Some(deadline_at),
    )
    .await
    .map_err(ai::ai_error_to_api)
}

pub fn estimate_post_cost_usd(env: &Env, usage: AiTokenUsage) -> f64 {
    estimate_cost_usd(env, &usage)
}

pub fn ai_error_alert_metadata(stage: &str) -> Value {
    json!({ "stage": stage })
}

pub async fn raise_generation_failure_alert(
    db: &EngineDatabase,
    user_id: &str,
    message: &str,
) {
    raise_alert_safe(
        db,
        user_id,
        AlertInput {
            alert_key: "content_generation_error",
            severity: "warning",
            title: "AI content generation failed",
            message,
            metadata: None,
        },
    )
    .await;
}


#[cfg(test)]
mod tests {
    use super::*;

    fn valid_brief() -> ContentBrief {
        ContentBrief {
            topic: "Debugging slow API endpoints".to_string(),
            category: "Software Development".to_string(),
            audience: "Software developers".to_string(),
            pillar: "practical_tips".to_string(),
            format: "mini_tutorial".to_string(),
            angle: "Start with database query timing instead of rewriting everything".to_string(),
            angle_type: "problem".to_string(),
            pain_point: "Endpoints feel slow but it is unclear which layer is responsible".to_string(),
            objective: "educate".to_string(),
            key_message: "Measure the slow API query before changing application code".to_string(),
            tone: "casual".to_string(),
            technical_depth: "intermediate".to_string(),
            cta: "None".to_string(),
            max_characters: 500,
        }
    }

    #[test]
    fn weighted_quality_score_uses_prd_weights() {
        let metrics = ReviewMetrics {
            coherence: 90,
            relevance: 80,
            naturalness: 70,
            readability: 100,
            originality: 60,
            accuracy: 100,
        };
        let score = weighted_quality_score(&metrics);
        // 90*.25 + 80*.20 + 70*.20 + 100*.15 + 60*.10 + 100*.10 = 83.5
        assert!((score - 83.5).abs() < 0.001);
        assert_eq!(quality_tier(score), "good");
        assert_eq!(quality_tier(80.0), "good");
        assert_eq!(quality_tier(79.9), "needs_improvement");
        assert_eq!(quality_tier(70.0), "needs_improvement");
        assert_eq!(quality_tier(69.9), "poor");
        assert_eq!(quality_tier(90.0), "excellent");
    }

    #[test]
    fn content_brief_validation_rejects_empty_and_invalid_fields() {
        let brief = valid_brief();
        assert!(validate_content_brief(&brief).is_ok());
        let mut missing = valid_brief();
        missing.key_message = "".to_string();
        assert!(validate_content_brief(&missing).is_err());
        let mut invalid_pillar = valid_brief();
        invalid_pillar.pillar = "not_a_pillar".to_string();
        assert!(validate_content_brief(&invalid_pillar).is_err());
        let mut too_long = valid_brief();
        too_long.max_characters = 800;
        assert!(validate_content_brief(&too_long).is_err());
        let mut unrelated = valid_brief();
        unrelated.topic = "Database indexing".to_string();
        unrelated.pain_point = "Queries scan entire tables".to_string();
        unrelated.angle = "Use composite indexes".to_string();
        unrelated.key_message = "Water plants twice a week in summer".to_string();
        assert!(validate_content_brief(&unrelated).is_err());
    }

    #[test]
    fn duplicate_detection_flags_exact_and_similar_posts_without_deleting() {
        let existing_content = "AI coding agents get dangerous when the whole prompt is build this feature. Now I make mine name the files it will touch first and keep the diff small.";
        let recent = vec![(
            "p1".to_string(),
            "AI coding agents".to_string(),
            existing_content.to_string(),
            "practical_tips".to_string(),
            "short_insight".to_string(),
            "Keep diffs small".to_string(),
            "opinion".to_string(),
        )];
        let exact = detect_duplicates(
            existing_content,
            "AI coding agents",
            "Keep diffs small",
            "opinion",
            &recent,
            None,
        );
        assert!(has_high_duplicate(&exact));
        let fresh = detect_duplicates(
            "Passkeys remove reusable passwords by using device-bound credentials and a recovery key you should set up early.",
            "Passkeys for personal accounts",
            "Set up recovery first",
            "educational",
            &recent,
            None,
        );
        assert!(!has_high_duplicate(&fresh));
        // A post never duplicates itself.
        let self_only = detect_duplicates(
            existing_content,
            "AI coding agents",
            "Keep diffs small",
            "opinion",
            &recent,
            Some("p1"),
        );
        assert!(self_only.is_empty());
    }

    #[test]
    fn duplicate_detection_recognizes_repeated_opening_and_trigram_similarity() {
        let left = "Deploying on Friday is a bad idea when the rollback plan lives only in one engineer's head and nobody else has tested it.";
        let right = "Deploying on Friday is a bad idea when the rollback plan lives only in one engineer's head and nobody else has tried it.";
        assert!(ngram_cosine_similarity(left, right) > 0.85);
        assert!(token_similarity(left, right) > 0.7);
        assert!(char_trigram_counts(left).iter().map(|c| *c as u64).sum::<u64>() > 0);
    }
}
