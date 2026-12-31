use futures_util::future::join_all;
use memchr::{memchr, memchr2};
use serde_json::{json, Map, Value};
use worker::*;

use crate::api::{date_iso_from_ms, now_iso, now_ms};
use crate::http_client;
use crate::post_language;
use crate::threads::{
    self, CkelepelGate, CkelepelGateReason, ConnectorDiagnostic, ConnectorError, ConnectorPost,
    ConnectorSearchResult,
};

const THREADS_GRAPHQL_ENDPOINT: &str = "https://www.threads.com/graphql/query";
const SEARCH_DOC_ID: &str = "28488931787378929";
const REPLIES_DOC_ID: &str = "27798529199846702";
const MAX_SEARCH_CANDIDATE_LIMIT: i64 = 600;
const PACKAGE_FALLBACK_WINDOW_MS: f64 = 120_000.0;

fn default_headers(cookie: Option<&str>) -> Vec<(&'static str, String)> {
    let mut headers = vec![
        (
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36".to_string(),
        ),
        (
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8".to_string(),
        ),
        ("Accept-Language", "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7".to_string()),
        ("Sec-Fetch-Dest", "document".to_string()),
        ("Sec-Fetch-Mode", "navigate".to_string()),
        ("Sec-Fetch-Site", "none".to_string()),
        ("Sec-Fetch-User", "?1".to_string()),
        ("Upgrade-Insecure-Requests", "1".to_string()),
        ("X-FB-LSD", "AdT1DBzgGffd0Si5YthcWTZ7ilo".to_string()),
        ("X-ASBD-ID", "129477".to_string()),
        ("X-IG-App-ID", "238260118697367".to_string()),
    ];
    if let Some(cookie) = resolve_cookie_header(cookie) {
        headers.push(("Cookie", cookie));
    }
    headers
}

fn header_refs<'a, 'b>(headers: &'a [(&'b str, String)]) -> Vec<(&'b str, &'a str)> {
    headers
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect()
}

fn resolve_cookie_header(cookie: Option<&str>) -> Option<String> {
    let raw = cookie?.trim();
    if raw.is_empty() {
        return None;
    }
    let content = raw;
    if content.starts_with('[') || content.starts_with('{') {
        if let Ok(parsed) = serde_json::from_str::<Value>(content) {
            if let Some(items) = parsed.as_array() {
                let joined = items
                    .iter()
                    .filter_map(|item| {
                        let name = item.get("name")?.as_str()?;
                        let value = item.get("value")?;
                        Some(format!("{name}={}", json_value_to_string(value)))
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
                if !joined.is_empty() {
                    return Some(joined);
                }
            } else if let Some(object) = parsed.as_object() {
                let joined = object
                    .iter()
                    .map(|(key, value)| format!("{key}={}", json_value_to_string(value)))
                    .collect::<Vec<_>>()
                    .join("; ");
                if !joined.is_empty() {
                    return Some(joined);
                }
            }
        }
    }
    Some(raw.to_string())
}

fn json_value_to_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn remaining_timeout(deadline_at: Option<f64>, cap_ms: u32) -> Result<u32, ()> {
    match deadline_at {
        Some(deadline) => {
            let remaining = deadline - now_ms();
            if remaining <= 0.0 {
                return Err(());
            }
            Ok((remaining.min(cap_ms as f64).max(1.0)) as u32)
        }
        None => Ok(cap_ms),
    }
}

fn is_timeout_error(error: &str) -> bool {
    error == "timeout"
}

async fn fetch_text(
    url: &str,
    headers: &[(&str, String)],
    timeout_ms: u32,
) -> Result<http_client::HttpResponse, String> {
    let refs = header_refs(headers);
    http_client::request_with_timeout(Method::Get, url, &refs, None, Some(timeout_ms)).await
}

// ---------------------------------------------------------------------------
// HTML / JSON extraction helpers
// ---------------------------------------------------------------------------

fn find_ascii_ci(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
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

fn iter_scripts(html: &str) -> Vec<&str> {
    let mut result = Vec::new();
    let bytes = html.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        let Some(start) = find_ascii_ci(bytes, b"<script", index) else {
            break;
        };
        let after = start + 7;
        if after < bytes.len() && (bytes[after].is_ascii_alphanumeric() || bytes[after] == b'_') {
            index = after;
            continue;
        }
        let Some(open_end) = memchr(b'>', &bytes[after..]).map(|offset| after + offset + 1) else {
            break;
        };
        let Some(close) = find_ascii_ci(bytes, b"</script>", open_end) else {
            break;
        };
        result.push(&html[open_end..close]);
        index = close + "</script>".len();
    }
    result
}

fn strip_css_comments(raw: &str) -> String {
    let mut out = String::new();
    let mut index = 0usize;
    while index < raw.len() {
        if raw[index..].starts_with("/*") {
            if let Some(end) = raw[index + 2..].find("*/") {
                index = index + 2 + end + 2;
                continue;
            }
            break;
        }
        let ch = raw[index..].chars().next().unwrap_or_default();
        out.push(ch);
        index += ch.len_utf8();
    }
    out
}

fn value_id_string(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn has_post_id(post: &Value) -> Option<String> {
    value_id_string(post.get("pk")).or_else(|| value_id_string(post.get("id")))
}

fn value_string(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

fn value_i64(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number.as_f64().map(|n| n.trunc() as i64).unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse::<f64>().map(|n| n.trunc() as i64).unwrap_or(0),
        _ => 0,
    }
}

fn value_bool(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|n| n != 0.0).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        _ => false,
    }
}

#[derive(Debug, Clone)]
struct NormalizedPost {
    id: String,
    code: String,
    caption: String,
    username: String,
    user_pk: String,
    like_count: i64,
    reply_count: i64,
    repost_count: i64,
    quote_count: i64,
    taken_at: i64,
    url: String,
}

impl NormalizedPost {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "code": self.code,
            "caption": self.caption,
            "user": {
                "username": self.username,
                "pk": self.user_pk,
            },
            "author": {
                "id": self.user_pk,
                "username": self.username,
            },
            "metrics": {
                "likes": self.like_count,
                "replies": self.reply_count,
                "reposts": self.repost_count,
                "quotes": self.quote_count,
            },
            "like_count": self.like_count,
            "reply_count": self.reply_count,
            "repost_count": self.repost_count,
            "quote_count": self.quote_count,
            "taken_at": self.taken_at,
            "url": self.url,
        })
    }
}

fn normalize_post(post: &Value) -> Option<NormalizedPost> {
    let id = has_post_id(post)?;
    let code = value_string(post.get("code"));
    let caption = post
        .get("caption")
        .and_then(|caption| caption.get("text"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| value_string(post.get("text")));
    let user = post.get("user");
    let username = user
        .and_then(|user| user.get("username"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let user_pk = value_id_string(user.and_then(|user| user.get("pk")))
        .or_else(|| value_id_string(user.and_then(|user| user.get("id"))))
        .unwrap_or_default();
    let like_count = value_i64(post.get("like_count"));
    let reply_count = if post.get("reply_count").is_some() {
        value_i64(post.get("reply_count"))
    } else {
        value_i64(
            post.get("text_post_app_info")
                .and_then(|info| info.get("direct_reply_count")),
        )
    };
    let repost_count = value_i64(
        post.get("text_post_app_info")
            .and_then(|info| info.get("repost_count")),
    );
    let quote_count = value_i64(
        post.get("text_post_app_info")
            .and_then(|info| info.get("quote_count")),
    );
    let taken_at = {
        let raw = value_i64(post.get("taken_at"));
        if raw > 0 {
            raw
        } else {
            (now_ms() / 1000.0).floor() as i64
        }
    };
    let url = if code.is_empty() {
        String::new()
    } else {
        format!("https://www.threads.com/@{username}/post/{code}")
    };
    Some(NormalizedPost {
        id,
        code,
        caption,
        username,
        user_pk,
        like_count,
        reply_count,
        repost_count,
        quote_count,
        taken_at,
        url,
    })
}

fn edge_post(edge: &Value) -> Option<&Value> {
    let candidates = [
        edge.get("node")
            .and_then(|node| node.get("thread"))
            .and_then(|thread| thread.get("thread_items"))
            .and_then(|items| items.get(0))
            .and_then(|item| item.get("post")),
        edge.get("node")
            .and_then(|node| node.get("thread_items"))
            .and_then(|items| items.get(0))
            .and_then(|item| item.get("post")),
        edge.get("post"),
    ];
    for candidate in candidates {
        if let Some(post) = candidate {
            if has_post_id(post).is_some() {
                return Some(post);
            }
        }
    }
    None
}

fn collect_search_payload<'a>(
    value: &'a Value,
    items: &mut Vec<NormalizedPost>,
    end_cursor: &mut Option<String>,
    has_next_page: &mut bool,
) {
    match value {
        Value::Array(list) => {
            for item in list {
                collect_search_payload(item, items, end_cursor, has_next_page);
            }
        }
        Value::Object(map) => {
            let data = map
                .get("searchResults")
                .or_else(|| map.get("xdt_api__v1__text_feed__search_results__connection_v2"));
            if let Some(data) = data {
                if let Some(page_info) = data.get("page_info") {
                    if let Some(cursor) = page_info.get("end_cursor").and_then(Value::as_str) {
                        if !cursor.is_empty() {
                            *end_cursor = Some(cursor.to_string());
                        }
                    }
                    if let Some(next) = page_info.get("has_next_page").and_then(Value::as_bool) {
                        *has_next_page = next;
                    }
                }
                if let Some(edges) = data.get("edges").and_then(Value::as_array) {
                    for edge in edges {
                        if let Some(post) = edge_post(edge) {
                            if let Some(normalized) = normalize_post(post) {
                                items.push(normalized);
                            }
                        }
                    }
                }
            }
            for child in map.values() {
                if child.is_object() || child.is_array() {
                    collect_search_payload(child, items, end_cursor, has_next_page);
                }
            }
        }
        _ => {}
    }
}

fn extract_initial_payload(html: &str) -> (Vec<NormalizedPost>, Option<String>, bool) {
    let mut items = Vec::new();
    let mut end_cursor = None;
    let mut has_next_page = false;
    for raw in iter_scripts(html) {
        let trimmed = raw.trim();
        if !(trimmed.contains("RelayPrefetchedStreamCache")
            || trimmed.contains("searchResults")
            || trimmed.contains("xdt_api")
            || trimmed.contains("ScheduledServerJS"))
        {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        collect_search_payload(&parsed, &mut items, &mut end_cursor, &mut has_next_page);
    }
    (items, end_cursor, has_next_page)
}

fn find_edges_in_bbox<'a>(value: &'a Value) -> Option<&'a Value> {
    let object = value.as_object()?;
    if let Some(data) = object.get("data") {
        if data.get("edges").and_then(Value::as_array).is_some() {
            return Some(data);
        }
    }
    if object.get("edges").and_then(Value::as_array).is_some() {
        return Some(value);
    }
    for child in object.values() {
        if child.is_object() || child.is_array() {
            if let Some(found) = find_edges_in_bbox(child) {
                return Some(found);
            }
        }
    }
    None
}

fn find_edges_loose<'a>(value: &'a Value) -> Option<&'a Value> {
    let object = value.as_object()?;
    if let Some(data) = object.get("data") {
        if data.get("edges").and_then(Value::as_array).is_some() {
            return Some(data);
        }
    }
    for child in object.values() {
        if child.is_object() || child.is_array() {
            if let Some(found) = find_edges_loose(child) {
                return Some(found);
            }
        }
    }
    None
}

fn extract_media_from_preloader(parsed: &Value) -> Option<&Value> {
    parsed
        .get("require")?
        .get(0)?
        .get(3)?
        .get(0)?
        .get("__bbox")?
        .get("require")?
        .get(0)?
        .get(3)?
        .get(1)?
        .get("__bbox")?
        .get("result")?
        .get("data")?
        .get("media")
}

// ---------------------------------------------------------------------------
// Package searchThreads + getPostReplies port
// ---------------------------------------------------------------------------

fn expand_query(query: &str) -> Vec<String> {
    const EXPANSIONS: [(&str, &[&str]); 4] = [
        (
            "mama gufron",
            &[
                "mama ghufron",
                "abuya ghufron",
                "mama gufron",
                "ponpes unqoriah",
                "bahasa suryani",
                "bahasa jin",
                "debat nasab",
                "nasab ba alwi",
                "kh imaduddin",
                "habib vs kiai",
            ],
        ),
        (
            "mama ghufron",
            &[
                "mama ghufron",
                "abuya ghufron",
                "mama gufron",
                "ponpes unqoriah",
                "bahasa suryani",
                "bahasa jin",
                "debat nasab",
                "nasab ba alwi",
                "kh imaduddin",
            ],
        ),
        (
            "liga spanyol",
            &[
                "liga spanyol",
                "laliga",
                "real madrid",
                "barcelona",
                "atletico madrid",
                "clasico",
                "hasil laliga",
                "klasemen liga spanyol",
            ],
        ),
        (
            "liga inggris",
            &[
                "liga inggris",
                "premier league",
                "epl",
                "manchester united",
                "arsenal",
                "liverpool",
                "manchester city",
                "chelsea",
            ],
        ),
    ];
    let clean = query.trim().to_lowercase();
    for (key, expansions) in EXPANSIONS {
        if clean == key || clean.contains(key) {
            let mut merged: Vec<String> = vec![query.to_string()];
            for expansion in expansions {
                if expansion.to_lowercase() != clean && !merged.iter().any(|v| v == expansion) {
                    merged.push((*expansion).to_string());
                }
            }
            return merged;
        }
    }
    vec![query.to_string()]
}

fn is_query_boundary_char(ch: Option<char>) -> bool {
    match ch {
        None => true,
        Some(c) => !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'),
    }
}

fn contains_boundary_token(text: &str, token: &str, allow_hash: bool) -> bool {
    if token.is_empty() {
        return false;
    }
    let mut from = 0usize;
    while let Some(relative) = text[from..].find(token) {
        let index = from + relative;
        let end = index + token.len();
        let before = text[..index].chars().next_back();
        let after = text[end..].chars().next();
        let before_ok = is_query_boundary_char(before)
            || (allow_hash && before == Some('#') && {
                let hash_index = index.saturating_sub(1);
                is_query_boundary_char(text[..hash_index].chars().next_back())
            });
        if before_ok && is_query_boundary_char(after) {
            return true;
        }
        from = index + text[index..].chars().next().map(char::len_utf8).unwrap_or(1);
        if from >= text.len() {
            break;
        }
    }
    false
}

#[derive(Debug, Clone)]
struct QueryMatcher {
    clean_q: String,
    hash_token: Option<String>,
    tokens: Vec<String>,
}

impl QueryMatcher {
    fn new(query: &str) -> Option<Self> {
        if query.is_empty() {
            return None;
        }
        let clean_q = query.trim().to_lowercase();
        if clean_q.is_empty() {
            return None;
        }
        let collapsed: String = clean_q
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
            .collect();
        let hash_token = if collapsed.chars().count() >= 3 {
            Some(format!("#{collapsed}"))
        } else {
            None
        };
        let tokens = clean_q
            .split_whitespace()
            .filter(|token| token.chars().count() >= 3)
            .map(str::to_string)
            .collect();
        Some(QueryMatcher {
            clean_q,
            hash_token,
            tokens,
        })
    }

    fn matches_lower(&self, text_lower: &str) -> bool {
        if contains_boundary_token(text_lower, &self.clean_q, true) {
            return true;
        }
        if let Some(hash_token) = &self.hash_token {
            if contains_boundary_token(text_lower, hash_token, false) {
                return true;
            }
        }
        if self.tokens.len() == 2 {
            return self
                .tokens
                .iter()
                .all(|token| contains_boundary_token(text_lower, token, true));
        }
        if self.tokens.len() > 2 {
            let matched = self
                .tokens
                .iter()
                .filter(|token| contains_boundary_token(text_lower, token, true))
                .count();
            return matched >= 2.min(self.tokens.len());
        }
        false
    }
}

fn build_query_matchers(queries: &[String]) -> Vec<QueryMatcher> {
    queries
        .iter()
        .filter_map(|query| QueryMatcher::new(query))
        .collect()
}

fn matches_any_query(caption: &str, matchers: &[QueryMatcher]) -> bool {
    if caption.is_empty() || matchers.is_empty() {
        return false;
    }
    let clean_text = caption.to_lowercase();
    matchers
        .iter()
        .any(|matcher| matcher.matches_lower(&clean_text))
}

fn build_facet_urls(queries: &[String]) -> Vec<(String, String)> {
    let mut urls = Vec::new();
    for (index, query) in queries.iter().enumerate() {
        if index >= 12 {
            break;
        }
        let encoded = threads::encode_component(query);
        let base = format!("https://www.threads.net/search?q={encoded}&serp_type=default");
        urls.push((base.clone(), base.clone()));
        if index < 6 {
            urls.push((format!("{base}&filter=recent"), base));
        }
    }
    urls
}

fn extract_json_boundary(html: &str, marker: &str) -> Option<String> {
    let index = html.find(marker)?;
    let rest = &html[index + marker.len()..];
    let end = rest.find('"')?;
    let value = &rest[..end];
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

fn extract_digits_marker(html: &str, marker: &str) -> Option<String> {
    let index = html.find(marker)?;
    let rest = &html[index + marker.len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    if end == 0 {
        None
    } else {
        Some(rest[..end].to_string())
    }
}

async fn fetch_dynamic_topic_facets(
    query: &str,
    cookie: Option<&str>,
    deadline_at: Option<f64>,
) -> Vec<String> {
    let mut facets: Vec<String> = vec![query.to_string()];
    let url = format!(
        "https://www.threads.net/api/v1/tags/search/?q={}",
        threads::encode_component(query)
    );
    let timeout = match remaining_timeout(deadline_at, 10_000) {
        Ok(value) => value.min(10_000),
        Err(()) => return facets,
    };
    let headers = default_headers(cookie);
    let Ok(response) = fetch_text(&url, &headers, timeout).await else {
        return facets;
    };
    if !response.ok() {
        return facets;
    }
    let Some(data) = response.json() else {
        return facets;
    };
    let clean_lower = query.to_lowercase();
    let collapsed: String = clean_lower
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect();
    for tag in data
        .get("results")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = tag.get("name").and_then(Value::as_str) else {
            continue;
        };
        let tag_name = name.trim();
        if tag_name.is_empty() {
            continue;
        }
        let tag_lower = tag_name.to_lowercase();
        let relevant = if clean_lower.chars().count() <= 2 {
            tag_lower == clean_lower
        } else {
            tag_lower.starts_with(&collapsed) || tag_lower.contains(&collapsed)
        };
        if relevant {
            let facet = format!("#{tag_name}");
            if !facets.contains(&facet) {
                facets.push(facet);
            }
        }
        if facets.len() >= 12 {
            break;
        }
    }
    facets
}

#[allow(clippy::too_many_arguments)]
async fn package_search_threads(
    keywords: &[String],
    limit: usize,
    strict: bool,
    expand: bool,
    cookie: Option<&str>,
    timeout_ms: u64,
    deadline_at: Option<f64>,
) -> Result<Value, ConnectorError> {
    let timeout_error = || {
        ConnectorError::new(
            "timeout",
            "Live Threads search took too long to respond. Please try again.",
        )
    };
    let provider_error = || {
        ConnectorError::new(
            "provider_error",
            "Live Threads search could not complete the search.",
        )
    };
    let mut queries: Vec<String> = keywords
        .iter()
        .map(|keyword| keyword.trim().to_string())
        .filter(|keyword| !keyword.is_empty())
        .collect();
    if queries.is_empty() {
        return Err(provider_error());
    }
    let deadline = deadline_at.unwrap_or_else(|| now_ms() + timeout_ms as f64);
    let deadline = Some(deadline.min(now_ms() + timeout_ms as f64));
    if queries.len() == 1 && expand {
        let dynamic = fetch_dynamic_topic_facets(&queries[0], cookie, deadline).await;
        if dynamic.len() > 1 {
            queries = dynamic;
        } else {
            queries = expand_query(&queries[0]);
        }
    }
    let clean = queries[0].clone();
    let query_matchers = build_query_matchers(&queries);
    let facet_urls = build_facet_urls(&queries);
    let headers = default_headers(cookie);

    let mut collected: Vec<NormalizedPost> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut strict_match_count = 0usize;
    let mut init_html = String::new();
    let mut init_end_cursor: Option<String> = None;
    let mut init_has_next_page = false;
    let mut aborted = false;
    let mut any_response_ok = false;
    let mut redirect_loop_count = 0usize;

    const FACET_BATCH_SIZE: usize = 4;
    for (batch_index, chunk) in facet_urls.chunks(FACET_BATCH_SIZE).enumerate() {
        if aborted {
            break;
        }
        let Ok(timeout) = remaining_timeout(deadline, 12_000) else {
            if collected.is_empty() && !any_response_ok {
                return Err(timeout_error());
            }
            break;
        };
        let batch_futures = chunk.iter().map(|(url, _)| {
            let url = url.as_str();
            let headers = &headers;
            async move { fetch_text(url, headers, timeout).await }
        });
        let batch_results = join_all(batch_futures).await;
        let mut all_timed_out = true;
        let mut batch_redirect_loops = 0usize;
        for (offset, res) in batch_results.into_iter().enumerate() {
            let url_index = batch_index * FACET_BATCH_SIZE + offset;
            let html = match res {
                Ok(response) => {
                    all_timed_out = false;
                    if response.ok() {
                        any_response_ok = true;
                        response.body
                    } else {
                        String::new()
                    }
                }
                Err(error) => {
                    if !is_timeout_error(&error) {
                        all_timed_out = false;
                    }
                    if error == "redirect_loop" {
                        redirect_loop_count += 1;
                        batch_redirect_loops += 1;
                    }
                    String::new()
                }
            };
            if !html.is_empty() {
                let (items, end_cursor, has_next_page) = extract_initial_payload(&html);
                if init_html.is_empty() || url_index == 0 {
                    init_end_cursor = end_cursor;
                    init_has_next_page = has_next_page;
                    init_html = html;
                }
                for item in items {
                    if seen.insert(item.id.clone()) {
                        if matches_any_query(&item.caption, &query_matchers) {
                            strict_match_count += 1;
                        }
                        collected.push(item);
                        let progress = if strict {
                            strict_match_count
                        } else {
                            collected.len()
                        };
                        if progress >= limit {
                            aborted = true;
                            break;
                        }
                    }
                }
            }
            if aborted {
                break;
            }
        }
        if all_timed_out && collected.is_empty() && !any_response_ok {
            return Err(timeout_error());
        }
        if batch_redirect_loops == chunk.len() && collected.is_empty() && !any_response_ok {
            break;
        }
    }

    if redirect_loop_count > 0 && collected.is_empty() && !any_response_ok {
        if cookie.is_some() {
            return Err(ConnectorError::new(
                "token_expired",
                "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
            ));
        }
        return Err(ConnectorError::new(
            "provider_error",
            "Live Threads search was redirected unexpectedly. Please try again.",
        ));
    }

    if collected.len() < limit {
        let init_url = facet_urls.first().map(|(url, _)| url.clone()).unwrap_or_default();
        let lsd = extract_json_boundary(&init_html, "[\"LSD\",[],{\"token\":\"")
            .unwrap_or_else(|| "AVp_test_lsd".to_string());
        let fb_dtsg = extract_json_boundary(&init_html, "[\"DTSGInitialData\",[],{\"token\":\"")
            .unwrap_or_default();
        let jazoest =
            extract_digits_marker(&init_html, "jazoest=").unwrap_or_else(|| "26499".to_string());
        let spin_r = extract_digits_marker(&init_html, "\"__spin_r\":")
            .unwrap_or_else(|| "1046277330".to_string());
        let spin_t = ((now_ms() / 1000.0).floor() as i64).to_string();
        let mut has_next_page = init_has_next_page;
        let mut current_cursor = init_end_cursor;
        let mut page = 1usize;
        let max_pages = ((limit.saturating_sub(collected.len()) as f64) / 20.0).ceil() as usize + 3;
        let mut request_headers = default_headers(cookie);
        request_headers.retain(|(name, _)| *name != "Accept");

        while current_cursor.is_some()
            && has_next_page
            && collected.len() < limit
            && page <= max_pages
        {
            page += 1;
            let cursor = current_cursor.clone().unwrap_or_default();
            let variables = json!({
                "after": cursor,
                "before": null,
                "first": 20,
                "has_communities": true,
                "has_community_green_dot": false,
                "has_favicons": false,
                "has_live_chats": false,
                "has_serp_header": false,
                "last": null,
                "meta_place_id": null,
                "pinned_ids": null,
                "power_search_info": null,
                "query": clean,
                "recent": 0,
                "search_surface": "default",
                "tagID": null,
                "trend_fbid": null,
                "__relay_internal__pv__BarcelonaHasSERPHeaderrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunitiesOrLoggedOutrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasWebFaviconsrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunityGreenDotrelayprovider": false,
                "__relay_internal__pv__BarcelonaMessagesHasLiveChatMessagingrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunityTopContributorsrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunityBobbleheadsrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasCommunityTrendingBadgingrelayprovider": false,
                "__relay_internal__pv__BarcelonaIsLoggedInrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasDearAlgoConsumptionrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasEventBadgerelayprovider": false,
                "__relay_internal__pv__BarcelonaGenAIRepliesEnabledrelayprovider": false,
                "__relay_internal__pv__BarcelonaIsSearchDiscoveryEnabledrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunitiesrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasGameScoreSharerelayprovider": true,
                "__relay_internal__pv__BarcelonaHasPublicViewCountCardrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasCommunityEmojiUpdateCardrelayprovider": false,
                "__relay_internal__pv__BarcelonaHasCommunityEntityCardrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasScorecardCommunityrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasSportTeamAllegianceCardrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasMusicrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasNewspaperLinkStylerelayprovider": false,
                "__relay_internal__pv__BarcelonaHasMessagingrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasPodcastV2Consumptionrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasPodcastTranscriptConsumptionrelayprovider": true,
                "__relay_internal__pv__BarcelonaShouldFulfillLightboxQueryrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasViewerRepliedrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasPrivateRepliesDeprecationrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasGhostPostEmojiActivationrelayprovider": false,
                "__relay_internal__pv__BarcelonaOptionalCookiesEnabledrelayprovider": true,
                "__relay_internal__pv__BarcelonaHasDearAlgoWebProductionrelayprovider": false,
                "__relay_internal__pv__BarcelonaIsCrawlerrelayprovider": false,
                "__relay_internal__pv__BarcelonaCanSeeSponsoredContentrelayprovider": false,
                "__relay_internal__pv__BarcelonaShouldShowFediverseM075Featuresrelayprovider": true,
                "__relay_internal__pv__BarcelonaIsInternalUserrelayprovider": false,
            });
            let variables_text = variables.to_string();
            let body = threads::form_encode(&[
                ("av", "17841433354984910"),
                ("__user", "0"),
                ("__a", "1"),
                ("__req", &page.to_string()),
                ("__hs", "20693.HYP:barcelona_web_pkg.2.1...0"),
                ("dpr", "1"),
                ("__ccg", "GOOD"),
                ("__rev", &spin_r),
                ("__s", "98f905:2z7b95:e2vhd3"),
                ("__hsi", "7679099332477842999"),
                ("__comet_req", "29"),
                ("fb_dtsg", &fb_dtsg),
                ("jazoest", &jazoest),
                ("lsd", &lsd),
                ("__spin_r", &spin_r),
                ("__spin_b", "trunk"),
                ("__spin_t", &spin_t),
                ("__crn", "comet.threads.BarcelonaSearchResultsColumnRoute"),
                ("fb_api_caller_class", "RelayModern"),
                ("fb_api_req_friendly_name", "BarcelonaSearchResultsRefetchableQuery"),
                ("server_timestamps", "true"),
                ("variables", &variables_text),
                ("doc_id", SEARCH_DOC_ID),
            ]);
            let mut graph_headers: Vec<(&str, String)> = request_headers
                .iter()
                .map(|(name, value)| (*name, value.clone()))
                .collect();
            graph_headers.push((
                "Content-Type",
                "application/x-www-form-urlencoded".to_string(),
            ));
            graph_headers.push(("X-FB-LSD", lsd.clone()));
            graph_headers.push((
                "X-FB-Friendly-Name",
                "BarcelonaSearchResultsRefetchableQuery".to_string(),
            ));
            graph_headers.push(("X-Root-Field-Name", "xdt_api__v1__text_feed__search_results__connection_v2".to_string()));
            graph_headers.push(("Origin", "https://www.threads.com".to_string()));
            graph_headers.push(("Referer", init_url.clone()));
            let Ok(timeout) = remaining_timeout(deadline, 20_000) else {
                return Err(timeout_error());
            };
            let header_refs: Vec<(&str, &str)> = graph_headers
                .iter()
                .map(|(name, value)| (*name, value.as_str()))
                .collect();
            let response = match http_client::request_with_timeout(
                Method::Post,
                THREADS_GRAPHQL_ENDPOINT,
                &header_refs,
                Some(body),
                Some(timeout),
            )
            .await
            {
                Ok(response) => response,
                Err(_) => break,
            };
            if !response.ok() {
                break;
            }
            let Some(payload) = response.json() else {
                break;
            };
            let search_data = payload
                .get("data")
                .and_then(|data| {
                    data.get("xdt_api__v1__text_feed__search_results__connection_v2")
                        .or_else(|| data.get("searchResults"))
                });
            let Some(search_data) = search_data else {
                break;
            };
            let edges = search_data
                .get("edges")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if edges.is_empty() {
                break;
            }
            for edge in &edges {
                if let Some(post) = edge_post(edge) {
                    if let Some(normalized) = normalize_post(post) {
                        if seen.insert(normalized.id.clone()) {
                            collected.push(normalized);
                        }
                    }
                }
                if collected.len() >= limit {
                    break;
                }
            }
            let page_info = search_data.get("page_info");
            current_cursor = page_info
                .and_then(|info| info.get("end_cursor"))
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            has_next_page = page_info
                .and_then(|info| info.get("has_next_page"))
                .map(|value| value_bool(Some(value)))
                .unwrap_or(false);
            if has_next_page && current_cursor.is_some() && collected.len() < limit {
                http_client::sleep_ms(200).await;
            }
        }
    }

    let mut scored: Vec<(NormalizedPost, bool)> = collected
        .into_iter()
        .map(|post| {
            let matched = matches_any_query(&post.caption, &query_matchers);
            (post, matched)
        })
        .collect();
    scored.sort_by(|(a, a_match), (b, b_match)| {
        let by_match = b_match.cmp(a_match);
        then_engagement(
            by_match,
            (b.like_count + b.reply_count).cmp(&(a.like_count + a.reply_count)),
        )
    });
    let has_strict_matches = strict && scored.iter().any(|(_, matched)| *matched);
    let source: Vec<NormalizedPost> = if has_strict_matches {
        scored
            .into_iter()
            .filter(|(_, matched)| *matched)
            .map(|(post, _)| post)
            .collect()
    } else {
        scored.into_iter().map(|(post, _)| post).collect()
    };
    let results: Vec<Value> = source
        .iter()
        .take(limit)
        .map(NormalizedPost::to_json)
        .collect();
    Ok(json!({
        "status": "ok",
        "query": clean,
        "count": results.len(),
        "results": results,
        "mode": "direct-http-serp-graphql",
    }))
}

fn then_engagement(by_match: std::cmp::Ordering, by_engagement: std::cmp::Ordering) -> std::cmp::Ordering {
    if by_match != std::cmp::Ordering::Equal {
        by_match
    } else {
        by_engagement
    }
}

#[derive(Debug, Clone)]
struct ReplyRecord {
    id: String,
    code: String,
    username: String,
    user_id: String,
    text: String,
    parent_id: String,
}

impl ReplyRecord {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "code": self.code,
            "username": self.username,
            "user_id": self.user_id,
            "text": self.text,
            "parent_id": self.parent_id,
        })
    }
}

fn process_reply_edge(
    edge: &Value,
    root_post: &mut Option<NormalizedPost>,
    target_post_id: &mut Option<String>,
    replies: &mut Vec<ReplyRecord>,
    seen_ids: &mut std::collections::HashSet<String>,
) {
    let Some(items) = edge
        .get("node")
        .and_then(|node| node.get("thread_items"))
        .and_then(Value::as_array)
    else {
        return;
    };
    for (index, item) in items.iter().enumerate() {
        let Some(post) = item.get("post") else {
            continue;
        };
        let Some(pk_str) = has_post_id(post) else {
            continue;
        };
        if root_post.is_none() {
            if let Some(normalized) = normalize_post(post) {
                *target_post_id = Some(normalized.id.clone());
                *root_post = Some(normalized);
            }
            continue;
        }
        let root_id = root_post.as_ref().map(|root| root.id.clone()).unwrap_or_default();
        if pk_str == root_id {
            continue;
        }
        if !seen_ids.insert(pk_str.clone()) {
            continue;
        }
        let mut parent_id = root_id.clone();
        if index > 0 {
            if let Some(parent_post) = items[index - 1].get("post") {
                if let Some(parent_pk) = has_post_id(parent_post) {
                    parent_id = parent_pk;
                }
            }
        }
        let user = post.get("user");
        let username = user
            .and_then(|user| user.get("username"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let user_id = value_id_string(user.and_then(|user| user.get("pk"))).unwrap_or_default();
        let text = post
            .get("caption")
            .and_then(|caption| caption.get("text"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| value_string(post.get("text")));
        let code = value_string(post.get("code"));
        replies.push(ReplyRecord {
            id: pk_str,
            code,
            username,
            user_id,
            text,
            parent_id,
        });
    }
}

fn parse_reply_scripts(html: &str, require_fallback_markers: bool) -> (Option<NormalizedPost>, Vec<ReplyRecord>, Option<String>, bool) {
    let mut root_post: Option<NormalizedPost> = None;
    let mut target_post_id: Option<String> = None;
    let mut replies: Vec<ReplyRecord> = Vec::new();
    let mut seen_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut current_cursor: Option<String> = None;
    let mut has_next_page = false;

    for raw in iter_scripts(html) {
        let trimmed = raw.trim();
        let has_markers = trimmed.contains("BarcelonaPostPageDirectQueryRelayPreloader")
            || trimmed.contains("BarcelonaPermalinkMobilePostColumnPageQueryRelayPreloader")
            || trimmed.contains("BarcelonaPostColumnPageQueryRelayPreloader")
            || trimmed.contains("RelayPrefetchedStreamCache");
        if !has_markers {
            continue;
        }
        if require_fallback_markers
            && !(trimmed.contains("BarcelonaPermalinkMobilePostColumnPageQueryRelayPreloader")
                || trimmed.contains("BarcelonaPostColumnPageQueryRelayPreloader"))
        {
            continue;
        }
        let cleaned = strip_css_comments(trimmed);
        let Ok(parsed) = serde_json::from_str::<Value>(cleaned.trim()) else {
            continue;
        };
        if let Some(media) = extract_media_from_preloader(&parsed) {
            if media.get("caption").is_some() && root_post.is_none() {
                if let Some(normalized) = normalize_post(media) {
                    let raw_id = has_post_id(media).unwrap_or_else(|| normalized.id.clone());
                    target_post_id = Some(raw_id.split('_').next().unwrap_or("").to_string());
                    root_post = Some(normalized);
                }
            }
        }
        if let Some(data_obj) = if require_fallback_markers {
            find_edges_loose(&parsed)
        } else {
            find_edges_in_bbox(&parsed)
        } {
            if let Some(edges) = data_obj.get("edges").and_then(Value::as_array) {
                for edge in edges {
                    process_reply_edge(
                        edge,
                        &mut root_post,
                        &mut target_post_id,
                        &mut replies,
                        &mut seen_ids,
                    );
                }
            }
            if let Some(page_info) = data_obj.get("page_info") {
                if let Some(cursor) = page_info.get("end_cursor").and_then(Value::as_str) {
                    if !cursor.is_empty() {
                        current_cursor = Some(cursor.to_string());
                    }
                }
                has_next_page = page_info
                    .get("has_next_page")
                    .map(|value| value_bool(Some(value)))
                    .unwrap_or(has_next_page);
            }
        }
    }
    (root_post, replies, current_cursor, has_next_page)
}

async fn package_get_post_replies(
    target: &str,
    limit: usize,
    cookie: Option<&str>,
    timeout_ms: u64,
    deadline_at: Option<f64>,
) -> Result<Value, ConnectorError> {
    let timeout_error = || {
        ConnectorError::new(
            "timeout",
            "Live Threads took too long to check this post's replies. Please try again.",
        )
    };
    let provider_error = || {
        ConnectorError::new(
            "provider_error",
            "Live Threads could not check this post's replies. Please try again.",
        )
    };
    let deadline = deadline_at.unwrap_or_else(|| now_ms() + timeout_ms as f64);
    let deadline = Some(deadline.min(now_ms() + timeout_ms as f64));

    let raw_target = target.trim();
    let mut code = raw_target.to_string();
    if let Some(index) = raw_target.find("post/") {
        let rest = &raw_target[index + 5..];
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(rest.len());
        if end > 0 {
            code = rest[..end].to_string();
        }
    } else if let Some(index) = raw_target.find("/t/") {
        let rest = &raw_target[index + 3..];
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(rest.len());
        if end > 0 {
            code = rest[..end].to_string();
        }
    }
    if code.is_empty()
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(provider_error());
    }
    let post_url = format!("https://www.threads.com/t/{}", threads::encode_component(&code));
    let headers = default_headers(cookie);
    let Ok(timeout) = remaining_timeout(deadline, 20_000) else {
        return Err(timeout_error());
    };
    let response = match fetch_text(&post_url, &headers, timeout).await {
        Ok(response) => response,
        Err(error) => {
            if is_timeout_error(&error) {
                return Err(timeout_error());
            }
            return Err(provider_error());
        }
    };
    if !response.ok() {
        return Err(provider_error());
    }
    let html = response.body;
    let (mut root_post, mut replies, mut current_cursor, mut has_next_page) =
        parse_reply_scripts(&html, false);
    if replies.is_empty() || root_post.is_none() {
        let (fallback_root, fallback_replies, fallback_cursor, fallback_next) =
            parse_reply_scripts(&html, true);
        if root_post.is_none() {
            root_post = fallback_root;
        }
        if replies.is_empty() {
            replies = fallback_replies;
        }
        if current_cursor.is_none() {
            current_cursor = fallback_cursor;
        }
        if fallback_next {
            has_next_page = true;
        }
    }
    let target_post_id = root_post.as_ref().map(|root| {
        let raw = root.id.split('_').next().unwrap_or("").to_string();
        if raw.is_empty() {
            root.id.clone()
        } else {
            raw
        }
    });
    let mut target_id = target_post_id;
    if !has_next_page && target_id.is_some() {
        has_next_page = true;
    }
    let csrf_token = resolve_cookie_header(cookie)
        .and_then(|cookie| {
            cookie
                .split(';')
                .find_map(|part| part.trim().strip_prefix("csrftoken=").map(str::to_string))
        });
    let mut seen_ids: std::collections::HashSet<String> =
        replies.iter().map(|reply| reply.id.clone()).collect();

    while replies.len() < limit && has_next_page {
        let Some(post_id) = target_id.clone() else {
            break;
        };
        let variables = json!({
            "postID": post_id,
            "sort_order": "TOP",
            "after": current_cursor,
            "__relay_internal__pv__BarcelonaHasPermalinkIndentationrelayprovider": false,
            "__relay_internal__pv__BarcelonaIsLoggedInrelayprovider": true,
            "__relay_internal__pv__BarcelonaShouldShowFediverseM1Featuresrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasPodcastV2Consumptionrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasPodcastV2Productionrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasCommunityPermalinkPivotsrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasInsightsPermalinkUFIrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasDearAlgoConsumptionrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasMetaAiContentAttachmentsrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasEventBadgerelayprovider": false,
            "__relay_internal__pv__BarcelonaGenAIRepliesEnabledrelayprovider": false,
            "__relay_internal__pv__BarcelonaIsSearchDiscoveryEnabledrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasCommunitiesrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasGameScoreSharerelayprovider": true,
            "__relay_internal__pv__BarcelonaMessagesHasLiveChatMessagingrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasPublicViewCountCardrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasCommunityEmojiUpdateCardrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasCommunityEntityCardrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasScorecardCommunityrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasSportTeamAllegianceCardrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasMusicrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasNewspaperLinkStylerelayprovider": false,
            "__relay_internal__pv__BarcelonaHasMessagingrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasPodcastTranscriptConsumptionrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasTappableElementsConsumptionrelayprovider": false,
            "__relay_internal__pv__BarcelonaShouldFulfillLightboxQueryrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasViewerRepliedrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasPrivateRepliesDeprecationrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasGhostPostEmojiActivationrelayprovider": false,
            "__relay_internal__pv__BarcelonaOptionalCookiesEnabledrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasDearAlgoWebProductionrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasWebFaviconsrelayprovider": false,
            "__relay_internal__pv__BarcelonaIsCrawlerrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasCommunityTopContributorsrelayprovider": false,
            "__relay_internal__pv__BarcelonaCanSeeSponsoredContentrelayprovider": false,
            "__relay_internal__pv__BarcelonaShouldShowFediverseM075Featuresrelayprovider": true,
            "__relay_internal__pv__BarcelonaIsInternalUserrelayprovider": false,
            "__relay_internal__pv__BarcelonaHasPostAuthorNotifControlsrelayprovider": true,
            "__relay_internal__pv__BarcelonaHasInsightsPermalinkCTArelayprovider": false,
            "__relay_internal__pv__BarcelonaHasCommunityNoteWriteEntrypointrelayprovider": false,
        });
        let variables_text = variables.to_string();
        let body = threads::form_encode(&[
            ("lsd", "AVr_8k8q6l8"),
            ("doc_id", REPLIES_DOC_ID),
            ("variables", &variables_text),
        ]);
        let mut headers_store = default_headers(cookie);
        headers_store.retain(|(name, _)| *name != "Accept");
        headers_store.push((
            "Content-Type",
            "application/x-www-form-urlencoded".to_string(),
        ));
        headers_store.push((
            "X-FB-Friendly-Name",
            "BarcelonaPostPageDirectQuery".to_string(),
        ));
        if let Some(token) = &csrf_token {
            headers_store.push(("X-CSRFToken", token.clone()));
        }
        let Ok(timeout) = remaining_timeout(deadline, 20_000) else {
            return Err(timeout_error());
        };
        let header_refs: Vec<(&str, &str)> = headers_store
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect();
        let response = match http_client::request_with_timeout(
            Method::Post,
            THREADS_GRAPHQL_ENDPOINT,
            &header_refs,
            Some(body),
            Some(timeout),
        )
        .await
        {
            Ok(response) => response,
            Err(error) => {
                if is_timeout_error(&error) {
                    return Err(timeout_error());
                }
                break;
            }
        };
        if !response.ok() {
            break;
        }
        let Some(payload) = response.json() else {
            break;
        };
        let Some(page_data) = payload
            .get("data")
            .and_then(|data| data.get("data"))
            .filter(|data| data.get("edges").and_then(Value::as_array).is_some())
        else {
            break;
        };
        let edges = page_data
            .get("edges")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if edges.is_empty() {
            break;
        }
        let prev_count = replies.len();
        for edge in &edges {
            process_reply_edge(
                edge,
                &mut root_post,
                &mut target_id,
                &mut replies,
                &mut seen_ids,
            );
        }
        let page_info = page_data.get("page_info");
        current_cursor = page_info
            .and_then(|info| info.get("end_cursor"))
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        has_next_page = page_info
            .and_then(|info| info.get("has_next_page"))
            .map(|value| value_bool(Some(value)))
            .unwrap_or(false);
        if replies.len() == prev_count || current_cursor.is_none() {
            break;
        }
        if has_next_page && current_cursor.is_some() && replies.len() < limit {
            http_client::sleep_ms(200).await;
        }
    }

    let results: Vec<Value> = replies
        .iter()
        .take(limit)
        .map(ReplyRecord::to_json)
        .collect();
    Ok(json!({
        "status": "ok",
        "rootPost": root_post.map(|root| root.to_json()),
        "count": results.len(),
        "replies": results,
    }))
}

// ---------------------------------------------------------------------------
// Connector normalization and checks
// ---------------------------------------------------------------------------

fn optional_string(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn safe_http_url(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    let parsed = Url::parse(text).ok()?;
    if parsed.scheme() == "https" || parsed.scheme() == "http" {
        Some(parsed.to_string())
    } else {
        None
    }
}

fn extract_external_id(row: &Map<String, Value>) -> Option<String> {
    let raw = row.get("id").or_else(|| row.get("code"));
    value_id_string(raw)
}

fn extract_content(row: &Map<String, Value>) -> Option<String> {
    let caption = optional_string(row.get("caption"));
    caption.or_else(|| optional_string(row.get("text")))
}

fn extract_author(row: &Map<String, Value>) -> Option<String> {
    let mut candidates: Vec<Option<&Value>> = Vec::new();
    if let Some(user) = row.get("user").and_then(Value::as_object) {
        candidates.push(user.get("username"));
    }
    if let Some(author) = row.get("author").and_then(Value::as_object) {
        candidates.push(author.get("username"));
    }
    candidates.push(row.get("username"));
    for candidate in candidates {
        if let Some(value) = optional_string(candidate) {
            return Some(value);
        }
    }
    None
}

fn extract_published_at(row: &Map<String, Value>) -> Option<String> {
    if let Some(unix) = row.get("taken_at").and_then(Value::as_f64) {
        if unix.is_finite() && unix > 0.0 {
            return Some(date_iso_from_ms(unix * 1000.0));
        }
    }
    let raw = row.get("published_at").or_else(|| row.get("timestamp"));
    match raw {
        Some(Value::String(text)) => {
            if !text.trim().is_empty() {
                if let Some(ms) = http_client::parse_time_ms(text) {
                    return Some(date_iso_from_ms(ms));
                }
            }
        }
        Some(Value::Number(number)) => {
            let value = number.as_f64()?;
            if value.is_finite() && value > 0.0 {
                let ms = if value > 10_000_000_000.0 {
                    value
                } else {
                    value * 1000.0
                };
                return Some(date_iso_from_ms(ms));
            }
        }
        _ => {}
    }
    None
}

fn is_package_fallback_timestamp(published_at: &str, retrieved_at: &str) -> bool {
    let Some(published_ms) = http_client::parse_time_ms(published_at) else {
        return false;
    };
    let Some(retrieved_ms) = http_client::parse_time_ms(retrieved_at) else {
        return false;
    };
    published_ms >= retrieved_ms - 5_000.0
        && published_ms <= retrieved_ms + PACKAGE_FALLBACK_WINDOW_MS
}

pub fn normalize_ckelepel_results(
    raw: &Value,
    retrieved_at: &str,
) -> Result<(Vec<ConnectorPost>, Vec<ConnectorDiagnostic>), ConnectorError> {
    let Some(object) = raw.as_object() else {
        return Err(ConnectorError::new(
            "invalid_response",
            "Live Threads search returned an unexpected response.",
        ));
    };
    if let Some(status) = object.get("status").and_then(Value::as_str) {
        if status != "ok" {
            return Err(ConnectorError::new(
                "provider_error",
                "Live Threads search could not complete the search.",
            ));
        }
    }
    let Some(results) = object.get("results").and_then(Value::as_array) else {
        return Err(ConnectorError::new(
            "invalid_response",
            "Live Threads search returned an unexpected response.",
        ));
    };
    let mut posts = Vec::new();
    let mut diagnostics = Vec::new();
    for (index, value) in results.iter().enumerate() {
        let Some(row) = value.as_object() else {
            diagnostics.push(ConnectorDiagnostic {
                code: "malformed_record".to_string(),
                message: "Skipped a record that was not an object.".to_string(),
                index: Some(index as i64),
            });
            continue;
        };
        let Some(external_post_id) = extract_external_id(row) else {
            diagnostics.push(ConnectorDiagnostic {
                code: "malformed_record".to_string(),
                message: "Skipped a record missing a required id or post text.".to_string(),
                index: Some(index as i64),
            });
            continue;
        };
        let Some(content) = extract_content(row) else {
            diagnostics.push(ConnectorDiagnostic {
                code: "malformed_record".to_string(),
                message: "Skipped a record missing a required id or post text.".to_string(),
                index: Some(index as i64),
            });
            continue;
        };
        let raw_published_at = extract_published_at(row);
        let published_at = raw_published_at.filter(|value| {
            !is_package_fallback_timestamp(value, retrieved_at)
        });
        let permalink = safe_http_url(row.get("url"))
            .or_else(|| safe_http_url(row.get("permalink")));
        let mut post = ConnectorPost::new(external_post_id, content, retrieved_at.to_string());
        post.author_identifier = extract_author(row);
        post.permalink = permalink;
        post.published_at = published_at;
        post.engagement = row.get("metrics").cloned().or_else(|| {
            let mut engagement = Map::new();
            for key in ["like_count", "reply_count", "repost_count", "quote_count"] {
                if let Some(value) = row.get(key) {
                    engagement.insert(key.to_string(), value.clone());
                }
            }
            if engagement.is_empty() {
                None
            } else {
                Some(Value::Object(engagement))
            }
        });
        posts.push(post);
    }
    Ok((posts, diagnostics))
}

#[derive(Debug, Clone)]
pub struct CkelepelReply {
    pub id: String,
    pub username: Option<String>,
    pub user_id: Option<String>,
    pub text: Option<String>,
}

fn normalize_reply_user_id(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(Value::Number(number)) => Some(number.to_string()),
        _ => None,
    }
}

fn normalize_reply_username(value: Option<&str>) -> String {
    value
        .unwrap_or("")
        .trim()
        .trim_start_matches('@')
        .to_lowercase()
}

pub fn normalize_ckelepel_replies(raw: &Value) -> Result<Vec<CkelepelReply>, ConnectorError> {
    let Some(object) = raw.as_object() else {
        return Err(ConnectorError::new(
            "invalid_response",
            "Live Threads returned an unexpected replies response.",
        ));
    };
    if let Some(status) = object.get("status").and_then(Value::as_str) {
        if status != "ok" {
            return Err(ConnectorError::new(
                "provider_error",
                "Live Threads could not load this post's replies.",
            ));
        }
    }
    let Some(rows) = object.get("replies").and_then(Value::as_array) else {
        return Err(ConnectorError::new(
            "invalid_response",
            "Live Threads returned an unexpected replies response.",
        ));
    };
    let mut replies = Vec::new();
    for value in rows {
        let Some(row) = value.as_object() else {
            continue;
        };
        let Some(id) = extract_external_id(row) else {
            continue;
        };
        replies.push(CkelepelReply {
            id,
            username: optional_string(row.get("username")),
            user_id: normalize_reply_user_id(row.get("user_id")),
            text: optional_string(row.get("text")),
        });
    }
    Ok(replies)
}

pub async fn check_ckelepel_post_for_own_reply(
    gate: &CkelepelGate,
    permalink: &str,
    username: Option<&str>,
    user_id: Option<&str>,
    cookie: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<bool, ConnectorError> {
    if gate.reason != CkelepelGateReason::Enabled {
        return Err(ConnectorError::new(
            "disabled",
            "Live Threads reply verification is currently unavailable.",
        ));
    }
    let timeout = timeout_ms.unwrap_or(12_000).max(1_000);
    let raw = package_get_post_replies(permalink.trim(), 50, cookie, timeout, None).await?;
    let replies = normalize_ckelepel_replies(&raw)?;
    let target_username = normalize_reply_username(username);
    let target_user_id = user_id.unwrap_or("").trim().to_string();
    let has_own_reply = replies.iter().any(|reply| {
        if !target_user_id.is_empty()
            && reply.user_id.as_deref() == Some(target_user_id.as_str())
        {
            return true;
        }
        !target_username.is_empty()
            && normalize_reply_username(reply.username.as_deref()) == target_username
    });
    Ok(has_own_reply)
}

// ---------------------------------------------------------------------------
// Query terms / WIB date filters
// ---------------------------------------------------------------------------

fn query_stop_words() -> &'static [&'static str] {
    &[
        "a", "an", "the", "and", "or", "for", "to", "of", "in", "on", "at", "with", "by",
        "from", "is", "are", "be", "this", "that", "these", "those", "need", "needs", "needed",
        "looking", "look", "want", "wants", "searching", "search", "hire", "hiring", "help",
        "please", "someone", "anyone", "people", "recommendation", "recommendations", "recommend",
        "rekomendasi", "rekomen", "saran", "jasa", "service", "services", "layanan", "pembuatan",
        "bikin", "buat", "membuat", "dibuat", "dibuatkan", "bikinin", "bikinkan", "buatin",
        "buatkan", "butuh", "membutuhkan", "perlu", "mencari", "cari", "ingin", "mau", "pengen",
        "pingin", "untuk", "dengan", "dan", "atau", "yang", "di", "ke", "dari", "ini", "itu",
        "para", "saya", "aku", "kami", "kita", "kamu", "anda", "professional", "profesional",
        "murah", "terbaik", "best", "custom", "simple", "simpel", "company", "bisnis", "business",
        "usaha", "online", "digital", "solution", "solutions", "solusi", "agency", "agensi",
    ]
}

fn tokenize_query_raw_words(text: &str) -> Vec<String> {
    let normalized = text.to_lowercase();
    let mut words = Vec::new();
    let mut current = String::new();
    for ch in normalized.chars() {
        if ch.is_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            words.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn query_token_alias(token: &str) -> Option<&'static str> {
    match token {
        "apps" | "application" | "applications" | "aplikasi" => Some("app"),
        "site" | "sites" | "situs" | "web" | "webpage" | "webpages" => Some("website"),
        "ecommerce" => Some("commerce"),
        "developer" | "developers" | "pengembang" | "programmer" | "programmers"
        | "pemrogram" | "dev" => Some("developer"),
        "system" | "systems" | "sistem" => Some("system"),
        "inventory" | "inventari" | "inventaris" | "inventori" | "stock" | "stocks"
        | "stok" | "persediaan" => Some("inventory"),
        "store" | "stores" | "toko" | "shop" | "shops" => Some("store"),
        "desain" | "designs" => Some("design"),
        "kafe" | "cafes" => Some("cafe"),
        "restoran" => Some("restaurant"),
        "kue" | "cake" | "cakes" => Some("bakery"),
        "kasir" | "cashier" | "point" => Some("pos"),
        _ => None,
    }
}

/// Tokenizes query text with the same bilingual phrase/token aliases as
/// `tokenizeQueryText` in `lib/connectors/query-terms.ts`.
pub(crate) fn tokenize_query_text(text: &str) -> Vec<String> {
    let raw_words = tokenize_query_raw_words(text);
    let mut words: Vec<String> = Vec::new();
    let mut index = 0usize;
    while index < raw_words.len() {
        if index + 2 < raw_words.len()
            && raw_words[index] == "point"
            && raw_words[index + 1] == "of"
            && raw_words[index + 2] == "sale"
        {
            words.push("pos".to_string());
            index += 3;
            continue;
        }
        if index + 1 < raw_words.len() {
            let first = raw_words[index].as_str();
            let second = raw_words[index + 1].as_str();
            if first == "web" && (second == "app" || second == "apps") {
                words.push("website".to_string());
                words.push("app".to_string());
                index += 2;
                continue;
            }
            if first == "web" && (second == "site" || second == "sites") {
                words.push("website".to_string());
                index += 2;
                continue;
            }
            if first == "situs" && second == "web" {
                words.push("website".to_string());
                index += 2;
                continue;
            }
            if (first == "online" && second == "store")
                || (first == "toko" && second == "online")
            {
                words.push("commerce".to_string());
                index += 2;
                continue;
            }
        }
        let word = raw_words[index].as_str();
        if word == "webapp" || word == "webapps" {
            words.push("website".to_string());
            words.push("app".to_string());
            index += 1;
            continue;
        }
        words.push(word.to_string());
        index += 1;
    }
    words
        .into_iter()
        .map(|raw| {
            if let Some(direct) = query_token_alias(&raw) {
                return direct.to_string();
            }
            let stemmed = if raw.chars().count() > 3
                && raw.ends_with('s')
                && !raw.ends_with("ss")
            {
                raw[..raw.len() - 1].to_string()
            } else {
                raw
            };
            query_token_alias(&stemmed)
                .map(str::to_string)
                .unwrap_or(stemmed)
        })
        .collect()
}

fn keyword_terms(keyword: &str) -> Vec<String> {
    let stop_words = query_stop_words();
    let mut seen = std::collections::HashSet::new();
    let all: Vec<String> = tokenize_query_text(keyword)
        .into_iter()
        .filter(|token| token.chars().count() >= 2 && seen.insert(token.clone()))
        .collect();
    let specific: Vec<String> = all
        .iter()
        .filter(|token| !stop_words.contains(&token.as_str()))
        .cloned()
        .collect();
    if specific.is_empty() {
        all
    } else {
        specific
    }
}

/// Scores how strongly content matches keyword phrases, mirroring
/// `scoreQueryRelevance` in `lib/connectors/query-terms.ts`.
pub(crate) fn score_query_relevance(content: &str, keywords: &[String]) -> f64 {
    if keywords.is_empty() {
        return 0.0;
    }
    let tokens: std::collections::HashSet<String> =
        tokenize_query_text(content).into_iter().collect();
    let mut matched_queries = 0usize;
    let mut best_coverage = 0.0f64;
    for keyword in keywords {
        let terms = keyword_terms(keyword);
        if terms.is_empty() {
            continue;
        }
        let matched = terms
            .iter()
            .filter(|term| tokens.contains(*term))
            .count();
        let required = if terms.len() <= 2 { terms.len() } else { 2 };
        if matched >= required {
            matched_queries += 1;
            let coverage = matched as f64 / terms.len() as f64;
            if coverage > best_coverage {
                best_coverage = coverage;
            }
        }
    }
    if matched_queries == 0 {
        0.0
    } else {
        matched_queries as f64 + best_coverage
    }
}

pub(crate) fn matches_query_keywords(content: &str, keywords: &[String]) -> bool {
    keywords.is_empty() || score_query_relevance(content, keywords) > 0.0
}

fn wib_date_string(ms: f64) -> String {
    crate::api::wib_date_string_from_ms(ms)
}

pub fn is_within_wib_date_range(
    published_at: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> bool {
    if date_from.is_none() && date_to.is_none() {
        return true;
    }
    let Some(published_at) = published_at else {
        return false;
    };
    let Some(ms) = http_client::parse_time_ms(published_at) else {
        return false;
    };
    let day = wib_date_string(ms);
    if let Some(from) = date_from {
        if day.as_str() < from {
            return false;
        }
    }
    if let Some(to) = date_to {
        if day.as_str() > to {
            return false;
        }
    }
    true
}

pub(crate) fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let Ok(year) = value[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<i64>() else {
        return false;
    };
    let Ok(day) = value[8..10].parse::<i64>() else {
        return false;
    };
    let Ok(month_u32) = u32::try_from(month) else {
        return false;
    };
    let Ok(day_u32) = u32::try_from(day) else {
        return false;
    };
    chrono::NaiveDate::from_ymd_opt(year, month_u32, day_u32)
        .map(|date| date.format("%Y-%m-%d").to_string() == value)
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// CkelepelThreadsConnector::search
// ---------------------------------------------------------------------------

fn parse_cursor_offset(cursor: &str) -> Result<i64, ConnectorError> {
    let trimmed = cursor.trim();
    if trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search pagination is invalid.",
        ));
    }
    // JS safe integer range: 2^53 - 1.
    let value: i64 = trimmed.parse().map_err(|_| {
        ConnectorError::new("invalid_request", "Search pagination is invalid.")
    })?;
    if value > 9_007_199_254_740_991i64 {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search pagination is invalid.",
        ));
    }
    Ok(value)
}

pub async fn ckelepel_search(
    gate: &CkelepelGate,
    max_keywords: i64,
    keywords: &[String],
    limit: i64,
    cursor: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
    language: Option<&str>,
    cookie: Option<&str>,
    deadline_at: Option<f64>,
) -> Result<ConnectorSearchResult, ConnectorError> {
    if gate.reason == CkelepelGateReason::Disabled {
        return Err(ConnectorError::new(
            "disabled",
            "Live Threads search is currently unavailable.",
        ));
    }
    if gate.reason != CkelepelGateReason::Enabled {
        return Err(ConnectorError::new(
            "not_authorized",
            "Live Threads search is not available right now.",
        ));
    }
    let cleaned_keywords: Vec<String> = keywords
        .iter()
        .map(|keyword| keyword.trim().to_string())
        .filter(|keyword| !keyword.is_empty())
        .collect();
    if cleaned_keywords.is_empty()
        || cleaned_keywords.len() as i64 > max_keywords
        || cleaned_keywords
            .iter()
            .any(|keyword| keyword.chars().count() < 2 || keyword.chars().count() > 100)
    {
        return Err(ConnectorError::new(
            "invalid_request",
            "Search keywords are invalid.",
        ));
    }
    if !(1..=MAX_SEARCH_CANDIDATE_LIMIT).contains(&limit) {
        return Err(ConnectorError::new(
            "invalid_request",
            "Result limit is invalid.",
        ));
    }
    let mut cursor_offset = 0i64;
    if let Some(cursor) = cursor {
        cursor_offset = parse_cursor_offset(cursor)?;
        if !(0..MAX_SEARCH_CANDIDATE_LIMIT).contains(&cursor_offset) {
            return Err(ConnectorError::new(
                "invalid_request",
                "Search pagination is out of range.",
            ));
        }
    }
    if date_from.map(|value| !is_valid_iso_date(value)).unwrap_or(false)
        || date_to.map(|value| !is_valid_iso_date(value)).unwrap_or(false)
        || matches!((date_from, date_to), (Some(from), Some(to)) if from > to)
    {
        return Err(ConnectorError::new(
            "invalid_request",
            "Date range is invalid.",
        ));
    }
    if let Some(language) = language {
        if !post_language::is_search_post_language(language) {
            return Err(ConnectorError::new(
                "invalid_request",
                "Language filter is invalid.",
            ));
        }
    }

    let retrieved_at = now_iso();
    let has_date_filter = date_from.is_some() || date_to.is_some();
    let has_language_filter = language
        .map(|value| !value.is_empty() && value != "all")
        .unwrap_or(false);
    let local_filter_extra = if has_date_filter || has_language_filter {
        limit.max(limit * 3)
    } else {
        limit
    };
    let fetch_limit = MAX_SEARCH_CANDIDATE_LIMIT
        .min((cursor_offset + limit).max(cursor_offset + local_filter_extra));
    let timeout_ms = 30_000u64;
    let deadline = deadline_at
        .map(|given| (now_ms() + timeout_ms as f64).min(given))
        .unwrap_or_else(|| now_ms() + timeout_ms as f64);

    let invoke_search = |strict: bool, cookie: Option<&str>| {
        let keywords = cleaned_keywords.clone();
        let cookie = cookie.map(str::to_string);
        async move {
            if now_ms() >= deadline {
                return Err(ConnectorError::new(
                    "timeout",
                    "Live Threads search took too long to respond. Please try again.",
                ));
            }
            match package_search_threads(
                &keywords,
                fetch_limit as usize,
                strict,
                true,
                cookie.as_deref(),
                timeout_ms,
                Some(deadline),
            )
            .await
            {
                Ok(raw) => Ok(raw),
                Err(error) if matches!(error.code.as_str(), "timeout" | "token_expired") => {
                    Err(error)
                }
                Err(_) => Err(ConnectorError::new(
                    "provider_error",
                    "Live Threads search could not complete the search.",
                )),
            }
        }
    };

    let mut diagnostics: Vec<ConnectorDiagnostic> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    // Single-pass crawl with strict=false ranks exact phrase matches first while
    // keeping broader matches from the same HTTP crawl, avoiding a duplicate
    // 20-second sequential re-fetch of the exact same URLs. Local per-phrase
    // validation (`matches_query_keywords`) still filters the merged pool below.
    let raw = match invoke_search(false, cookie).await {
        Ok(raw) => raw,
        Err(error) if error.code == "token_expired" && cookie.is_some() => {
            notes.push(
                "Your saved Threads session cookie was rejected; public Threads search ran without it. Save a fresh cookie in Settings to include home-feed and Threads Communities posts."
                    .to_string(),
            );
            invoke_search(false, None).await?
        }
        Err(error) => return Err(error),
    };
    let (combined_posts, diags) = normalize_ckelepel_results(&raw, &retrieved_at)?;
    diagnostics.extend(diags);

    let (deduped, duplicates) = threads::dedupe_connector_posts(combined_posts);
    if duplicates > 0 {
        diagnostics.push(ConnectorDiagnostic {
            code: "duplicate_record".to_string(),
            message: format!(
                "Merged {duplicates} duplicate record{}.",
                if duplicates == 1 { "" } else { "s" }
            ),
            index: None,
        });
    }
    let date_filtered: Vec<ConnectorPost> = deduped
        .into_iter()
        .filter(|post| {
            is_within_wib_date_range(post.published_at.as_deref(), date_from, date_to)
        })
        .collect();
    let language_filtered: Vec<ConnectorPost> = date_filtered
        .into_iter()
        .filter(|post| post_language::matches_post_language(&post.content, language))
        .filter(|post| matches_query_keywords(&post.content, &cleaned_keywords))
        .collect();
    let total = language_filtered.len() as i64;
    let start = cursor_offset as usize;
    let end = ((cursor_offset + limit) as usize).min(language_filtered.len());
    let posts: Vec<ConnectorPost> = if start < language_filtered.len() {
        language_filtered[start..end].to_vec()
    } else {
        Vec::new()
    };
    let has_more = total > cursor_offset + posts.len() as i64;
    if posts.is_empty() {
        notes.push(
            if has_language_filter {
                "No matching posts were found in the selected language. Try another language or broader keywords."
            } else if has_date_filter {
                "No matching posts were found in the selected date range. Try a wider range or broader keywords."
            } else {
                "No matching posts were found. Try broader keywords."
            }
            .to_string(),
        );
    }
    if diagnostics.len() > 20 {
        diagnostics.truncate(20);
    }
    Ok(ConnectorSearchResult {
        posts,
        has_more,
        next_cursor: if has_more {
            Some((cursor_offset + (end.saturating_sub(start)) as i64).to_string())
        } else {
            None
        },
        note: if notes.is_empty() {
            None
        } else {
            Some(notes.join(" "))
        },
        diagnostics,
    })
}
