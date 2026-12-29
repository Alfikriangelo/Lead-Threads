use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

pub struct HttpResponse {
    pub status: u16,
    pub body: String,
    pub retry_after: Option<String>,
}

impl HttpResponse {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json(&self) -> Option<Value> {
        serde_json::from_str(&self.body).ok()
    }
}

/// Minimal outbound HTTP helper built on the Workers `fetch` global. Mirrors
/// `fetch(url, { cache: "no-store" })` used by the Next.js server code.
pub async fn request(
    method: Method,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
) -> Result<HttpResponse, String> {
    request_with_timeout(method, url, headers, body, None).await
}

/// Outbound fetch with an optional timeout. When the timeout fires the fetch
/// is aborted and an `Err("timeout")` is returned so callers can map it to the
/// same timeout errors as `AbortSignal.timeout` in the Next.js code.
pub async fn request_with_timeout(
    method: Method,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
    timeout_ms: Option<u32>,
) -> Result<HttpResponse, String> {
    let mut init = RequestInit::new();
    init.with_method(method.clone());
    init.with_cache(CacheMode::NoStore);
    if !headers.is_empty() {
        let map = Headers::new();
        for (name, value) in headers {
            map.set(name, value).map_err(|error| error.to_string())?;
        }
        init.with_headers(map);
    }
    if let Some(body) = body {
        init.with_body(Some(JsValue::from_str(&body)));
    }
    let request = Request::new_with_init(url, &init).map_err(|error| error.to_string())?;
    let signal = timeout_ms.map(|ms| {
        worker::AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(
            ms.clamp(1, i32::MAX as u32),
        ))
    });
    let mut response = match &signal {
        Some(signal) => Fetch::Request(request)
            .send_with_signal(signal)
            .await
            .map_err(|error| {
                if signal.aborted() {
                    "timeout".to_string()
                } else {
                    error.to_string()
                }
            })?,
        None => Fetch::Request(request)
            .send()
            .await
            .map_err(|error| error.to_string())?,
    };
    let status = response.status_code();
    let retry_after = response
        .headers()
        .get("retry-after")
        .ok()
        .flatten();
    let body = response.text().await.map_err(|error| error.to_string())?;
    Ok(HttpResponse {
        status,
        body,
        retry_after,
    })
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

/// Parses an ISO timestamp to epoch milliseconds using the JS Date parser so
/// all formats accepted by the original Next.js code behave identically.
pub fn parse_time_ms(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = js_sys::Date::parse(trimmed);
    if parsed.is_finite() {
        Some(parsed)
    } else {
        None
    }
}
