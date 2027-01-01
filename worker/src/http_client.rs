use std::sync::OnceLock;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};
use serde_json::Value;
use worker::*;

pub struct HttpResponse {
    pub status: u16,
    pub body: String,
    pub retry_after: Option<String>,
    /// Provider rate-limit headers (lowercased name, raw value) such as
    /// x-ratelimit-remaining-tokens. Used for adaptive pacing and 429
    /// diagnostics.
    pub rate_limit_headers: Vec<(String, String)>,
}

pub struct HttpResponseBytes {
    pub status: u16,
    pub body: Vec<u8>,
}

impl HttpResponseBytes {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

impl HttpResponse {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json(&self) -> Option<Value> {
        serde_json::from_str(&self.body).ok()
    }
}

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = HTTP_CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .build()
        .map_err(|error| error.to_string())?;
    let _ = HTTP_CLIENT.set(client);
    HTTP_CLIENT
        .get()
        .ok_or_else(|| "HTTP client initialization failed".to_string())
}

/// Minimal outbound HTTP helper backed by reqwest. Mirrors the no-store fetch
/// used by the previous Worker and the Next.js server code.
pub async fn request(
    method: Method,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
) -> Result<HttpResponse, String> {
    request_with_timeout(method, url, headers, body, None).await
}

/// Outbound request with an optional timeout. When the timeout fires the
/// request is aborted and an `Err("timeout")` is returned so callers can map it
/// to the same timeout errors as `AbortSignal.timeout` in the Next.js code.
pub async fn request_with_timeout(
    method: Method,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
    timeout_ms: Option<u32>,
) -> Result<HttpResponse, String> {
    let reqwest_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|error| error.to_string())?;
    let mut builder = http_client()?.request(reqwest_method, url);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    if let Some(body) = body {
        builder = builder.body(body);
    }
    if let Some(ms) = timeout_ms {
        builder = builder.timeout(Duration::from_millis(
            ms.clamp(1, i32::MAX as u32) as u64,
        ));
    }
    let response = builder.send().await.map_err(|error| {
        if error.is_timeout() {
            "timeout".to_string()
        } else if error.is_redirect() {
            "redirect_loop".to_string()
        } else {
            error.to_string()
        }
    })?;
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get("retry-after")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_string());
    let rate_limit_headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            let name = name.as_str().to_ascii_lowercase();
            if !name.starts_with("x-ratelimit") {
                return None;
            }
            let value = value.to_str().ok()?.to_string();
            Some((name, value))
        })
        .collect();
    let body = response.text().await.map_err(|error| {
        if error.is_timeout() {
            "timeout".to_string()
        } else {
            error.to_string()
        }
    })?;
    Ok(HttpResponse {
        status,
        body,
        retry_after,
        rate_limit_headers,
    })
}

/// Binary-body/binary-response variant for uploads such as images.
pub async fn request_bytes_with_timeout(
    method: Method,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<Vec<u8>>,
    timeout_ms: Option<u32>,
) -> Result<HttpResponseBytes, String> {
    let reqwest_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|error| error.to_string())?;
    let mut builder = http_client()?.request(reqwest_method, url);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    if let Some(body) = body {
        builder = builder.body(body);
    }
    if let Some(ms) = timeout_ms {
        builder = builder.timeout(Duration::from_millis(
            ms.clamp(1, i32::MAX as u32) as u64,
        ));
    }
    let response = builder.send().await.map_err(|error| {
        if error.is_timeout() {
            "timeout".to_string()
        } else {
            error.to_string()
        }
    })?;
    let status = response.status().as_u16();
    let body = response.bytes().await.map_err(|error| {
        if error.is_timeout() {
            "timeout".to_string()
        } else {
            error.to_string()
        }
    })?;
    Ok(HttpResponseBytes { status, body: body.to_vec() })
}

pub async fn sleep_ms(ms: u64) {
    worker::Delay::from(std::time::Duration::from_millis(ms)).await;
}

pub async fn get_json(
    url: &str,
    headers: &[(&str, &str)],
) -> Result<HttpResponse, String> {
    request(Method::Get, url, headers, None).await
}

pub async fn post_json(
    url: &str,
    headers: &[(&str, &str)],
    body: &Value,
) -> Result<HttpResponse, String> {
    let encoded = serde_json::to_string(body).map_err(|error| error.to_string())?;
    request(Method::Post, url, headers, Some(encoded)).await
}

pub async fn post_form(
    url: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Result<HttpResponse, String> {
    request(Method::Post, url, headers, Some(body.to_string())).await
}

pub async fn delete(url: &str, headers: &[(&str, &str)]) -> Result<HttpResponse, String> {
    request(Method::Delete, url, headers, None).await
}

/// Parses the timestamp formats accepted by the API and search connectors into
/// epoch milliseconds.
pub fn parse_time_ms(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(parsed.timestamp_millis() as f64);
    }
    if let Ok(parsed) = DateTime::parse_from_rfc2822(trimmed) {
        return Some(parsed.timestamp_millis() as f64);
    }
    for format in [
        "%Y-%m-%dT%H:%M:%S%.f%:z",
        "%Y-%m-%d %H:%M:%S%.f%:z",
        "%Y-%m-%dT%H:%M:%S%.f%z",
        "%Y-%m-%d %H:%M:%S%.f%z",
    ] {
        if let Ok(parsed) = DateTime::parse_from_str(trimmed, format) {
            return Some(parsed.timestamp_millis() as f64);
        }
    }
    for format in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
        "%Y/%m/%d %H:%M:%S%.f",
        "%Y/%m/%d %H:%M",
    ] {
        if let Ok(parsed) = NaiveDateTime::parse_from_str(trimmed, format) {
            return Some(Utc.from_utc_datetime(&parsed).timestamp_millis() as f64);
        }
    }
    for format in ["%Y-%m-%d", "%Y/%m/%d"] {
        if let Ok(parsed) = NaiveDate::parse_from_str(trimmed, format) {
            return parsed
                .and_hms_opt(0, 0, 0)
                .map(|naive| Utc.from_utc_datetime(&naive).timestamp_millis() as f64);
        }
    }
    None
}
