use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// The engine schema stores booleans as 0/1 integers. Accept integers,
/// booleans, and stringified values so database rows deserialize cleanly.
pub fn de_bool<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::Bool(v) => v,
        Value::Number(n) => n.as_i64().unwrap_or(0) != 0 || n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => s == "true" || s == "1" || s == "t",
        _ => false,
    })
}

pub fn de_opt_bool<'de, D>(deserializer: D) -> Result<Option<bool>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::Bool(v) => Some(v),
        Value::Number(n) => Some(n.as_i64().unwrap_or(0) != 0 || n.as_f64().unwrap_or(0.0) != 0.0),
        Value::String(s) => {
            let lowered = s.trim().to_lowercase();
            if lowered.is_empty() {
                None
            } else if ["true", "1", "t", "yes"].contains(&lowered.as_str()) {
                Some(true)
            } else if ["false", "0", "f", "no"].contains(&lowered.as_str()) {
                Some(false)
            } else {
                None
            }
        }
        _ => None,
    })
}

/// JSON columns are stored as TEXT in the engine schema. Parse them into real
/// JSON values so API responses keep the same shape as the Supabase/Postgres API.
pub fn de_json_value<'de, D>(deserializer: D) -> Result<Value, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::String(s) => serde_json::from_str(&s).unwrap_or(Value::String(s)),
        Value::Null => Value::Null,
        other => other,
    })
}

pub fn de_json_object<'de, D>(deserializer: D) -> Result<Value, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(match de_json_value(deserializer)? {
        Value::Null => serde_json::json!({}),
        other => other,
    })
}

pub fn de_json_array<'de, D>(deserializer: D) -> Result<Value, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(match de_json_value(deserializer)? {
        Value::Null => serde_json::json!([]),
        other => other,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub email: String,
    pub full_name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserWithSecret {
    pub id: String,
    pub email: String,
    #[serde(default)]
    pub full_name: String,
    #[serde(default)]
    pub password_hash: String,
    pub created_at: String,
    pub updated_at: String,
}

impl UserWithSecret {
    pub fn into_user(self) -> User {
        User {
            id: self.id,
            email: self.email,
            full_name: self.full_name,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: String,
    pub user_id: String,
    pub source: String,
    pub external_post_id: String,
    pub author_identifier: Option<String>,
    pub content: String,
    pub permalink: Option<String>,
    pub published_at: Option<String>,
    pub retrieved_at: Option<String>,
    pub community_id: Option<String>,
    pub seen_in_search_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadAnalysis {
    pub id: String,
    pub post_id: String,
    pub user_id: String,
    #[serde(deserialize_with = "de_bool")]
    pub is_relevant: bool,
    pub classification: String,
    pub intent: String,
    pub business_context: Option<String>,
    #[serde(deserialize_with = "de_json_array")]
    pub requirements: Value,
    pub intent_score: i64,
    pub relevance_score: i64,
    pub specificity_score: i64,
    pub opportunity_score: i64,
    pub score: i64,
    pub priority: String,
    pub explanation: String,
    pub suggested_reply: Option<String>,
    pub model_provider: String,
    pub model_name: Option<String>,
    pub prompt_version: Option<String>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    pub goal_match: Option<bool>,
    #[serde(default)]
    pub goal_match_reason: Option<String>,
    #[serde(default)]
    pub goal_text: Option<String>,
    pub post_intent: Option<String>,
    #[serde(deserialize_with = "de_json_array")]
    pub topics: Value,
    pub feedback: Option<String>,
    pub feedback_updated_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lead {
    pub id: String,
    pub user_id: String,
    pub post_id: String,
    pub analysis_id: String,
    pub status: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadListItem {
    #[serde(flatten)]
    pub lead: Lead,
    pub post: Post,
    pub analysis: LeadAnalysis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplySuggestion {
    pub id: String,
    pub lead_id: String,
    pub user_id: String,
    pub generated_content: String,
    pub model_provider: String,
    pub sent_at: Option<String>,
    pub remote_reply_id: Option<String>,
    pub send_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadDetail {
    #[serde(flatten)]
    pub lead: Lead,
    pub post: Post,
    pub analysis: LeadAnalysis,
    pub replies: Vec<ReplySuggestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationSentReply {
    pub reply_id: String,
    pub lead_id: String,
    pub lead_status: String,
    pub send_source: String,
    pub sent_at: String,
    pub remote_reply_id: Option<String>,
    pub reply_content: String,
    pub post: Post,
    pub analysis: LeadAnalysis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyOutcome {
    pub id: String,
    pub user_id: String,
    pub reply_id: String,
    pub lead_id: String,
    pub sent_at: Option<String>,
    pub evaluation: String,
    pub rejection_reason: Option<String>,
    pub rejection_notes: Option<String>,
    pub model_provider: String,
    pub prompt_version: Option<String>,
    pub lead_score: Option<i64>,
    pub lead_category: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationJob {
    pub id: String,
    pub user_id: String,
    #[serde(rename = "type")]
    pub job_type: String,
    pub dedupe_key: String,
    pub status: String,
    pub attempts: i64,
    pub max_attempts: i64,
    pub available_at: String,
    pub lease_expires_at: Option<String>,
    pub last_error: Option<String>,
    #[serde(deserialize_with = "de_json_object")]
    pub payload: Value,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHistoryRecord {
    pub id: String,
    pub user_id: String,
    pub data_source: String,
    pub keyword: String,
    #[serde(deserialize_with = "de_json_object")]
    pub parameters: Value,
    pub status: String,
    pub result_count: i64,
    pub error_message: Option<String>,
    pub error_code: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultPostRow {
    pub id: String,
    pub user_id: String,
    pub source: String,
    pub external_post_id: String,
    pub author_identifier: Option<String>,
    pub content: String,
    pub permalink: Option<String>,
    pub published_at: Option<String>,
    pub retrieved_at: Option<String>,
    pub community_id: Option<String>,
    pub seen_in_search_at: Option<String>,
    pub created_at: String,
    pub analysis_status: Option<String>,
    pub analysis_error_code: Option<String>,
    pub analysis_error_message: Option<String>,
    pub analysis_attempts: Option<i64>,
    #[serde(deserialize_with = "de_bool")]
    pub analysis_deferred: bool,
    pub analysis_lease_expires_at: Option<String>,
}

impl SearchResultPostRow {
    pub fn into_post(self) -> (Post, ResultState) {
        let state = ResultState {
            analysis_status: self.analysis_status,
            analysis_error_code: self.analysis_error_code,
            analysis_error_message: self.analysis_error_message,
            analysis_attempts: self.analysis_attempts,
            analysis_deferred: self.analysis_deferred,
            analysis_lease_expires_at: self.analysis_lease_expires_at,
        };
        let post = Post {
            id: self.id,
            user_id: self.user_id,
            source: self.source,
            external_post_id: self.external_post_id,
            author_identifier: self.author_identifier,
            content: self.content,
            permalink: self.permalink,
            published_at: self.published_at,
            retrieved_at: self.retrieved_at,
            community_id: self.community_id,
            seen_in_search_at: self.seen_in_search_at,
            created_at: self.created_at,
        };
        (post, state)
    }
}

pub struct ResultState {
    pub analysis_status: Option<String>,
    pub analysis_error_code: Option<String>,
    pub analysis_error_message: Option<String>,
    pub analysis_attempts: Option<i64>,
    pub analysis_deferred: bool,
    pub analysis_lease_expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub post: Post,
    pub analysis: Option<LeadAnalysis>,
    pub analysis_error: Option<String>,
    pub analysis_error_code: Option<String>,
    pub analysis_status: String,
    pub analysis_attempts: i64,
    pub analysis_deferred: bool,
    pub analysis_lease_expires_at: Option<String>,
    pub lead_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBusinessLead {
    pub id: String,
    pub user_id: String,
    pub place_id: String,
    pub name: String,
    pub category: Option<String>,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub website_url: Option<String>,
    pub website_status: String,
    pub google_maps_url: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub rating: Option<f64>,
    pub review_count: Option<i64>,
    pub business_status: Option<String>,
    pub source: String,
    pub confidence: String,
    #[serde(deserialize_with = "de_bool")]
    pub contacted: bool,
    pub contacted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserLearningProfile {
    pub user_id: String,
    pub feedback_fingerprint: String,
    pub feedback_count: i64,
    pub relevant_count: i64,
    pub irrelevant_count: i64,
    pub last_learned_at: String,
    pub updated_at: String,
    #[serde(deserialize_with = "de_json_object")]
    pub preferences: Value,
}

#[derive(Debug, Clone)]
pub struct FeedbackExampleRow {
    pub analysis: LeadAnalysis,
    pub post_content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSchedule {
    pub user_id: String,
    #[serde(deserialize_with = "de_bool")]
    pub enabled: bool,
    pub goal: String,
    #[serde(deserialize_with = "de_json_array")]
    pub keywords: Value,
    pub source: String,
    pub language: String,
    pub limit: i64,
    #[serde(deserialize_with = "de_bool")]
    pub auto_reply: bool,
    pub max_replies_per_run: i64,
    #[serde(deserialize_with = "de_json_array")]
    pub community_ids: Value,
    pub last_run_at: Option<String>,
    pub last_run_status: Option<String>,
    pub last_run_error: Option<String>,
    pub last_fetched_count: i64,
    pub last_replied_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationEvent {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub level: String,
    pub message: String,
    #[serde(deserialize_with = "de_json_object")]
    pub metadata: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationAlert {
    pub id: String,
    pub user_id: String,
    pub alert_key: String,
    pub severity: String,
    pub title: String,
    pub message: String,
    #[serde(deserialize_with = "de_json_object")]
    pub metadata: Value,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub resolved_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationReplyClaim {
    pub user_id: String,
    pub post_id: String,
    pub lead_id: String,
    pub history_id: String,
    pub status: String,
    pub claimed_at: String,
    pub lease_expires_at: Option<String>,
    pub reply_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchScheduleRun {
    pub id: String,
    pub user_id: String,
    pub trigger: String,
    pub status: String,
    pub goal: String,
    #[serde(deserialize_with = "de_json_array")]
    pub keywords: Value,
    pub source: String,
    #[serde(deserialize_with = "de_bool")]
    pub auto_reply: bool,
    pub started_at: String,
    pub finished_at: String,
    pub fetched_count: i64,
    pub leads_saved_count: i64,
    pub replied_count: i64,
    #[serde(deserialize_with = "de_bool")]
    pub analysis_pending: bool,
    pub search_history_id: Option<String>,
    pub error_message: Option<String>,
}
