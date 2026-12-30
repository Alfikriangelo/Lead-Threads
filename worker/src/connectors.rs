use futures_util::future::join_all;
use memchr::{memchr, memchr2};
use serde_json::{Map, Value};
use worker::*;

use crate::ckelepel;
use crate::domain;
use crate::http_client;
use crate::post_language;
use crate::threads::{
    ConnectorDiagnostic, ConnectorError, ConnectorPost, ConnectorSearchResult,
};

pub const MAX_SEARCH_CANDIDATE_LIMIT: i64 = 600;

const HOME_URL: &str = "https://www.threads.com/";
const COMMUNITY_SEARCH_URL: &str = "https://www.threads.com/search";
const DEFAULT_TIMEOUT_MS: f64 = 30_000.0;
const MAX_HTML_SCAN_CHARS: usize = 3_000_000;
const MAX_SCRIPT_JSON_ATTEMPTS: usize = 250;
const MAX_COMMUNITY_KEYWORDS: usize = 4;

const HOME_FEED_HEADERS: [(&str, &str); 10] = [
    (
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
    ),
    (
        "Accept",
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    ),
    ("Accept-Language", "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"),
    ("Sec-Fetch-Dest", "document"),
    ("Sec-Fetch-Mode", "navigate"),
    ("Sec-Fetch-Site", "none"),
    ("Sec-Fetch-User", "?1"),
    ("Upgrade-Insecure-Requests", "1"),
    ("X-ASBD-ID", "129477"),
    ("X-IG-App-ID", "238260118697367"),
];

#[derive(Debug, Clone, Copy, Default)]
pub struct ConnectorCapabilities {
    pub multi_keyword: bool,
    pub date_filters: bool,
    pub pagination: bool,
    pub requires_account: bool,
    pub is_live: bool,
    pub test_data: bool,
}

pub fn capabilities(source: &str) -> ConnectorCapabilities {
    match source {
        "demo" => ConnectorCapabilities {
            multi_keyword: true,
            date_filters: true,
            pagination: true,
            requires_account: false,
            is_live: false,
            test_data: true,
        },
        "threads" => ConnectorCapabilities {
            multi_keyword: true,
            date_filters: true,
            pagination: false,
            requires_account: true,
            is_live: true,
            test_data: false,
        },
        "threads_home_feed" => ConnectorCapabilities {
            multi_keyword: true,
            date_filters: true,
            pagination: true,
            requires_account: true,
            is_live: true,
            test_data: false,
        },
        _ => ConnectorCapabilities {
            multi_keyword: true,
            date_filters: true,
            pagination: true,
            requires_account: false,
            is_live: true,
            test_data: false,
        },
    }
}

fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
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
    chrono::NaiveDate::from_ymd_opt(year, month, day)
        .map(|date| date.format("%Y-%m-%d").to_string() == value)
        .unwrap_or(false)
}

fn validate_date_range(date_from: Option<&str>, date_to: Option<&str>) -> Result<(), ConnectorError> {
    if let Some(from) = date_from {
        if !is_valid_iso_date(from) {
            return Err(ConnectorError::new("invalid_request", "Date range is invalid."));
        }
    }
    if let Some(to) = date_to {
        if !is_valid_iso_date(to) {
            return Err(ConnectorError::new("invalid_request", "Date range is invalid."));
        }
    }
    if let (Some(from), Some(to)) = (date_from, date_to) {
        if from > to {
            return Err(ConnectorError::new("invalid_request", "Date range is invalid."));
        }
    }
    Ok(())
}

fn validate_common(
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
) -> Result<(), ConnectorError> {
    if !(1..=MAX_SEARCH_CANDIDATE_LIMIT).contains(&limit) {
        return Err(ConnectorError::new("invalid_request", "Result limit is invalid."));
    }
    validate_date_range(date_from, date_to)?;
    if let Some(language) = language {
        if !post_language::is_search_post_language(language) {
            return Err(ConnectorError::new("invalid_request", "Language filter is invalid."));
        }
    }
    Ok(())
}

fn parse_cursor_offset(cursor: Option<&str>) -> Result<i64, ConnectorError> {
    let Some(cursor) = cursor else {
        return Ok(0);
    };
    let trimmed = cursor.trim();
    if trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err(ConnectorError::new("invalid_request", "Search pagination is invalid."));
    }
    let value: i64 = trimmed
        .parse()
        .map_err(|_| ConnectorError::new("invalid_request", "Search pagination is invalid."))?;
    if value >= MAX_SEARCH_CANDIDATE_LIMIT {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search pagination is out of range.",
        ));
    }
    Ok(value)
}

fn now_ms() -> f64 {
    crate::api::now_ms()
}

// ---------------------------------------------------------------------------
// Demo connector
// ---------------------------------------------------------------------------

fn matches_keyword(post: &Value, keyword: &str) -> bool {
    let content = post
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let author = post
        .get("authorIdentifier")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let haystack = format!("{content} {author}");
    let tokens: Vec<String> = keyword
        .to_lowercase()
        .split_whitespace()
        .map(|token| token.trim().to_string())
        .filter(|token| !token.is_empty())
        .collect();
    if tokens.is_empty() {
        return false;
    }
    tokens.iter().all(|token| haystack.contains(token))
}

pub async fn demo_search(
    keywords: &[String],
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
    cursor: Option<&str>,
) -> Result<ConnectorSearchResult, ConnectorError> {
    if keywords.is_empty() {
        return Ok(ConnectorSearchResult::default());
    }
    let retrieved_at = crate::api::now_iso();
    let mut offset = 0i64;
    if let Some(cursor) = cursor {
        let trimmed = cursor.trim();
        if trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_digit()) {
            return Ok(ConnectorSearchResult {
                note: Some("Invalid cursor.".into()),
                ..Default::default()
            });
        }
        offset = trimmed.parse().unwrap_or(0);
    }
    let limit = if limit <= 0 { 20 } else { limit.clamp(1, MAX_SEARCH_CANDIDATE_LIMIT) };
    let mut matched: Vec<Value> = crate::demo_data::demo_posts()
        .into_iter()
        .filter(|post| {
            if !keywords.iter().any(|keyword| matches_keyword(post, keyword)) {
                return false;
            }
            let published = post.get("publishedAt").and_then(Value::as_str);
            if !ckelepel::is_within_wib_date_range(published, date_from, date_to) {
                return false;
            }
            let content = post.get("content").and_then(Value::as_str).unwrap_or("");
            if !post_language::matches_post_language(content, language) {
                return false;
            }
            true
        })
        .map(|mut post| {
            if let Some(object) = post.as_object_mut() {
                object.insert("retrievedAt".into(), Value::String(retrieved_at.clone()));
            }
            post
        })
        .collect();
    matched.sort_by(|a, b| {
        let a_key = a.get("publishedAt").and_then(Value::as_str).unwrap_or("");
        let b_key = b.get("publishedAt").and_then(Value::as_str).unwrap_or("");
        b_key.cmp(a_key)
    });
    let start = (offset.max(0) as usize).min(matched.len());
    let end = (start + limit as usize).min(matched.len());
    let posts: Vec<ConnectorPost> = matched[start..end]
        .iter()
        .map(|post| ConnectorPost {
            external_post_id: post
                .get("externalPostId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            author_identifier: post
                .get("authorIdentifier")
                .and_then(Value::as_str)
                .map(str::to_string),
            content: post
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            permalink: post.get("permalink").and_then(Value::as_str).map(str::to_string),
            published_at: post.get("publishedAt").and_then(Value::as_str).map(str::to_string),
            retrieved_at: post
                .get("retrievedAt")
                .and_then(Value::as_str)
                .unwrap_or(&retrieved_at)
                .to_string(),
            community_id: None,
            engagement: post.get("engagement").cloned(),
        })
        .collect();
    let has_more = matched.len() > start + posts.len();
    Ok(ConnectorSearchResult {
        posts,
        has_more,
        next_cursor: if has_more {
            Some((start + end - start).to_string())
        } else {
            None
        },
        note: Some(
            "Sample dataset for exploring the workspace. No live Threads data is used.".into(),
        ),
        diagnostics: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// Threads web HTML helpers (shared by home feed and communities)
// ---------------------------------------------------------------------------

fn is_record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

fn optional_string(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn id_string(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(number) => number.as_f64().and_then(|n| {
            if n.is_finite() {
                Some(format!("{}", n.trunc() as i64))
            } else {
                None
            }
        }),
        _ => None,
    }
}

fn safe_count(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_f64()?;
    if !number.is_finite() || number < 0.0 {
        None
    } else {
        Some(number.floor() as i64)
    }
}

fn iso_from_ms(ms: f64) -> Option<String> {
    if !ms.is_finite() {
        return None;
    }
    crate::api::iso_from_ms(ms)
}

fn extract_published_at(row: &Map<String, Value>) -> Option<String> {
    let raw = row
        .get("taken_at")
        .or_else(|| row.get("taken_at_ms"))
        .or_else(|| row.get("published_at"))
        .or_else(|| row.get("timestamp"))
        .or_else(|| row.get("created_at"));
    let Some(raw) = raw else {
        return None;
    };
    match raw {
        Value::Number(number) => {
            let n = number.as_f64()?;
            if n.is_finite() && n > 0.0 {
                let ms = if n > 10_000_000_000.0 { n } else { n * 1000.0 };
                return iso_from_ms(ms);
            }
        }
        Value::String(text) => {
            if !text.trim().is_empty() {
                if let Some(ms) = http_client::parse_time_ms(text) {
                    return iso_from_ms(ms);
                }
            }
        }
        _ => {}
    }
    None
}

fn extract_content(row: &Map<String, Value>) -> Option<String> {
    if let Some(Value::String(caption)) = row.get("caption") {
        let trimmed = caption.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(Value::Object(caption)) = row.get("caption") {
        if let Some(text) = optional_string(caption.get("text")) {
            return Some(text);
        }
    }
    optional_string(row.get("text"))
        .or_else(|| optional_string(row.get("caption_text")))
        .or_else(|| optional_string(row.get("message")))
}

fn extract_author(row: &Map<String, Value>) -> Option<String> {
    let user = row
        .get("user")
        .or_else(|| row.get("author"))
        .or_else(|| row.get("owner"))
        .and_then(Value::as_object);
    user.and_then(|user| optional_string(user.get("username")))
        .or_else(|| optional_string(row.get("username")))
        .or_else(|| optional_string(row.get("author_username")))
}

fn extract_external_id(row: &Map<String, Value>) -> Option<String> {
    id_string(row.get("pk"))
        .or_else(|| id_string(row.get("id")))
        .or_else(|| optional_string(row.get("code")))
        .or_else(|| id_string(row.get("post_id")))
}

fn extract_permalink(row: &Map<String, Value>, author: Option<&str>) -> Option<String> {
    for key in ["url", "permalink", "post_url"] {
        if let Some(candidate) = optional_string(row.get(key)) {
            if let Ok(parsed) = Url::parse(&candidate) {
                if parsed.scheme() == "https" || parsed.scheme() == "http" {
                    return Some(parsed.to_string());
                }
            }
        }
    }
    let code = optional_string(row.get("code"))?;
    let author = author?;
    let encoded_author = crate::api::encode_uri_component(author);
    let encoded_code = crate::api::encode_uri_component(&code);
    Some(format!(
        "https://www.threads.com/@{encoded_author}/post/{encoded_code}"
    ))
}

fn extract_engagement(row: &Map<String, Value>) -> Option<Value> {
    let metrics = row.get("metrics").and_then(Value::as_object);
    let metric = |name: &str, fallback: &str| -> Option<i64> {
        metrics
            .and_then(|m| safe_count(m.get(name)))
            .or_else(|| safe_count(row.get(fallback)))
    };
    let likes = metric("like_count", "like_count");
    let replies = metric("reply_count", "reply_count");
    let reposts = metric("repost_count", "repost_count");
    let quotes = metric("quote_count", "quote_count");
    if likes.is_none() && replies.is_none() && reposts.is_none() && quotes.is_none() {
        return None;
    }
    let mut object = serde_json::Map::new();
    if let Some(v) = likes {
        object.insert("likes".into(), Value::from(v));
    }
    if let Some(v) = replies {
        object.insert("replies".into(), Value::from(v));
    }
    if let Some(v) = reposts {
        object.insert("reposts".into(), Value::from(v));
    }
    if let Some(v) = quotes {
        object.insert("quotes".into(), Value::from(v));
    }
    Some(Value::Object(object))
}

pub fn normalize_threads_web_post(row: &Map<String, Value>, retrieved_at: &str) -> Option<ConnectorPost> {
    let external_post_id = extract_external_id(row)?;
    let content = extract_content(row)?;
    let author_identifier = extract_author(row);
    let permalink = extract_permalink(row, author_identifier.as_deref());
    let published_at = extract_published_at(row);
    let engagement = extract_engagement(row);
    Some(ConnectorPost {
        external_post_id,
        author_identifier,
        content,
        permalink,
        published_at,
        retrieved_at: retrieved_at.to_string(),
        community_id: None,
        engagement,
    })
}

fn walk_json<'a>(value: &'a Value, visit: &mut impl FnMut(&'a Map<String, Value>)) {
    let mut stack: Vec<&'a Value> = vec![value];
    let mut guard = 0usize;
    while let Some(current) = stack.pop() {
        if guard >= 200_000 {
            break;
        }
        guard += 1;
        match current {
            Value::Array(items) => {
                for item in items.iter().rev() {
                    stack.push(item);
                }
            }
            Value::Object(row) => {
                visit(row);
                for (_, child) in row.iter().rev() {
                    stack.push(child);
                }
            }
            _ => {}
        }
    }
}

fn ascii_find(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() || needle.len() > haystack.len() - from {
        return None;
    }
    let first = needle[0];
    let last_start = haystack.len() - needle.len();
    let mut cursor = from;
    while cursor <= last_start {
        let slice = &haystack[cursor..=last_start];
        let found = if first.is_ascii_alphabetic() {
            memchr2(first.to_ascii_lowercase(), first.to_ascii_uppercase(), slice)
        } else {
            memchr(first, slice)
        }?;
        let pos = cursor + found;
        if haystack[pos + 1..pos + needle.len()]
            .iter()
            .zip(&needle[1..])
            .all(|(haystack_byte, needle_byte)| haystack_byte.eq_ignore_ascii_case(needle_byte))
        {
            return Some(pos);
        }
        cursor = pos + 1;
    }
    None
}

fn script_contents(html: &str) -> Vec<&str> {
    let bytes = html.as_bytes();
    let mut contents = Vec::new();
    let mut cursor = 0usize;
    loop {
        let Some(start_idx) = ascii_find(bytes, b"<script", cursor) else {
            break;
        };
        // Ensure tag boundary after "script".
        let after = start_idx + 7;
        if after >= bytes.len() {
            break;
        }
        let boundary = bytes[after];
        if !(boundary.is_ascii_whitespace() || boundary == b'>') {
            cursor = after;
            continue;
        }
        let Some(open_end) = memchr(b'>', &bytes[after..]).map(|offset| after + offset) else {
            break;
        };
        let content_start = open_end + 1;
        let Some(close_start) = ascii_find(bytes, b"</script", content_start) else {
            break;
        };
        if let Ok(content) = std::str::from_utf8(&bytes[content_start..close_start]) {
            contents.push(content);
        }
        cursor = close_start + 8;
    }
    contents
}

fn balanced_json_candidates(content: &str) -> Vec<Value> {
    let mut found = Vec::new();
    let bytes = content.as_bytes();
    let mut index = 0usize;
    let mut parsed = 0usize;
    let mut scan_budget = bytes.len().saturating_mul(4).max(4096);
    while index < bytes.len() && parsed < 40 && scan_budget > 0 {
        let Some(rel) = memchr2(b'{', b'[', &bytes[index..]) else {
            break;
        };
        let start = index + rel;
        let open = bytes[start];
        let close = if open == b'{' { b'}' } else { b']' };
        let mut depth = 0i64;
        let mut in_string = false;
        let mut escaped = false;
        let mut end: Option<usize> = None;
        let mut cursor = start;
        while cursor < bytes.len() {
            if scan_budget == 0 {
                return found;
            }
            scan_budget -= 1;
            let ch = bytes[cursor];
            if in_string {
                if escaped {
                    escaped = false;
                } else if ch == b'\\' {
                    escaped = true;
                } else if ch == b'"' {
                    in_string = false;
                }
                cursor += 1;
                continue;
            }
            if ch == b'"' {
                in_string = true;
            } else if ch == open {
                depth += 1;
            } else if ch == close {
                depth -= 1;
                if depth == 0 {
                    end = Some(cursor);
                    break;
                }
            }
            cursor += 1;
        }
        if let Some(end) = end {
            if end > start {
                if let Ok(value) = serde_json::from_str::<Value>(&content[start..=end]) {
                    found.push(value);
                    parsed += 1;
                }
            }
            index = end + 1;
        } else {
            index = start + 1;
        }
    }
    found
}

fn extract_json_blobs_filtered(html: &str, markers: Option<&[&[u8]]>) -> Vec<Value> {
    let mut blobs = Vec::new();
    if html.is_empty() {
        return blobs;
    }
    let limited = if html.len() > MAX_HTML_SCAN_CHARS {
        let mut end = MAX_HTML_SCAN_CHARS;
        while end > 0 && !html.is_char_boundary(end) {
            end -= 1;
        }
        &html[..end]
    } else {
        html
    };
    let mut attempts = 0usize;
    for raw in script_contents(limited) {
        let content = raw.trim();
        if content.is_empty() {
            continue;
        }
        if let Some(markers) = markers {
            let bytes = content.as_bytes();
            if !markers
                .iter()
                .any(|marker| memchr::memmem::find(bytes, marker).is_some())
            {
                continue;
            }
        }
        if content.starts_with('{') || content.starts_with('[') {
            if let Ok(value) = serde_json::from_str::<Value>(content) {
                blobs.push(value);
                continue;
            }
        }
        attempts += 1;
        if attempts > MAX_SCRIPT_JSON_ATTEMPTS {
            continue;
        }
        blobs.extend(balanced_json_candidates(content));
    }
    blobs
}

pub fn extract_json_blobs_from_html(html: &str) -> Vec<Value> {
    extract_json_blobs_filtered(html, None)
}

pub fn detect_home_feed_auth_or_challenge(html: &str) -> bool {
    let bytes = html.as_bytes();
    if ascii_find(bytes, b"checkpoint_title", 0).is_some()
        || ascii_find(bytes, b"checkpoint/block", 0).is_some()
        || has_keyed_marker(bytes, b"\"checkpoint\"")
    {
        return true;
    }
    if has_keyed_marker(bytes, b"\"captcha\"")
        || ascii_find(bytes, b"captcha_required", 0).is_some()
        || ascii_find(bytes, b"challenge_required", 0).is_some()
        || ascii_find(bytes, b"challenge_submit", 0).is_some()
    {
        return true;
    }
    ascii_find(bytes, b"loginandsignuppage", 0).is_some()
        || ascii_find(bytes, b"\"login_form\"", 0).is_some()
        || ascii_find(bytes, b"name=\"password\"", 0).is_some()
}

fn has_keyed_marker(bytes: &[u8], needle: &[u8]) -> bool {
    let mut cursor = 0usize;
    while let Some(pos) = ascii_find(bytes, needle, cursor) {
        let mut after = pos + needle.len();
        while after < bytes.len() && bytes[after].is_ascii_whitespace() {
            after += 1;
        }
        if after < bytes.len() && bytes[after] == b':' {
            return true;
        }
        cursor = pos + 1;
    }
    false
}

pub fn normalize_home_feed_html(
    html: &str,
    retrieved_at: &str,
) -> (Vec<ConnectorPost>, Vec<ConnectorDiagnostic>) {
    let mut diagnostics = Vec::new();
    let mut posts = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut inspected = 0usize;

    const HOME_FEED_MARKERS: [&[u8]; 11] = [
        b"thread_items",
        b"caption",
        b"caption_text",
        b"taken_at",
        b"text_post_app_info",
        b"username",
        b"author_username",
        b"author_identifier",
        b"externalPostId",
        b"post_id",
        b"message",
    ];
    for blob in extract_json_blobs_filtered(html, Some(&HOME_FEED_MARKERS)) {
        walk_json(&blob, &mut |row| {
            inspected += 1;
            if let Some(post) = normalize_threads_web_post(row, retrieved_at) {
                if seen.insert(post.external_post_id.clone()) {
                    posts.push(post);
                }
            }
        });
    }

    if inspected == 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "malformed_record".into(),
            message: "No structured home-feed data was found in the response.".into(),
            index: None,
        });
    } else if posts.is_empty() {
        diagnostics.push(ConnectorDiagnostic {
            code: "malformed_record".into(),
            message: "Home-feed data was present but contained no usable posts.".into(),
            index: None,
        });
    }
    (posts, diagnostics)
}

fn dedupe_posts(posts: Vec<ConnectorPost>) -> (Vec<ConnectorPost>, usize) {
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::new();
    let mut duplicates = 0usize;
    for post in posts {
        if seen.insert(post.external_post_id.clone()) {
            unique.push(post);
        } else {
            duplicates += 1;
        }
    }
    (unique, duplicates)
}

fn form_urlencode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn cookie_header(cookie: &str) -> String {
    cookie.trim().to_string()
}

fn remaining_ms(deadline: f64) -> u32 {
    let remaining = deadline - now_ms();
    if remaining <= 0.0 {
        1
    } else {
        remaining.min(i32::MAX as f64) as u32
    }
}

// ---------------------------------------------------------------------------
// Threads home-feed connector
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub async fn home_feed_search(
    env: &Env,
    cookie: &str,
    keywords: &[String],
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
    cursor: Option<&str>,
    deadline_at: Option<f64>,
) -> Result<ConnectorSearchResult, ConnectorError> {
    let cookie = cookie_header(cookie);
    if cookie.is_empty() {
        return Err(ConnectorError::new(
            "not_connected",
            "Save your Threads session cookie in Settings to scrape your home feed.",
        ));
    }
    let cleaned: Vec<String> = keywords
        .iter()
        .map(|keyword| keyword.trim().to_string())
        .filter(|keyword| !keyword.is_empty())
        .collect();
    let max_keywords = domain::search_max_keywords(env);
    if cleaned.len() as i64 > max_keywords
        || cleaned
            .iter()
            .any(|keyword| keyword.chars().count() < 2 || keyword.chars().count() > 100)
    {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search keywords are invalid.",
        ));
    }
    validate_common(limit, date_from, date_to, language)?;
    let cursor_offset = parse_cursor_offset(cursor)?;

    let now = now_ms();
    let deadline = match deadline_at {
        Some(deadline) => deadline.min(now + DEFAULT_TIMEOUT_MS),
        None => now + DEFAULT_TIMEOUT_MS,
    };
    if deadline - now_ms() <= 0.0 {
        return Err(ConnectorError::new(
            "timeout",
            "Threads home feed took too long to respond. Please try again.",
        ));
    }

    let mut headers: Vec<(&str, &str)> = HOME_FEED_HEADERS.to_vec();
    headers.push(("Cookie", cookie.as_str()));
    let response = match http_client::request_with_timeout(
        Method::Get,
        HOME_URL,
        &headers,
        None,
        Some(remaining_ms(deadline)),
    )
    .await
    {
        Ok(response) => response,
        Err(error) if error == "timeout" => {
            return Err(ConnectorError::new(
                "timeout",
                "Threads home feed took too long to respond. Please try again.",
            ))
        }
        Err(error) if error == "redirect_loop" => {
            return Err(ConnectorError::new(
                "token_expired",
                "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
            ))
        }
        Err(_) => {
            return Err(ConnectorError::new(
                "provider_error",
                "Could not reach Threads to load your home feed. Please try again.",
            ))
        }
    };
    if response.status == 429 {
        return Err(ConnectorError::new(
            "rate_limited",
            "Threads rate limit reached while loading your home feed. Please try again later.",
        ));
    }
    if response.status == 401 || response.status == 403 {
        return Err(ConnectorError::new(
            "token_expired",
            "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
        ));
    }
    if !response.ok() {
        return Err(ConnectorError::new(
            "provider_error",
            format!(
                "Threads home feed could not be loaded (HTTP {}).",
                response.status
            ),
        ));
    }
    if detect_home_feed_auth_or_challenge(&response.body) {
        return Err(ConnectorError::new(
            "not_authorized",
            "Threads challenged the home-feed request or the session cookie is not signed in. Save a fresh cookie in Settings; public Threads search still works.",
        ));
    }

    let retrieved_at = crate::api::now_iso();
    let (mut posts, mut diagnostics) = normalize_home_feed_html(&response.body, &retrieved_at);
    let terms = ckelepel::collect_query_terms(&cleaned);
    posts.retain(|post| {
        ckelepel::is_within_wib_date_range(post.published_at.as_deref(), date_from, date_to)
            && post_language::matches_post_language(&post.content, language)
            && ckelepel::matches_query_terms(&post.content, &terms)
    });
    let (deduped, duplicates) = dedupe_posts(posts);
    if duplicates > 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "duplicate_record".into(),
            message: format!(
                "Merged {duplicates} duplicate record{}.",
                if duplicates == 1 { "" } else { "s" }
            ),
            index: None,
        });
    }
    let start = (cursor_offset as usize).min(deduped.len());
    let end = (start + limit as usize).min(deduped.len());
    let page: Vec<ConnectorPost> = deduped[start..end].to_vec();
    let has_more = deduped.len() > start + page.len();
    let next_cursor = if has_more {
        Some((start + page.len()).to_string())
    } else {
        None
    };
    let mut notes: Vec<String> = Vec::new();
    if cursor_offset > 0 {
        notes.push(
            "Home-feed pagination uses the current home-feed snapshot; newer posts may shift page boundaries.".into(),
        );
    }
    if page.is_empty() {
        notes.push("No fresh posts were found in the Threads home feed.".into());
    }
    diagnostics.truncate(20);
    Ok(ConnectorSearchResult {
        posts: page,
        has_more,
        next_cursor,
        note: if notes.is_empty() {
            None
        } else {
            Some(notes.join(" "))
        },
        diagnostics,
    })
}

// ---------------------------------------------------------------------------
// Threads Communities connector
// ---------------------------------------------------------------------------

const THREADS_COMMUNITIES: [(&str, &str); 3] = [
    ("18399895213044171", "AI Threads"),
    ("18385410463067787", "Tech Threads"),
    ("18277495162083069", "Business Threads"),
];

fn community_name(id: &str) -> Option<&'static str> {
    THREADS_COMMUNITIES
        .iter()
        .find(|(community_id, _)| *community_id == id)
        .map(|(_, name)| *name)
}

fn build_community_search_url(community_id: &str, community_name: &str, query: &str) -> String {
    format!(
        "{COMMUNITY_SEARCH_URL}?q={}&serp_type=default&community_tag_id={}&community_tag_name={}",
        form_urlencode(query),
        form_urlencode(community_id),
        form_urlencode(community_name)
    )
}

fn collect_search_results_nodes<'a>(value: &'a Value) -> Vec<&'a Map<String, Value>> {
    let mut found = Vec::new();
    let mut stack: Vec<&'a Value> = vec![value];
    let mut guard = 0usize;
    while let Some(current) = stack.pop() {
        if guard >= 200_000 {
            break;
        }
        guard += 1;
        match current {
            Value::Array(items) => {
                for item in items.iter().rev() {
                    stack.push(item);
                }
            }
            Value::Object(record) => {
                if let Some(Value::Object(search_results)) = record.get("searchResults") {
                    if search_results.get("edges").map(Value::is_array).unwrap_or(false) {
                        found.push(search_results);
                    }
                }
                for (_, child) in record.iter().rev() {
                    stack.push(child);
                }
            }
            _ => {}
        }
    }
    found
}

pub fn normalize_community_search_html(
    html: &str,
    retrieved_at: &str,
    community_id: &str,
) -> Result<(Vec<ConnectorPost>, Vec<ConnectorDiagnostic>), ConnectorError> {
    if community_name(community_id).is_none() {
        return Err(ConnectorError::new(
            "invalid_request",
            "Threads Community selection is invalid.",
        ));
    }
    let mut diagnostics = Vec::new();
    let mut posts = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut node_count = 0usize;

    const COMMUNITY_MARKERS: [&[u8]; 1] = [b"searchResults"];
    for blob in extract_json_blobs_filtered(html, Some(&COMMUNITY_MARKERS)) {
        for search_results in collect_search_results_nodes(&blob) {
            node_count += 1;
            let Some(edges) = search_results.get("edges").and_then(Value::as_array) else {
                continue;
            };
            for edge in edges {
                let Some(edge) = edge.as_object() else {
                    continue;
                };
                let Some(node) = edge.get("node").and_then(Value::as_object) else {
                    continue;
                };
                let Some(thread) = node.get("thread").and_then(Value::as_object) else {
                    continue;
                };
                let Some(items) = thread.get("thread_items").and_then(Value::as_array) else {
                    continue;
                };
                for item in items {
                    let Some(item) = item.as_object() else {
                        continue;
                    };
                    let Some(post_row) = item.get("post").and_then(Value::as_object) else {
                        continue;
                    };
                    let Some(mut post) = normalize_threads_web_post(post_row, retrieved_at) else {
                        continue;
                    };
                    if !seen.insert(post.external_post_id.clone()) {
                        continue;
                    }
                    post.community_id = Some(community_id.to_string());
                    posts.push(post);
                }
            }
        }
    }

    if node_count == 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "malformed_record".into(),
            message: "No structured community search data was found in the response.".into(),
            index: None,
        });
    } else if posts.is_empty() {
        diagnostics.push(ConnectorDiagnostic {
            code: "malformed_record".into(),
            message: "Community search data was present but contained no usable posts.".into(),
            index: None,
        });
    }
    Ok((posts, diagnostics))
}

struct CommunityPage {
    posts: Vec<ConnectorPost>,
    diagnostics: Vec<ConnectorDiagnostic>,
}

async fn fetch_community_page(
    community: &(String, String),
    keyword: &str,
    cookie: &str,
    deadline: f64,
) -> Result<CommunityPage, ConnectorError> {
    if deadline - now_ms() <= 0.0 {
        return Err(ConnectorError::new(
            "timeout",
            "Threads Communities took too long to respond. Please try again.",
        ));
    }
    let url = build_community_search_url(&community.0, &community.1, keyword);
    let mut headers: Vec<(&str, &str)> = HOME_FEED_HEADERS.to_vec();
    headers.push(("Cookie", cookie));
    let response = match http_client::request_with_timeout(
        Method::Get,
        &url,
        &headers,
        None,
        Some(remaining_ms(deadline)),
    )
    .await
    {
        Ok(response) => response,
        Err(error) if error == "timeout" => {
            return Err(ConnectorError::new(
                "timeout",
                "Threads Communities took too long to respond. Please try again.",
            ))
        }
        Err(error) if error == "redirect_loop" => {
            return Err(ConnectorError::new(
                "token_expired",
                "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
            ))
        }
        Err(_) => {
            return Err(ConnectorError::new(
                "provider_error",
                "Could not reach Threads to load your Threads Communities. Please try again.",
            ))
        }
    };
    if response.status == 429 {
        return Err(ConnectorError::new(
            "rate_limited",
            "Threads rate limit reached while loading Threads Communities. Please try again later.",
        ));
    }
    if response.status == 401 || response.status == 403 {
        return Err(ConnectorError::new(
            "token_expired",
            "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
        ));
    }
    if !response.ok() {
        return Err(ConnectorError::new(
            "provider_error",
            format!(
                "Threads Communities could not be loaded (HTTP {}).",
                response.status
            ),
        ));
    }
    if detect_home_feed_auth_or_challenge(&response.body) {
        return Err(ConnectorError::new(
            "not_authorized",
            "Threads challenged the community search request or the session cookie is not signed in. Save a fresh cookie in Settings; public Threads search still works.",
        ));
    }
    let retrieved_at = crate::api::now_iso();
    let (posts, diagnostics) =
        normalize_community_search_html(&response.body, &retrieved_at, &community.0)?;
    Ok(CommunityPage {
        posts,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn community_search(
    env: &Env,
    cookie: &str,
    keywords: &[String],
    limit: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
    cursor: Option<&str>,
    deadline_at: Option<f64>,
    community_ids: &[String],
) -> Result<ConnectorSearchResult, ConnectorError> {
    let cookie = cookie_header(cookie);
    if cookie.is_empty() {
        return Err(ConnectorError::new(
            "not_connected",
            "Save your Threads session cookie in Settings to search Threads Communities.",
        ));
    }
    let cleaned: Vec<String> = keywords
        .iter()
        .map(|keyword| keyword.trim().to_string())
        .filter(|keyword| !keyword.is_empty())
        .collect();
    let max_keywords = domain::search_max_keywords(env);
    if cleaned.is_empty()
        || cleaned.len() as i64 > max_keywords
        || cleaned
            .iter()
            .any(|keyword| keyword.chars().count() < 2 || keyword.chars().count() > 100)
    {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search keywords are invalid.",
        ));
    }
    validate_common(limit, date_from, date_to, language)?;
    if community_ids.is_empty()
        || community_ids
            .iter()
            .any(|id| community_name(id).is_none())
    {
        return Err(ConnectorError::new(
            "invalid_request",
            "Threads Community selection is invalid.",
        ));
    }
    let normalized_ids = domain::normalize_threads_community_ids(community_ids);
    let communities: Vec<(String, String)> = normalized_ids
        .iter()
        .filter_map(|id| {
            community_name(id).map(|name| (id.clone(), name.to_string()))
        })
        .collect();
    if communities.is_empty() {
        return Err(ConnectorError::new(
            "invalid_request",
            "Threads Community selection is invalid.",
        ));
    }
    let cursor_offset = parse_cursor_offset(cursor)?;
    let now = now_ms();
    let deadline = match deadline_at {
        Some(deadline) => deadline.min(now + DEFAULT_TIMEOUT_MS),
        None => now + DEFAULT_TIMEOUT_MS,
    };
    if deadline - now_ms() <= 0.0 {
        return Err(ConnectorError::new(
            "timeout",
            "Threads Communities took too long to respond. Please try again.",
        ));
    }

    let query_keywords: Vec<String> = cleaned
        .iter()
        .take(MAX_COMMUNITY_KEYWORDS)
        .cloned()
        .collect();
    let tasks: Vec<(String, (String, String))> = query_keywords
        .iter()
        .flat_map(|keyword| {
            communities
                .iter()
                .map(move |community| (keyword.clone(), community.clone()))
        })
        .collect();
    let mut outcomes: Vec<Result<CommunityPage, ConnectorError>> =
        Vec::with_capacity(tasks.len());
    let cookie_ref = cookie.as_str();
    // Bound concurrency to three requests at a time, matching the TS connector.
    for chunk in tasks.chunks(3) {
        let futures = chunk.iter().map(|(keyword, community)| {
            let keyword = keyword.as_str();
            async move {
                fetch_community_page(community, keyword, cookie_ref, deadline).await
            }
        });
        let chunk_outcomes = join_all(futures).await;
        let cookie_rejected = chunk_outcomes
            .iter()
            .all(|outcome| matches!(outcome, Err(error) if error.code == "token_expired"));
        outcomes.extend(chunk_outcomes);
        if cookie_rejected {
            break;
        }
    }

    let successes: Vec<&CommunityPage> = outcomes.iter().filter_map(|o| o.as_ref().ok()).collect();
    let failures: Vec<&ConnectorError> = outcomes.iter().filter_map(|o| o.as_ref().err()).collect();
    if successes.is_empty() {
        let primary = failures
            .iter()
            .find(|error| error.code == "token_expired" || error.code == "not_authorized")
            .or_else(|| failures.iter().find(|error| error.code == "rate_limited"))
            .or_else(|| failures.first());
        if let Some(error) = primary {
            return Err(ConnectorError::new(&error.code, &error.message));
        }
        return Err(ConnectorError::new(
            "provider_error",
            "Could not load Threads Communities. Please try again.",
        ));
    }

    let mut notes: Vec<String> = Vec::new();
    let mut diagnostics: Vec<ConnectorDiagnostic> = Vec::new();
    if !failures.is_empty() {
        diagnostics.push(ConnectorDiagnostic {
            code: "partial_result".into(),
            message: "Some Threads Community searches could not be loaded.".into(),
            index: None,
        });
        let detail = failures
            .first()
            .map(|error| {
                error
                    .message
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(200)
                    .collect::<String>()
            })
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "The community search could not be completed.".to_string());
        notes.push(format!("Some Threads Community searches were skipped: {detail}"));
    }
    if cleaned.len() > query_keywords.len() {
        notes.push(format!(
            "Only the first {} keywords were sent to Threads Communities.",
            query_keywords.len()
        ));
    }

    let mut filtered: Vec<ConnectorPost> = Vec::new();
    for success in successes {
        diagnostics.extend(success.diagnostics.clone());
        for post in &success.posts {
            if !ckelepel::is_within_wib_date_range(post.published_at.as_deref(), date_from, date_to)
            {
                continue;
            }
            if !post_language::matches_post_language(&post.content, language) {
                continue;
            }
            filtered.push(post.clone());
        }
    }
    let (deduped, duplicates) = dedupe_posts(filtered);
    if duplicates > 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "duplicate_record".into(),
            message: format!(
                "Merged {duplicates} duplicate record{}.",
                if duplicates == 1 { "" } else { "s" }
            ),
            index: None,
        });
    }
    let start = (cursor_offset as usize).min(deduped.len());
    let end = (start + limit as usize).min(deduped.len());
    let page: Vec<ConnectorPost> = deduped[start..end].to_vec();
    let has_more = deduped.len() > start + page.len();
    let next_cursor = if has_more {
        Some((start + page.len()).to_string())
    } else {
        None
    };
    if cursor_offset > 0 {
        notes.push(
            "Community pagination uses the current community search snapshot; newer posts may shift page boundaries.".into(),
        );
    }
    if page.is_empty() {
        notes.push("No fresh posts were found in the selected Threads Communities.".into());
    }
    diagnostics.truncate(20);
    Ok(ConnectorSearchResult {
        posts: page,
        has_more,
        next_cursor,
        note: if notes.is_empty() {
            None
        } else {
            Some(notes.join(" "))
        },
        diagnostics,
    })
}
