use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use worker::*;

use crate::api::{new_id, now_iso, ApiError, ApiResult};
use crate::domain::{
    is_one_of, normalize_threads_community_ids,
    sort_by_published_at_desc, LEAD_CATEGORIES, PRIORITIES, SEARCH_POST_LANGUAGES,
    SEARCH_SOURCES,
};
use crate::models::*;

const POST_COLUMNS: &str = "id, user_id AS userId, source, external_post_id AS externalPostId, \
    author_identifier AS authorIdentifier, content, permalink, published_at AS publishedAt, \
    retrieved_at AS retrievedAt, community_id AS communityId, seen_in_search_at AS seenInSearchAt, \
    created_at AS createdAt";
const LEAD_COLUMNS: &str = "id, user_id AS userId, post_id AS postId, analysis_id AS analysisId, \
    status, notes, created_at AS createdAt, updated_at AS updatedAt";
const LEAD_JOINED_COLUMNS: &str = "l.id, l.user_id AS userId, l.post_id AS postId, \
    l.analysis_id AS analysisId, l.status, l.notes, l.created_at AS createdAt, \
    l.updated_at AS updatedAt";
const ANALYSIS_COLUMNS: &str = "id, post_id AS postId, user_id AS userId, \
    is_relevant AS isRelevant, classification, intent, business_context AS businessContext, \
    requirements, intent_score AS intentScore, relevance_score AS relevanceScore, \
    specificity_score AS specificityScore, opportunity_score AS opportunityScore, score, priority, \
    explanation, suggested_reply AS suggestedReply, model_provider AS modelProvider, \
    model_name AS modelName, prompt_version AS promptVersion, goal_match AS goalMatch, \
    goal_match_reason AS goalMatchReason, goal_text AS goalText, post_intent AS postIntent, topics, \
    feedback, feedback_updated_at AS feedbackUpdatedAt, created_at AS createdAt";
const REPLY_COLUMNS: &str = "id, lead_id AS leadId, user_id AS userId, \
    generated_content AS generatedContent, model_provider AS modelProvider, sent_at AS sentAt, \
    remote_reply_id AS remoteReplyId, send_source AS sendSource, created_at AS createdAt, \
    updated_at AS updatedAt";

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

fn js_opt_bool(value: Option<bool>) -> JsValue {
    match value {
        Some(value) => js_int(if value { 1 } else { 0 }),
        None => JsValue::null(),
    }
}

pub async fn query_all<T: DeserializeOwned>(
    db: &EngineDatabase,
    sql: &str,
    values: &[JsValue],
) -> ApiResult<Vec<T>> {
    let stmt = db.prepare(sql);
    let stmt = if values.is_empty() {
        stmt
    } else {
        stmt.bind(values).map_err(ApiError::internal)?
    };
    let result = stmt.all().await.map_err(ApiError::internal)?;
    result.results::<T>().map_err(ApiError::internal)
}

pub async fn query_first<T: DeserializeOwned>(
    db: &EngineDatabase,
    sql: &str,
    values: &[JsValue],
) -> ApiResult<Option<T>> {
    let stmt = db.prepare(sql);
    let stmt = if values.is_empty() {
        stmt
    } else {
        stmt.bind(values).map_err(ApiError::internal)?
    };
    let row: Option<T> = stmt.first(None).await.map_err(ApiError::internal)?;
    Ok(row)
}

async fn raw_run(db: &EngineDatabase, sql: &str, values: &[JsValue]) -> Result<EngineResult> {
    let stmt = db.prepare(sql);
    let stmt = if values.is_empty() {
        stmt
    } else {
        stmt.bind(values)?
    };
    stmt.run().await
}

pub async fn execute(db: &EngineDatabase, sql: &str, values: &[JsValue]) -> ApiResult<EngineResult> {
    raw_run(db, sql, values)
        .await
        .map_err(ApiError::internal)
}

fn changed_rows(result: &EngineResult) -> usize {
    result
        .meta()
        .ok()
        .flatten()
        .and_then(|meta| meta.changes)
        .unwrap_or(0)
}

async fn fetch_posts(
    db: &EngineDatabase,
    user_id: &str,
    ids: &[String],
) -> ApiResult<HashMap<String, Post>> {
    let mut map = HashMap::new();
    let unique: Vec<String> = ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    for chunk in unique.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!("SELECT {POST_COLUMNS} FROM posts WHERE id IN ({placeholders})");
        let mut values = Vec::with_capacity(chunk.len());
        for id in chunk {
            values.push(js_str(id));
        }
        for post in query_all::<Post>(db, &sql, &values).await? {
            if post.user_id == user_id {
                map.insert(post.id.clone(), post);
            }
        }
    }
    Ok(map)
}

async fn fetch_analyses(
    db: &EngineDatabase,
    user_id: &str,
    ids: &[String],
) -> ApiResult<HashMap<String, LeadAnalysis>> {
    let mut map = HashMap::new();
    let unique: Vec<String> = ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    for chunk in unique.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql =
            format!("SELECT {ANALYSIS_COLUMNS} FROM lead_analysis WHERE id IN ({placeholders})");
        let mut values = Vec::with_capacity(chunk.len());
        for id in chunk {
            values.push(js_str(id));
        }
        for analysis in query_all::<LeadAnalysis>(db, &sql, &values).await? {
            if analysis.user_id == user_id {
                map.insert(analysis.id.clone(), analysis);
            }
        }
    }
    Ok(map)
}

async fn fetch_analyses_by_posts(
    db: &EngineDatabase,
    user_id: &str,
    post_ids: &[String],
) -> ApiResult<HashMap<String, LeadAnalysis>> {
    let mut map = HashMap::new();
    let unique: Vec<String> = post_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    for chunk in unique.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT {ANALYSIS_COLUMNS} FROM lead_analysis WHERE post_id IN ({placeholders})"
        );
        let mut values = Vec::with_capacity(chunk.len());
        for id in chunk {
            values.push(js_str(id));
        }
        for analysis in query_all::<LeadAnalysis>(db, &sql, &values).await? {
            if analysis.user_id == user_id {
                map.insert(analysis.post_id.clone(), analysis);
            }
        }
    }
    Ok(map)
}

async fn fetch_leads_by_posts(
    db: &EngineDatabase,
    user_id: &str,
    post_ids: &[String],
) -> ApiResult<HashMap<String, String>> {
    #[derive(Deserialize)]
    struct LeadIdRow {
        id: String,
        #[serde(rename = "postId")]
        post_id: String,
    }
    let mut map = HashMap::new();
    let unique: Vec<String> = post_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    for chunk in unique.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT id, post_id AS postId FROM leads WHERE user_id = ? AND post_id IN ({placeholders})"
        );
        let mut values = Vec::with_capacity(chunk.len() + 1);
        values.push(js_str(user_id));
        for id in chunk {
            values.push(js_str(id));
        }
        for row in query_all::<LeadIdRow>(db, &sql, &values).await? {
            map.insert(row.post_id, row.id);
        }
    }
    Ok(map)
}

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------

pub async fn get_post(db: &EngineDatabase, user_id: &str, post_id: &str) -> ApiResult<Option<Post>> {
    query_first::<Post>(
        db,
        &format!("SELECT {POST_COLUMNS} FROM posts WHERE id = ? AND user_id = ? LIMIT 1"),
        &[js_str(post_id), js_str(user_id)],
    )
    .await
}

pub async fn get_analysis(
    db: &EngineDatabase,
    user_id: &str,
    analysis_id: &str,
) -> ApiResult<Option<LeadAnalysis>> {
    query_first::<LeadAnalysis>(
        db,
        &format!("SELECT {ANALYSIS_COLUMNS} FROM lead_analysis WHERE id = ? AND user_id = ? LIMIT 1"),
        &[js_str(analysis_id), js_str(user_id)],
    )
    .await
}

pub async fn get_analysis_by_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Option<LeadAnalysis>> {
    query_first::<LeadAnalysis>(
        db,
        &format!(
            "SELECT {ANALYSIS_COLUMNS} FROM lead_analysis WHERE user_id = ? AND post_id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(post_id)],
    )
    .await
}

pub async fn get_lead(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
) -> ApiResult<Option<Lead>> {
    query_first::<Lead>(
        db,
        &format!("SELECT {LEAD_COLUMNS} FROM leads WHERE id = ? AND user_id = ? LIMIT 1"),
        &[js_str(lead_id), js_str(user_id)],
    )
    .await
}

pub async fn find_lead_by_post(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Option<Lead>> {
    query_first::<Lead>(
        db,
        &format!("SELECT {LEAD_COLUMNS} FROM leads WHERE user_id = ? AND post_id = ? LIMIT 1"),
        &[js_str(user_id), js_str(post_id)],
    )
    .await
}

pub async fn list_leads(db: &EngineDatabase, user_id: &str) -> ApiResult<Vec<LeadListItem>> {
    let leads: Vec<Lead> = query_all(
        db,
        &format!("SELECT {LEAD_COLUMNS} FROM leads WHERE user_id = ? ORDER BY created_at DESC"),
        &[js_str(user_id)],
    )
    .await?;

    let post_ids: Vec<String> = leads.iter().map(|lead| lead.post_id.clone()).collect();
    let analysis_ids: Vec<String> = leads.iter().map(|lead| lead.analysis_id.clone()).collect();
    let posts = fetch_posts(db, user_id, &post_ids).await?;
    let analyses = fetch_analyses(db, user_id, &analysis_ids).await?;

    let mut items = Vec::with_capacity(leads.len());
    for lead in leads {
        let Some(post) = posts.get(&lead.post_id).cloned() else {
            continue;
        };
        let Some(analysis) = analyses.get(&lead.analysis_id).cloned() else {
            continue;
        };
        items.push(LeadListItem {
            lead,
            post,
            analysis,
        });
    }
    Ok(items)
}

pub struct LeadPageFilters<'a> {
    pub status: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub category: Option<&'a str>,
    pub source: Option<&'a str>,
    pub query: Option<&'a str>,
}

pub struct LeadPageResult {
    pub items: Vec<LeadListItem>,
    pub total: i64,
}

fn lead_page_from_clause(
    user_id: &str,
    filters: &LeadPageFilters<'_>,
) -> (String, Vec<JsValue>) {
    let mut clause = String::from(
        "FROM leads l \
         JOIN posts p ON p.id = l.post_id AND p.user_id = l.user_id \
         JOIN lead_analysis a ON a.id = l.analysis_id AND a.user_id = l.user_id \
         WHERE l.user_id = ?",
    );
    let mut values = vec![js_str(user_id)];
    if let Some(status) = filters.status {
        clause.push_str(" AND l.status = ?");
        values.push(js_str(status));
    }
    if let Some(priority) = filters.priority {
        clause.push_str(" AND a.priority = ?");
        values.push(js_str(priority));
    }
    if let Some(category) = filters.category {
        clause.push_str(" AND a.classification = ?");
        values.push(js_str(category));
    }
    if let Some(source) = filters.source {
        clause.push_str(" AND p.source = ?");
        values.push(js_str(source));
    }
    let query = filters
        .query
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    if let Some(query) = query {
        clause.push_str(
            " AND strpos(lower(\
                COALESCE(p.content, '') || ' ' || COALESCE(p.author_identifier, '') || ' ' || COALESCE(l.notes, '') \
                || ' ' || COALESCE(a.classification, '') || ' ' || COALESCE(a.intent, '') || ' ' || COALESCE(a.explanation, '') \
                || ' ' || replace(replace(replace(replace(COALESCE(a.requirements, '[]'), '[', ' '), ']', ' '), '\"', ' '), ',', ' ')\
             ), ?) > 0",
        );
        values.push(js_str(&query));
    }
    (clause, values)
}

pub async fn count_leads(db: &EngineDatabase, user_id: &str) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let row: Option<CountRow> = query_first(
        db,
        "SELECT COUNT(*) AS count FROM leads WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?;
    Ok(row.map(|row| row.count).unwrap_or(0))
}

pub async fn list_lead_slice(
    db: &EngineDatabase,
    user_id: &str,
    filters: &LeadPageFilters<'_>,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<LeadListItem>> {
    let (from_clause, values) = lead_page_from_clause(user_id, filters);
    let mut page_values = values;
    page_values.push(js_int(limit));
    page_values.push(js_int(offset));
    let leads: Vec<Lead> = query_all(
        db,
        &format!(
            "SELECT {LEAD_JOINED_COLUMNS} {from_clause} \
             ORDER BY l.created_at DESC LIMIT ? OFFSET ?"
        ),
        &page_values,
    )
    .await?;

    let post_ids: Vec<String> = leads.iter().map(|lead| lead.post_id.clone()).collect();
    let analysis_ids: Vec<String> = leads.iter().map(|lead| lead.analysis_id.clone()).collect();
    let (posts, analyses) = futures_util::future::join(
        fetch_posts(db, user_id, &post_ids),
        fetch_analyses(db, user_id, &analysis_ids),
    )
    .await;
    let posts = posts?;
    let analyses = analyses?;

    let mut items = Vec::with_capacity(leads.len());
    for lead in leads {
        let Some(post) = posts.get(&lead.post_id).cloned() else {
            continue;
        };
        let Some(analysis) = analyses.get(&lead.analysis_id).cloned() else {
            continue;
        };
        items.push(LeadListItem {
            lead,
            post,
            analysis,
        });
    }
    Ok(items)
}

pub async fn list_leads_page(
    db: &EngineDatabase,
    user_id: &str,
    filters: &LeadPageFilters<'_>,
    limit: i64,
    offset: i64,
) -> ApiResult<LeadPageResult> {
    let (from_clause, values) = lead_page_from_clause(user_id, filters);
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let count_sql = format!("SELECT COUNT(*) AS count {from_clause}");
    let total_fut = query_first::<CountRow>(db, &count_sql, &values);
    let items_fut = list_lead_slice(db, user_id, filters, limit, offset);
    let (total_row, items) = futures_util::future::join(total_fut, items_fut).await;
    let total = total_row?.map(|row| row.count).unwrap_or(0);
    let items = items?;
    Ok(LeadPageResult { items, total })
}

pub struct LeadDashboardCounts {
    pub statuses: HashMap<String, i64>,
    pub priorities: HashMap<String, i64>,
    pub categories: HashMap<String, i64>,
}

/// Aggregate lead counts grouped by status, priority, and category in one
/// query so the dashboard does not need to transfer every saved lead.
pub async fn lead_dashboard_counts(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<LeadDashboardCounts> {
    #[derive(Deserialize)]
    struct GroupRow {
        kind: String,
        key: String,
        count: i64,
    }
    let sql = "SELECT 'status' AS kind, l.status AS key, COUNT(*) AS count \
         FROM leads l \
         JOIN posts p ON p.id = l.post_id AND p.user_id = l.user_id \
         JOIN lead_analysis a ON a.id = l.analysis_id AND a.user_id = l.user_id \
         WHERE l.user_id = ? GROUP BY l.status \
         UNION ALL \
         SELECT 'priority' AS kind, a.priority AS key, COUNT(*) AS count \
         FROM leads l \
         JOIN posts p ON p.id = l.post_id AND p.user_id = l.user_id \
         JOIN lead_analysis a ON a.id = l.analysis_id AND a.user_id = l.user_id \
         WHERE l.user_id = ? GROUP BY a.priority \
         UNION ALL \
         SELECT 'category' AS kind, a.classification AS key, COUNT(*) AS count \
         FROM leads l \
         JOIN posts p ON p.id = l.post_id AND p.user_id = l.user_id \
         JOIN lead_analysis a ON a.id = l.analysis_id AND a.user_id = l.user_id \
         WHERE l.user_id = ? GROUP BY a.classification";
    let rows = query_all::<GroupRow>(
        db,
        sql,
        &[js_str(user_id), js_str(user_id), js_str(user_id)],
    )
    .await?;
    let mut counts = LeadDashboardCounts {
        statuses: HashMap::new(),
        priorities: HashMap::new(),
        categories: HashMap::new(),
    };
    for row in rows {
        match row.kind.as_str() {
            "status" => {
                counts.statuses.insert(row.key, row.count);
            }
            "priority" => {
                counts.priorities.insert(row.key, row.count);
            }
            "category" => {
                counts.categories.insert(row.key, row.count);
            }
            _ => {}
        }
    }
    Ok(counts)
}

pub async fn list_lead_post_ids(db: &EngineDatabase, user_id: &str) -> ApiResult<Vec<String>> {
    #[derive(Deserialize)]
    struct PostIdRow {
        #[serde(rename = "postId")]
        post_id: String,
    }
    let rows = query_all::<PostIdRow>(
        db,
        "SELECT post_id AS postId FROM leads WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?;
    Ok(rows.into_iter().map(|row| row.post_id).collect())
}

pub async fn list_lead_post_links_for_posts(
    db: &EngineDatabase,
    user_id: &str,
    post_ids: &[String],
) -> ApiResult<HashMap<String, String>> {
    #[derive(Deserialize)]
    struct LeadLinkRow {
        id: String,
        #[serde(rename = "postId")]
        post_id: String,
    }
    let unique_posts: Vec<String> = post_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut links = HashMap::new();
    for chunk in unique_posts.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT id, post_id AS postId FROM leads \
             WHERE user_id = ? AND post_id IN ({placeholders})"
        );
        let mut values = Vec::with_capacity(chunk.len() + 1);
        values.push(js_str(user_id));
        for id in chunk {
            values.push(js_str(id));
        }
        for row in query_all::<LeadLinkRow>(db, &sql, &values).await? {
            links.insert(row.post_id, row.id);
        }
    }
    Ok(links)
}

/// Leads that can be considered for scheduled auto-reply: sendable status and
/// a relevant analysis at or above the auto-reply score threshold. Mirrors the
/// status/relevance/score filters applied by the scheduler.
pub async fn list_sendable_qualified_leads(
    db: &EngineDatabase,
    user_id: &str,
    min_score: i64,
) -> ApiResult<Vec<LeadListItem>> {
    let mut leads: Vec<Lead> = query_all(
        db,
        &format!(
            "SELECT {LEAD_JOINED_COLUMNS} FROM leads l \
             JOIN lead_analysis a ON a.id = l.analysis_id AND a.user_id = l.user_id \
             WHERE l.user_id = ? \
               AND l.status IN ('New', 'Qualified') \
               AND a.is_relevant = 1 AND a.score >= ?"
        ),
        &[js_str(user_id), js_int(min_score)],
    )
    .await?;
    // Preserve `list_leads` ordering so duplicate post lookups resolve identically.
    leads.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let post_ids: Vec<String> = leads.iter().map(|lead| lead.post_id.clone()).collect();
    let analysis_ids: Vec<String> = leads.iter().map(|lead| lead.analysis_id.clone()).collect();
    let posts = fetch_posts(db, user_id, &post_ids).await?;
    let analyses = fetch_analyses(db, user_id, &analysis_ids).await?;
    let mut items = Vec::with_capacity(leads.len());
    for lead in leads {
        let Some(post) = posts.get(&lead.post_id).cloned() else {
            continue;
        };
        let Some(analysis) = analyses.get(&lead.analysis_id).cloned() else {
            continue;
        };
        items.push(LeadListItem {
            lead,
            post,
            analysis,
        });
    }
    Ok(items)
}

pub async fn get_lead_detail(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
) -> ApiResult<Option<LeadDetail>> {
    let Some(lead) = get_lead(db, user_id, lead_id).await? else {
        return Ok(None);
    };
    let Some(post) = get_post(db, user_id, &lead.post_id).await? else {
        return Ok(None);
    };
    let Some(analysis) = get_analysis(db, user_id, &lead.analysis_id).await? else {
        return Ok(None);
    };
    let replies: Vec<ReplySuggestion> = query_all(
        db,
        &format!(
            "SELECT {REPLY_COLUMNS} FROM reply_suggestions WHERE lead_id = ? AND user_id = ? ORDER BY created_at DESC"
        ),
        &[js_str(lead_id), js_str(user_id)],
    )
    .await?;
    Ok(Some(LeadDetail {
        lead,
        post,
        analysis,
        replies,
    }))
}

pub async fn save_fallback_analysis(
    db: &EngineDatabase,
    user_id: &str,
    post: &Post,
) -> ApiResult<LeadAnalysis> {
    if let Some(existing) = get_analysis_by_post(db, user_id, &post.id).await? {
        return Ok(existing);
    }
    let heuristic =
        crate::heuristic::analyze_heuristic(&post.content, post.author_identifier.as_deref());
    let id = new_id();
    let now = now_iso();
    let requirements = serde_json::to_string(&heuristic.requirements).unwrap_or_else(|_| "[]".into());
    let topics = serde_json::to_string(&heuristic.topics).unwrap_or_else(|_| "[]".into());
    let values = [
        js_str(&id),
        js_str(&post.id),
        js_str(user_id),
        js_int(if heuristic.is_relevant { 1 } else { 0 }),
        js_str(&heuristic.classification),
        js_str(&heuristic.intent),
        js_int(heuristic.intent_score),
        js_int(heuristic.relevance_score),
        js_int(heuristic.specificity_score),
        js_int(heuristic.opportunity_score),
        js_int(heuristic.score),
        js_str(&heuristic.priority),
        js_str(&heuristic.explanation),
        js_opt(heuristic.suggested_reply.as_deref()),
        js_str("demo-heuristic"),
        js_str(&now),
        js_opt(heuristic.business_context.as_deref()),
        js_str(&requirements),
        js_str("heuristic"),
        js_str("v1"),
        js_opt(Some(heuristic.post_intent.as_str())),
        js_str(&topics),
    ];
    let sql = "INSERT INTO lead_analysis \
        (id, post_id, user_id, is_relevant, classification, intent, intent_score, relevance_score, \
         specificity_score, opportunity_score, score, priority, explanation, suggested_reply, \
         model_provider, created_at, business_context, requirements, model_name, prompt_version, \
         post_intent, topics) \
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    match raw_run(db, sql, &values).await {
        Ok(_) => {}
        Err(error) => {
            let text = error.to_string();
            if !(text.contains("UNIQUE") || text.contains("constraint")) {
                return Err(ApiError::internal(error));
            }
        }
    }
    get_analysis_by_post(db, user_id, &post.id)
        .await?
        .ok_or_else(|| ApiError::internal("analysis row missing after insert"))
}

pub async fn create_lead(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    analysis_id: &str,
) -> ApiResult<Lead> {
    let id = new_id();
    let now = now_iso();
    let values = [
        js_str(&id),
        js_str(user_id),
        js_str(post_id),
        js_str(analysis_id),
        js_str("New"),
        js_str(""),
        js_str(&now),
        js_str(&now),
    ];
    let sql = "INSERT INTO leads (id, user_id, post_id, analysis_id, status, notes, created_at, updated_at) \
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
    match raw_run(db, sql, &values).await {
        Ok(_) => {}
        Err(error) => {
            let text = error.to_string();
            if text.contains("UNIQUE") || text.contains("constraint") {
                if let Some(existing) = find_lead_by_post(db, user_id, post_id).await? {
                    return Ok(existing);
                }
            }
            return Err(ApiError::internal(error));
        }
    }
    get_lead(db, user_id, &id)
        .await?
        .ok_or_else(|| ApiError::internal("lead row missing after insert"))
}

pub async fn update_lead(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    status: Option<&str>,
    notes: Option<&str>,
) -> ApiResult<Option<Lead>> {
    let now = now_iso();
    let values = [
        js_opt(status),
        js_opt(notes),
        js_str(&now),
        js_str(lead_id),
        js_str(user_id),
    ];
    execute(
        db,
        "UPDATE leads SET status = COALESCE(?, status), notes = COALESCE(?, notes), updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &values,
    )
    .await?;
    get_lead(db, user_id, lead_id).await
}

pub async fn delete_lead(db: &EngineDatabase, user_id: &str, lead_id: &str) -> ApiResult<bool> {
    let result = execute(
        db,
        "DELETE FROM leads WHERE id = ? AND user_id = ?",
        &[js_str(lead_id), js_str(user_id)],
    )
    .await?;
    Ok(changed_rows(&result) > 0)
}

// ---------------------------------------------------------------------------
// Search history
// ---------------------------------------------------------------------------

const SEARCH_HISTORY_COLUMNS: &str = "id, user_id AS userId, data_source AS dataSource, keyword, \
    parameters, status, result_count AS resultCount, error_message AS errorMessage, \
    error_code AS errorCode, COALESCE(completed_at, created_at) AS completedAt, \
    created_at AS createdAt";

pub async fn list_search_history(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<SearchHistoryRecord>> {
    query_all(
        db,
        &format!(
            "SELECT {SEARCH_HISTORY_COLUMNS} FROM search_history WHERE user_id = ? \
             ORDER BY created_at DESC LIMIT ? OFFSET ?"
        ),
        &[js_str(user_id), js_int(limit), js_int(offset)],
    )
    .await
}

pub async fn count_search_history(db: &EngineDatabase, user_id: &str) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let row: Option<CountRow> = query_first(
        db,
        "SELECT COUNT(*) AS count FROM search_history WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?;
    Ok(row.map(|row| row.count).unwrap_or(0))
}

pub async fn get_search_history(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
) -> ApiResult<Option<SearchHistoryRecord>> {
    query_first(
        db,
        &format!(
            "SELECT {SEARCH_HISTORY_COLUMNS} FROM search_history WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(history_id), js_str(user_id)],
    )
    .await
}

pub async fn delete_search_history(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
) -> ApiResult<bool> {
    let result = execute(
        db,
        "DELETE FROM search_history WHERE id = ? AND user_id = ?",
        &[js_str(history_id), js_str(user_id)],
    )
    .await?;
    Ok(changed_rows(&result) > 0)
}

#[derive(Deserialize)]
struct SearchResultJoinRow {
    #[serde(rename = "pId")]
    p_id: String,
    #[serde(rename = "pUserId")]
    p_user_id: String,
    #[serde(rename = "pSource")]
    p_source: String,
    #[serde(rename = "pExternalPostId")]
    p_external_post_id: String,
    #[serde(rename = "pAuthorIdentifier")]
    p_author_identifier: Option<String>,
    #[serde(rename = "pContent")]
    p_content: String,
    #[serde(rename = "pPermalink")]
    p_permalink: Option<String>,
    #[serde(rename = "pPublishedAt")]
    p_published_at: Option<String>,
    #[serde(rename = "pRetrievedAt")]
    p_retrieved_at: Option<String>,
    #[serde(rename = "pCommunityId")]
    p_community_id: Option<String>,
    #[serde(rename = "pSeenInSearchAt")]
    p_seen_in_search_at: Option<String>,
    #[serde(rename = "pCreatedAt")]
    p_created_at: String,
    #[serde(rename = "rAnalysisStatus")]
    r_analysis_status: Option<String>,
    #[serde(rename = "rAnalysisErrorCode")]
    r_analysis_error_code: Option<String>,
    #[serde(rename = "rAnalysisErrorMessage")]
    r_analysis_error_message: Option<String>,
    #[serde(rename = "rAnalysisAttempts")]
    r_analysis_attempts: Option<i64>,
    #[serde(rename = "rAnalysisDeferred", deserialize_with = "de_bool")]
    r_analysis_deferred: bool,
    #[serde(rename = "rLeaseExpiresAt")]
    r_lease_expires_at: Option<String>,
}

pub async fn get_search_history_results(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
) -> ApiResult<Vec<SearchResultItem>> {
    let rows: Vec<SearchResultJoinRow> = query_all(
        db,
        "SELECT p.id AS pId, p.user_id AS pUserId, p.source AS pSource, \
                p.external_post_id AS pExternalPostId, p.author_identifier AS pAuthorIdentifier, \
                p.content AS pContent, p.permalink AS pPermalink, p.published_at AS pPublishedAt, \
                p.retrieved_at AS pRetrievedAt, p.community_id AS pCommunityId, \
                p.seen_in_search_at AS pSeenInSearchAt, p.created_at AS pCreatedAt, \
                r.analysis_status AS rAnalysisStatus, r.analysis_error_code AS rAnalysisErrorCode, \
                r.analysis_error_message AS rAnalysisErrorMessage, \
                r.analysis_attempts AS rAnalysisAttempts, \
                r.analysis_deferred AS rAnalysisDeferred, r.lease_expires_at AS rLeaseExpiresAt \
         FROM search_history_results r JOIN posts p ON p.id = r.post_id \
         WHERE r.search_id = ? AND r.user_id = ? ORDER BY r.position ASC",
        &[js_str(history_id), js_str(user_id)],
    )
    .await?;

    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut posts = Vec::with_capacity(rows.len());
    let mut post_ids = Vec::with_capacity(rows.len());
    for row in rows {
        if row.p_user_id != user_id {
            continue;
        }
        post_ids.push(row.p_id.clone());
        posts.push(SearchResultItem {
            post: Post {
                id: row.p_id,
                user_id: row.p_user_id,
                source: row.p_source,
                external_post_id: row.p_external_post_id,
                author_identifier: row.p_author_identifier,
                content: row.p_content,
                permalink: row.p_permalink,
                published_at: row.p_published_at,
                retrieved_at: row.p_retrieved_at,
                community_id: row.p_community_id,
                seen_in_search_at: row.p_seen_in_search_at,
                created_at: row.p_created_at,
            },
            analysis: None,
            analysis_error: row.r_analysis_error_message,
            analysis_error_code: row.r_analysis_error_code,
            analysis_status: row
                .r_analysis_status
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "pending".to_string()),
            analysis_attempts: row.r_analysis_attempts.unwrap_or(0),
            analysis_deferred: row.r_analysis_deferred,
            analysis_lease_expires_at: row.r_lease_expires_at,
            lead_id: None,
        });
    }

    if posts.is_empty() {
        return Ok(Vec::new());
    }

    let (analyses, leads) = futures_util::future::join(
        fetch_analyses_by_posts(db, user_id, &post_ids),
        fetch_leads_by_posts(db, user_id, &post_ids),
    )
    .await;
    let analyses = analyses?;
    let leads = leads?;
    for item in posts.iter_mut() {
        item.analysis = analyses.get(&item.post.id).cloned();
        item.lead_id = leads.get(&item.post.id).cloned();
    }

    sort_by_published_at_desc(&mut posts, |item| item.post.published_at.as_deref());
    Ok(posts)
}

// ---------------------------------------------------------------------------
// Local business leads
// ---------------------------------------------------------------------------

const LOCAL_LEAD_SELECT: &str = "SELECT id, user_id AS userId, place_id AS placeId, name, category, \
    address, phone, website_url AS websiteUrl, \
    CASE WHEN website_status IN ('NO_WEBSITE','SOCIAL_ONLY','HAS_WEBSITE') THEN website_status \
         ELSE 'NO_WEBSITE' END AS websiteStatus, \
    google_maps_url AS googleMapsUrl, latitude, longitude, rating, review_count AS reviewCount, \
    business_status AS businessStatus, 'google_places' AS source, \
    CASE WHEN confidence IN ('high','medium','low') THEN confidence ELSE 'low' END AS confidence, \
    contacted, CASE WHEN contacted = 1 THEN contacted_at ELSE NULL END AS contactedAt, \
    created_at AS createdAt, updated_at AS updatedAt \
    FROM local_business_leads";

pub async fn list_local_leads(db: &EngineDatabase, user_id: &str) -> ApiResult<Vec<LocalBusinessLead>> {
    query_all(
        db,
        &format!(
            "{LOCAL_LEAD_SELECT} WHERE user_id = ? \
             ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 500"
        ),
        &[js_str(user_id)],
    )
    .await
}

pub struct LocalLeadPageQuery<'a> {
    pub place_ids: Option<&'a [String]>,
    pub status: Option<&'a str>,
    pub contact: Option<&'a str>,
    pub q: Option<&'a str>,
    pub sort_contacted: bool,
    pub limit: i64,
    pub offset: i64,
}

pub struct LocalLeadPage {
    pub items: Vec<LocalBusinessLead>,
    pub total: i64,
    pub scope_total: i64,
    pub no_website: i64,
    pub social_only: i64,
    pub has_website: i64,
    pub contacted: i64,
    pub uncontacted: i64,
}

fn local_lead_scope_clause(
    user_id: &str,
    place_ids: Option<&[String]>,
) -> (String, Vec<JsValue>) {
    let mut clause = String::from("WHERE user_id = ?");
    let mut values = vec![js_str(user_id)];
    if let Some(ids) = place_ids {
        if ids.is_empty() {
            clause.push_str(" AND 1 = 0");
        } else {
            let placeholders = vec!["?"; ids.len()].join(", ");
            clause.push_str(&format!(" AND place_id IN ({placeholders})"));
            for id in ids {
                values.push(js_str(id));
            }
        }
    }
    (clause, values)
}

pub async fn list_local_leads_page(
    db: &EngineDatabase,
    user_id: &str,
    query: &LocalLeadPageQuery<'_>,
) -> ApiResult<LocalLeadPage> {
    #[derive(Deserialize)]
    struct SummaryRow {
        #[serde(rename = "scopeTotal")]
        scope_total: i64,
        #[serde(rename = "noWebsite")]
        no_website: i64,
        #[serde(rename = "socialOnly")]
        social_only: i64,
        #[serde(rename = "hasWebsite")]
        has_website: i64,
        contacted: i64,
        uncontacted: i64,
    }
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }

    let (scope_clause, scope_values) = local_lead_scope_clause(user_id, query.place_ids);
    let summary_sql = format!(
        "SELECT COUNT(*) AS scopeTotal, \
         COALESCE(SUM(CASE WHEN website_status = 'NO_WEBSITE' THEN 1 ELSE 0 END), 0) AS noWebsite, \
         COALESCE(SUM(CASE WHEN website_status = 'SOCIAL_ONLY' THEN 1 ELSE 0 END), 0) AS socialOnly, \
         COALESCE(SUM(CASE WHEN website_status = 'HAS_WEBSITE' THEN 1 ELSE 0 END), 0) AS hasWebsite, \
         COALESCE(SUM(CASE WHEN contacted = 1 THEN 1 ELSE 0 END), 0) AS contacted, \
         COALESCE(SUM(CASE WHEN contacted = 0 THEN 1 ELSE 0 END), 0) AS uncontacted \
         FROM local_business_leads {scope_clause}"
    );
    let summary = query_first::<SummaryRow>(db, &summary_sql, &scope_values)
        .await?
        .unwrap_or(SummaryRow {
            scope_total: 0,
            no_website: 0,
            social_only: 0,
            has_website: 0,
            contacted: 0,
            uncontacted: 0,
        });

    let (mut filtered_clause, mut filtered_values) =
        local_lead_scope_clause(user_id, query.place_ids);
    if let Some(status) = query.status {
        filtered_clause.push_str(" AND website_status = ?");
        filtered_values.push(js_str(status));
    }
    if let Some(contact) = query.contact {
        if contact == "contacted" {
            filtered_clause.push_str(" AND contacted = 1");
        } else if contact == "uncontacted" {
            filtered_clause.push_str(" AND contacted = 0");
        }
    }
    let search = query
        .q
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    if let Some(search) = search {
        filtered_clause.push_str(
            " AND (LOWER(COALESCE(name, '')) LIKE ? \
             OR LOWER(COALESCE(category, '')) LIKE ? \
             OR LOWER(COALESCE(address, '')) LIKE ? \
             OR LOWER(COALESCE(phone, '')) LIKE ?)",
        );
        let pattern = format!("%{search}%");
        filtered_values.push(js_str(&pattern));
        filtered_values.push(js_str(&pattern));
        filtered_values.push(js_str(&pattern));
        filtered_values.push(js_str(&pattern));
    }

    let count_sql = format!(
        "SELECT COUNT(*) AS count FROM local_business_leads {filtered_clause}"
    );
    let total = query_first::<CountRow>(db, &count_sql, &filtered_values)
        .await?
        .map(|row| row.count)
        .unwrap_or(0);

    let order = if query.sort_contacted {
        "COALESCE(contacted_at, updated_at) DESC, updated_at DESC, id DESC"
    } else {
        "updated_at DESC, created_at DESC, id DESC"
    };
    filtered_values.push(js_int(query.limit.max(1)));
    filtered_values.push(js_int(query.offset.max(0)));
    let items_sql = format!(
        "{LOCAL_LEAD_SELECT} {filtered_clause} ORDER BY {order} LIMIT ? OFFSET ?"
    );
    let items = query_all::<LocalBusinessLead>(db, &items_sql, &filtered_values).await?;

    Ok(LocalLeadPage {
        items,
        total,
        scope_total: summary.scope_total,
        no_website: summary.no_website,
        social_only: summary.social_only,
        has_website: summary.has_website,
        contacted: summary.contacted,
        uncontacted: summary.uncontacted,
    })
}

async fn get_local_lead(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
) -> ApiResult<Option<LocalBusinessLead>> {
    query_first(
        db,
        &format!("{LOCAL_LEAD_SELECT} WHERE id = ? AND user_id = ? LIMIT 1"),
        &[js_str(lead_id), js_str(user_id)],
    )
    .await
}

pub async fn update_local_lead_contacted(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    contacted: bool,
) -> ApiResult<Option<LocalBusinessLead>> {
    let contacted_at = if contacted {
        Some(now_iso())
    } else {
        None
    };
    let values = [
        js_int(if contacted { 1 } else { 0 }),
        js_opt(contacted_at.as_deref()),
        js_str(lead_id),
        js_str(user_id),
    ];
    execute(
        db,
        "UPDATE local_business_leads SET contacted = ?, contacted_at = ? WHERE id = ? AND user_id = ?",
        &values,
    )
    .await?;
    get_local_lead(db, user_id, lead_id).await
}

pub async fn delete_local_lead(db: &EngineDatabase, user_id: &str, lead_id: &str) -> ApiResult<bool> {
    let result = execute(
        db,
        "DELETE FROM local_business_leads WHERE id = ? AND user_id = ?",
        &[js_str(lead_id), js_str(user_id)],
    )
    .await?;
    Ok(changed_rows(&result) > 0)
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

pub async fn update_user_full_name(
    db: &EngineDatabase,
    user_id: &str,
    full_name: &str,
) -> ApiResult<Option<User>> {
    let now = now_iso();
    execute(
        db,
        "UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?",
        &[js_str(full_name), js_str(&now), js_str(user_id)],
    )
    .await?;
    query_first(
        db,
        "SELECT id, email, full_name AS fullName, created_at AS createdAt, updated_at AS updatedAt \
         FROM users WHERE id = ? LIMIT 1",
        &[js_str(user_id)],
    )
    .await
}

pub async fn update_user_password(
    db: &EngineDatabase,
    user_id: &str,
    password_hash: &str,
) -> ApiResult<()> {
    let now = now_iso();
    execute(
        db,
        "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
        &[js_str(password_hash), js_str(&now), js_str(user_id)],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Search schedules
// ---------------------------------------------------------------------------

const SCHEDULE_COLUMNS: &str = "user_id AS userId, enabled, goal, keywords, source, language, \
    result_limit AS \"limit\", auto_reply AS autoReply, max_replies_per_run AS maxRepliesPerRun, \
    community_ids AS communityIds, last_run_at AS lastRunAt, last_run_status AS lastRunStatus, \
    last_run_error AS lastRunError, last_fetched_count AS lastFetchedCount, \
    last_replied_count AS lastRepliedCount, created_at AS createdAt, updated_at AS updatedAt";

fn string_array(value: Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(|text| text.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_schedule(mut schedule: SearchSchedule) -> SearchSchedule {
    let keywords = string_array(schedule.keywords);
    schedule.keywords = json!(keywords);

    let community_ids = normalize_threads_community_ids(&string_array(schedule.community_ids));
    schedule.community_ids = json!(community_ids);

    if !is_one_of(&schedule.source, &SEARCH_SOURCES) {
        schedule.source = "ckelepel_threads".to_string();
    }
    if !is_one_of(&schedule.language, &SEARCH_POST_LANGUAGES) {
        schedule.language = "all".to_string();
    }
    let raw_limit = if schedule.limit == 0 { 20 } else { schedule.limit };
    schedule.limit = raw_limit.clamp(1, 200);
    let raw_replies = if schedule.max_replies_per_run == 0 {
        3
    } else {
        schedule.max_replies_per_run
    };
    schedule.max_replies_per_run = raw_replies.clamp(1, 20);
    schedule.last_run_status = schedule
        .last_run_status
        .filter(|status| is_one_of(status, &["success", "partial", "failed"]));
    schedule.last_fetched_count = schedule.last_fetched_count.max(0);
    schedule.last_replied_count = schedule.last_replied_count.max(0);
    schedule
}

pub async fn get_search_schedule(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Option<SearchSchedule>> {
    let row: Option<SearchSchedule> = query_first(
        db,
        &format!("SELECT {SCHEDULE_COLUMNS} FROM search_schedules WHERE user_id = ? LIMIT 1"),
        &[js_str(user_id)],
    )
    .await?;
    Ok(row.map(normalize_schedule))
}

pub async fn save_search_schedule(
    db: &EngineDatabase,
    schedule: &SearchSchedule,
) -> ApiResult<SearchSchedule> {
    let keywords = serde_json::to_string(&schedule.keywords).unwrap_or_else(|_| "[]".into());
    let community_ids =
        serde_json::to_string(&schedule.community_ids).unwrap_or_else(|_| "[]".into());
    let values = [
        js_str(&schedule.user_id),
        js_int(if schedule.enabled { 1 } else { 0 }),
        js_str(&schedule.goal),
        js_str(&keywords),
        js_str(&schedule.source),
        js_str(&schedule.language),
        js_int(schedule.limit),
        js_int(if schedule.auto_reply { 1 } else { 0 }),
        js_int(schedule.max_replies_per_run),
        js_opt(schedule.last_run_at.as_deref()),
        js_opt(schedule.last_run_status.as_deref()),
        js_opt(schedule.last_run_error.as_deref()),
        js_int(schedule.last_fetched_count),
        js_int(schedule.last_replied_count),
        js_str(&schedule.created_at),
        js_str(&schedule.updated_at),
        js_str(&community_ids),
    ];
    let sql = "INSERT INTO search_schedules \
        (user_id, enabled, goal, keywords, source, language, result_limit, auto_reply, \
         max_replies_per_run, last_run_at, last_run_status, last_run_error, last_fetched_count, \
         last_replied_count, created_at, updated_at, community_ids) \
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
        ON CONFLICT(user_id) DO UPDATE SET \
         enabled = excluded.enabled, goal = excluded.goal, keywords = excluded.keywords, \
         source = excluded.source, language = excluded.language, result_limit = excluded.result_limit, \
         auto_reply = excluded.auto_reply, max_replies_per_run = excluded.max_replies_per_run, \
         last_run_at = excluded.last_run_at, last_run_status = excluded.last_run_status, \
         last_run_error = excluded.last_run_error, last_fetched_count = excluded.last_fetched_count, \
         last_replied_count = excluded.last_replied_count, created_at = excluded.created_at, \
         updated_at = excluded.updated_at, community_ids = excluded.community_ids";
    execute(db, sql, &values).await?;
    get_search_schedule(db, &schedule.user_id)
        .await?
        .ok_or_else(|| ApiError::internal("schedule row missing after save"))
}

// ---------------------------------------------------------------------------
// Manual import and replies / feedback
// ---------------------------------------------------------------------------

pub async fn upsert_manual_post(
    db: &EngineDatabase,
    user_id: &str,
    content: &str,
    author_identifier: Option<&str>,
    permalink: Option<&str>,
    published_at: Option<&str>,
    retrieved_at: &str,
) -> ApiResult<Post> {
    let external_post_id = format!("manual-{}", new_id());
    let sql = "INSERT INTO posts \
        (id, user_id, source, external_post_id, author_identifier, content, permalink, \
         published_at, retrieved_at) \
        VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, ?) \
        ON CONFLICT(user_id, source, external_post_id) DO UPDATE SET \
         author_identifier = excluded.author_identifier, content = excluded.content, \
         permalink = excluded.permalink, published_at = excluded.published_at, \
         retrieved_at = excluded.retrieved_at \
        RETURNING id";
    execute(
        db,
        sql,
        &[
            js_str(&new_id()),
            js_str(user_id),
            js_str(&external_post_id),
            js_opt(author_identifier),
            js_str(content),
            js_opt(permalink),
            js_opt(published_at),
            js_str(retrieved_at),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {POST_COLUMNS} FROM posts \
             WHERE user_id = ? AND source = 'manual' AND external_post_id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(&external_post_id)],
    )
    .await?
    .ok_or_else(|| ApiError::internal("post row missing after upsert"))
}

pub async fn set_analysis_feedback(
    db: &EngineDatabase,
    user_id: &str,
    analysis_id: &str,
    feedback: &str,
) -> ApiResult<Option<LeadAnalysis>> {
    let now = now_iso();
    execute(
        db,
        "UPDATE lead_analysis SET feedback = ?, feedback_updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[js_str(feedback), js_str(&now), js_str(analysis_id), js_str(user_id)],
    )
    .await?;
    get_analysis(db, user_id, analysis_id).await
}

pub async fn create_reply_draft(
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    content: &str,
    model_provider: &str,
) -> ApiResult<ReplySuggestion> {
    let id = new_id();
    let now = now_iso();
    execute(
        db,
        "INSERT INTO reply_suggestions \
         (id, lead_id, user_id, generated_content, model_provider, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(lead_id),
            js_str(user_id),
            js_str(content),
            js_str(model_provider),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    get_reply(db, user_id, &id)
        .await?
        .ok_or_else(|| ApiError::internal("reply row missing after insert"))
}

pub async fn get_reply(
    db: &EngineDatabase,
    user_id: &str,
    reply_id: &str,
) -> ApiResult<Option<ReplySuggestion>> {
    query_first(
        db,
        &format!(
            "SELECT {REPLY_COLUMNS} FROM reply_suggestions WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(reply_id), js_str(user_id)],
    )
    .await
}

pub async fn update_reply_content(
    db: &EngineDatabase,
    user_id: &str,
    reply_id: &str,
    content: &str,
) -> ApiResult<Option<ReplySuggestion>> {
    let now = now_iso();
    execute(
        db,
        "UPDATE reply_suggestions SET generated_content = ?, updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[js_str(content), js_str(&now), js_str(reply_id), js_str(user_id)],
    )
    .await?;
    get_reply(db, user_id, reply_id).await
}

const REPLY_OUTCOME_COLUMNS: &str = "id, user_id AS userId, reply_id AS replyId, \
    lead_id AS leadId, sent_at AS sentAt, evaluation, rejection_reason AS rejectionReason, \
    rejection_notes AS rejectionNotes, model_provider AS modelProvider, \
    prompt_version AS promptVersion, lead_score AS leadScore, \
    lead_category AS leadCategory, created_at AS createdAt, updated_at AS updatedAt";

pub async fn get_reply_outcome(
    db: &EngineDatabase,
    user_id: &str,
    reply_id: &str,
) -> ApiResult<Option<ReplyOutcome>> {
    query_first(
        db,
        &format!(
            "SELECT {REPLY_OUTCOME_COLUMNS} FROM reply_outcomes \
             WHERE user_id = ? AND reply_id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(reply_id)],
    )
    .await
}

pub struct ReplyOutcomeInput<'a> {
    pub user_id: &'a str,
    pub reply_id: &'a str,
    pub lead_id: &'a str,
    pub sent_at: Option<&'a str>,
    pub evaluation: &'a str,
    pub rejection_reason: Option<&'a str>,
    pub rejection_notes: Option<&'a str>,
    pub model_provider: &'a str,
    pub prompt_version: Option<&'a str>,
    pub lead_score: Option<i64>,
    pub lead_category: Option<&'a str>,
}

pub async fn upsert_reply_outcome(
    db: &EngineDatabase,
    input: ReplyOutcomeInput<'_>,
) -> ApiResult<ReplyOutcome> {
    let now = now_iso();
    let existing = get_reply_outcome(db, input.user_id, input.reply_id).await?;
    if existing.is_some() {
        execute(
            db,
            "UPDATE reply_outcomes SET sent_at = ?, evaluation = ?, rejection_reason = ?, \
             rejection_notes = ?, model_provider = ?, prompt_version = ?, lead_score = ?, \
             lead_category = ?, updated_at = ? WHERE user_id = ? AND reply_id = ?",
            &[
                js_opt(input.sent_at),
                js_str(input.evaluation),
                js_opt(input.rejection_reason),
                js_opt(input.rejection_notes),
                js_str(input.model_provider),
                js_opt(input.prompt_version),
                input.lead_score.map(js_int).unwrap_or_else(JsValue::null),
                js_opt(input.lead_category),
                js_str(&now),
                js_str(input.user_id),
                js_str(input.reply_id),
            ],
        )
        .await?;
    } else {
        execute(
            db,
            "INSERT INTO reply_outcomes \
             (id, user_id, reply_id, lead_id, sent_at, evaluation, rejection_reason, \
              rejection_notes, model_provider, prompt_version, lead_score, lead_category, \
              created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            &[
                js_str(&new_id()),
                js_str(input.user_id),
                js_str(input.reply_id),
                js_str(input.lead_id),
                js_opt(input.sent_at),
                js_str(input.evaluation),
                js_opt(input.rejection_reason),
                js_opt(input.rejection_notes),
                js_str(input.model_provider),
                js_opt(input.prompt_version),
                input.lead_score.map(js_int).unwrap_or_else(JsValue::null),
                js_opt(input.lead_category),
                js_str(&now),
                js_str(&now),
            ],
        )
        .await?;
    }
    get_reply_outcome(db, input.user_id, input.reply_id)
        .await?
        .ok_or_else(|| ApiError::internal("reply outcome missing after save"))
}

pub async fn list_reply_outcomes(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<ReplyOutcome>> {
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    query_all(
        db,
        &format!(
            "SELECT {REPLY_OUTCOME_COLUMNS} FROM reply_outcomes \
             WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?"
        ),
        &[js_str(user_id), js_int(limit), js_int(offset)],
    )
    .await
}

pub async fn count_reply_outcomes(db: &EngineDatabase, user_id: &str) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    Ok(query_first::<CountRow>(
        db,
        "SELECT COUNT(*) AS count FROM reply_outcomes WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?
    .map(|row| row.count)
    .unwrap_or(0))
}

pub async fn delete_workspace_data(db: &EngineDatabase, user_id: &str) -> ApiResult<()> {
    const TABLES: [&str; 14] = [
        "reply_outcomes",
        "automation_reply_claims",
        "automation_jobs",
        "automation_events",
        "automation_alerts",
        "reply_suggestions",
        "local_lead_search_areas",
        "local_business_leads",
        "leads",
        "lead_analysis",
        "search_history_results",
        "posts",
        "search_history",
        "search_schedules",
    ];
    for table in TABLES {
        let sql = format!("DELETE FROM {table} WHERE user_id = ?");
        execute(db, &sql, &[js_str(user_id)]).await?;
    }
    for table in ["connected_accounts", "threads_home_feed_cookies", "user_learning_profiles", "search_schedule_runs"] {
        let sql = format!("DELETE FROM {table} WHERE user_id = ?");
        execute(db, &sql, &[js_str(user_id)]).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionRow {
    pub provider_user_id: String,
    pub username: String,
    pub access_token_encrypted: String,
    pub token_expires_at: Option<String>,
    pub connection_status: String,
}

pub async fn get_connection(
    db: &EngineDatabase,
    user_id: &str,
    provider: &str,
) -> ApiResult<Option<ConnectionRow>> {
    query_first(
        db,
        "SELECT provider_user_id AS providerUserId, username, \
                access_token_encrypted AS accessTokenEncrypted, \
                token_expires_at AS tokenExpiresAt, connection_status AS connectionStatus \
         FROM connected_accounts WHERE user_id = ? AND provider = ? LIMIT 1",
        &[js_str(user_id), js_str(provider)],
    )
    .await
}

pub async fn delete_connection(db: &EngineDatabase, user_id: &str, provider: &str) -> ApiResult<()> {
    execute(
        db,
        "DELETE FROM connected_accounts WHERE user_id = ? AND provider = ?",
        &[js_str(user_id), js_str(provider)],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Automation jobs
// ---------------------------------------------------------------------------

const AUTOMATION_JOB_COLUMNS: &str = "id, user_id AS userId, type, dedupe_key AS dedupeKey, \
    status, attempts, max_attempts AS maxAttempts, available_at AS availableAt, \
    lease_expires_at AS leaseExpiresAt, last_error AS lastError, payload, \
    created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt";

pub async fn get_automation_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
) -> ApiResult<Option<AutomationJob>> {
    let Some(job) = query_first::<AutomationJob>(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(job_id)],
    )
    .await?
    else {
        return Ok(None);
    };
    // The original retry route searched the latest 200 jobs; preserve that window.
    #[derive(Deserialize)]
    struct JobCutoffRow {
        id: String,
        #[serde(rename = "createdAt")]
        created_at: String,
    }
    let cutoff = query_first::<JobCutoffRow>(
        db,
        "SELECT id, created_at AS createdAt FROM automation_jobs WHERE user_id = ? \
         ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET 199",
        &[js_str(user_id)],
    )
    .await?;
    if let Some(cutoff) = cutoff {
        if job.created_at < cutoff.created_at
            || (job.created_at == cutoff.created_at && job.id < cutoff.id)
        {
            return Ok(None);
        }
    }
    Ok(Some(job))
}

pub async fn list_automation_jobs(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
) -> ApiResult<Vec<AutomationJob>> {
    query_all(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs WHERE user_id = ? \
             ORDER BY created_at DESC, id DESC LIMIT ?"
        ),
        &[js_str(user_id), js_int(limit.clamp(1, 200))],
    )
    .await
}

pub async fn retry_automation_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
) -> ApiResult<Option<AutomationJob>> {
    let now = now_iso();
    execute(
        db,
        "UPDATE automation_jobs SET status = 'pending', attempts = 0, available_at = ?, \
         lease_expires_at = NULL, last_error = NULL, completed_at = NULL, updated_at = ? \
         WHERE id = ? AND user_id = ?",
        &[js_str(&now), js_str(&now), js_str(job_id), js_str(user_id)],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(job_id), js_str(user_id)],
    )
    .await
}

// ---------------------------------------------------------------------------
// Health helpers
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionHealthRow {
    pub username: String,
    pub token_expires_at: Option<String>,
    pub connection_status: String,
}

pub async fn get_connection_health(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Option<ConnectionHealthRow>> {
    query_first(
        db,
        "SELECT username, token_expires_at AS tokenExpiresAt, \
                connection_status AS connectionStatus \
         FROM connected_accounts WHERE user_id = ? AND provider = 'threads' LIMIT 1",
        &[js_str(user_id)],
    )
    .await
}

pub async fn get_home_feed_cookie_updated_at(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Option<String>> {
    #[derive(Deserialize)]
    struct UpdatedAtRow {
        #[serde(rename = "updatedAt")]
        updated_at: String,
    }
    let row: Option<UpdatedAtRow> = query_first(
        db,
        "SELECT updated_at AS updatedAt FROM threads_home_feed_cookies WHERE user_id = ? LIMIT 1",
        &[js_str(user_id)],
    )
    .await?;
    Ok(row.map(|row| row.updated_at))
}

// ---------------------------------------------------------------------------
// Home feed cookie, learning profiles, and search analysis queue
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeedCookieRow {
    pub cookie_encrypted: String,
    pub updated_at: String,
}

pub async fn get_home_feed_cookie(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Option<HomeFeedCookieRow>> {
    query_first(
        db,
        "SELECT cookie_encrypted AS cookieEncrypted, updated_at AS updatedAt \
         FROM threads_home_feed_cookies WHERE user_id = ? LIMIT 1",
        &[js_str(user_id)],
    )
    .await
}

pub async fn save_home_feed_cookie(
    db: &EngineDatabase,
    user_id: &str,
    cookie_encrypted: &str,
) -> ApiResult<String> {
    let now = now_iso();
    execute(
        db,
        "INSERT INTO threads_home_feed_cookies (user_id, cookie_encrypted, created_at, updated_at) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(user_id) DO UPDATE SET cookie_encrypted = excluded.cookie_encrypted, \
         updated_at = excluded.updated_at",
        &[
            js_str(user_id),
            js_str(cookie_encrypted),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    if let Some(row) = get_home_feed_cookie(db, user_id).await? {
        Ok(row.updated_at)
    } else {
        Ok(now)
    }
}

pub async fn delete_home_feed_cookie(db: &EngineDatabase, user_id: &str) -> ApiResult<()> {
    execute(
        db,
        "DELETE FROM threads_home_feed_cookies WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?;
    Ok(())
}

/// Replaces (or inserts) the stored analysis for a post using the local
/// deterministic heuristic. Mirrors `upsertAnalysis` which resets feedback.
pub async fn upsert_fallback_analysis(
    db: &EngineDatabase,
    user_id: &str,
    post: &Post,
) -> ApiResult<LeadAnalysis> {
    let heuristic =
        crate::heuristic::analyze_heuristic(&post.content, post.author_identifier.as_deref());
    let id = new_id();
    let now = now_iso();
    let requirements =
        serde_json::to_string(&heuristic.requirements).unwrap_or_else(|_| "[]".into());
    let topics = serde_json::to_string(&heuristic.topics).unwrap_or_else(|_| "[]".into());
    let values = [
        js_str(&id),
        js_str(&post.id),
        js_str(user_id),
        js_int(if heuristic.is_relevant { 1 } else { 0 }),
        js_str(&heuristic.classification),
        js_str(&heuristic.intent),
        js_int(heuristic.intent_score),
        js_int(heuristic.relevance_score),
        js_int(heuristic.specificity_score),
        js_int(heuristic.opportunity_score),
        js_int(heuristic.score),
        js_str(&heuristic.priority),
        js_str(&heuristic.explanation),
        js_opt(heuristic.suggested_reply.as_deref()),
        js_str("demo-heuristic"),
        js_str(&now),
        js_opt(heuristic.business_context.as_deref()),
        js_str(&requirements),
        js_str("heuristic"),
        js_str("v1"),
        js_opt(Some(heuristic.post_intent.as_str())),
        js_str(&topics),
    ];
    let sql = "INSERT INTO lead_analysis \
        (id, post_id, user_id, is_relevant, classification, intent, intent_score, relevance_score, \
         specificity_score, opportunity_score, score, priority, explanation, suggested_reply, \
         model_provider, created_at, business_context, requirements, model_name, prompt_version, \
         post_intent, topics) \
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
        ON CONFLICT(post_id) DO UPDATE SET \
         user_id = excluded.user_id, is_relevant = excluded.is_relevant, \
         classification = excluded.classification, intent = excluded.intent, \
         intent_score = excluded.intent_score, relevance_score = excluded.relevance_score, \
         specificity_score = excluded.specificity_score, \
         opportunity_score = excluded.opportunity_score, score = excluded.score, \
         priority = excluded.priority, explanation = excluded.explanation, \
         suggested_reply = excluded.suggested_reply, model_provider = excluded.model_provider, \
         business_context = excluded.business_context, requirements = excluded.requirements, \
         model_name = excluded.model_name, prompt_version = excluded.prompt_version, \
         post_intent = excluded.post_intent, topics = excluded.topics, \
         feedback = NULL, feedback_updated_at = NULL";
    execute(db, sql, &values).await?;
    get_analysis_by_post(db, user_id, &post.id)
        .await?
        .ok_or_else(|| ApiError::internal("analysis row missing after upsert"))
}

pub struct AnalysisUpsert<'a> {
    pub post: &'a Post,
    pub is_relevant: bool,
    pub classification: &'a str,
    pub post_intent: Option<&'a str>,
    pub topics: &'a [String],
    pub intent: &'a str,
    pub business_context: Option<&'a str>,
    pub requirements: &'a [String],
    pub intent_score: i64,
    pub relevance_score: i64,
    pub specificity_score: i64,
    pub opportunity_score: i64,
    pub score: i64,
    pub priority: &'a str,
    pub explanation: &'a str,
    pub suggested_reply: Option<&'a str>,
    pub model_provider: &'a str,
    pub model_name: Option<&'a str>,
    pub prompt_version: Option<&'a str>,
    pub goal_match: Option<bool>,
    pub goal_match_reason: Option<&'a str>,
    pub goal_text: Option<&'a str>,
}

/// Persists a fresh AI analysis for a post, replacing any previous analysis
/// and resetting human feedback (mirrors `upsertAnalysis` in the data store).
pub async fn upsert_analysis(
    db: &EngineDatabase,
    user_id: &str,
    input: AnalysisUpsert<'_>,
) -> ApiResult<LeadAnalysis> {
    let id = new_id();
    let now = now_iso();
    let requirements = serde_json::to_string(&input.requirements).unwrap_or_else(|_| "[]".into());
    let topics = serde_json::to_string(&input.topics).unwrap_or_else(|_| "[]".into());
    let values = [
        js_str(&id),
        js_str(&input.post.id),
        js_str(user_id),
        js_int(if input.is_relevant { 1 } else { 0 }),
        js_str(input.classification),
        js_str(input.intent),
        js_int(input.intent_score),
        js_int(input.relevance_score),
        js_int(input.specificity_score),
        js_int(input.opportunity_score),
        js_int(input.score),
        js_str(input.priority),
        js_str(input.explanation),
        js_opt(input.suggested_reply),
        js_str(input.model_provider),
        js_str(&now),
        js_opt(input.business_context),
        js_str(&requirements),
        js_opt(input.model_name),
        js_opt(input.prompt_version),
        js_opt_bool(input.goal_match),
        js_opt(input.goal_match_reason),
        js_opt(input.goal_text),
        js_opt(input.post_intent),
        js_str(&topics),
    ];
    let sql = "INSERT INTO lead_analysis \
        (id, post_id, user_id, is_relevant, classification, intent, intent_score, relevance_score, \
         specificity_score, opportunity_score, score, priority, explanation, suggested_reply, \
         model_provider, created_at, business_context, requirements, model_name, prompt_version, \
         goal_match, goal_match_reason, goal_text, post_intent, topics) \
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
        ON CONFLICT(post_id) DO UPDATE SET \
         user_id = excluded.user_id, is_relevant = excluded.is_relevant, \
         classification = excluded.classification, intent = excluded.intent, \
         intent_score = excluded.intent_score, relevance_score = excluded.relevance_score, \
         specificity_score = excluded.specificity_score, opportunity_score = excluded.opportunity_score, \
         score = excluded.score, priority = excluded.priority, explanation = excluded.explanation, \
         suggested_reply = excluded.suggested_reply, model_provider = excluded.model_provider, \
         business_context = excluded.business_context, requirements = excluded.requirements, \
         model_name = excluded.model_name, prompt_version = excluded.prompt_version, \
         goal_match = excluded.goal_match, goal_match_reason = excluded.goal_match_reason, \
         goal_text = excluded.goal_text, post_intent = excluded.post_intent, topics = excluded.topics, \
         feedback = NULL, feedback_updated_at = NULL";
    execute(db, sql, &values).await?;
    get_analysis_by_post(db, user_id, &input.post.id)
        .await?
        .ok_or_else(|| ApiError::internal("analysis row missing after upsert"))
}

pub async fn list_feedback_examples(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Vec<FeedbackExampleRow>> {
    let analyses: Vec<LeadAnalysis> = query_all(
        db,
        &format!(
            "SELECT {ANALYSIS_COLUMNS} FROM lead_analysis \
             WHERE user_id = ? AND feedback IS NOT NULL ORDER BY created_at ASC"
        ),
        &[js_str(user_id)],
    )
    .await?;
    if analyses.is_empty() {
        return Ok(Vec::new());
    }
    let post_ids: Vec<String> = analyses.iter().map(|a| a.post_id.clone()).collect();
    let posts = fetch_posts(db, user_id, &post_ids).await?;
    let mut rows = Vec::with_capacity(analyses.len());
    for analysis in analyses {
        if let Some(post) = posts.get(&analysis.post_id) {
            rows.push(FeedbackExampleRow {
                post_content: post.content.clone(),
                analysis,
            });
        }
    }
    Ok(rows)
}

pub async fn get_learning_profile(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Option<UserLearningProfile>> {
    query_first(
        db,
        "SELECT user_id AS userId, feedback_fingerprint AS feedbackFingerprint, \
                feedback_count AS feedbackCount, relevant_count AS relevantCount, \
                irrelevant_count AS irrelevantCount, last_learned_at AS lastLearnedAt, \
                updated_at AS updatedAt, preferences \
         FROM user_learning_profiles WHERE user_id = ? LIMIT 1",
        &[js_str(user_id)],
    )
    .await
}

pub async fn save_learning_profile(
    db: &EngineDatabase,
    profile: &UserLearningProfile,
) -> ApiResult<UserLearningProfile> {
    let preferences = serde_json::to_string(&profile.preferences).unwrap_or_else(|_| "{}".into());
    execute(
        db,
        "INSERT INTO user_learning_profiles \
         (user_id, feedback_fingerprint, feedback_count, relevant_count, irrelevant_count, \
          last_learned_at, updated_at, preferences) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(user_id) DO UPDATE SET \
          feedback_fingerprint = excluded.feedback_fingerprint, \
          feedback_count = excluded.feedback_count, \
          relevant_count = excluded.relevant_count, \
          irrelevant_count = excluded.irrelevant_count, \
          last_learned_at = excluded.last_learned_at, \
          updated_at = excluded.updated_at, preferences = excluded.preferences",
        &[
            js_str(&profile.user_id),
            js_str(&profile.feedback_fingerprint),
            js_int(profile.feedback_count),
            js_int(profile.relevant_count),
            js_int(profile.irrelevant_count),
            js_str(&profile.last_learned_at),
            js_str(&profile.updated_at),
            js_str(&preferences),
        ],
    )
    .await?;
    get_learning_profile(db, &profile.user_id)
        .await?
        .ok_or_else(|| ApiError::internal("learning profile missing after save"))
}

pub async fn list_user_ids_with_feedback(db: &EngineDatabase) -> ApiResult<Vec<String>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct UserIdRow {
        user_id: String,
    }
    let rows: Vec<UserIdRow> = query_all(
        db,
        "SELECT DISTINCT user_id AS userId FROM lead_analysis \
         WHERE feedback IS NOT NULL ORDER BY user_id ASC",
        &[],
    )
    .await?;
    Ok(rows.into_iter().map(|row| row.user_id).collect())
}

pub async fn list_active_search_histories(
    db: &EngineDatabase,
    limit: i64,
) -> ApiResult<Vec<SearchHistoryRecord>> {
    query_all(
        db,
        &format!(
            "SELECT {SEARCH_HISTORY_COLUMNS} FROM search_history \
             WHERE status IN ('queued', 'running') \
             ORDER BY created_at ASC LIMIT ?"
        ),
        &[js_int(limit.max(1))],
    )
    .await
}

pub async fn find_latest_active_search_history(
    db: &EngineDatabase,
    user_id: &str,
    exclude_history_id: Option<&str>,
) -> ApiResult<Option<SearchHistoryRecord>> {
    match exclude_history_id {
        Some(exclude) if !exclude.is_empty() => {
            query_first(
                db,
                &format!(
                    "SELECT {SEARCH_HISTORY_COLUMNS} FROM search_history \
                     WHERE user_id = ? AND status IN ('queued', 'running') AND id != ? \
                     ORDER BY created_at DESC LIMIT 1"
                ),
                &[js_str(user_id), js_str(exclude)],
            )
            .await
        }
        _ => {
            query_first(
                db,
                &format!(
                    "SELECT {SEARCH_HISTORY_COLUMNS} FROM search_history \
                     WHERE user_id = ? AND status IN ('queued', 'running') \
                     ORDER BY created_at DESC LIMIT 1"
                ),
                &[js_str(user_id)],
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn update_search_history(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    status: &str,
    result_count: i64,
    error_message: Option<&str>,
    error_code: Option<&str>,
    completed_at: Option<&str>,
) -> ApiResult<Option<SearchHistoryRecord>> {
    execute(
        db,
        "UPDATE search_history SET status = ?, result_count = ?, error_message = ?, \
         error_code = ?, completed_at = ? WHERE id = ? AND user_id = ?",
        &[
            js_str(status),
            js_int(result_count),
            js_opt(error_message),
            js_opt(error_code),
            js_opt(completed_at),
            js_str(history_id),
            js_str(user_id),
        ],
    )
    .await?;
    get_search_history(db, user_id, history_id).await
}

#[allow(clippy::too_many_arguments)]
pub async fn update_search_result_status(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    post_id: &str,
    status: &str,
    error_code: Option<&str>,
    error_message: Option<&str>,
    attempts: i64,
    lease_expires_at: Option<&str>,
) -> ApiResult<()> {
    let now = now_iso();
    execute(
        db,
        "UPDATE search_history_results SET analysis_status = ?, analysis_error_code = ?, \
         analysis_error_message = ?, analysis_attempts = ?, lease_expires_at = ?, updated_at = ? \
         WHERE search_id = ? AND post_id = ? AND user_id = ?",
        &[
            js_str(status),
            js_opt(error_code),
            js_opt(error_message),
            js_int(attempts),
            js_opt(lease_expires_at),
            js_str(&now),
            js_str(history_id),
            js_str(post_id),
            js_str(user_id),
        ],
    )
    .await?;
    Ok(())
}

pub async fn mark_post_seen(db: &EngineDatabase, user_id: &str, post_id: &str) -> ApiResult<()> {
    let now = now_iso();
    execute(
        db,
        "UPDATE posts SET seen_in_search_at = ? \
         WHERE id = ? AND user_id = ? AND seen_in_search_at IS NULL",
        &[js_str(&now), js_str(post_id), js_str(user_id)],
    )
    .await?;
    Ok(())
}

/// Atomically claims the next pending (or lease-expired running) result for
/// analysis, returning the post and the incremented attempt count.
pub async fn claim_next_search_result_analysis(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    lease_expires_at: &str,
    now_iso: &str,
) -> ApiResult<Option<(Post, i64)>> {
    let rows: Vec<SearchResultPostRow> = query_all(
        db,
        "SELECT p.id AS id, p.user_id AS userId, p.source AS source, \
                p.external_post_id AS externalPostId, p.author_identifier AS authorIdentifier, \
                p.content AS content, p.permalink AS permalink, p.published_at AS publishedAt, \
                p.retrieved_at AS retrievedAt, p.community_id AS communityId, \
                p.seen_in_search_at AS seenInSearchAt, p.created_at AS createdAt, \
                r.analysis_status AS analysisStatus, \
                r.analysis_error_code AS analysisErrorCode, \
                r.analysis_error_message AS analysisErrorMessage, \
                r.analysis_attempts AS analysisAttempts, \
                r.analysis_deferred AS analysisDeferred, \
                r.lease_expires_at AS analysisLeaseExpiresAt \
         FROM search_history_results r JOIN posts p ON p.id = r.post_id \
         WHERE r.search_id = ? AND r.user_id = ? \
           AND (r.analysis_status = 'pending' \
                OR (r.analysis_status = 'running' \
                    AND (r.lease_expires_at IS NULL OR r.lease_expires_at <= ?))) \
         ORDER BY r.position ASC LIMIT 1",
        &[js_str(history_id), js_str(user_id), js_str(now_iso)],
    )
    .await?;

    for row in rows {
        let status = row
            .analysis_status
            .clone()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "pending".to_string());
        let lease = row.analysis_lease_expires_at.clone();
        if status == "running" {
            let expired = lease
                .as_deref()
                .map(|value| value <= now_iso)
                .unwrap_or(true);
            if !expired {
                continue;
            }
        }
        if status != "pending" && status != "running" {
            continue;
        }
        let attempts = row.analysis_attempts.unwrap_or(0) + 1;
        let post_id = row.id.clone();
        let result = if status == "pending" {
            execute(
                db,
                "UPDATE search_history_results SET analysis_status = 'running', \
                 analysis_attempts = ?, analysis_error_code = NULL, \
                 analysis_error_message = NULL, lease_expires_at = ?, updated_at = ? \
                 WHERE search_id = ? AND user_id = ? AND post_id = ? \
                   AND analysis_status = 'pending'",
                &[
                    js_int(attempts),
                    js_str(lease_expires_at),
                    js_str(now_iso),
                    js_str(history_id),
                    js_str(user_id),
                    js_str(&post_id),
                ],
            )
            .await?
        } else {
            execute(
                db,
                "UPDATE search_history_results SET analysis_status = 'running', \
                 analysis_attempts = ?, analysis_error_code = NULL, \
                 analysis_error_message = NULL, lease_expires_at = ?, updated_at = ? \
                 WHERE search_id = ? AND user_id = ? AND post_id = ? \
                   AND analysis_status = 'running' \
                   AND (lease_expires_at IS NULL OR lease_expires_at <= ?)",
                &[
                    js_int(attempts),
                    js_str(lease_expires_at),
                    js_str(now_iso),
                    js_str(history_id),
                    js_str(user_id),
                    js_str(&post_id),
                    js_str(now_iso),
                ],
            )
            .await?
        };
        if changed_rows(&result) == 0 {
            continue;
        }
        let (post, _state) = row.into_post();
        return Ok(Some((post, attempts)));
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// Connections, replies, local leads, search persistence
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub async fn save_connection(
    db: &EngineDatabase,
    user_id: &str,
    provider: &str,
    provider_user_id: &str,
    username: &str,
    access_token_encrypted: &str,
    token_expires_at: Option<&str>,
) -> ApiResult<ConnectionRow> {
    let id = new_id();
    let now = now_iso();
    execute(
        db,
        "INSERT INTO connected_accounts \
         (id, user_id, provider, provider_user_id, username, access_token_encrypted, \
          token_expires_at, connection_status, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?) \
         ON CONFLICT(user_id, provider) DO UPDATE SET \
          provider_user_id = excluded.provider_user_id, username = excluded.username, \
          access_token_encrypted = excluded.access_token_encrypted, \
          token_expires_at = excluded.token_expires_at, connection_status = 'connected', \
          updated_at = excluded.updated_at",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(provider),
            js_str(provider_user_id),
            js_str(username),
            js_str(access_token_encrypted),
            js_opt(token_expires_at),
            js_str(&now),
            js_str(&now),
        ],
    )
    .await?;
    get_connection(db, user_id, provider)
        .await?
        .ok_or_else(|| ApiError::internal("connection row missing after save"))
}

pub async fn set_connection_status(
    db: &EngineDatabase,
    user_id: &str,
    provider: &str,
    status: &str,
) -> ApiResult<()> {
    let now = now_iso();
    execute(
        db,
        "UPDATE connected_accounts SET connection_status = ?, updated_at = ? \
         WHERE user_id = ? AND provider = ?",
        &[
            js_str(status),
            js_str(&now),
            js_str(user_id),
            js_str(provider),
        ],
    )
    .await?;
    Ok(())
}

pub async fn mark_reply_sent(
    db: &EngineDatabase,
    user_id: &str,
    reply_id: &str,
    content: &str,
    sent_at: &str,
    remote_reply_id: &str,
    send_source: &str,
) -> ApiResult<Option<ReplySuggestion>> {
    let now = now_iso();
    let result = execute(
        db,
        "UPDATE reply_suggestions SET generated_content = ?, sent_at = ?, \
         remote_reply_id = ?, send_source = ?, updated_at = ? \
         WHERE id = ? AND user_id = ? AND sent_at IS NULL",
        &[
            js_str(content),
            js_str(sent_at),
            js_str(remote_reply_id),
            js_str(send_source),
            js_str(&now),
            js_str(reply_id),
            js_str(user_id),
        ],
    )
    .await?;
    if changed_rows(&result) == 0 {
        return Ok(None);
    }
    get_reply(db, user_id, reply_id).await
}

pub async fn upsert_local_leads(
    db: &EngineDatabase,
    user_id: &str,
    places: &[crate::places::LocalLeadUpsert],
) -> ApiResult<Vec<LocalBusinessLead>> {
    let mut saved = Vec::new();
    let now = now_iso();
    for place in places {
        let id = new_id();
        let values = [
            js_str(&id),
            js_str(user_id),
            js_str(&place.place_id),
            js_str(&place.name),
            js_opt(place.category.as_deref()),
            js_opt(place.address.as_deref()),
            js_opt(place.phone.as_deref()),
            js_opt(place.website_url.as_deref()),
            js_str(&place.website_status),
            js_str(&place.google_maps_url),
            place
                .latitude
                .map(|v| JsValue::from_f64(v))
                .unwrap_or_else(JsValue::null),
            place
                .longitude
                .map(|v| JsValue::from_f64(v))
                .unwrap_or_else(JsValue::null),
            place
                .rating
                .map(|v| JsValue::from_f64(v))
                .unwrap_or_else(JsValue::null),
            place
                .review_count
                .map(js_int)
                .unwrap_or_else(JsValue::null),
            js_opt(place.business_status.as_deref()),
            js_str(&place.source),
            js_str(&place.confidence),
            js_str(&now),
            js_str(&now),
        ];
        execute(
            db,
            "INSERT INTO local_business_leads \
             (id, user_id, place_id, name, category, address, phone, website_url, \
              website_status, google_maps_url, latitude, longitude, rating, review_count, \
              business_status, source, confidence, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(user_id, place_id) DO UPDATE SET \
              name = excluded.name, category = excluded.category, address = excluded.address, \
              phone = excluded.phone, website_url = excluded.website_url, \
              website_status = excluded.website_status, \
              google_maps_url = excluded.google_maps_url, latitude = excluded.latitude, \
              longitude = excluded.longitude, rating = excluded.rating, \
              review_count = excluded.review_count, business_status = excluded.business_status, \
              source = excluded.source, confidence = excluded.confidence, \
              updated_at = excluded.updated_at",
            &values,
        )
        .await?;
        if let Some(lead) = query_first::<LocalBusinessLead>(
            db,
            &format!(
                "{LOCAL_LEAD_SELECT} WHERE user_id = ? AND place_id = ? LIMIT 1"
            ),
            &[js_str(user_id), js_str(&place.place_id)],
        )
        .await?
        {
            saved.push(lead);
        }
    }
    Ok(saved)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLeadSearchArea {
    pub query: String,
    pub website_filter: String,
    #[serde(deserialize_with = "de_bool")]
    pub require_phone: bool,
    pub north: f64,
    pub south: f64,
    pub east: f64,
    pub west: f64,
}

pub async fn list_local_lead_search_areas(
    db: &EngineDatabase,
    user_id: &str,
) -> ApiResult<Vec<LocalLeadSearchArea>> {
    query_all(
        db,
        "SELECT query, website_filter AS websiteFilter, require_phone AS requirePhone, \
         north, south, east, west FROM local_lead_search_areas \
         WHERE user_id = ? ORDER BY fetched_at DESC LIMIT 500",
        &[js_str(user_id)],
    )
    .await
}

pub async fn record_local_lead_search_area(
    db: &EngineDatabase,
    user_id: &str,
    query: &str,
    website_filter: &str,
    require_phone: bool,
    bounds: &crate::places::LocalLeadViewport,
) -> ApiResult<()> {
    let id = new_id();
    let now = now_iso();
    execute(
        db,
        "INSERT INTO local_lead_search_areas \
         (id, user_id, query, website_filter, require_phone, north, south, east, west, fetched_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(query),
            js_str(website_filter),
            js_int(if require_phone { 1 } else { 0 }),
            JsValue::from_f64(bounds.north),
            JsValue::from_f64(bounds.south),
            JsValue::from_f64(bounds.east),
            JsValue::from_f64(bounds.west),
            js_str(&now),
        ],
    )
    .await?;
    Ok(())
}

pub struct SearchPostInput<'a> {
    pub source: &'a str,
    pub external_post_id: &'a str,
    pub author_identifier: Option<&'a str>,
    pub content: &'a str,
    pub permalink: Option<&'a str>,
    pub published_at: Option<&'a str>,
    pub retrieved_at: Option<&'a str>,
    pub community_id: Option<&'a str>,
}

pub async fn upsert_search_post(
    db: &EngineDatabase,
    user_id: &str,
    input: &SearchPostInput<'_>,
) -> ApiResult<Post> {
    let id = new_id();
    let now = now_iso();
    let retrieved_at = input.retrieved_at.unwrap_or(&now);
    let sql = format!(
        "INSERT INTO posts \
         (id, user_id, source, external_post_id, author_identifier, content, permalink, \
          published_at, retrieved_at, community_id, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(user_id, source, external_post_id) DO UPDATE SET \
          author_identifier = excluded.author_identifier, content = excluded.content, \
          permalink = excluded.permalink, published_at = excluded.published_at, \
          retrieved_at = excluded.retrieved_at, community_id = excluded.community_id \
         RETURNING {POST_COLUMNS}"
    );
    let values = [
        js_str(&id),
        js_str(user_id),
        js_str(input.source),
        js_str(input.external_post_id),
        js_opt(input.author_identifier),
        js_str(input.content),
        js_opt(input.permalink),
        js_opt(input.published_at),
        js_str(retrieved_at),
        js_opt(input.community_id),
        js_str(&now),
    ];
    db.prepare(sql)
        .bind(&values)
        .map_err(ApiError::internal)?
        .first(None)
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::internal("post row missing after upsert"))
}

pub async fn find_seen_external_post_ids(
    db: &EngineDatabase,
    user_id: &str,
    sources: &[&str],
    external_ids: &[String],
) -> ApiResult<HashSet<String>> {
    #[derive(Deserialize)]
    struct IdRow {
        #[serde(rename = "externalPostId")]
        external_post_id: String,
    }
    let mut seen = HashSet::new();
    let unique: Vec<String> = external_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if unique.is_empty() || sources.is_empty() {
        return Ok(seen);
    }
    let source_marks = vec!["?"; sources.len()].join(", ");
    for chunk in unique.chunks(80) {
        let id_marks = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT external_post_id AS externalPostId FROM posts \
             WHERE user_id = ? AND source IN ({source_marks}) \
               AND seen_in_search_at IS NOT NULL AND external_post_id IN ({id_marks})"
        );
        let mut values = Vec::with_capacity(1 + sources.len() + chunk.len());
        values.push(js_str(user_id));
        for source in sources {
            values.push(js_str(source));
        }
        for id in chunk {
            values.push(js_str(id));
        }
        for row in query_all::<IdRow>(db, &sql, &values).await? {
            seen.insert(row.external_post_id);
        }
    }
    Ok(seen)
}

pub struct SearchHistoryNew<'a> {
    pub data_source: &'a str,
    pub keyword: &'a str,
    pub parameters: &'a Value,
    pub status: &'a str,
    pub result_count: i64,
    pub error_message: Option<&'a str>,
    pub error_code: Option<&'a str>,
    /// Explicit completion timestamp. Ignored when `null_completed_at` is set.
    pub completed_at: Option<&'a str>,
    /// Queued searches store `completed_at = NULL` until analysis completes.
    pub null_completed_at: bool,
}

pub async fn create_search_history(
    db: &EngineDatabase,
    user_id: &str,
    input: SearchHistoryNew<'_>,
) -> ApiResult<SearchHistoryRecord> {
    let id = new_id();
    let now = now_iso();
    let parameters = serde_json::to_string(input.parameters).unwrap_or_else(|_| "{}".into());
    let completed = if input.null_completed_at {
        None
    } else {
        Some(input.completed_at.unwrap_or(&now))
    };
    execute(
        db,
        "INSERT INTO search_history \
         (id, user_id, data_source, keyword, parameters, status, result_count, \
          error_message, error_code, completed_at, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(input.data_source),
            js_str(input.keyword),
            js_str(&parameters),
            js_str(input.status),
            js_int(input.result_count),
            js_opt(input.error_message),
            js_opt(input.error_code),
            js_opt(completed),
            js_str(&now),
        ],
    )
    .await?;
    get_search_history(db, user_id, &id)
        .await?
        .ok_or_else(|| ApiError::internal("search history row missing after insert"))
}

pub struct SearchResultNew<'a> {
    pub post_id: &'a str,
    pub analysis_status: &'a str,
    pub analysis_error_code: Option<&'a str>,
    pub analysis_error_message: Option<&'a str>,
    pub analysis_attempts: i64,
    pub analysis_deferred: bool,
    /// False for deferred pending results so they are not treated as seen yet.
    pub seen: bool,
}

pub async fn set_search_history_results(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
    entries: &[SearchResultNew<'_>],
) -> ApiResult<()> {
    let mut seen_ids = std::collections::HashSet::new();
    let mut unique: Vec<&SearchResultNew<'_>> = Vec::with_capacity(entries.len());
    for entry in entries {
        if seen_ids.insert(entry.post_id) {
            unique.push(entry);
        }
    }
    let now = now_iso();
    let mut statements: Vec<EnginePreparedStatement> = Vec::with_capacity(unique.len() * 2 + 1);
    statements.push(
        db.prepare("DELETE FROM search_history_results WHERE search_id = ? AND user_id = ?")
            .bind(&[js_str(history_id), js_str(user_id)])
            .map_err(ApiError::internal)?,
    );
    for (position, entry) in unique.iter().enumerate() {
        let values = [
            js_str(history_id),
            js_str(user_id),
            js_int(position as i64),
            js_str(entry.analysis_status),
            js_opt(entry.analysis_error_code),
            js_opt(entry.analysis_error_message),
            js_int(entry.analysis_attempts),
            js_str(&now),
            js_int(if entry.analysis_deferred { 1 } else { 0 }),
            js_str(entry.post_id),
            js_str(user_id),
        ];
        statements.push(
            db.prepare(
                "INSERT INTO search_history_results \
                 (search_id, post_id, user_id, position, analysis_status, analysis_error_code, \
                  analysis_error_message, analysis_attempts, updated_at, analysis_deferred, \
                  lease_expires_at) \
                 SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, NULL FROM posts WHERE id = ? AND user_id = ? \
                 ON CONFLICT DO NOTHING",
            )
            .bind(&values)
            .map_err(ApiError::internal)?,
        );
        if entry.seen {
            let seen_values = [js_str(&now), js_str(entry.post_id), js_str(user_id)];
            statements.push(
                db.prepare(
                    "UPDATE posts SET seen_in_search_at = ? \
                     WHERE id = ? AND user_id = ? AND seen_in_search_at IS NULL",
                )
                .bind(&seen_values)
                .map_err(ApiError::internal)?,
            );
        }
    }
    db.batch(statements).await.map_err(ApiError::internal)?;
    Ok(())
}

pub async fn list_schedules_for_cron(
    db: &EngineDatabase,
    limit: i64,
) -> ApiResult<Vec<SearchSchedule>> {
    query_all(
        db,
        "SELECT user_id AS userId, enabled, goal, keywords, source, language, \
         result_limit AS \"limit\", auto_reply AS autoReply, \
         max_replies_per_run AS maxRepliesPerRun, community_ids AS communityIds, \
         last_run_at AS lastRunAt, last_run_status AS lastRunStatus, \
         last_run_error AS lastRunError, last_fetched_count AS lastFetchedCount, \
         last_replied_count AS lastRepliedCount, created_at AS createdAt, updated_at AS updatedAt \
         FROM search_schedules WHERE enabled = 1 ORDER BY updated_at ASC LIMIT ?",
        &[js_int(limit.max(1))],
    )
    .await
}

pub async fn update_schedule_run_summary(
    db: &EngineDatabase,
    user_id: &str,
    status: &str,
    error: Option<&str>,
    fetched: i64,
    replied: i64,
) -> ApiResult<()> {
    let now = now_iso();
    execute(
        db,
        "UPDATE search_schedules SET last_run_at = ?, last_run_status = ?, \
         last_run_error = ?, last_fetched_count = ?, last_replied_count = ?, updated_at = ? \
         WHERE user_id = ?",
        &[
            js_str(&now),
            js_str(status),
            js_opt(error),
            js_int(fetched),
            js_int(replied),
            js_str(&now),
            js_str(user_id),
        ],
    )
    .await?;
    Ok(())
}

pub struct ScheduleRunInput<'a> {
    pub user_id: &'a str,
    pub trigger: &'a str,
    pub status: &'a str,
    pub goal: &'a str,
    pub keywords: &'a Value,
    pub source: &'a str,
    pub auto_reply: bool,
    pub fetched_count: i64,
    pub leads_saved_count: i64,
    pub replied_count: i64,
    pub analysis_pending: i64,
    pub search_history_id: Option<&'a str>,
    pub error_message: Option<&'a str>,
}

pub async fn record_schedule_run(
    db: &EngineDatabase,
    input: ScheduleRunInput<'_>,
) -> ApiResult<String> {
    let id = new_id();
    let now = now_iso();
    let keywords = serde_json::to_string(input.keywords).unwrap_or_else(|_| "[]".into());
    execute(
        db,
        "INSERT INTO search_schedule_runs \
         (id, user_id, trigger, status, goal, keywords, source, auto_reply, started_at, \
          finished_at, fetched_count, leads_saved_count, replied_count, analysis_pending, \
          search_history_id, error_message, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(input.user_id),
            js_str(input.trigger),
            js_str(input.status),
            js_str(input.goal),
            js_str(&keywords),
            js_str(input.source),
            js_int(if input.auto_reply { 1 } else { 0 }),
            js_str(&now),
            js_str(&now),
            js_int(input.fetched_count),
            js_int(input.leads_saved_count),
            js_int(input.replied_count),
            js_int(input.analysis_pending),
            js_opt(input.search_history_id),
            js_opt(input.error_message),
            js_str(&now),
        ],
    )
    .await?;
    Ok(id)
}

// ---------------------------------------------------------------------------
// Automation jobs (full lifecycle)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct EnqueueAutomationJobInput<'a> {
    pub user_id: &'a str,
    pub job_type: &'a str,
    pub dedupe_key: &'a str,
    pub max_attempts: Option<i64>,
    pub available_at: Option<&'a str>,
    pub payload: &'a Value,
}

pub async fn enqueue_automation_job(
    db: &EngineDatabase,
    input: EnqueueAutomationJobInput<'_>,
) -> ApiResult<AutomationJob> {
    let dedupe_key = crate::reply_quality::sanitize_automation_text(Some(input.dedupe_key), 200);
    let timestamp = now_iso();
    let max_attempts = input.max_attempts.unwrap_or(3).clamp(1, 20);
    let payload = crate::observability::sanitize_automation_metadata(Some(input.payload));
    let payload_text = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into());
    let id = new_id();
    let available_at = input.available_at.unwrap_or(&timestamp);
    let _ = execute(
        db,
        "INSERT INTO automation_jobs \
         (id, user_id, type, dedupe_key, status, attempts, max_attempts, available_at, payload, created_at, updated_at) \
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?) \
         ON CONFLICT DO NOTHING",
        &[
            js_str(&id),
            js_str(input.user_id),
            js_str(input.job_type),
            js_str(&dedupe_key),
            js_int(max_attempts),
            js_str(available_at),
            js_str(&payload_text),
            js_str(&timestamp),
            js_str(&timestamp),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND dedupe_key = ? LIMIT 1"
        ),
        &[js_str(input.user_id), js_str(&dedupe_key)],
    )
    .await?
    .ok_or_else(|| ApiError::internal("automation job missing after enqueue"))
}

pub async fn claim_automation_job(
    db: &EngineDatabase,
    user_id: &str,
    now_iso: &str,
    lease_expires_at: &str,
    types: Option<&[&str]>,
    job_id: Option<&str>,
) -> ApiResult<Option<AutomationJob>> {
    let mut sql = String::from(
        "SELECT id, user_id AS userId, type, dedupe_key AS dedupeKey, status, attempts, \
         max_attempts AS maxAttempts, available_at AS availableAt, \
         lease_expires_at AS leaseExpiresAt, last_error AS lastError, payload, \
         created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt \
         FROM automation_jobs \
         WHERE user_id = ? AND ((status = 'pending' AND available_at <= ?) \
            OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))",
    );
    let mut values = vec![js_str(user_id), js_str(now_iso), js_str(now_iso)];
    if let Some(job_id) = job_id {
        sql.push_str(" AND id = ?");
        values.push(js_str(job_id));
    }
    if let Some(types) = types {
        if !types.is_empty() {
            let placeholders = vec!["?"; types.len()].join(", ");
            sql.push_str(&format!(" AND type IN ({placeholders})"));
            for value in types {
                values.push(js_str(value));
            }
        }
    }
    sql.push_str(" ORDER BY available_at ASC, created_at ASC LIMIT 1");
    let candidate: Option<AutomationJob> = query_first(db, &sql, &values).await?;
    let Some(candidate) = candidate else {
        return Ok(None);
    };
    let result = execute(
        db,
        "UPDATE automation_jobs SET status = 'running', attempts = attempts + 1, \
         lease_expires_at = ?, updated_at = ? \
         WHERE id = ? AND user_id = ? \
           AND ((status = 'pending' AND available_at <= ?) \
             OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))",
        &[
            js_str(lease_expires_at),
            js_str(now_iso),
            js_str(&candidate.id),
            js_str(user_id),
            js_str(now_iso),
            js_str(now_iso),
        ],
    )
    .await?;
    if changed_rows(&result) == 0 {
        return Ok(None);
    }
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(&candidate.id), js_str(user_id)],
    )
    .await
}

pub async fn complete_automation_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
) -> ApiResult<Option<AutomationJob>> {
    let timestamp = now_iso();
    execute(
        db,
        "UPDATE automation_jobs SET status = 'completed', lease_expires_at = NULL, \
         last_error = NULL, completed_at = ?, updated_at = ? \
         WHERE user_id = ? AND id = ?",
        &[
            js_str(&timestamp),
            js_str(&timestamp),
            js_str(user_id),
            js_str(job_id),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(job_id)],
    )
    .await
}

pub struct FailAutomationJobInput<'a> {
    pub error: &'a str,
    pub retry_delay_ms: Option<f64>,
    pub now_iso: Option<&'a str>,
    pub dead_letter: Option<bool>,
}

pub async fn fail_automation_job(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
    input: FailAutomationJobInput<'_>,
) -> ApiResult<Option<AutomationJob>> {
    let current = query_first::<AutomationJob>(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(job_id)],
    )
    .await?;
    let Some(job) = current else {
        return Ok(None);
    };
    let timestamp = input
        .now_iso
        .map(str::to_string)
        .unwrap_or_else(now_iso);
    let default_delay = (60_000.0
        * 2f64.powf((job.attempts - 1).max(0) as f64))
    .min(3_600_000.0);
    let delay_ms = input.retry_delay_ms.unwrap_or(default_delay).max(0.0);
    let dead_letter = input.dead_letter.unwrap_or(false) || job.attempts >= job.max_attempts;
    let error_text =
        crate::reply_quality::sanitize_automation_text(Some(input.error), 240);
    if dead_letter {
        execute(
            db,
            "UPDATE automation_jobs SET status = 'dead_letter', last_error = ?, \
             lease_expires_at = NULL, updated_at = ? WHERE user_id = ? AND id = ?",
            &[
                js_str(&error_text),
                js_str(&timestamp),
                js_str(user_id),
                js_str(job_id),
            ],
        )
        .await?;
    } else {
        let base_ms = crate::http_client::parse_time_ms(&timestamp)
            .unwrap_or_else(now_ms_placeholder);
        let available_at = crate::api::date_iso_from_ms(base_ms + delay_ms);
        execute(
            db,
            "UPDATE automation_jobs SET status = 'pending', last_error = ?, \
             lease_expires_at = NULL, updated_at = ?, available_at = ? \
             WHERE user_id = ? AND id = ?",
            &[
                js_str(&error_text),
                js_str(&timestamp),
                js_str(&available_at),
                js_str(user_id),
                js_str(job_id),
            ],
        )
        .await?;
    }
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(job_id)],
    )
    .await
}

fn now_ms_placeholder() -> f64 {
    crate::api::now_ms()
}

pub async fn retry_automation_job_at(
    db: &EngineDatabase,
    user_id: &str,
    job_id: &str,
    now_iso: Option<&str>,
) -> ApiResult<Option<AutomationJob>> {
    let timestamp = now_iso
        .map(str::to_string)
        .unwrap_or_else(crate::api::now_iso);
    execute(
        db,
        "UPDATE automation_jobs SET status = 'pending', attempts = 0, available_at = ?, \
         lease_expires_at = NULL, last_error = NULL, completed_at = NULL, updated_at = ? \
         WHERE user_id = ? AND id = ?",
        &[
            js_str(&timestamp),
            js_str(&timestamp),
            js_str(user_id),
            js_str(job_id),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(job_id)],
    )
    .await
}

pub async fn list_automation_jobs_paged(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
    status: Option<&str>,
    job_type: Option<&str>,
) -> ApiResult<Vec<AutomationJob>> {
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    let mut sql = format!(
        "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs WHERE user_id = ?"
    );
    let mut values = vec![js_str(user_id)];
    if let Some(status) = status {
        sql.push_str(" AND status = ?");
        values.push(js_str(status));
    }
    if let Some(job_type) = job_type {
        sql.push_str(" AND type = ?");
        values.push(js_str(job_type));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");
    values.push(js_int(limit));
    values.push(js_int(offset));
    query_all(db, &sql, &values).await
}

pub async fn count_automation_jobs(
    db: &EngineDatabase,
    user_id: &str,
    status: Option<&str>,
) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let (sql, values) = if let Some(status) = status {
        (
            "SELECT COUNT(*) AS count FROM automation_jobs WHERE user_id = ? AND status = ?",
            vec![js_str(user_id), js_str(status)],
        )
    } else {
        (
            "SELECT COUNT(*) AS count FROM automation_jobs WHERE user_id = ?",
            vec![js_str(user_id)],
        )
    };
    Ok(query_first::<CountRow>(db, sql, &values)
        .await?
        .map(|row| row.count)
        .unwrap_or(0))
}

fn is_orphaned_automation_state(
    status: &str,
    available_at: &str,
    lease_expires_at: Option<&str>,
    updated_at: &str,
    now_ms: f64,
    stale_pending_ms: Option<f64>,
) -> bool {
    let stale = stale_pending_ms.unwrap_or(300_000.0).max(0.0);
    if status == "pending" {
        return crate::http_client::parse_time_ms(available_at)
            .map(|available| available <= now_ms - stale)
            .unwrap_or(false);
    }
    if status != "running" {
        return false;
    }
    if let Some(lease) = lease_expires_at {
        if let Some(ms) = crate::http_client::parse_time_ms(lease) {
            return ms <= now_ms;
        }
    }
    crate::http_client::parse_time_ms(updated_at)
        .map(|updated| updated <= now_ms - stale)
        .unwrap_or(false)
}

pub fn is_orphaned_automation_job(
    job: &AutomationJob,
    now_ms: f64,
    stale_pending_ms: Option<f64>,
) -> bool {
    is_orphaned_automation_state(
        &job.status,
        &job.available_at,
        job.lease_expires_at.as_deref(),
        &job.updated_at,
        now_ms,
        stale_pending_ms,
    )
}

#[derive(Debug, Default)]
pub struct AutomationQueueHealthCounts {
    pub dead_letter: i64,
    pub stale_pending: i64,
}

/// Queue health counts for alerting. Uses the `(user_id, status, ...)` index so
/// empty queues cost no row scans and does not pull full job payloads.
pub async fn automation_queue_health_counts(
    db: &EngineDatabase,
    user_id: &str,
    now_ms_value: f64,
) -> ApiResult<AutomationQueueHealthCounts> {
    #[derive(Deserialize)]
    struct JobStateRow {
        id: String,
        status: String,
        #[serde(rename = "availableAt")]
        available_at: String,
        #[serde(rename = "leaseExpiresAt")]
        lease_expires_at: Option<String>,
        #[serde(rename = "updatedAt")]
        updated_at: String,
        #[serde(rename = "createdAt")]
        created_at: String,
    }
    #[derive(Deserialize)]
    struct JobCutoffRow {
        id: String,
        #[serde(rename = "createdAt")]
        created_at: String,
    }
    let mut candidates: Vec<JobStateRow> = Vec::new();
    for status in ["dead_letter", "pending", "running"] {
        let rows = query_all::<JobStateRow>(
            db,
            "SELECT id, status, available_at AS availableAt, lease_expires_at AS leaseExpiresAt, \
                    updated_at AS updatedAt, created_at AS createdAt \
             FROM automation_jobs WHERE user_id = ? AND status = ?",
            &[js_str(user_id), js_str(status)],
        )
        .await?;
        candidates.extend(rows);
    }
    if candidates.is_empty() {
        return Ok(AutomationQueueHealthCounts::default());
    }
    // Match the original latest-200 job window without scanning completed rows.
    let cutoff = query_first::<JobCutoffRow>(
        db,
        "SELECT id, created_at AS createdAt FROM automation_jobs WHERE user_id = ? \
         ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET 199",
        &[js_str(user_id)],
    )
    .await?;
    let within_window = |job: &JobStateRow| match cutoff.as_ref() {
        None => true,
        Some(cutoff) => {
            job.created_at > cutoff.created_at
                || (job.created_at == cutoff.created_at && job.id >= cutoff.id)
        }
    };
    let mut counts = AutomationQueueHealthCounts::default();
    for job in candidates.iter().filter(|job| within_window(job)) {
        if job.status == "dead_letter" {
            counts.dead_letter += 1;
        } else if is_orphaned_automation_state(
            &job.status,
            &job.available_at,
            job.lease_expires_at.as_deref(),
            &job.updated_at,
            now_ms_value,
            None,
        ) {
            counts.stale_pending += 1;
        }
    }
    Ok(counts)
}

#[derive(Debug, Default)]
pub struct RecoveredAutomationJobs {
    pub requeued: i64,
    pub dead_lettered: i64,
    pub cleaned: i64,
    pub analysis_jobs: Vec<AutomationJob>,
}

pub async fn recover_orphaned_automation_jobs(
    db: &EngineDatabase,
    user_id: &str,
    now_iso: Option<&str>,
    stale_pending_ms: Option<f64>,
    limit: Option<i64>,
) -> ApiResult<RecoveredAutomationJobs> {
    let timestamp = now_iso
        .map(str::to_string)
        .unwrap_or_else(crate::api::now_iso);
    let effective_now_ms = crate::http_client::parse_time_ms(&timestamp)
        .unwrap_or_else(crate::api::now_ms);
    let limit = limit.unwrap_or(100).clamp(1, 200);
    let mut result = RecoveredAutomationJobs::default();
    let fetch_limit = (limit * 3).min(500);
    let mut jobs: Vec<AutomationJob> = Vec::new();
    for status in ["pending", "running"] {
        let sql = format!(
            "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
             WHERE user_id = ? AND status = ? \
             ORDER BY created_at ASC, id ASC LIMIT ?"
        );
        jobs.extend(
            query_all::<AutomationJob>(
                db,
                &sql,
                &[js_str(user_id), js_str(status), js_int(fetch_limit)],
            )
            .await?,
        );
    }
    jobs.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    jobs.truncate(fetch_limit as usize);
    let orphaned: Vec<AutomationJob> = jobs
        .into_iter()
        .filter(|job| is_orphaned_automation_job(job, effective_now_ms, stale_pending_ms))
        .take(limit as usize)
        .collect();
    for job in orphaned {
        let clean_discovery = job.job_type == "discovery";
        let dead_letter = !clean_discovery && job.attempts >= job.max_attempts;
        if clean_discovery {
            execute(
                db,
                "UPDATE automation_jobs SET status = 'completed', lease_expires_at = NULL, \
                 updated_at = ?, completed_at = ?, last_error = NULL \
                 WHERE user_id = ? AND id = ?",
                &[
                    js_str(&timestamp),
                    js_str(&timestamp),
                    js_str(user_id),
                    js_str(&job.id),
                ],
            )
            .await?;
        } else if dead_letter {
            let message = job.last_error.clone().unwrap_or_else(|| {
                "Recovered after its lease expired with no attempts remaining.".to_string()
            });
            execute(
                db,
                "UPDATE automation_jobs SET status = 'dead_letter', lease_expires_at = NULL, \
                 updated_at = ?, last_error = ? WHERE user_id = ? AND id = ?",
                &[
                    js_str(&timestamp),
                    js_str(&message),
                    js_str(user_id),
                    js_str(&job.id),
                ],
            )
            .await?;
        } else {
            execute(
                db,
                "UPDATE automation_jobs SET status = 'pending', lease_expires_at = NULL, \
                 updated_at = ?, available_at = ?, completed_at = NULL \
                 WHERE user_id = ? AND id = ?",
                &[
                    js_str(&timestamp),
                    js_str(&timestamp),
                    js_str(user_id),
                    js_str(&job.id),
                ],
            )
            .await?;
        }
        let updated = query_first::<AutomationJob>(
            db,
            &format!(
                "SELECT {AUTOMATION_JOB_COLUMNS} FROM automation_jobs \
                 WHERE user_id = ? AND id = ? LIMIT 1"
            ),
            &[js_str(user_id), js_str(&job.id)],
        )
        .await?;
        if clean_discovery {
            result.cleaned += 1;
        } else if dead_letter {
            result.dead_lettered += 1;
        } else {
            result.requeued += 1;
            if job.job_type == "analysis" {
                let mut fallback = job.clone();
                fallback.status = "pending".to_string();
                fallback.available_at = timestamp.clone();
                result.analysis_jobs.push(updated.unwrap_or(fallback));
            }
        }
    }
    Ok(result)
}

// ---------------------------------------------------------------------------
// Automation events and alerts
// ---------------------------------------------------------------------------

const AUTOMATION_EVENT_COLUMNS: &str = "id, user_id AS userId, kind, level, message, \
    metadata, created_at AS createdAt";
const AUTOMATION_ALERT_COLUMNS: &str = "id, user_id AS userId, alert_key AS alertKey, \
    severity, title, message, metadata, first_seen_at AS firstSeenAt, \
    last_seen_at AS lastSeenAt, resolved_at AS resolvedAt, created_at AS createdAt, \
    updated_at AS updatedAt";

pub async fn record_automation_event(
    db: &EngineDatabase,
    user_id: &str,
    kind: &str,
    level: &str,
    message: &str,
    metadata: &Value,
) -> ApiResult<AutomationEvent> {
    let kind = crate::reply_quality::sanitize_automation_text(Some(kind), 80);
    let normalized_kind = kind
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("_");
    let normalized_kind = if normalized_kind.is_empty() {
        "automation".to_string()
    } else {
        normalized_kind
    };
    let message = crate::reply_quality::sanitize_automation_text(Some(message), 240);
    let metadata_text = serde_json::to_string(metadata).unwrap_or_else(|_| "{}".into());
    let id = new_id();
    execute(
        db,
        "INSERT INTO automation_events (id, user_id, kind, level, message, metadata, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&id),
            js_str(user_id),
            js_str(&normalized_kind),
            js_str(level),
            js_str(&message),
            js_str(&metadata_text),
            js_str(&now_iso()),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_EVENT_COLUMNS} FROM automation_events \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(&id), js_str(user_id)],
    )
    .await?
    .ok_or_else(|| ApiError::internal("automation event missing after insert"))
}

pub async fn list_automation_events(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
    level: Option<&str>,
    kind: Option<&str>,
) -> ApiResult<Vec<AutomationEvent>> {
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    let mut sql = format!(
        "SELECT {AUTOMATION_EVENT_COLUMNS} FROM automation_events WHERE user_id = ?"
    );
    let mut values = vec![js_str(user_id)];
    if let Some(level) = level {
        sql.push_str(" AND level = ?");
        values.push(js_str(level));
    }
    if let Some(kind) = kind {
        sql.push_str(" AND kind = ?");
        values.push(js_str(kind));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");
    values.push(js_int(limit));
    values.push(js_int(offset));
    query_all(db, &sql, &values).await
}

pub async fn count_automation_events(
    db: &EngineDatabase,
    user_id: &str,
    level: Option<&str>,
    kind: Option<&str>,
) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let mut sql = String::from("SELECT COUNT(*) AS count FROM automation_events WHERE user_id = ?");
    let mut values = vec![js_str(user_id)];
    if let Some(level) = level {
        sql.push_str(" AND level = ?");
        values.push(js_str(level));
    }
    if let Some(kind) = kind {
        sql.push_str(" AND kind = ?");
        values.push(js_str(kind));
    }
    Ok(query_first::<CountRow>(db, &sql, &values)
        .await?
        .map(|row| row.count)
        .unwrap_or(0))
}

pub struct RecordAutomationAlertInput<'a> {
    pub alert_key: &'a str,
    pub severity: Option<&'a str>,
    pub title: &'a str,
    pub message: &'a str,
    pub metadata: &'a Value,
}

pub async fn record_automation_alert(
    db: &EngineDatabase,
    user_id: &str,
    input: RecordAutomationAlertInput<'_>,
) -> ApiResult<AutomationAlert> {
    let timestamp = now_iso();
    let alert_key =
        crate::reply_quality::sanitize_automation_text(Some(input.alert_key), 160);
    let severity = input.severity.unwrap_or("warning");
    let title = crate::reply_quality::sanitize_automation_text(Some(input.title), 160);
    let message = crate::reply_quality::sanitize_automation_text(Some(input.message), 240);
    let metadata = crate::observability::sanitize_automation_metadata(Some(input.metadata));
    let metadata_text = serde_json::to_string(&metadata).unwrap_or_else(|_| "{}".into());
    let existing_id = query_first::<IdRow>(
        db,
        "SELECT id FROM automation_alerts WHERE user_id = ? AND alert_key = ? LIMIT 1",
        &[js_str(user_id), js_str(&alert_key)],
    )
    .await?
    .map(|row| row.id);
    let id = if let Some(existing_id) = existing_id {
        execute(
            db,
            "UPDATE automation_alerts SET severity = ?, title = ?, message = ?, metadata = ?, \
             last_seen_at = ?, updated_at = ?, resolved_at = NULL \
             WHERE id = ? AND user_id = ?",
            &[
                js_str(severity),
                js_str(&title),
                js_str(&message),
                js_str(&metadata_text),
                js_str(&timestamp),
                js_str(&timestamp),
                js_str(&existing_id),
                js_str(user_id),
            ],
        )
        .await?;
        existing_id
    } else {
        let id = new_id();
        execute(
            db,
            "INSERT INTO automation_alerts \
             (id, user_id, alert_key, severity, title, message, metadata, first_seen_at, \
              last_seen_at, resolved_at, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
            &[
                js_str(&id),
                js_str(user_id),
                js_str(&alert_key),
                js_str(severity),
                js_str(&title),
                js_str(&message),
                js_str(&metadata_text),
                js_str(&timestamp),
                js_str(&timestamp),
                js_str(&timestamp),
                js_str(&timestamp),
            ],
        )
        .await?;
        id
    };
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_ALERT_COLUMNS} FROM automation_alerts \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(&id), js_str(user_id)],
    )
    .await?
    .ok_or_else(|| ApiError::internal("automation alert missing after upsert"))
}

#[derive(Deserialize)]
struct IdRow {
    id: String,
}

pub async fn list_automation_alerts(
    db: &EngineDatabase,
    user_id: &str,
    include_resolved: bool,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<AutomationAlert>> {
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    let mut sql = format!(
        "SELECT {AUTOMATION_ALERT_COLUMNS} FROM automation_alerts WHERE user_id = ?"
    );
    if !include_resolved {
        sql.push_str(" AND resolved_at IS NULL");
    }
    sql.push_str(" ORDER BY last_seen_at DESC, id DESC LIMIT ? OFFSET ?");
    query_all(
        db,
        &sql,
        &[js_str(user_id), js_int(limit), js_int(offset)],
    )
    .await
}

pub async fn count_automation_alerts(
    db: &EngineDatabase,
    user_id: &str,
    include_resolved: bool,
) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let sql = if include_resolved {
        "SELECT COUNT(*) AS count FROM automation_alerts WHERE user_id = ?"
    } else {
        "SELECT COUNT(*) AS count FROM automation_alerts WHERE user_id = ? AND resolved_at IS NULL"
    };
    Ok(query_first::<CountRow>(db, sql, &[js_str(user_id)])
        .await?
        .map(|row| row.count)
        .unwrap_or(0))
}

pub async fn resolve_automation_alert(
    db: &EngineDatabase,
    user_id: &str,
    alert_key: &str,
) -> ApiResult<bool> {
    let timestamp = now_iso();
    let result = execute(
        db,
        "UPDATE automation_alerts SET resolved_at = ?, updated_at = ? \
         WHERE user_id = ? AND alert_key = ? AND resolved_at IS NULL",
        &[
            js_str(&timestamp),
            js_str(&timestamp),
            js_str(user_id),
            js_str(alert_key),
        ],
    )
    .await?;
    Ok(changed_rows(&result) > 0)
}

// ---------------------------------------------------------------------------
// Automation reply claims
// ---------------------------------------------------------------------------

const AUTOMATION_REPLY_CLAIM_COLUMNS: &str = "user_id AS userId, post_id AS postId, \
    lead_id AS leadId, history_id AS historyId, status, claimed_at AS claimedAt, \
    lease_expires_at AS leaseExpiresAt, reply_id AS replyId, updated_at AS updatedAt";

pub async fn get_automation_reply_claim(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<Option<AutomationReplyClaim>> {
    query_first(
        db,
        &format!(
            "SELECT {AUTOMATION_REPLY_CLAIM_COLUMNS} FROM automation_reply_claims \
             WHERE user_id = ? AND post_id = ? LIMIT 1"
        ),
        &[js_str(user_id), js_str(post_id)],
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn claim_automation_reply(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    lead_id: &str,
    history_id: &str,
    now_iso: &str,
    lease_expires_at: &str,
) -> ApiResult<Option<AutomationReplyClaim>> {
    let existing = get_automation_reply_claim(db, user_id, post_id).await?;
    if let Some(existing) = &existing {
        if existing.status == "sent" {
            return Ok(None);
        }
        if let Some(lease) = existing.lease_expires_at.as_deref() {
            if lease > now_iso {
                return Ok(None);
            }
        }
    }
    if existing.is_some() {
        execute(
            db,
            "UPDATE automation_reply_claims SET lead_id = ?, history_id = ?, status = 'claimed', \
             claimed_at = ?, lease_expires_at = ?, reply_id = NULL, updated_at = ? \
             WHERE user_id = ? AND post_id = ?",
            &[
                js_str(lead_id),
                js_str(history_id),
                js_str(now_iso),
                js_str(lease_expires_at),
                js_str(now_iso),
                js_str(user_id),
                js_str(post_id),
            ],
        )
        .await?;
    } else {
        execute(
            db,
            "INSERT INTO automation_reply_claims \
             (user_id, post_id, lead_id, history_id, status, claimed_at, lease_expires_at, \
              reply_id, updated_at) \
             VALUES (?, ?, ?, ?, 'claimed', ?, ?, NULL, ?)",
            &[
                js_str(user_id),
                js_str(post_id),
                js_str(lead_id),
                js_str(history_id),
                js_str(now_iso),
                js_str(lease_expires_at),
                js_str(now_iso),
            ],
        )
        .await?;
    }
    get_automation_reply_claim(db, user_id, post_id).await
}

pub async fn complete_automation_reply(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    reply_id: Option<Option<&str>>,
) -> ApiResult<()> {
    let timestamp = now_iso();
    if let Some(reply_id) = reply_id {
        execute(
            db,
            "UPDATE automation_reply_claims SET status = 'sent', lease_expires_at = NULL, \
             reply_id = ?, updated_at = ? WHERE user_id = ? AND post_id = ?",
            &[
                js_opt(reply_id),
                js_str(&timestamp),
                js_str(user_id),
                js_str(post_id),
            ],
        )
        .await?;
    } else {
        execute(
            db,
            "UPDATE automation_reply_claims SET status = 'sent', lease_expires_at = NULL, \
             updated_at = ? WHERE user_id = ? AND post_id = ?",
            &[js_str(&timestamp), js_str(user_id), js_str(post_id)],
        )
        .await?;
    }
    Ok(())
}

pub async fn release_automation_reply(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
) -> ApiResult<()> {
    execute(
        db,
        "DELETE FROM automation_reply_claims \
         WHERE user_id = ? AND post_id = ? AND status = 'claimed'",
        &[js_str(user_id), js_str(post_id)],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Schedule runs and automation counters
// ---------------------------------------------------------------------------

const SCHEDULE_RUN_COLUMNS: &str = "id, user_id AS userId, \"trigger\", status, goal, \
    keywords, source, auto_reply AS autoReply, started_at AS startedAt, \
    finished_at AS finishedAt, fetched_count AS fetchedCount, \
    leads_saved_count AS leadsSavedCount, replied_count AS repliedCount, \
    analysis_pending AS analysisPending, search_history_id AS searchHistoryId, \
    error_message AS errorMessage";

pub async fn create_search_schedule_run(
    db: &EngineDatabase,
    run: &SearchScheduleRun,
) -> ApiResult<SearchScheduleRun> {
    let keywords = serde_json::to_string(&run.keywords).unwrap_or_else(|_| "[]".into());
    let timestamp = now_iso();
    execute(
        db,
        "INSERT INTO search_schedule_runs \
         (id, user_id, \"trigger\", status, goal, keywords, source, auto_reply, started_at, \
          finished_at, fetched_count, leads_saved_count, replied_count, analysis_pending, \
          search_history_id, error_message, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &[
            js_str(&run.id),
            js_str(&run.user_id),
            js_str(&run.trigger),
            js_str(&run.status),
            js_str(&run.goal),
            js_str(&keywords),
            js_str(&run.source),
            js_int(if run.auto_reply { 1 } else { 0 }),
            js_str(&run.started_at),
            js_str(&run.finished_at),
            js_int(run.fetched_count),
            js_int(run.leads_saved_count),
            js_int(run.replied_count),
            js_int(if run.analysis_pending { 1 } else { 0 }),
            js_opt(run.search_history_id.as_deref()),
            js_opt(run.error_message.as_deref()),
            js_str(&timestamp),
        ],
    )
    .await?;
    query_first(
        db,
        &format!(
            "SELECT {SCHEDULE_RUN_COLUMNS} FROM search_schedule_runs \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(&run.id), js_str(&run.user_id)],
    )
    .await?
    .ok_or_else(|| ApiError::internal("schedule run missing after insert"))
}

pub struct ScheduleRunRecordPatch<'a> {
    pub status: Option<&'a str>,
    pub leads_saved_count: Option<i64>,
    pub replied_count: Option<i64>,
    pub analysis_pending: Option<bool>,
    pub error_message: Option<Option<&'a str>>,
}

pub async fn update_search_schedule_run_record(
    db: &EngineDatabase,
    user_id: &str,
    run_id: &str,
    patch: ScheduleRunRecordPatch<'_>,
) -> ApiResult<Option<SearchScheduleRun>> {
    let has_update = patch.status.is_some()
        || patch.leads_saved_count.is_some()
        || patch.replied_count.is_some()
        || patch.analysis_pending.is_some()
        || patch.error_message.is_some();
    if !has_update {
        return query_first(
            db,
            &format!(
                "SELECT {SCHEDULE_RUN_COLUMNS} FROM search_schedule_runs \
                 WHERE id = ? AND user_id = ? LIMIT 1"
            ),
            &[js_str(run_id), js_str(user_id)],
        )
        .await;
    }
    let mut sets: Vec<String> = Vec::new();
    let mut values: Vec<JsValue> = Vec::new();
    if let Some(status) = patch.status {
        sets.push("status = ?".to_string());
        values.push(js_str(status));
    }
    if let Some(leads) = patch.leads_saved_count {
        sets.push("leads_saved_count = ?".to_string());
        values.push(js_int(leads.max(0)));
    }
    if let Some(replied) = patch.replied_count {
        sets.push("replied_count = ?".to_string());
        values.push(js_int(replied.max(0)));
    }
    if let Some(pending) = patch.analysis_pending {
        sets.push("analysis_pending = ?".to_string());
        values.push(js_int(if pending { 1 } else { 0 }));
    }
    if let Some(error_message) = patch.error_message {
        sets.push("error_message = ?".to_string());
        values.push(js_opt(error_message));
    }
    let sql = format!(
        "UPDATE search_schedule_runs SET {} WHERE id = ? AND user_id = ?",
        sets.join(", ")
    );
    values.push(js_str(run_id));
    values.push(js_str(user_id));
    execute(db, &sql, &values).await?;
    query_first(
        db,
        &format!(
            "SELECT {SCHEDULE_RUN_COLUMNS} FROM search_schedule_runs \
             WHERE id = ? AND user_id = ? LIMIT 1"
        ),
        &[js_str(run_id), js_str(user_id)],
    )
    .await
}

pub async fn list_search_schedule_runs(
    db: &EngineDatabase,
    user_id: &str,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<SearchScheduleRun>> {
    let safe_limit = limit.clamp(1, 100);
    let start = offset.max(0);
    query_all(
        db,
        &format!(
            "SELECT {SCHEDULE_RUN_COLUMNS} FROM search_schedule_runs \
             WHERE user_id = ? ORDER BY started_at DESC, finished_at DESC, id DESC \
             LIMIT ? OFFSET ?"
        ),
        &[js_str(user_id), js_int(safe_limit), js_int(start)],
    )
    .await
}

pub async fn count_search_schedule_runs(db: &EngineDatabase, user_id: &str) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    Ok(query_first::<CountRow>(
        db,
        "SELECT COUNT(*) AS count FROM search_schedule_runs WHERE user_id = ?",
        &[js_str(user_id)],
    )
    .await?
    .map(|row| row.count)
    .unwrap_or(0))
}

pub struct UpdateSearchScheduleRunPatch<'a> {
    pub last_run_at: Option<&'a str>,
    pub last_run_status: Option<&'a str>,
    pub last_run_error: Option<Option<&'a str>>,
    pub last_fetched_count: Option<i64>,
    pub last_replied_count: Option<i64>,
}

pub async fn update_search_schedule_run(
    db: &EngineDatabase,
    user_id: &str,
    patch: UpdateSearchScheduleRunPatch<'_>,
) -> ApiResult<Option<SearchSchedule>> {
    let current = get_search_schedule(db, user_id).await?;
    let Some(current) = current else {
        return Ok(None);
    };
    let last_run_at = patch.last_run_at.map(str::to_string).or(current.last_run_at);
    let last_run_status = patch
        .last_run_status
        .map(str::to_string)
        .or(current.last_run_status);
    let last_run_error = match patch.last_run_error {
        Some(value) => value.map(str::to_string),
        None => current.last_run_error,
    };
    let last_fetched_count = patch.last_fetched_count.unwrap_or(current.last_fetched_count);
    let last_replied_count = patch.last_replied_count.unwrap_or(current.last_replied_count);
    let now = now_iso();
    execute(
        db,
        "UPDATE search_schedules SET last_run_at = ?, last_run_status = ?, last_run_error = ?, \
         last_fetched_count = ?, last_replied_count = ?, updated_at = ? WHERE user_id = ?",
        &[
            js_opt(last_run_at.as_deref()),
            js_opt(last_run_status.as_deref()),
            js_opt(last_run_error.as_deref()),
            js_int(last_fetched_count),
            js_int(last_replied_count),
            js_str(&now),
            js_str(user_id),
        ],
    )
    .await?;
    get_search_schedule(db, user_id).await
}

// ---------------------------------------------------------------------------
// Automation reply counts and history links
// ---------------------------------------------------------------------------

fn reply_sources_for_trigger(trigger: &str) -> Vec<&'static str> {
    match trigger {
        "hourly" => vec!["hourly_automation"],
        "manual" => vec!["manual_automation"],
        _ => vec!["hourly_automation", "manual_automation"],
    }
}

pub async fn count_automation_sent_replies(
    db: &EngineDatabase,
    user_id: &str,
    trigger: &str,
) -> ApiResult<i64> {
    count_automation_sent_replies_impl(db, user_id, None, trigger).await
}

pub async fn count_automation_sent_replies_since(
    db: &EngineDatabase,
    user_id: &str,
    since_iso: &str,
    trigger: &str,
) -> ApiResult<i64> {
    count_automation_sent_replies_impl(db, user_id, Some(since_iso), trigger).await
}

async fn count_automation_sent_replies_impl(
    db: &EngineDatabase,
    user_id: &str,
    since_iso: Option<&str>,
    trigger: &str,
) -> ApiResult<i64> {
    #[derive(Deserialize)]
    struct CountRow {
        count: i64,
    }
    let sources = reply_sources_for_trigger(trigger);
    let placeholders = vec!["?"; sources.len()].join(", ");
    let mut sql = format!(
        "SELECT COUNT(*) AS count FROM reply_suggestions \
         WHERE user_id = ? AND sent_at IS NOT NULL AND send_source IN ({placeholders})"
    );
    let mut values = vec![js_str(user_id)];
    for source in &sources {
        values.push(js_str(source));
    }
    if let Some(since) = since_iso {
        sql.push_str(" AND sent_at >= ?");
        values.push(js_str(since));
    }
    Ok(query_first::<CountRow>(db, &sql, &values)
        .await?
        .map(|row| row.count)
        .unwrap_or(0))
}

pub async fn list_automation_sent_replies(
    db: &EngineDatabase,
    user_id: &str,
    trigger: &str,
    limit: i64,
    offset: i64,
) -> ApiResult<Vec<AutomationSentReply>> {
    let safe_limit = limit.clamp(1, 100);
    let start = offset.max(0);
    let sources = reply_sources_for_trigger(trigger);
    let placeholders = vec!["?"; sources.len()].join(", ");
    let mut values = vec![js_str(user_id)];
    for source in &sources {
        values.push(js_str(source));
    }
    values.push(js_int(safe_limit));
    values.push(js_int(start));
    let sql = format!(
        "SELECT {REPLY_COLUMNS} FROM reply_suggestions \
         WHERE user_id = ? AND sent_at IS NOT NULL AND send_source IN ({placeholders}) \
         ORDER BY sent_at DESC, created_at DESC, id DESC LIMIT ? OFFSET ?"
    );
    let replies = query_all::<ReplySuggestion>(db, &sql, &values).await?;
    if replies.is_empty() {
        return Ok(Vec::new());
    }

    let lead_ids: Vec<String> = replies
        .iter()
        .map(|reply| reply.lead_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut leads_by_id: HashMap<String, Lead> = HashMap::new();
    for chunk in lead_ids.chunks(80) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!("SELECT {LEAD_COLUMNS} FROM leads WHERE id IN ({placeholders})");
        let mut values = Vec::with_capacity(chunk.len());
        for id in chunk {
            values.push(js_str(id));
        }
        for lead in query_all::<Lead>(db, &sql, &values).await? {
            if lead.user_id == user_id {
                leads_by_id.insert(lead.id.clone(), lead);
            }
        }
    }

    let post_ids: Vec<String> = leads_by_id
        .values()
        .map(|lead| lead.post_id.clone())
        .collect();
    let analysis_ids: Vec<String> = leads_by_id
        .values()
        .map(|lead| lead.analysis_id.clone())
        .collect();
    let posts = fetch_posts(db, user_id, &post_ids).await?;
    let analyses = fetch_analyses(db, user_id, &analysis_ids).await?;

    let mut items = Vec::new();
    for reply in replies {
        let Some(sent_at) = reply.sent_at.clone() else {
            continue;
        };
        let Some(lead) = leads_by_id.get(&reply.lead_id) else {
            continue;
        };
        let Some(post) = posts.get(&lead.post_id).cloned() else {
            continue;
        };
        let Some(analysis) = analyses.get(&lead.analysis_id).cloned() else {
            continue;
        };
        items.push(AutomationSentReply {
            reply_id: reply.id,
            lead_id: lead.id.clone(),
            lead_status: lead.status.clone(),
            send_source: reply.send_source,
            sent_at,
            remote_reply_id: reply.remote_reply_id,
            reply_content: reply.generated_content,
            post,
            analysis,
        });
    }
    Ok(items)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHistoryAutomationOutcomeCounts {
    pub leads_saved_count: i64,
    pub replied_count: i64,
}

pub async fn count_search_history_automation_outcomes(
    db: &EngineDatabase,
    user_id: &str,
    history_id: &str,
) -> ApiResult<SearchHistoryAutomationOutcomeCounts> {
    #[derive(Deserialize)]
    struct PostIdRow {
        #[serde(rename = "postId")]
        post_id: String,
    }
    let rows = query_all::<PostIdRow>(
        db,
        "SELECT DISTINCT post_id AS postId FROM search_history_results \
         WHERE user_id = ? AND search_id = ?",
        &[js_str(user_id), js_str(history_id)],
    )
    .await?;
    let post_ids: Vec<String> = rows
        .into_iter()
        .map(|row| row.post_id)
        .filter(|id| !id.is_empty())
        .collect();
    if post_ids.is_empty() {
        return Ok(SearchHistoryAutomationOutcomeCounts::default());
    }
    let mut lead_ids: Vec<String> = Vec::new();
    for chunk in post_ids.chunks(100) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT id FROM leads WHERE user_id = ? AND post_id IN ({placeholders})"
        );
        let mut values = vec![js_str(user_id)];
        for id in chunk {
            values.push(js_str(id));
        }
        #[derive(Deserialize)]
        struct LeadIdRow {
            id: String,
        }
        for row in query_all::<LeadIdRow>(db, &sql, &values).await? {
            if !row.id.is_empty() {
                lead_ids.push(row.id);
            }
        }
    }
    if lead_ids.is_empty() {
        return Ok(SearchHistoryAutomationOutcomeCounts::default());
    }
    let mut replied_count = 0i64;
    for chunk in lead_ids.chunks(100) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT COUNT(*) AS count FROM reply_suggestions \
             WHERE user_id = ? AND sent_at IS NOT NULL \
             AND send_source IN ('hourly_automation', 'manual_automation') \
             AND lead_id IN ({placeholders})"
        );
        let mut values = vec![js_str(user_id)];
        for id in chunk {
            values.push(js_str(id));
        }
        #[derive(Deserialize)]
        struct CountRow {
            count: i64,
        }
        replied_count += query_first::<CountRow>(db, &sql, &values)
            .await?
            .map(|row| row.count)
            .unwrap_or(0);
    }
    Ok(SearchHistoryAutomationOutcomeCounts {
        leads_saved_count: lead_ids.len() as i64,
        replied_count,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultHistoryLink {
    pub history_id: String,
    pub post_id: String,
}

pub async fn find_search_result_history_links(
    db: &EngineDatabase,
    user_id: &str,
    history_ids: &[String],
    post_ids: &[String],
) -> ApiResult<Vec<SearchResultHistoryLink>> {
    let unique_histories: Vec<String> = history_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let unique_posts: Vec<String> = post_ids
        .iter()
        .filter(|id| !id.is_empty())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if unique_histories.is_empty() || unique_posts.is_empty() {
        return Ok(Vec::new());
    }
    #[derive(Deserialize)]
    struct HistoryLinkRow {
        #[serde(rename = "historyId")]
        history_id: String,
        #[serde(rename = "postId")]
        post_id: String,
        #[serde(rename = "userId")]
        user_id: String,
    }
    let history_set: HashSet<&str> = unique_histories.iter().map(String::as_str).collect();
    let mut links = Vec::new();
    for post_chunk in unique_posts.chunks(80) {
        let post_placeholders = vec!["?"; post_chunk.len()].join(", ");
        let sql = format!(
            "SELECT search_id AS historyId, post_id AS postId, user_id AS userId \
             FROM search_history_results WHERE post_id IN ({post_placeholders})"
        );
        let values: Vec<JsValue> = post_chunk.iter().map(|id| js_str(id)).collect();
        for row in query_all::<HistoryLinkRow>(db, &sql, &values).await? {
            if row.user_id == user_id
                && history_set.contains(row.history_id.as_str())
                && !row.history_id.is_empty()
                && !row.post_id.is_empty()
            {
                links.push(SearchResultHistoryLink {
                    history_id: row.history_id,
                    post_id: row.post_id,
                });
            }
        }
    }
    Ok(links)
}

// Keep clippy happy about constants used for documentation/validation parity.
pub fn _domain_constants() -> (&'static [&'static str], &'static [&'static str]) {
    (&LEAD_CATEGORIES, &PRIORITIES)
}
