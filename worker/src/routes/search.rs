use std::collections::{HashMap, HashSet};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::{json, Map, Value};
use worker::*;

use crate::api::{into_response, json_success, now_iso, now_ms, ApiError, ApiResult};
use crate::auth::{find_user_by_id, require_user};
use crate::ckelepel;
use crate::connectors;
use crate::crypto;
use crate::db;
use crate::domain;
use crate::http_client;
use crate::learning;
use crate::models::{SearchHistoryRecord, SearchResultItem, User};
use crate::rate_limit;
use crate::search_plan::{self, SearchPlan};
use crate::threads::{
    self, ConnectorDiagnostic, ConnectorError, ConnectorPost, ConnectorSearchResult,
};

const MAX_SEARCH_CANDIDATE_LIMIT: i64 = 600;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const COMBINED_CURSOR_PREFIX: &str = "ct1.";
const HOME_FEED_OWNER_EMAIL: &str = "alfikriwork@gmail.com";
const SEARCH_SHAPE_KEYS: [&str; 13] = [
    "goal",
    "keywords",
    "keyword",
    "source",
    "limit",
    "analyze",
    "language",
    "dateFrom",
    "dateTo",
    "category",
    "analysisStatus",
    "communityIds",
    "cursor",
];

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

#[derive(Debug)]
enum SearchError {
    Api(ApiError),
    Connector(ConnectorError),
}

type SResult<T> = std::result::Result<T, SearchError>;

impl SearchError {
    fn message(&self) -> &str {
        match self {
            SearchError::Api(error) => &error.message,
            SearchError::Connector(error) => &error.message,
        }
    }

    fn code(&self) -> String {
        match self {
            SearchError::Api(error) => error.code.clone(),
            SearchError::Connector(error) => threads::connector_error_to_api(error).code,
        }
    }

    fn is_rate_limited(&self) -> bool {
        matches!(self, SearchError::Connector(error) if error.code == "rate_limited")
    }

    fn error_message(&self, fallback: &str) -> String {
        normalize_error_message(self.message(), fallback)
    }

    fn into_api(self) -> ApiError {
        match self {
            SearchError::Api(error) => error,
            SearchError::Connector(error) => threads::connector_error_to_api(&error),
        }
    }
}

impl From<ApiError> for SearchError {
    fn from(error: ApiError) -> Self {
        SearchError::Api(error)
    }
}

impl From<ConnectorError> for SearchError {
    fn from(error: ConnectorError) -> Self {
        SearchError::Connector(error)
    }
}

fn invalid_search_request(message: impl Into<String>) -> ApiError {
    ApiError::new("INVALID_SEARCH_REQUEST", message, 400)
}

fn value_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn expected_type_error(expected: &str, value: Option<&Value>) -> String {
    match value {
        Some(value) => format!(
            "Invalid input: expected {expected}, received {}",
            value_type_name(value)
        ),
        None => format!("Invalid input: expected {expected}, received undefined"),
    }
}

/// Mirrors JavaScript `Number(value)` coercion used by `z.coerce.number()`.
fn parse_number_for_zod(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(flag) => {
            if *flag {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return 0.0;
            }
            let lowered = trimmed.to_lowercase();
            match lowered.as_str() {
                "infinity" | "+infinity" => return f64::INFINITY,
                "-infinity" => return f64::NEG_INFINITY,
                _ => {}
            }
            if let Some(hex) = lowered.strip_prefix("0x") {
                return u64::from_str_radix(hex, 16)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            if let Some(bin) = lowered.strip_prefix("0b") {
                return u64::from_str_radix(bin, 2)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            if let Some(oct) = lowered.strip_prefix("0o") {
                return u64::from_str_radix(oct, 8)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            trimmed.parse::<f64>().unwrap_or(f64::NAN)
        }
        Value::Array(items) => {
            if items.is_empty() {
                return 0.0;
            }
            if items.len() == 1 {
                return parse_number_for_zod(&items[0]);
            }
            f64::NAN
        }
        Value::Object(_) => f64::NAN,
    }
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn truncate_utf16(value: &str, max: usize) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    for ch in value.chars() {
        let len = ch.len_utf16();
        if count + len > max {
            break;
        }
        out.push(ch);
        count += len;
    }
    out
}

fn normalize_error_message(message: &str, fallback: &str) -> String {
    if message.is_empty() {
        return fallback.to_string();
    }
    let collapsed = message.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_utf16(&collapsed, 300)
}

fn env_trimmed(env: &Env, key: &str) -> Option<String> {
    env.var(key)
        .ok()
        .map(|value| value.to_string())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

// ---------------------------------------------------------------------------
// Validation (mirrors `searchSchema` in lib/validation.ts)
// ---------------------------------------------------------------------------

pub(crate) struct SearchInput {
    pub(crate) goal: Option<String>,
    pub(crate) keywords: Vec<String>,
    pub(crate) keyword: String,
    pub(crate) source: String,
    pub(crate) limit: i64,
    pub(crate) analyze: bool,
    pub(crate) language: String,
    pub(crate) date_from: Option<String>,
    pub(crate) date_to: Option<String>,
    pub(crate) category: Option<String>,
    pub(crate) analysis_status: String,
    pub(crate) community_ids: Vec<String>,
    pub(crate) cursor: Option<String>,
}

pub(crate) fn get_app_mode(env: &Env) -> &'static str {
    if env_trimmed(env, "APP_MODE")
        .map(|value| value.eq_ignore_ascii_case("demo"))
        .unwrap_or(false)
    {
        return "demo";
    }
    let has_url = env_trimmed(env, "SUPABASE_URL")
        .or_else(|| env_trimmed(env, "NEXT_PUBLIC_SUPABASE_URL"))
        .is_some();
    let has_key = env_trimmed(env, "SUPABASE_ANON_KEY")
        .or_else(|| env_trimmed(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY"))
        .is_some();
    if has_url && has_key {
        "supabase"
    } else {
        "demo"
    }
}

fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let all_digits = |slice: &[u8]| slice.iter().all(|byte| byte.is_ascii_digit());
    if !all_digits(&bytes[0..4]) || !all_digits(&bytes[5..7]) || !all_digits(&bytes[8..10]) {
        return false;
    }
    let Ok(year) = value[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[8..10].parse::<u32>() else {
        return false;
    };
    // JS `Date.UTC` maps years 0000-0099 to 1900-1999, so those never match.
    if year < 100 {
        return false;
    }
    chrono::NaiveDate::from_ymd_opt(year, month, day)
        .map(|date| date.format("%Y-%m-%d").to_string() == value)
        .unwrap_or(false)
}

fn validate_keyword(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let length = utf16_len(trimmed);
    if length < 2 {
        return Err("Each keyword must be at least 2 characters.".into());
    }
    if length > 100 {
        return Err("Keep each keyword under 100 characters.".into());
    }
    if !trimmed.chars().all(domain::is_valid_keyword_char) {
        return Err(
            "Keywords can only contain letters, numbers, spaces, and basic punctuation.".into(),
        );
    }
    Ok(trimmed.to_string())
}

fn validate_goal_field(value: Option<&Value>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::String(raw) = value else {
        return Err(invalid_search_request(expected_type_error(
            "string",
            Some(value),
        )));
    };
    let trimmed = raw.trim();
    if utf16_len(trimmed) > 300 {
        return Err(invalid_search_request(
            "Keep your goal under 300 characters.",
        ));
    }
    if trimmed.is_empty() {
        return Ok(None);
    }
    if utf16_len(trimmed) < 3 {
        return Err(invalid_search_request(
            "Describe your goal in at least 3 characters.",
        ));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_keywords_field(value: Option<&Value>) -> Result<Option<Vec<String>>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::Array(items) = value else {
        return Err(invalid_search_request(expected_type_error(
            "array",
            Some(value),
        )));
    };
    let mut keywords = Vec::with_capacity(items.len());
    for item in items {
        let Value::String(raw) = item else {
            return Err(invalid_search_request(expected_type_error(
                "string",
                Some(item),
            )));
        };
        keywords.push(validate_keyword(raw).map_err(invalid_search_request)?);
    }
    Ok(Some(keywords))
}

fn validate_single_keyword_field(value: Option<&Value>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::String(raw) = value else {
        return Err(invalid_search_request(expected_type_error(
            "string",
            Some(value),
        )));
    };
    Ok(Some(
        validate_keyword(raw).map_err(invalid_search_request)?,
    ))
}

fn validate_optional_iso_date_field(
    value: Option<&Value>,
) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::String(raw) = value else {
        return Err(invalid_search_request(expected_type_error(
            "string",
            Some(value),
        )));
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !is_valid_iso_date(trimmed) {
        return Err(invalid_search_request("Enter a valid date (YYYY-MM-DD)."));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_category_field(value: Option<&Value>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::String(raw) = value else {
        return Err(invalid_search_request(expected_type_error(
            "string",
            Some(value),
        )));
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !domain::is_one_of(trimmed, &domain::LEAD_CATEGORIES) {
        return Err(invalid_search_request("Choose a valid category."));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_cursor_field(value: Option<&Value>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Value::String(raw) = value else {
        return Err(invalid_search_request(expected_type_error(
            "string",
            Some(value),
        )));
    };
    let trimmed = raw.trim();
    if utf16_len(trimmed) > 500 {
        return Err(invalid_search_request("The cursor is too long."));
    }
    if trimmed.is_empty() {
        return Ok(None);
    }
    Ok(Some(trimmed.to_string()))
}

fn skip_json_ws(bytes: &[u8], index: &mut usize) {
    while *index < bytes.len() && matches!(bytes[*index], b' ' | b'\n' | b'\r' | b'\t') {
        *index += 1;
    }
}

fn skip_json_value(bytes: &[u8], index: &mut usize) {
    skip_json_ws(bytes, index);
    let mut depth = 0i32;
    let mut in_string = false;
    while *index < bytes.len() {
        let byte = bytes[*index];
        if in_string {
            if byte == b'\\' {
                *index += 2;
                continue;
            }
            if byte == b'"' {
                in_string = false;
            }
            *index += 1;
            continue;
        }
        match byte {
            b'"' => {
                in_string = true;
                *index += 1;
            }
            b'{' | b'[' => {
                depth += 1;
                *index += 1;
            }
            b'}' | b']' => {
                if depth == 0 {
                    break;
                }
                depth -= 1;
                *index += 1;
                if depth == 0 {
                    break;
                }
            }
            b',' if depth == 0 => break,
            b' ' | b'\n' | b'\r' | b'\t' if depth == 0 => break,
            _ => *index += 1,
        }
    }
}

/// Extracts top-level object keys in source order. `serde_json::Map` sorts keys
/// alphabetically, while Zod reports unknown keys in input order.
fn extract_top_level_keys(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut index = 0usize;
    let mut keys = Vec::new();
    skip_json_ws(bytes, &mut index);
    if index >= bytes.len() || bytes[index] != b'{' {
        return keys;
    }
    index += 1;
    loop {
        skip_json_ws(bytes, &mut index);
        if index >= bytes.len() || bytes[index] == b'}' {
            break;
        }
        if bytes[index] != b'"' {
            break;
        }
        let start = index;
        index += 1;
        let mut closed = false;
        while index < bytes.len() {
            match bytes[index] {
                b'\\' => index += 2,
                b'"' => {
                    index += 1;
                    closed = true;
                    break;
                }
                _ => index += 1,
            }
        }
        if !closed {
            break;
        }
        let raw = &text[start..index];
        match serde_json::from_str::<Value>(raw) {
            Ok(Value::String(key)) => keys.push(key),
            _ => break,
        }
        skip_json_ws(bytes, &mut index);
        if index >= bytes.len() || bytes[index] != b':' {
            break;
        }
        index += 1;
        skip_json_value(bytes, &mut index);
        skip_json_ws(bytes, &mut index);
        if index < bytes.len() && bytes[index] == b',' {
            index += 1;
            continue;
        }
        break;
    }
    keys
}

fn ordered_unknown_keys(
    object: &Map<String, Value>,
    input_order: &[String],
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut unknown = Vec::new();
    for key in input_order {
        if object.contains_key(key)
            && !SEARCH_SHAPE_KEYS.contains(&key.as_str())
            && seen.insert(key.clone())
        {
            unknown.push(key.clone());
        }
    }
    for key in object.keys() {
        if !SEARCH_SHAPE_KEYS.contains(&key.as_str()) && seen.insert(key.clone()) {
            unknown.push(key.clone());
        }
    }
    unknown
}

pub(crate) fn parse_search_body(
    body: &Value,
    input_key_order: &[String],
    env: &Env,
) -> ApiResult<SearchInput> {
    let Some(object) = body.as_object() else {
        return Err(invalid_search_request(expected_type_error(
            "object",
            Some(body),
        )));
    };

    let unknown = ordered_unknown_keys(object, input_key_order);
    if !unknown.is_empty() {
        return Err(ApiError::new(
            "UNSUPPORTED_FILTER",
            format!("Unsupported filter: {}.", unknown.join(", ")),
            422,
        ));
    }

    // Field validation follows the schema shape order.
    let goal = validate_goal_field(object.get("goal"))?;

    let keywords_field = validate_keywords_field(object.get("keywords"))?;
    let keyword_field = validate_single_keyword_field(object.get("keyword"))?;

    let source = match object.get("source") {
        None => {
            return Err(invalid_search_request(expected_type_error(
                "string", None,
            )))
        }
        Some(Value::String(raw)) => {
            let normalized = domain::normalize_search_source(raw.trim());
            match normalized {
                Some("demo") if get_app_mode(env) != "demo" => {
                    return Err(invalid_search_request(
                        "Choose a supported data source.",
                    ))
                }
                Some(value) => value.to_string(),
                None => {
                    return Err(invalid_search_request(
                        "Choose a supported data source.",
                    ))
                }
            }
        }
        Some(other) => {
            return Err(invalid_search_request(expected_type_error(
                "string",
                Some(other),
            )))
        }
    };

    let mut limit: Option<i64> = None;
    if let Some(value) = object.get("limit") {
        let number = parse_number_for_zod(value);
        if number.is_nan() {
            return Err(invalid_search_request(
                "Invalid input: expected number, received NaN",
            ));
        }
        if number.is_infinite() {
            let label = if number.is_sign_positive() {
                "Infinity"
            } else {
                "-Infinity"
            };
            return Err(invalid_search_request(format!(
                "Invalid input: expected number, received {label}"
            )));
        }
        if number.fract() != 0.0 || number.abs() > MAX_SAFE_INTEGER {
            return Err(invalid_search_request(
                "Limit must be a whole number.",
            ));
        }
        if number < 1.0 {
            return Err(invalid_search_request("Limit must be at least 1."));
        }
        limit = Some(number as i64);
    }

    let analyze = match object.get("analyze") {
        None => true,
        Some(Value::Bool(flag)) => *flag,
        Some(other) => {
            return Err(invalid_search_request(expected_type_error(
                "boolean",
                Some(other),
            )))
        }
    };

    let language = match object.get("language") {
        None => "all".to_string(),
        Some(Value::String(value)) if domain::is_one_of(value, &domain::SEARCH_POST_LANGUAGES) => {
            value.clone()
        }
        Some(_) => {
            return Err(invalid_search_request(
                "Invalid option: expected one of \"all\"|\"id\"|\"en\"",
            ))
        }
    };

    let date_from = validate_optional_iso_date_field(object.get("dateFrom"))?;
    let date_to = validate_optional_iso_date_field(object.get("dateTo"))?;
    let category = validate_category_field(object.get("category"))?;

    let analysis_status = match object.get("analysisStatus") {
        None => "all".to_string(),
        Some(Value::String(value))
            if matches!(value.as_str(), "all" | "relevant" | "not_relevant") =>
        {
            value.clone()
        }
        Some(_) => {
            return Err(invalid_search_request(
                "Invalid option: expected one of \"all\"|\"relevant\"|\"not_relevant\"",
            ))
        }
    };

    let raw_community_ids: Vec<String> = match object.get("communityIds") {
        None => Vec::new(),
        Some(Value::Array(items)) => {
            let mut values = Vec::with_capacity(items.len());
            for item in items {
                let Value::String(raw) = item else {
                    return Err(invalid_search_request(expected_type_error(
                        "string",
                        Some(item),
                    )));
                };
                let trimmed = raw.trim();
                if !domain::is_one_of(trimmed, &domain::THREADS_COMMUNITY_IDS) {
                    return Err(invalid_search_request(
                        "Choose a supported Threads Community.",
                    ));
                }
                values.push(trimmed.to_string());
            }
            values
        }
        Some(other) => {
            return Err(invalid_search_request(expected_type_error(
                "array",
                Some(other),
            )))
        }
    };
    if raw_community_ids.len() > domain::THREADS_COMMUNITY_IDS.len() {
        return Err(invalid_search_request(
            "Too many Threads Communities selected.",
        ));
    }
    let community_ids = domain::normalize_threads_community_ids(&raw_community_ids);

    let cursor = validate_cursor_field(object.get("cursor"))?;

    // superRefine checks (only run once all shape fields are valid).
    let mut raw_keywords: Vec<String> = keywords_field.clone().unwrap_or_default();
    if let Some(keyword) = &keyword_field {
        raw_keywords.push(keyword.clone());
    }
    if raw_keywords.is_empty() && goal.is_none() {
        return Err(invalid_search_request(
            "Describe your goal or enter at least one keyword.",
        ));
    }
    let max_keywords = domain::search_max_keywords(env);
    let normalized_keywords = domain::normalize_keywords(&raw_keywords);
    if normalized_keywords.len() as i64 > max_keywords {
        return Err(invalid_search_request(format!(
            "Use at most {max_keywords} keywords per search."
        )));
    }
    let max_results = domain::search_max_results(env);
    if let Some(limit_value) = limit {
        if limit_value > max_results {
            return Err(invalid_search_request(format!(
                "Limit must be {max_results} or fewer."
            )));
        }
    }
    if let (Some(from), Some(to)) = (&date_from, &date_to) {
        if from > to {
            return Err(invalid_search_request(
                "End date must be on or after the start date.",
            ));
        }
    }
    if !community_ids.is_empty() && source != "ckelepel_threads" {
        return Err(invalid_search_request(
            "Threads Communities are only supported by Live Threads search.",
        ));
    }

    // transform
    let keywords = normalized_keywords;
    let keyword = keywords.join(", ");
    let resolved_limit = limit
        .map(|value| value.min(max_results))
        .unwrap_or_else(|| 20.min(max_results));
    let resolved_analyze = analyze || goal.is_some();

    Ok(SearchInput {
        goal,
        keywords,
        keyword,
        source,
        limit: resolved_limit,
        analyze: resolved_analyze,
        language,
        date_from,
        date_to,
        category,
        analysis_status,
        community_ids,
        cursor,
    })
}

// ---------------------------------------------------------------------------
// Cursor helpers (mirrors lib/services/search.ts)
// ---------------------------------------------------------------------------

type CursorSlot = Option<Option<String>>;

#[derive(Debug, Clone)]
struct SplitCursors {
    public_cursor: CursorSlot,
    home_cursor: CursorSlot,
    community_cursor: CursorSlot,
}

fn invalid_pagination_error(message: &str) -> ConnectorError {
    ConnectorError::new("invalid_request", message)
}

fn is_digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn parse_safe_nonnegative_number(raw: &str) -> Option<f64> {
    if !is_digits(raw) {
        return None;
    }
    let parsed = raw.parse::<f64>().ok()?;
    if parsed.is_finite()
        && parsed.fract() == 0.0
        && parsed >= 0.0
        && parsed <= MAX_SAFE_INTEGER
    {
        Some(parsed)
    } else {
        None
    }
}

fn parse_numeric_cursor(cursor: Option<&str>) -> Option<i64> {
    let Some(cursor) = cursor else {
        return Some(0);
    };
    let trimmed = cursor.trim();
    let parsed = parse_safe_nonnegative_number(trimmed)?;
    Some(parsed as i64)
}

fn validate_cursor_value(value: &Value) -> Result<Option<String>, ConnectorError> {
    match value {
        Value::Null => Ok(None),
        Value::String(raw) => {
            let trimmed = raw.trim();
            let Some(parsed) = parse_safe_nonnegative_number(trimmed) else {
                return Err(invalid_pagination_error("Search pagination is invalid."));
            };
            if parsed >= MAX_SEARCH_CANDIDATE_LIMIT as f64 {
                return Err(invalid_pagination_error(
                    "Search pagination is out of range.",
                ));
            }
            Ok(Some(trimmed.to_string()))
        }
        _ => Err(invalid_pagination_error("Search pagination is invalid.")),
    }
}

fn parse_combined_cursor(cursor: Option<&str>) -> Result<SplitCursors, ConnectorError> {
    let Some(cursor) = cursor else {
        return Ok(SplitCursors {
            public_cursor: None,
            home_cursor: None,
            community_cursor: None,
        });
    };
    let trimmed = cursor.trim();
    if trimmed.is_empty() {
        return Err(invalid_pagination_error("Search pagination is invalid."));
    }
    if !trimmed.starts_with(COMBINED_CURSOR_PREFIX) {
        let Some(parsed) = parse_safe_nonnegative_number(trimmed) else {
            return Err(invalid_pagination_error("Search pagination is invalid."));
        };
        if parsed >= MAX_SEARCH_CANDIDATE_LIMIT as f64 {
            return Err(invalid_pagination_error(
                "Search pagination is out of range.",
            ));
        }
        let value = format!("{}", parsed as i64);
        return Ok(SplitCursors {
            public_cursor: Some(Some(value.clone())),
            home_cursor: Some(Some(value.clone())),
            community_cursor: Some(Some(value)),
        });
    }
    let encoded = &trimmed[COMBINED_CURSOR_PREFIX.len()..];
    if encoded.is_empty()
        || !encoded
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(invalid_pagination_error("Search pagination is invalid."));
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(encoded.as_bytes())
        .map_err(|_| invalid_pagination_error("Search pagination is invalid."))?;
    let decoded = String::from_utf8(decoded)
        .map_err(|_| invalid_pagination_error("Search pagination is invalid."))?;
    let payload: Value = serde_json::from_str(&decoded)
        .map_err(|_| invalid_pagination_error("Search pagination is invalid."))?;
    let Value::Object(record) = payload else {
        return Err(invalid_pagination_error("Search pagination is invalid."));
    };
    let keys: Vec<&String> = record.keys().collect();
    if keys.is_empty()
        || keys
            .iter()
            .any(|key| !matches!(key.as_str(), "p" | "h" | "c"))
    {
        return Err(invalid_pagination_error("Search pagination is invalid."));
    }
    let all_null = keys
        .iter()
        .all(|key| matches!(record.get(*key), Some(Value::Null)));
    if all_null {
        return Err(invalid_pagination_error("Search pagination is invalid."));
    }
    let public_cursor = match record.get("p") {
        Some(value) => Some(validate_cursor_value(value)?),
        None => None,
    };
    let home_cursor = match record.get("h") {
        Some(value) => Some(validate_cursor_value(value)?),
        None => None,
    };
    let community_cursor = match record.get("c") {
        Some(value) => Some(validate_cursor_value(value)?),
        None => None,
    };
    Ok(SplitCursors {
        public_cursor,
        home_cursor,
        community_cursor,
    })
}

fn encode_combined_cursor(
    public_cursor: CursorSlot,
    home_cursor: CursorSlot,
    community_cursor: CursorSlot,
) -> Option<String> {
    let mut entries: Vec<(&str, Option<String>)> = Vec::new();
    if let Some(value) = public_cursor {
        entries.push(("p", value));
    }
    if let Some(value) = home_cursor {
        entries.push(("h", value));
    }
    if let Some(value) = community_cursor {
        entries.push(("c", value));
    }
    if entries.is_empty() {
        return None;
    }
    if entries.iter().all(|(_, value)| value.is_none()) {
        return None;
    }
    let parts: Vec<String> = entries
        .into_iter()
        .map(|(key, value)| match value {
            Some(value) => {
                let encoded = serde_json::to_string(&value)
                    .unwrap_or_else(|_| "\"\"".to_string());
                format!("\"{key}\":{encoded}")
            }
            None => format!("\"{key}\":null"),
        })
        .collect();
    let payload = format!("{{{}}}", parts.join(","));
    Some(format!(
        "{COMBINED_CURSOR_PREFIX}{}",
        URL_SAFE_NO_PAD.encode(payload.as_bytes())
    ))
}

fn cursor_slot_to_opt(slot: &CursorSlot) -> Option<&str> {
    match slot {
        Some(Some(value)) => Some(value.as_str()),
        _ => None,
    }
}

fn resolve_next_cursor(
    result: &ConnectorSearchResult,
    supports_pagination: bool,
    input_cursor: Option<&str>,
    source_post_ids: &[String],
    candidate_limit: i64,
) -> Option<String> {
    if !supports_pagination {
        return None;
    }
    let connector_posts = &result.posts;
    if connector_posts.is_empty() {
        return if result.has_more {
            result.next_cursor.clone()
        } else {
            None
        };
    }
    let Some(start_offset) = parse_numeric_cursor(input_cursor) else {
        return result.next_cursor.clone();
    };
    if !source_post_ids.is_empty() {
        let consumed_ids: HashSet<&str> = source_post_ids
            .iter()
            .map(String::as_str)
            .collect();
        let mut last_consumed_index: Option<usize> = None;
        for (index, post) in connector_posts.iter().enumerate() {
            if consumed_ids.contains(post.external_post_id.as_str()) {
                last_consumed_index = Some(index);
            }
        }
        if let Some(last_index) = last_consumed_index {
            let has_unconsumed = last_index + 1 < connector_posts.len();
            if has_unconsumed || result.has_more || result.next_cursor.is_some() {
                return Some((start_offset + last_index as i64 + 1).to_string());
            }
            return None;
        }
    }
    let next_offset = start_offset + connector_posts.len() as i64;
    if result.has_more || connector_posts.len() as i64 >= candidate_limit {
        Some(next_offset.to_string())
    } else {
        None
    }
}

struct SidePagination {
    next_cursor: CursorSlot,
    has_more: bool,
}

#[allow(clippy::too_many_arguments)]
fn resolve_combined_side_pagination(
    result: Option<&ConnectorSearchResult>,
    supports_pagination: bool,
    prior_cursor: &CursorSlot,
    exhausted: bool,
    failed: bool,
    consumed_post_ids: &[String],
    candidate_limit: i64,
) -> SidePagination {
    if exhausted {
        return SidePagination {
            next_cursor: Some(None),
            has_more: false,
        };
    }
    let Some(result) = result else {
        return SidePagination {
            next_cursor: prior_cursor.clone(),
            has_more: matches!(prior_cursor, Some(Some(_))),
        };
    };
    if failed {
        return SidePagination {
            next_cursor: prior_cursor.clone(),
            has_more: matches!(prior_cursor, Some(Some(_))),
        };
    }
    if !supports_pagination {
        return SidePagination {
            next_cursor: Some(None),
            has_more: result.has_more,
        };
    }
    if consumed_post_ids.is_empty() {
        if result.posts.is_empty() {
            let next = if result.has_more {
                result.next_cursor.clone()
            } else {
                None
            };
            let has_more = next.is_some();
            return SidePagination {
                next_cursor: Some(next),
                has_more,
            };
        }
        return SidePagination {
            next_cursor: prior_cursor.clone(),
            has_more: true,
        };
    }
    let next = resolve_next_cursor(
        result,
        true,
        cursor_slot_to_opt(prior_cursor),
        consumed_post_ids,
        candidate_limit,
    );
    let has_more = next.is_some();
    SidePagination {
        next_cursor: Some(next),
        has_more,
    }
}

// ---------------------------------------------------------------------------
// Environment / search tuning helpers
// ---------------------------------------------------------------------------

fn get_search_candidate_limit(requested_limit: i64) -> i64 {
    let safe_limit = requested_limit.max(1);
    MAX_SEARCH_CANDIDATE_LIMIT.min(safe_limit.max(safe_limit.saturating_mul(3)))
}

fn read_positive_int(
    env: &Env,
    name: &str,
    fallback: i64,
    min: i64,
    max: i64,
) -> i64 {
    let Some(value) = env_trimmed(env, name) else {
        return fallback;
    };
    if !is_digits(&value) {
        return fallback;
    }
    let Ok(parsed) = value.parse::<f64>() else {
        return fallback;
    };
    if !parsed.is_finite() || parsed.fract() != 0.0 || parsed > MAX_SAFE_INTEGER {
        return fallback;
    }
    (parsed as i64).clamp(min, max)
}

fn get_ai_analysis_cap_per_search(env: &Env) -> i64 {
    read_positive_int(env, "AI_ANALYSIS_CAP_PER_SEARCH", 25, 1, 100)
}

// ---------------------------------------------------------------------------
// History / notes helpers
// ---------------------------------------------------------------------------

enum HistoryCompletion {
    Now,
    Null,
}

#[allow(clippy::too_many_arguments)]
async fn record_history(
    db: &EngineDatabase,
    user_id: &str,
    normalized_source: &str,
    summary: &str,
    parameters: &Value,
    status: &str,
    result_count: i64,
    message: Option<&str>,
    code: Option<&str>,
    completed: HistoryCompletion,
) -> ApiResult<SearchHistoryRecord> {
    db::create_search_history(
        db,
        user_id,
        db::SearchHistoryNew {
            data_source: normalized_source,
            keyword: summary,
            parameters,
            status,
            result_count,
            error_message: message,
            error_code: code,
            completed_at: None,
            null_completed_at: matches!(completed, HistoryCompletion::Null),
        },
    )
    .await
}

fn append_note(note: &mut Option<String>, text: String) {
    match note.take() {
        Some(existing) => *note = Some(format!("{existing} {text}")),
        None => *note = Some(text),
    }
}

// ---------------------------------------------------------------------------
// Tagged connector results
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct TaggedPost {
    post: ConnectorPost,
    origin_source: String,
}

struct TaggedResult {
    posts: Vec<TaggedPost>,
    has_more: bool,
    next_cursor: Option<String>,
    note: Option<String>,
    diagnostics: Vec<ConnectorDiagnostic>,
}

struct CombinedCursorContext {
    public_result: Option<ConnectorSearchResult>,
    home_result: Option<ConnectorSearchResult>,
    community_result: Option<ConnectorSearchResult>,
    public_cursor: CursorSlot,
    home_cursor: CursorSlot,
    community_cursor: CursorSlot,
    public_exhausted: bool,
    home_exhausted: bool,
    community_exhausted: bool,
    public_failed: bool,
    home_failed: bool,
    community_failed: bool,
    community_active: bool,
}

struct FetchedConnector {
    result: TaggedResult,
    combined: Option<CombinedCursorContext>,
}

fn compare_publish_times_desc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    match (a, b) {
        (Some(va), Some(vb)) => vb
            .partial_cmp(&va)
            .unwrap_or(std::cmp::Ordering::Equal),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
}

fn sort_connector_posts_desc(posts: &mut Vec<ConnectorPost>) {
    let mut keyed: Vec<(Option<f64>, usize, ConnectorPost)> = posts
        .drain(..)
        .enumerate()
        .map(|(index, post)| {
            let time = post
                .published_at
                .as_deref()
                .and_then(http_client::parse_time_ms);
            (time, index, post)
        })
        .collect();
    keyed.sort_by(|a, b| {
        compare_publish_times_desc(a.0, b.0).then_with(|| a.1.cmp(&b.1))
    });
    *posts = keyed.into_iter().map(|(_, _, post)| post).collect();
}

fn sort_tagged_posts_desc(posts: &mut Vec<TaggedPost>) {
    let mut keyed: Vec<(Option<f64>, usize, TaggedPost)> = posts
        .drain(..)
        .enumerate()
        .map(|(index, tagged)| {
            let time = tagged
                .post
                .published_at
                .as_deref()
                .and_then(http_client::parse_time_ms);
            (time, index, tagged)
        })
        .collect();
    keyed.sort_by(|a, b| {
        compare_publish_times_desc(a.0, b.0).then_with(|| a.1.cmp(&b.1))
    });
    *posts = keyed.into_iter().map(|(_, _, tagged)| tagged).collect();
}

// ---------------------------------------------------------------------------
// Analysis filters / ranking
// ---------------------------------------------------------------------------

fn effective_analysis_status(item: &SearchResultItem) -> String {
    if !item.analysis_status.is_empty() {
        return item.analysis_status.clone();
    }
    if item.analysis.is_some() {
        "completed".to_string()
    } else if item.analysis_error.is_some() {
        "failed".to_string()
    } else {
        "pending".to_string()
    }
}

fn to_result_new(item: &SearchResultItem) -> db::SearchResultNew<'_> {
    let analysis_status = effective_analysis_status(item);
    let deferred_pending = item.analysis_deferred && analysis_status == "pending";
    // Store the computed status in a leaked-free way by borrowing from the
    // item when set; for fallback cases the item's own status is non-empty.
    let status_ref: &str = if !item.analysis_status.is_empty() {
        item.analysis_status.as_str()
    } else {
        // Fallback statuses are static strings.
        match analysis_status.as_str() {
            "completed" => "completed",
            "failed" => "failed",
            _ => "pending",
        }
    };
    db::SearchResultNew {
        post_id: &item.post.id,
        analysis_status: status_ref,
        analysis_error_code: item.analysis_error_code.as_deref(),
        analysis_error_message: item.analysis_error.as_deref(),
        analysis_attempts: item.analysis_attempts,
        analysis_deferred: item.analysis_deferred,
        seen: !deferred_pending,
    }
}

fn apply_analysis_filters(
    items: Vec<SearchResultItem>,
    input: &SearchInput,
    plan: Option<&SearchPlan>,
    scheduled: bool,
) -> Vec<SearchResultItem> {
    let mut results = items;
    if let Some(category) = &input.category {
        results.retain(|item| {
            item.analysis
                .as_ref()
                .map(|analysis| &analysis.classification == category)
                .unwrap_or(false)
        });
    }
    if input.analysis_status == "relevant" {
        results.retain(|item| {
            item.analysis
                .as_ref()
                .map(|analysis| analysis.is_relevant)
                .unwrap_or(false)
        });
    } else if input.analysis_status == "not_relevant" {
        results.retain(|item| {
            item.analysis
                .as_ref()
                .map(|analysis| !analysis.is_relevant)
                .unwrap_or(false)
        });
    }
    if let Some(plan) = plan {
        if scheduled {
            results = search_plan::filter_search_results_by_criteria(results, &plan.criteria);
        }
    }
    results
}

fn engagement_count(engagement: &Value, camel: &str, snake: &str) -> i64 {
    let value = engagement
        .get(camel)
        .or_else(|| engagement.get(snake));
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|v| v.floor() as i64))
            .unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

/// Ranks one candidate post for analysis priority and scheduled selection.
/// Mirrors `scoreCandidatePost` in `lib/services/search.ts`: deterministic
/// buyer/non-buyer prefilter guards dominate, while query relevance, criteria
/// keywords, engagement, and learned Relevant / Not relevant signals order
/// candidates without overriding those guards.
fn candidate_post_score(
    post: &ConnectorPost,
    keywords: &[String],
    plan: Option<&SearchPlan>,
    preferences: Option<&Value>,
) -> f64 {
    let content = post.content.to_lowercase();
    let include: Vec<String> = plan
        .map(|plan| {
            plan.criteria
                .include_keywords
                .iter()
                .map(|keyword| keyword.to_lowercase())
                .filter(|keyword| !keyword.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let exclude: Vec<String> = plan
        .map(|plan| {
            plan.criteria
                .exclude_keywords
                .iter()
                .map(|keyword| keyword.to_lowercase())
                .filter(|keyword| !keyword.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let target_intents: HashSet<String> = plan
        .map(|plan| plan.criteria.intents.iter().cloned().collect())
        .unwrap_or_default();

    let prefiltered = crate::heuristic::prefilter_non_relevant(
        &post.content,
        post.author_identifier.as_deref(),
    );
    let mut score: f64 = 0.0;
    match prefiltered {
        None => score += 60.0,
        Some(analysis)
            if !analysis.post_intent.is_empty()
                && target_intents.contains(&analysis.post_intent) =>
        {
            score += 60.0;
        }
        Some(analysis)
            if !analysis.post_intent.is_empty()
                && !target_intents.is_empty()
                && !target_intents.contains(&analysis.post_intent) =>
        {
            score -= 30.0;
        }
        _ => {}
    }
    if plan.is_some() {
        score += crate::ckelepel::score_query_relevance(&post.content, keywords) * 15.0;
    }
    let mut include_matches = 0i64;
    for keyword in &include {
        if content.contains(keyword) {
            include_matches += 1;
        }
    }
    score += (include_matches * 10).min(40) as f64;
    for keyword in &exclude {
        if content.contains(keyword) {
            score -= 30.0;
        }
    }
    if let Some(engagement) = &post.engagement {
        let likes = engagement_count(engagement, "likes", "like_count");
        let replies = engagement_count(engagement, "replies", "reply_count");
        let reposts = engagement_count(engagement, "reposts", "repost_count");
        let raw = (likes + replies * 2 + reposts * 2) / 5;
        score += raw.clamp(0, 10) as f64;
    }
    // Bounded to [-24, 24] in `score_learned_preference_text` so deterministic
    // non-buyer guards and buyer intent still dominate candidate ordering.
    score += learning::score_learned_preference_text(&post.content, preferences) as f64;
    score
}

fn sort_scored_posts(scored: &mut Vec<(usize, f64)>) {
    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
}

/// Ranks fresh candidates for the limited analysis anchor window.
fn rank_posts_for_analysis(
    posts: &[TaggedPost],
    keywords: &[String],
    plan: Option<&SearchPlan>,
    preferences: Option<&Value>,
) -> Vec<usize> {
    let mut scored: Vec<(usize, f64)> = posts
        .iter()
        .enumerate()
        .map(|(index, tagged)| {
            (
                index,
                candidate_post_score(&tagged.post, keywords, plan, preferences),
            )
        })
        .collect();
    sort_scored_posts(&mut scored);
    scored.into_iter().map(|(index, _)| index).collect()
}

/// Selects the best `limit` fresh candidates for a scheduled run before the
/// strict schedule criteria filter runs, then restores newest-first ordering
/// for display. Mirrors the scheduled branch in `lib/services/search.ts`.
fn select_scheduled_posts(
    posts: &[TaggedPost],
    keywords: &[String],
    plan: Option<&SearchPlan>,
    preferences: Option<&Value>,
    limit: i64,
) -> Vec<TaggedPost> {
    let max = limit.max(0) as usize;
    let mut scored: Vec<(usize, f64, TaggedPost)> = posts
        .iter()
        .enumerate()
        .map(|(index, tagged)| {
            (
                index,
                candidate_post_score(&tagged.post, keywords, plan, preferences),
                tagged.clone(),
            )
        })
        .collect();
    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    let mut selected: Vec<TaggedPost> = scored
        .into_iter()
        .take(max)
        .map(|(_, _, tagged)| tagged)
        .collect();
    sort_tagged_posts_desc(&mut selected);
    selected
}

// ---------------------------------------------------------------------------
// Run search
// ---------------------------------------------------------------------------

#[derive(Default)]
struct RunSearchOptions {
    scheduled: bool,
    rotation_seed: Option<i64>,
    deadline_at: Option<f64>,
}

pub(crate) struct SearchOutcome {
    pub(crate) history: SearchHistoryRecord,
    pub(crate) source: String,
    pub(crate) status: String,
    pub(crate) items: Vec<SearchResultItem>,
    pub(crate) has_more: bool,
    pub(crate) next_cursor: Option<String>,
    pub(crate) note: Option<String>,
    pub(crate) diagnostics: Vec<ConnectorDiagnostic>,
    pub(crate) metrics: Value,
}

/// Scheduler entry point: runs a validated search with scheduling options and
/// maps connector/search errors into the standard API error shape.
pub(crate) async fn run_search_for_scheduler(
    env: &Env,
    user_id: &str,
    input: &SearchInput,
    scheduled: bool,
    rotation_seed: Option<i64>,
    deadline_at: Option<f64>,
) -> ApiResult<SearchOutcome> {
    let options = RunSearchOptions {
        scheduled,
        rotation_seed,
        deadline_at,
    };
    run_search(env, user_id, input, &options)
        .await
        .map_err(SearchError::into_api)
}

async fn run_search(
    env: &Env,
    user_id: &str,
    input: &SearchInput,
    options: &RunSearchOptions,
) -> SResult<SearchOutcome> {
    let db = env.db().map_err(ApiError::internal)?;
    let is_live = input.source == "ckelepel_threads" || input.source == "threads_home_feed";
    let normalized_source: String = if is_live {
        "ckelepel_threads".to_string()
    } else {
        input.source.clone()
    };
    let connector_source: String = if is_live {
        "ckelepel_threads".to_string()
    } else {
        input.source.clone()
    };
    let capabilities = connectors::capabilities(&connector_source);

    let raw_community_ids = input.community_ids.clone();
    let requested_community_ids: Vec<String> = if is_live {
        domain::normalize_threads_community_ids(&raw_community_ids)
    } else {
        Vec::new()
    };
    if raw_community_ids.len() != requested_community_ids.len() {
        return Err(SearchError::Connector(ConnectorError::new(
            "invalid_request",
            "Threads Community selection is invalid.",
        )));
    }

    let mut parameter_map = Map::new();
    parameter_map.insert("keywords".into(), json!(input.keywords));
    parameter_map.insert("limit".into(), json!(input.limit));
    parameter_map.insert("analyze".into(), json!(input.analyze));
    parameter_map.insert("language".into(), json!(input.language));
    if !requested_community_ids.is_empty() {
        parameter_map.insert(
            "communityIds".into(),
            json!(requested_community_ids),
        );
    }
    if options.scheduled {
        parameter_map.insert("schedule".into(), json!(true));
    }
    if let Some(goal) = &input.goal {
        parameter_map.insert("goal".into(), json!(goal));
    }
    if let Some(date_from) = &input.date_from {
        parameter_map.insert("dateFrom".into(), json!(date_from));
    }
    if let Some(date_to) = &input.date_to {
        parameter_map.insert("dateTo".into(), json!(date_to));
    }
    if let Some(category) = &input.category {
        parameter_map.insert("category".into(), json!(category));
    }
    if input.analysis_status != "all" {
        parameter_map.insert("analysisStatus".into(), json!(input.analysis_status));
    }
    if let Some(cursor) = &input.cursor {
        parameter_map.insert("cursor".into(), json!(cursor));
    }
    let mut parameters = Value::Object(parameter_map);
    let summary = input
        .goal
        .clone()
        .unwrap_or_else(|| input.keywords.join(", "));
    let mut effective_keywords = input.keywords.clone();

    // Load the learned profile before planning so new feedback affects the
    // current search plan, candidate ranking, and analysis for this request.
    let learning_profile = match db::get_learning_profile(&db, user_id).await {
        Ok(profile) => profile,
        Err(_) => None,
    };
    let learning_preferences = learning_profile.map(|profile| profile.preferences);

    // Owner-only home feed / communities cookie handling.
    let mut home_feed_cookie: Option<String> = None;
    let mut home_feed_skipped_note: Option<String> = None;
    if is_live {
        let user = find_user_by_id(env, user_id).await?;
        let is_owner = user
            .as_ref()
            .map(|user: &User| {
                user.email.trim().to_lowercase() == HOME_FEED_OWNER_EMAIL
            })
            .unwrap_or(false);
        if !requested_community_ids.is_empty() && !is_owner {
            let message = "Threads Communities are only available to the workspace owner.";
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                "failed",
                0,
                Some(message),
                Some("SOURCE_NOT_AUTHORIZED"),
                HistoryCompletion::Now,
            )
            .await?;
            return Err(SearchError::Connector(ConnectorError::new(
                "not_authorized",
                message,
            )));
        }
        if is_owner {
            match crate::routes::home_feed::load_home_feed_cookie(env, user_id).await {
                Ok(cookie) => home_feed_cookie = Some(cookie),
                Err(raw_error) => {
                    let communities_requested = !requested_community_ids.is_empty();
                    let code = if raw_error
                        == "Save your Threads session cookie in Settings to scrape your home feed."
                    {
                        "not_connected"
                    } else if raw_error.contains("TOKEN_ENCRYPTION_KEY") {
                        "not_configured"
                    } else if raw_error.contains("could not be read") {
                        "token_expired"
                    } else {
                        "provider_error"
                    };
                    if code == "not_connected" {
                        home_feed_skipped_note = Some(if communities_requested {
                            "Save your Threads session cookie in Settings to include home-feed and Threads Communities posts in this search.".to_string()
                        } else {
                            "Save your Threads session cookie in Settings to include home-feed posts in this search.".to_string()
                        });
                    } else {
                        let detail = normalize_error_message(
                            &raw_error,
                            "The home feed could not be loaded.",
                        );
                        home_feed_skipped_note = Some(if communities_requested {
                            format!("Home-feed and Threads Communities posts were skipped: {detail}")
                        } else {
                            format!("Home-feed posts were skipped: {detail}")
                        });
                    }
                }
            }
        }
    }

    // Source/feature checks.
    if input.source == "threads" && !threads::is_threads_configured(env) {
        let message =
            "Threads account connection is unavailable right now. Use Live Threads search instead.";
        record_history(
            &db,
            user_id,
            &normalized_source,
            &summary,
            &parameters,
            "failed",
            0,
            Some(message),
            Some("SOURCE_DISABLED"),
            HistoryCompletion::Now,
        )
        .await?;
        return Err(SearchError::Connector(ConnectorError::new(
            "disabled",
            message,
        )));
    }
    if (input.date_from.is_some() || input.date_to.is_some()) && !capabilities.date_filters {
        let message =
            "Date filters are not supported by the selected source. Remove the date filter and try again.";
        record_history(
            &db,
            user_id,
            &normalized_source,
            &summary,
            &parameters,
            "failed",
            0,
            Some(message),
            Some("UNSUPPORTED_FILTER"),
            HistoryCompletion::Now,
        )
        .await?;
        return Err(SearchError::Api(ApiError::new(
            "UNSUPPORTED_FILTER",
            message,
            422,
        )));
    }
    if input.cursor.is_some() && !capabilities.pagination {
        let message =
            "Pagination is not supported by the selected source. Start a new search instead.";
        record_history(
            &db,
            user_id,
            &normalized_source,
            &summary,
            &parameters,
            "failed",
            0,
            Some(message),
            Some("UNSUPPORTED_FILTER"),
            HistoryCompletion::Now,
        )
        .await?;
        return Err(SearchError::Api(ApiError::new(
            "UNSUPPORTED_FILTER",
            message,
            422,
        )));
    }
    if input.goal.is_none()
        && input.keywords.len() > 1
        && !capabilities.multi_keyword
    {
        let message = "This source does not support multiple keywords in one search.";
        record_history(
            &db,
            user_id,
            &normalized_source,
            &summary,
            &parameters,
            "failed",
            0,
            Some(message),
            Some("UNSUPPORTED_FILTER"),
            HistoryCompletion::Now,
        )
        .await?;
        return Err(SearchError::Api(ApiError::new(
            "UNSUPPORTED_FILTER",
            message,
            422,
        )));
    }

    let mut access_token: Option<String> = None;
    if input.source == "threads" {
        let connection = db::get_connection(&db, user_id, "threads").await?;
        let Some(connection) = connection.filter(|row| row.connection_status != "disconnected")
        else {
            let message = "Connect your Threads account in Settings before searching Threads.";
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                "failed",
                0,
                Some(message),
                Some("SOURCE_NOT_AUTHORIZED"),
                HistoryCompletion::Now,
            )
            .await?;
            return Err(SearchError::Connector(ConnectorError::new(
                "not_connected",
                message,
            )));
        };
        let expired_by_time = connection
            .token_expires_at
            .as_deref()
            .and_then(http_client::parse_time_ms)
            .map(|expires_at| expires_at <= now_ms())
            .unwrap_or(false);
        if connection.connection_status == "expired" || expired_by_time {
            if connection.connection_status != "expired" {
                db::set_connection_status(&db, user_id, "threads", "expired").await?;
            }
            let message =
                "Your Threads connection has expired. Reconnect Threads in Settings.";
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                "failed",
                0,
                Some(message),
                Some("SOURCE_NOT_AUTHORIZED"),
                HistoryCompletion::Now,
            )
            .await?;
            return Err(SearchError::Connector(ConnectorError::new(
                "token_expired",
                message,
            )));
        }
        let config = threads::get_threads_config(env);
        let Some(encryption_key) = config.encryption_key else {
            let message =
                "Threads connection is not available right now. Reconnect Threads in Settings and try again.";
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                "failed",
                0,
                Some(message),
                Some("SOURCE_DISABLED"),
                HistoryCompletion::Now,
            )
            .await?;
            return Err(SearchError::Connector(ConnectorError::new(
                "not_configured",
                message,
            )));
        };
        match crypto::decrypt_secret(&connection.access_token_encrypted, &encryption_key) {
            Ok(token) => access_token = Some(token),
            Err(_) => {
                let message =
                    "Your Threads connection could not be read. Reconnect Threads in Settings.";
                record_history(
                    &db,
                    user_id,
                    &normalized_source,
                    &summary,
                    &parameters,
                    "failed",
                    0,
                    Some(message),
                    Some("SOURCE_NOT_AUTHORIZED"),
                    HistoryCompletion::Now,
                )
                .await?;
                return Err(SearchError::Connector(ConnectorError::new(
                    "token_expired",
                    message,
                )));
            }
        }
    }

    let mut plan: Option<SearchPlan> = None;
    if let Some(goal) = &input.goal {
        let max_queries = if capabilities.multi_keyword {
            domain::search_max_keywords(env)
        } else {
            1
        };
        let planned = crate::ai::plan_search(
            env,
            goal,
            &input.keywords,
            max_queries,
            &input.language,
            options.rotation_seed,
            learning_preferences.as_ref(),
            options.deadline_at,
        )
        .await;
        parameters["plan"] = planned.to_value();
        parameters["keywords"] = json!(planned.queries);
        effective_keywords = planned.queries.clone();
        plan = Some(planned);
    }

    let candidate_limit = get_search_candidate_limit(input.limit);

    // Connector phase (caught and recorded as failed/rate_limited on error).
    let connector_phase: SResult<FetchedConnector> = async {
        if let Some(deadline) = options.deadline_at {
            if now_ms() >= deadline {
                return Err(SearchError::Connector(ConnectorError::new(
                    "timeout",
                    "The search ran out of time. It will continue on the next run.",
                )));
            }
        }

        if is_live && home_feed_cookie.is_some() {
            let cookie = home_feed_cookie.as_deref().unwrap_or_default();
            let community_active = !requested_community_ids.is_empty();
            let split = parse_combined_cursor(input.cursor.as_deref())?;
            let public_exhausted = matches!(split.public_cursor, Some(None));
            let home_exhausted = matches!(split.home_cursor, Some(None));
            let community_exhausted = community_active && matches!(split.community_cursor, Some(None));

            // Run the public search, home feed, and communities together so one
            // slow source cannot eat the others' shared deadline. This mirrors
            // the Promise.allSettled combined search on the TypeScript side.
            let public_future = async {
                if public_exhausted {
                    None
                } else {
                    let gate = threads::get_ckelepel_gate(env);
                    let cursor = cursor_slot_to_opt(&split.public_cursor);
                    Some(
                        ckelepel::ckelepel_search(
                            &gate,
                            domain::search_max_keywords(env),
                            &effective_keywords,
                            candidate_limit,
                            cursor,
                            input.date_from.as_deref(),
                            input.date_to.as_deref(),
                            Some(input.language.as_str()),
                            Some(cookie),
                            options.deadline_at,
                        )
                        .await,
                    )
                }
            };
            let home_future = async {
                if home_exhausted {
                    None
                } else {
                    let cursor = cursor_slot_to_opt(&split.home_cursor);
                    Some(
                        connectors::home_feed_search(
                            env,
                            cookie,
                            &effective_keywords,
                            candidate_limit,
                            input.date_from.as_deref(),
                            input.date_to.as_deref(),
                            Some(input.language.as_str()),
                            cursor,
                            options.deadline_at,
                        )
                        .await,
                    )
                }
            };
            let community_future = async {
                if community_active && !community_exhausted {
                    let cursor = cursor_slot_to_opt(&split.community_cursor);
                    Some(
                        connectors::community_search(
                            env,
                            cookie,
                            &effective_keywords,
                            candidate_limit,
                            input.date_from.as_deref(),
                            input.date_to.as_deref(),
                            Some(input.language.as_str()),
                            cursor,
                            options.deadline_at,
                            &requested_community_ids,
                        )
                        .await,
                    )
                } else {
                    None
                }
            };
            let (public_outcome, home_outcome, community_outcome) =
                futures_util::future::join3(public_future, home_future, community_future).await;

            let public_failed =
                !public_exhausted && matches!(public_outcome.as_ref(), Some(Err(_)));
            let home_failed = !home_exhausted && matches!(home_outcome.as_ref(), Some(Err(_)));
            let community_failed = community_active
                && !community_exhausted
                && matches!(community_outcome.as_ref(), Some(Err(_)));
            if public_failed && home_failed && (!community_active || community_failed) {
                let error = if let Some(Err(error)) = &home_outcome {
                    error.clone()
                } else if let Some(Err(error)) = &public_outcome {
                    error.clone()
                } else if let Some(Err(error)) = &community_outcome {
                    error.clone()
                } else {
                    ConnectorError::new("provider_error", "The search could not be completed.")
                };
                return Err(SearchError::Connector(error));
            }

            let public_result_ref = public_outcome
                .as_ref()
                .and_then(|outcome| outcome.as_ref().ok());
            let home_result_ref = home_outcome
                .as_ref()
                .and_then(|outcome| outcome.as_ref().ok());
            let community_result_ref = community_outcome
                .as_ref()
                .and_then(|outcome| outcome.as_ref().ok());

            let mut notes: Vec<String> = Vec::new();
            let mut diagnostics: Vec<ConnectorDiagnostic> = Vec::new();
            if public_failed {
                let detail = public_outcome
                    .as_ref()
                    .and_then(|outcome| outcome.as_ref().err())
                    .map(|error| {
                        normalize_error_message(
                            &error.message,
                            "The public search could not be completed.",
                        )
                    })
                    .unwrap_or_else(|| "The public search could not be completed.".to_string());
                notes.push(format!("Public Threads search was unavailable: {detail}"));
            } else if let Some(result) = public_result_ref {
                if let Some(note) = &result.note {
                    notes.push(note.clone());
                }
                diagnostics.extend(result.diagnostics.clone());
            }
            if home_failed {
                let detail = home_outcome
                    .as_ref()
                    .and_then(|outcome| outcome.as_ref().err())
                    .map(|error| {
                        normalize_error_message(
                            &error.message,
                            "The home feed could not be loaded.",
                        )
                    })
                    .unwrap_or_else(|| "The home feed could not be loaded.".to_string());
                notes.push(format!("Home-feed posts were skipped: {detail}"));
            } else if let Some(result) = home_result_ref {
                if let Some(note) = &result.note {
                    notes.push(note.clone());
                }
                diagnostics.extend(result.diagnostics.clone());
            }
            if community_active {
                if community_failed {
                    let detail = community_outcome
                        .as_ref()
                        .and_then(|outcome| outcome.as_ref().err())
                        .map(|error| {
                            normalize_error_message(
                                &error.message,
                                "The community search could not be completed.",
                            )
                        })
                        .unwrap_or_else(|| {
                            "The community search could not be completed.".to_string()
                        });
                    notes.push(format!("Threads Communities were skipped: {detail}"));
                } else if let Some(result) = community_result_ref {
                    if let Some(note) = &result.note {
                        notes.push(note.clone());
                    }
                    diagnostics.extend(result.diagnostics.clone());
                }
            }

            let tag_posts = |result: Option<&ConnectorSearchResult>, source: &str| -> Vec<TaggedPost> {
                match result {
                    Some(result) => {
                        let mut posts = result.posts.clone();
                        sort_connector_posts_desc(&mut posts);
                        posts
                            .into_iter()
                            .map(|post| TaggedPost {
                                post,
                                origin_source: source.to_string(),
                            })
                            .collect()
                    }
                    None => Vec::new(),
                }
            };
            let public_origin_source = if connector_source == "threads" {
                "threads"
            } else {
                "ckelepel_threads"
            };
            let public_posts = tag_posts(public_result_ref, public_origin_source);
            let home_posts = tag_posts(home_result_ref, "threads_home_feed");
            let community_posts = tag_posts(community_result_ref, "ckelepel_threads");

            let mut merged: Vec<TaggedPost> = Vec::new();
            let mut merged_by_id: HashMap<String, usize> = HashMap::new();
            let mut duplicates = 0usize;
            for post in public_posts
                .into_iter()
                .chain(home_posts)
                .chain(community_posts)
            {
                if let Some(&existing_index) = merged_by_id.get(&post.post.external_post_id) {
                    duplicates += 1;
                    let existing_has_community = merged[existing_index]
                        .post
                        .community_id
                        .as_deref()
                        .map(|value| !value.is_empty())
                        .unwrap_or(false);
                    let incoming_has_community = post
                        .post
                        .community_id
                        .as_deref()
                        .map(|value| !value.is_empty())
                        .unwrap_or(false);
                    if !existing_has_community && incoming_has_community {
                        merged[existing_index].post.community_id = post.post.community_id;
                    }
                    continue;
                }
                merged_by_id.insert(post.post.external_post_id.clone(), merged.len());
                merged.push(post);
            }
            if duplicates > 0 {
                let message = format!(
                    "Merged {duplicates} duplicate record{} across public Threads search, the home feed{}.",
                    if duplicates == 1 { "" } else { "s" },
                    if community_active {
                        ", and Threads Communities"
                    } else {
                        ""
                    }
                );
                notes.push(message.clone());
                diagnostics.push(ConnectorDiagnostic {
                    code: "duplicate_record".into(),
                    message,
                    index: None,
                });
            }
            sort_tagged_posts_desc(&mut merged);
            let has_more = public_result_ref.map(|r| r.has_more).unwrap_or(false)
                || home_result_ref.map(|r| r.has_more).unwrap_or(false)
                || community_result_ref.map(|r| r.has_more).unwrap_or(false);
            let note = if notes.is_empty() {
                None
            } else {
                Some(notes.join(" "))
            };
            if diagnostics.len() > 20 {
                diagnostics.truncate(20);
            }

            let context = CombinedCursorContext {
                public_result: public_outcome.and_then(|outcome| outcome.ok()),
                home_result: home_outcome.and_then(|outcome| outcome.ok()),
                community_result: community_outcome.and_then(|outcome| outcome.ok()),
                public_cursor: split.public_cursor,
                home_cursor: split.home_cursor,
                community_cursor: split.community_cursor,
                public_exhausted,
                home_exhausted,
                community_exhausted,
                public_failed,
                home_failed,
                community_failed,
                community_active,
            };
            Ok(FetchedConnector {
                result: TaggedResult {
                    posts: merged,
                    has_more,
                    next_cursor: None,
                    note,
                    diagnostics,
                },
                combined: Some(context),
            })
        } else {
            let result = match connector_source.as_str() {
                "demo" => {
                    connectors::demo_search(
                        &effective_keywords,
                        candidate_limit,
                        input.date_from.as_deref(),
                        input.date_to.as_deref(),
                        Some(input.language.as_str()),
                        input.cursor.as_deref(),
                    )
                    .await?
                }
                "threads" => {
                    let token = access_token.as_deref().unwrap_or_default();
                    threads::search_threads(
                        env,
                        token,
                        &effective_keywords,
                        candidate_limit,
                        input.date_from.as_deref(),
                        input.date_to.as_deref(),
                        Some(input.language.as_str()),
                        options.deadline_at,
                    )
                    .await?
                }
                _ => {
                    let gate = threads::get_ckelepel_gate(env);
                    ckelepel::ckelepel_search(
                        &gate,
                        domain::search_max_keywords(env),
                        &effective_keywords,
                        candidate_limit,
                        input.cursor.as_deref(),
                        input.date_from.as_deref(),
                        input.date_to.as_deref(),
                        Some(input.language.as_str()),
                        None,
                        options.deadline_at,
                    )
                    .await?
                }
            };
            let tagged_posts = result
                .posts
                .into_iter()
                .map(|post| TaggedPost {
                    post,
                    origin_source: normalized_source.clone(),
                })
                .collect();
            let mut note = result.note;
            if let Some(skip) = &home_feed_skipped_note {
                note = Some(match note {
                    Some(existing) => format!("{existing} {skip}"),
                    None => skip.clone(),
                });
            }
            Ok(FetchedConnector {
                result: TaggedResult {
                    posts: tagged_posts,
                    has_more: result.has_more,
                    next_cursor: result.next_cursor,
                    note,
                    diagnostics: result.diagnostics,
                },
                combined: None,
            })
        }
    }
    .await;

    let fetched = match connector_phase {
        Ok(fetched) => fetched,
        Err(error) => {
            let status = if error.is_rate_limited() {
                "rate_limited"
            } else {
                "failed"
            };
            let message = error.error_message("The search could not be completed.");
            let code = error.code();
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                status,
                0,
                Some(&message),
                Some(&code),
                HistoryCompletion::Now,
            )
            .await?;
            return Err(error);
        }
    };

    let postprocess_result = postprocess_search(
        env,
        &db,
        user_id,
        input,
        options,
        &normalized_source,
        is_live,
        &capabilities,
        &mut parameters,
        plan.as_ref(),
        &effective_keywords,
        learning_preferences.as_ref(),
        fetched,
    )
    .await;

    match postprocess_result {
        Ok(outcome) => Ok(outcome),
        Err(error) => {
            let message = error.error_message("The search could not be completed.");
            let code = error.code();
            record_history(
                &db,
                user_id,
                &normalized_source,
                &summary,
                &parameters,
                "failed",
                0,
                Some(&message),
                Some(&code),
                HistoryCompletion::Now,
            )
            .await?;
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn postprocess_search(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    input: &SearchInput,
    options: &RunSearchOptions,
    normalized_source: &str,
    is_live: bool,
    capabilities: &connectors::ConnectorCapabilities,
    parameters: &mut Value,
    plan: Option<&SearchPlan>,
    keywords: &[String],
    learning_preferences: Option<&Value>,
    fetched: FetchedConnector,
) -> SResult<SearchOutcome> {
    let FetchedConnector { result, combined } = fetched;
    let TaggedResult {
        posts: connector_posts_raw,
        has_more: result_has_more,
        next_cursor: result_next_cursor,
        note: result_note,
        diagnostics: result_diagnostics,
    } = result;

    let mut sorted_source_posts = connector_posts_raw.clone();
    sort_tagged_posts_desc(&mut sorted_source_posts);

    let mut batch_seen: HashSet<String> = HashSet::new();
    let mut unique_source_posts: Vec<TaggedPost> = Vec::new();
    for post in sorted_source_posts {
        if batch_seen.insert(post.post.external_post_id.clone()) {
            unique_source_posts.push(post);
        }
    }
    let unique_external_ids: Vec<String> = unique_source_posts
        .iter()
        .map(|post| post.post.external_post_id.clone())
        .collect();

    let previously_seen = if is_live {
        db::find_seen_external_post_ids(
            db,
            user_id,
            &["ckelepel_threads", "threads", "threads_home_feed"],
            &unique_external_ids,
        )
        .await?
    } else {
        db::find_seen_external_post_ids(
            db,
            user_id,
            &[normalized_source],
            &unique_external_ids,
        )
        .await?
    };
    let fresh_source_posts: Vec<TaggedPost> = unique_source_posts
        .iter()
        .filter(|post| !previously_seen.contains(&post.post.external_post_id))
        .cloned()
        .collect();
    let skipped_seen_count = unique_source_posts.len() - fresh_source_posts.len();

    let preferences = learning_preferences;
    let (allowed_source_posts, suppressed_source_posts) = learning::partition_suppressed_posts(
        &fresh_source_posts,
        |post: &TaggedPost| post.post.content.as_str(),
        preferences,
    );
    let skipped_suppressed_count = suppressed_source_posts.len();
    let source_posts: Vec<TaggedPost> = if options.scheduled && plan.is_some() {
        select_scheduled_posts(
            &allowed_source_posts,
            keywords,
            plan,
            preferences,
            input.limit,
        )
    } else {
        allowed_source_posts
            .iter()
            .take(input.limit.max(0) as usize)
            .cloned()
            .collect()
    };

    let next_cursor: Option<String>;
    let has_more: bool;
    if let Some(context) = &combined {
        let mut consumed_ids: HashSet<String> = HashSet::new();
        for post in &source_posts {
            consumed_ids.insert(post.post.external_post_id.clone());
        }
        consumed_ids.extend(previously_seen.iter().cloned());
        for post in &suppressed_source_posts {
            consumed_ids.insert(post.post.external_post_id.clone());
        }
        let consumed_ids_for = |result: Option<&ConnectorSearchResult>| -> Vec<String> {
            match result {
                Some(result) => result
                    .posts
                    .iter()
                    .filter(|post| consumed_ids.contains(&post.external_post_id))
                    .map(|post| post.external_post_id.clone())
                    .collect(),
                None => Vec::new(),
            }
        };
        let public_consumed = consumed_ids_for(context.public_result.as_ref());
        let home_consumed = consumed_ids_for(context.home_result.as_ref());
        let community_consumed = if context.community_active {
            consumed_ids_for(context.community_result.as_ref())
        } else {
            Vec::new()
        };
        let public_side = resolve_combined_side_pagination(
            context.public_result.as_ref(),
            capabilities.pagination,
            &context.public_cursor,
            context.public_exhausted,
            context.public_failed,
            &public_consumed,
            candidate_limit_from_input(input),
        );
        let home_side = resolve_combined_side_pagination(
            context.home_result.as_ref(),
            connectors::capabilities("threads_home_feed").pagination,
            &context.home_cursor,
            context.home_exhausted,
            context.home_failed,
            &home_consumed,
            candidate_limit_from_input(input),
        );
        let community_side = if context.community_active {
            resolve_combined_side_pagination(
                context.community_result.as_ref(),
                connectors::capabilities("ckelepel_threads").pagination,
                &context.community_cursor,
                context.community_exhausted,
                context.community_failed,
                &community_consumed,
                candidate_limit_from_input(input),
            )
        } else {
            SidePagination {
                next_cursor: None,
                has_more: false,
            }
        };
        next_cursor = encode_combined_cursor(
            public_side.next_cursor,
            home_side.next_cursor,
            if context.community_active {
                community_side.next_cursor
            } else {
                None
            },
        );
        has_more = allowed_source_posts.len() as i64 > input.limit
            || public_side.has_more
            || home_side.has_more
            || community_side.has_more;
    } else {
        let source_post_ids: Vec<String> = source_posts
            .iter()
            .map(|post| post.post.external_post_id.clone())
            .collect();
        let raw_result = ConnectorSearchResult {
            posts: connector_posts_raw
                .iter()
                .map(|tagged| tagged.post.clone())
                .collect(),
            has_more: result_has_more,
            next_cursor: result_next_cursor.clone(),
            note: None,
            diagnostics: Vec::new(),
        };
        next_cursor = resolve_next_cursor(
            &raw_result,
            capabilities.pagination,
            input.cursor.as_deref(),
            &source_post_ids,
            candidate_limit_from_input(input),
        );
        has_more = allowed_source_posts.len() as i64 > input.limit
            || result_has_more
            || next_cursor.is_some();
    }
    parameters["nextCursor"] = match &next_cursor {
        Some(cursor) => json!(cursor),
        None => json!(null),
    };

    let retrieved_fallback = now_iso();
    let analysis_cap = get_ai_analysis_cap_per_search(env);
    let ranked_for_analysis = if input.analyze {
        rank_posts_for_analysis(&source_posts, keywords, plan, preferences)
    } else {
        Vec::new()
    };
    let prioritized_for_analysis: HashSet<usize> = ranked_for_analysis
        .iter()
        .take(analysis_cap.max(0) as usize)
        .copied()
        .collect();
    let mut entries: Vec<SearchResultItem> = Vec::new();
    let mut queued_count = 0i64;
    for (index, source_post) in source_posts.iter().enumerate() {
        let retrieved_at = if source_post.post.retrieved_at.is_empty() {
            retrieved_fallback.as_str()
        } else {
            source_post.post.retrieved_at.as_str()
        };
        let saved_post = db::upsert_search_post(
            db,
            user_id,
            &db::SearchPostInput {
                source: &source_post.origin_source,
                external_post_id: &source_post.post.external_post_id,
                author_identifier: source_post.post.author_identifier.as_deref(),
                content: &source_post.post.content,
                permalink: source_post.post.permalink.as_deref(),
                published_at: source_post.post.published_at.as_deref(),
                retrieved_at: Some(retrieved_at),
                community_id: source_post.post.community_id.as_deref(),
            },
        )
        .await?;

        if !input.analyze {
            entries.push(SearchResultItem {
                post: saved_post,
                analysis: None,
                analysis_error: None,
                analysis_error_code: None,
                analysis_status: "skipped".into(),
                analysis_attempts: 0,
                analysis_deferred: false,
                analysis_lease_expires_at: None,
                lead_id: None,
            });
            continue;
        }
        let existing = db::get_analysis_by_post(db, user_id, &saved_post.id).await?;
        if let Some(analysis) = existing {
            entries.push(SearchResultItem {
                post: saved_post,
                analysis: Some(analysis),
                analysis_error: None,
                analysis_error_code: None,
                analysis_status: "completed".into(),
                analysis_attempts: 0,
                analysis_deferred: false,
                analysis_lease_expires_at: None,
                lead_id: None,
            });
        } else {
            queued_count += 1;
            entries.push(SearchResultItem {
                post: saved_post,
                analysis: None,
                analysis_error: None,
                analysis_error_code: None,
                analysis_status: "pending".into(),
                analysis_attempts: 0,
                analysis_deferred: !prioritized_for_analysis.contains(&index),
                analysis_lease_expires_at: None,
                lead_id: None,
            });
        }
    }

    let entry_post_ids: Vec<String> = entries
        .iter()
        .map(|item| item.post.id.clone())
        .collect();
    let lead_by_post =
        db::list_lead_post_links_for_posts(db, user_id, &entry_post_ids).await?;
    let with_leads = |items: Vec<SearchResultItem>| -> Vec<SearchResultItem> {
        items
            .into_iter()
            .map(|mut item| {
                item.lead_id = lead_by_post.get(&item.post.id).cloned();
                item
            })
            .collect()
    };

    let mut note = result_note;
    if skipped_seen_count > 0 {
        append_note(
            &mut note,
            format!(
                "{skipped_seen_count} previously seen {} skipped.",
                if skipped_seen_count == 1 {
                    "post was"
                } else {
                    "posts were"
                }
            ),
        );
    }
    if !unique_source_posts.is_empty() && fresh_source_posts.is_empty() {
        append_note(
            &mut note,
            "All matching posts were already returned in earlier searches.".to_string(),
        );
    }
    if skipped_suppressed_count > 0 {
        append_note(
            &mut note,
            format!(
                "{skipped_suppressed_count} {} similar to posts you marked not relevant {} skipped.",
                if skipped_suppressed_count == 1 {
                    "post"
                } else {
                    "posts"
                },
                if skipped_suppressed_count == 1 {
                    "was"
                } else {
                    "were"
                }
            ),
        );
        if allowed_source_posts.is_empty() {
            append_note(
                &mut note,
                "All matching new posts were similar to posts you marked not relevant."
                    .to_string(),
            );
        }
    }
    if input.analyze && source_posts.len() as i64 > analysis_cap {
        let remaining = source_posts.len() as i64 - analysis_cap;
        append_note(
            &mut note,
            format!(
                "AI analysis prioritizes the top {analysis_cap} results first; {remaining} more {} queued for background analysis.",
                if remaining == 1 { "post stays" } else { "posts stay" }
            ),
        );
    }

    if !input.analyze || queued_count == 0 {
        let results = with_leads(apply_analysis_filters(
            entries,
            input,
            plan,
            options.scheduled,
        ));
        let status = if results.is_empty() { "empty" } else { "completed" };
        let history = record_history(
            db,
            user_id,
            normalized_source,
            &input_summary(input),
            parameters,
            status,
            results.len() as i64,
            None,
            None,
            HistoryCompletion::Now,
        )
        .await?;
        let result_rows: Vec<db::SearchResultNew> = results.iter().map(to_result_new).collect();
        db::set_search_history_results(db, user_id, &history.id, &result_rows).await?;
        let metrics = domain::summarize_search_analysis(&results).to_json();
        return Ok(SearchOutcome {
            history,
            source: normalized_source.to_string(),
            status: status.to_string(),
            items: results,
            has_more,
            next_cursor,
            note,
            diagnostics: result_diagnostics,
            metrics,
        });
    }

    let visible_entries = match (plan, options.scheduled) {
        (Some(plan), true) => {
            search_plan::filter_search_results_by_criteria(entries, &plan.criteria)
        }
        _ => entries,
    };
    let items = with_leads(visible_entries);
    let mut rank_by_external_id: HashMap<String, usize> = HashMap::new();
    for (rank, source_index) in ranked_for_analysis.iter().enumerate() {
        if let Some(source_post) = source_posts.get(*source_index) {
            rank_by_external_id.insert(source_post.post.external_post_id.clone(), rank);
        }
    }
    let mut prioritized_indices: Vec<(usize, usize)> = Vec::new();
    let mut other_indices: Vec<usize> = Vec::new();
    for (index, item) in items.iter().enumerate() {
        match rank_by_external_id.get(&item.post.external_post_id) {
            Some(&rank) if (rank as i64) < analysis_cap => {
                prioritized_indices.push((rank, index));
            }
            _ => other_indices.push(index),
        }
    }
    prioritized_indices.sort_by_key(|(rank, index)| (*rank, *index));
    let queue_ordered_items: Vec<SearchResultItem> = prioritized_indices
        .iter()
        .map(|(_, index)| items[*index].clone())
        .chain(other_indices.iter().map(|index| items[*index].clone()))
        .collect();

    let mut history = record_history(
        db,
        user_id,
        normalized_source,
        &input_summary(input),
        parameters,
        "queued",
        items.len() as i64,
        None,
        None,
        HistoryCompletion::Null,
    )
    .await?;
    history.completed_at = None;
    let result_rows: Vec<db::SearchResultNew> = queue_ordered_items
        .iter()
        .map(to_result_new)
        .collect();
    db::set_search_history_results(db, user_id, &history.id, &result_rows).await?;
    let metrics = domain::summarize_search_analysis(&items).to_json();
    Ok(SearchOutcome {
        history,
        source: normalized_source.to_string(),
        status: "queued".to_string(),
        items,
        has_more,
        next_cursor,
        note,
        diagnostics: result_diagnostics,
        metrics,
    })
}

fn candidate_limit_from_input(input: &SearchInput) -> i64 {
    get_search_candidate_limit(input.limit)
}

fn input_summary(input: &SearchInput) -> String {
    input
        .goal
        .clone()
        .unwrap_or_else(|| input.keywords.join(", "))
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

pub async fn search(mut req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(search_inner(&mut req, &ctx).await))
}

async fn search_inner(req: &mut Request, ctx: &RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(req, &ctx.env).await?;
    let text = req.text().await.map_err(ApiError::internal)?;
    let trimmed = text.trim();
    let body: Value = if trimmed.is_empty() {
        json!({})
    } else {
        serde_json::from_str(trimmed).map_err(|_| {
            ApiError::new("INVALID_JSON", "Request body must be valid JSON.", 400)
        })?
    };
    let key_order = extract_top_level_keys(trimmed);
    let input = parse_search_body(&body, &key_order, &ctx.env)?;

    if !rate_limit::enforce(&user.id, "search", 30, 60_000.0) {
        return Err(ApiError::new(
            "RATE_LIMITED",
            "Too many requests. Wait a moment and try again.",
            429,
        ));
    }

    let outcome = run_search(&ctx.env, &user.id, &input, &RunSearchOptions::default())
        .await
        .map_err(SearchError::into_api)?;
    Ok(json_success(
        json!({
            "searchId": outcome.history.id,
            "source": outcome.source,
            "status": outcome.status,
            "items": outcome.items,
            "hasMore": outcome.has_more,
            "nextCursor": outcome.next_cursor,
            "note": outcome.note,
            "diagnostics": outcome.diagnostics,
            "history": outcome.history,
            "metrics": outcome.metrics,
        }),
        200,
    ))
}
