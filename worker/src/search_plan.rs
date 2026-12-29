use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::models::SearchResultItem;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPlanCriteria {
    pub intents: Vec<String>,
    pub include_keywords: Vec<String>,
    pub exclude_keywords: Vec<String>,
    pub relevant_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchPlan {
    pub summary: String,
    pub queries: Vec<String>,
    pub criteria: SearchPlanCriteria,
    pub source: String,
}

impl SearchPlan {
    pub fn to_value(&self) -> Value {
        json!({
            "summary": self.summary,
            "queries": self.queries,
            "criteria": {
                "intents": self.criteria.intents,
                "includeKeywords": self.criteria.include_keywords,
                "excludeKeywords": self.criteria.exclude_keywords,
                "relevantOnly": self.criteria.relevant_only,
            },
            "source": self.source,
        })
    }
}

pub fn is_plan_criteria_active(criteria: &SearchPlanCriteria) -> bool {
    !criteria.intents.is_empty()
        || !criteria.include_keywords.is_empty()
        || !criteria.exclude_keywords.is_empty()
        || criteria.relevant_only
}

const WEBSITE_INCLUDE_KEYWORDS: &[&str] = &[
    "website",
    "web site",
    "situs",
    "situs web",
    "situs online",
    "webapp",
    "web app",
    "aplikasi",
    "aplikasi mobile",
    "mobile app",
    "sistem",
    "aplikasi web",
    "web application",
    "inventory",
    "inventaris",
    "inventori",
    "inventory management",
    "aplikasi inventory",
    "sistem inventory",
    "aplikasi inventaris",
    "sistem inventaris",
    "aplikasi stok",
    "sistem stok",
    "manajemen stok",
    "stok",
    "stock",
    "stock management",
    "gudang",
    "warehouse",
    "sku",
    "kasir",
    "pos",
    "point of sale",
    "toko online",
    "online store",
    "e-commerce",
    "ecommerce",
    "landing page",
    "company profile",
    "company profile website",
    "redesign",
    "website redesign",
    "web developer",
    "developer",
    "programmer",
    "pemrogram",
    "pengembang web",
    "frontend",
    "backend",
    "fullstack",
    "full stack",
    "software engineer",
    "software developer",
    "jasa website",
    "jasa pembuatan website",
    "web agency",
    "digital agency",
    "freelancer",
];

const BUYER_QUERIES: &[&str] = &[
    "bikinin website",
    "need a website",
    "butuh website",
    "need a web app",
    "cari jasa website",
    "looking for web developer",
    "butuh aplikasi inventory",
    "need an inventory app",
    "butuh jasa website",
    "need a web developer",
    "butuh dibuatkan website",
    "website developer needed",
    "butuh sistem stok",
    "need custom inventory software",
    "butuh aplikasi custom",
    "need a stock management system",
    "butuh laporan stok",
    "need a custom web app",
    "butuh aplikasi kasir",
    "need custom app developer",
];

const HIRING_QUERIES: &[&str] = &[
    "lowongan web developer",
    "hiring web developer",
    "loker web developer",
    "web developer hiring",
    "dibutuhkan web developer",
    "website developer needed",
    "lowongan website",
    "web developer job",
    "loker website",
    "need a web developer",
    "butuh web developer",
    "we are hiring web developer",
    "dicari web developer",
    "looking for web developer",
    "lowongan pembuatan website",
    "web developer wanted",
    "lowongan frontend developer",
    "frontend developer job",
    "lowongan fullstack developer",
    "fullstack developer needed",
];

const OFFERING_QUERIES: &[&str] = &[
    "jasa website",
    "web design services",
    "jasa pembuatan website",
    "website services",
    "jasa bikin website",
    "open for website projects",
    "bikin website",
    "freelance web developer",
    "open jasa website",
    "hire me web developer",
    "terima jasa website",
    "website development services",
    "jasa web design",
    "custom website builder",
    "jasa landing page",
    "open commission website",
    "jasa toko online",
    "landing page designer",
    "jasa develop website",
    "ecommerce store developer",
];

fn contains_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| text.contains(needle))
}

fn has_word(text: &str, words: &[&str]) -> bool {
    let padded = format!(" {} ", text);
    words.iter().any(|word| {
        let needle = format!(" {} ", word.trim());
        padded.contains(&needle)
    })
}

fn detect_goal_intent(goal_lower: &str) -> &'static str {
    if contains_any(
        goal_lower,
        &[
            "loker",
            "lowongan",
            "hiring",
            "recruit",
            "rekrut",
            "job",
            "karir",
            "career",
            "vacancy",
            "dicari",
            "dibutuhkan",
            "info loker",
        ],
    ) {
        return "hiring";
    }
    if contains_any(
        goal_lower,
        &[
            "jasa",
            "offer",
            "menawarkan",
            "freelance",
            "hire me",
            "open commission",
            "layanan",
            "buka jasa",
            "terima jasa",
        ],
    ) && !contains_any(goal_lower, &["butuh", "need", "cari", "mencari", "looking for"])
    {
        return "offering_service";
    }
    "needs_service"
}

fn goal_topic_queries(goal_lower: &str) -> Vec<String> {
    let mut topic: Vec<&str> = Vec::new();
    if contains_any(goal_lower, &["toko online", "online store", "e-commerce", "ecommerce", "olshop"]) {
        topic.extend(["jasa toko online", "butuh toko online", "ecommerce website needed"]);
    }
    if contains_any(goal_lower, &["redesign", "revamp", "perbaiki website"]) {
        topic.extend(["jasa redesign website", "butuh redesign website", "website redesign needed"]);
    }
    if contains_any(goal_lower, &["landing page"]) {
        topic.extend(["jasa landing page", "butuh landing page"]);
    }
    if contains_any(goal_lower, &["aplikasi", "web app", "mobile app", "software", "sistem"]) {
        topic.extend(["jasa pembuatan aplikasi", "butuh aplikasi", "custom app developer"]);
    }
    topic.into_iter().map(str::to_string).collect()
}

fn rotate_deterministically(mut queries: Vec<String>, seed: i64) -> Vec<String> {
    if queries.is_empty() {
        return queries;
    }
    let len = queries.len() as i64;
    let shift = seed.rem_euclid(len) as usize;
    queries.rotate_left(shift);
    queries
}

pub fn plan_search_with_rules(
    goal: &str,
    keywords: &[String],
    max_queries: i64,
    language: &str,
    rotation_seed: Option<i64>,
) -> SearchPlan {
    let goal_lower = goal.trim().to_lowercase();
    let intent = detect_goal_intent(&goal_lower);
    let intent_label = match intent {
        "hiring" => "Hiring posts related to web developer.",
        "offering_service" => "Authors offering a service related to website.",
        _ => "Authors who need a service related to website.",
    };

    let mut queries: Vec<String> = Vec::new();
    let push_unique = |value: &str, queries: &mut Vec<String>| {
        let normalized = value.trim().to_lowercase();
        if !normalized.is_empty() && !queries.iter().any(|q| q.to_lowercase() == normalized) {
            queries.push(value.trim().to_string());
        }
    };

    for keyword in keywords {
        push_unique(keyword, &mut queries);
    }
    if language != "id" {
        for q in goal_topic_queries(&goal_lower) {
            push_unique(&q, &mut queries);
        }
    }
    let primary: &[&str] = match intent {
        "hiring" => HIRING_QUERIES,
        "offering_service" => OFFERING_QUERIES,
        _ => BUYER_QUERIES,
    };
    // Interleave Indonesian and English queries to keep language coverage.
    for pair in primary.chunks(2) {
        for q in pair {
            push_unique(q, &mut queries);
        }
    }
    if queries.is_empty() {
        let fallback = goal.trim().to_string();
        if !fallback.is_empty() {
            queries.push(fallback);
        }
    }
    let max_queries = max_queries.max(1) as usize;
    queries.truncate(max_queries);
    if let Some(seed) = rotation_seed {
        queries = rotate_deterministically(queries, seed);
    }

    let mut include_keywords: Vec<String> = WEBSITE_INCLUDE_KEYWORDS
        .iter()
        .map(|value| value.to_string())
        .collect();
    for keyword in keywords {
        let lowered = keyword.trim().to_lowercase();
        if !lowered.is_empty() && !include_keywords.iter().any(|item| *item == lowered) {
            include_keywords.insert(0, lowered);
        }
    }
    let exclude_keywords: Vec<String> = if intent == "needs_service" {
        vec![]
    } else if intent == "hiring" {
        vec!["butuh website".into(), "jasa website".into()]
    } else {
        vec!["lowongan".into(), "loker".into(), "hiring".into()]
    };

    SearchPlan {
        summary: intent_label.to_string(),
        queries,
        criteria: SearchPlanCriteria {
            intents: vec![intent.to_string()],
            include_keywords,
            exclude_keywords,
            relevant_only: false,
        },
        source: "rules".to_string(),
    }
}


fn infer_post_intent(item: &SearchResultItem) -> String {
    let Some(analysis) = &item.analysis else {
        return "other".to_string();
    };
    if let Some(post_intent) = &analysis.post_intent {
        if ["needs_service", "hiring", "offering_service", "discussion", "other"]
            .contains(&post_intent.as_str())
        {
            return post_intent.clone();
        }
    }
    let content = item.post.content.to_lowercase();
    if contains_any(&content, &["open for work", "open commission", "hire me", "terima jasa"]) {
        return "offering_service".to_string();
    }
    if contains_any(&content, &["lowongan", "loker", "hiring", "vacancy"]) {
        return "hiring".to_string();
    }
    match analysis.classification.as_str() {
        "Website Development Needed"
        | "Website Redesign Needed"
        | "E-commerce Website Needed"
        | "Web Application Needed"
        | "Looking for Web Developer" => "needs_service".to_string(),
        "General Business Discussion" => "discussion".to_string(),
        "Not Relevant" => {
            if analysis.is_relevant {
                "needs_service".to_string()
            } else {
                "other".to_string()
            }
        }
        _ => "needs_service".to_string(),
    }
}

fn matches_criteria_text(item: &SearchResultItem, analysis: &crate::models::LeadAnalysis, criteria: &SearchPlanCriteria) -> bool {
    let content = item.post.content.to_lowercase();
    if criteria
        .exclude_keywords
        .iter()
        .any(|keyword| content.contains(&keyword.to_lowercase()))
    {
        return false;
    }
    if criteria.include_keywords.is_empty() {
        return true;
    }
    let mut haystack_parts: Vec<String> = vec![item.post.content.clone()];
    haystack_parts.push(analysis.classification.clone());
    haystack_parts.push(analysis.intent.clone());
    haystack_parts.push(analysis.explanation.clone());
    if let Some(context) = &analysis.business_context {
        haystack_parts.push(context.clone());
    }
    if let Some(items) = analysis.requirements.as_array() {
        for value in items {
            if let Some(text) = value.as_str() {
                haystack_parts.push(text.to_string());
            }
        }
    }
    if let Some(items) = analysis.topics.as_array() {
        for value in items {
            if let Some(text) = value.as_str() {
                haystack_parts.push(text.to_string());
            }
        }
    }
    let haystack = haystack_parts.join(" ").to_lowercase();
    criteria
        .include_keywords
        .iter()
        .any(|keyword| haystack.contains(&keyword.to_lowercase()))
}

pub fn matches_search_item_criteria(item: &SearchResultItem, criteria: &SearchPlanCriteria) -> bool {
    if !is_plan_criteria_active(criteria) {
        return true;
    }
    let Some(analysis) = &item.analysis else {
        let status = if !item.analysis_status.is_empty() {
            item.analysis_status.as_str()
        } else if item.analysis_error.is_some() {
            "failed"
        } else {
            "pending"
        };
        return status != "skipped";
    };
    if criteria.relevant_only && !analysis.is_relevant {
        return false;
    }
    let wants_buyers = criteria.intents.iter().any(|intent| intent == "needs_service");
    if wants_buyers && crate::heuristic::detect_non_buyer_guard(&item.post.content).is_some() {
        return false;
    }
    if !criteria.intents.is_empty() {
        let intent = infer_post_intent(item);
        if !criteria.intents.iter().any(|wanted| *wanted == intent) {
            return false;
        }
    }
    matches_criteria_text(item, analysis, criteria)
}

pub fn filter_search_results_by_criteria(
    items: Vec<SearchResultItem>,
    criteria: &SearchPlanCriteria,
) -> Vec<SearchResultItem> {
    if !is_plan_criteria_active(criteria) {
        return items;
    }
    items
        .into_iter()
        .filter(|item| matches_search_item_criteria(item, criteria))
        .collect()
}
