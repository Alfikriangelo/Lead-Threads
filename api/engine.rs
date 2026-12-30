//! Vercel Rust Function entrypoint for the shared Lead Threads engine.
//!
//! All `/api/*` traffic is routed here (directly in local dev, or through the
//! Next.js `/api/:path*` -> `/api/engine` rewrite in production). The original
//! API path is passed as `__engine_path` (or an `x-engine-path` header) so the
//! existing router can keep its absolute `/api/...` paths.

use http_body_util::BodyExt;
use hyper::header::{HeaderName, HeaderValue};
use hyper::StatusCode;
use serde_json::json;
use vercel_runtime::{run, service_fn, Error, Request, Response, ResponseBody};

fn normalize_api_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "/".to_string();
    }
    let with_slash = if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    };
    if with_slash.starts_with("/api/") || with_slash == "/api" {
        with_slash
    } else {
        format!("/api{with_slash}")
    }
}

fn error_response(status: u16, code: &str, message: &str) -> Response<ResponseBody> {
    let body = json!({
        "success": false,
        "error": {
            "code": code,
            "message": message,
        }
    });
    Response::builder()
        .status(StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR))
        .header("content-type", "application/json; charset=utf-8")
        .body(ResponseBody::from(body))
        .unwrap_or_else(|_| {
            Response::new(ResponseBody::from("{\"success\":false}"))
        })
}

async fn handler(req: Request) -> Result<Response<ResponseBody>, Error> {
    let (parts, body) = req.into_parts();
    let body_bytes = match body.collect().await {
        Ok(collected) => collected.to_bytes().to_vec(),
        Err(error) => {
            return Ok(error_response(
                400,
                "INVALID_BODY",
                &format!("Could not read request body: {error}"),
            ));
        }
    };

    let raw_path = parts.uri.path().to_string();
    let raw_query = parts.uri.query().unwrap_or("").to_string();

    let mut headers = runtime::Headers::new();
    for (name, value) in parts.headers.iter() {
        let value = value.to_str().unwrap_or("");
        let _ = headers.append(name.as_str(), value);
    }

    let mut original_path = raw_path.clone();
    let mut forwarded_query_pairs: Vec<(String, String)> = Vec::new();
    let mut explicit_path = parts
        .headers
        .get("x-engine-path")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);

    if !raw_query.is_empty() {
        for (key, value) in url::form_urlencoded::parse(raw_query.as_bytes()) {
            if key == "__engine_path" {
                if explicit_path.is_none() {
                    explicit_path = Some(value.into_owned());
                }
            } else {
                forwarded_query_pairs.push((key.into_owned(), value.into_owned()));
            }
        }
    }

    if let Some(path) = explicit_path {
        original_path = normalize_api_path(&path);
    }

    let forwarded_query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(forwarded_query_pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .finish();

    let host = headers
        .get("x-forwarded-host")
        .ok()
        .flatten()
        .or_else(|| headers.get("host").ok().flatten())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "localhost".to_string());
    let scheme = headers
        .get("x-forwarded-proto")
        .ok()
        .flatten()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "https".to_string());
    let query_suffix = if forwarded_query.is_empty() {
        String::new()
    } else {
        format!("?{forwarded_query}")
    };
    let url = format!("{scheme}://{host}{original_path}{query_suffix}");

    let runtime_request =
        match runtime::Request::from_parts(parts.method.as_str(), &url, headers, body_bytes) {
            Ok(request) => request,
            Err(error) => {
                return Ok(error_response(
                    400,
                    "INVALID_REQUEST",
                    &format!("Could not build request URL: {error}"),
                ));
            }
        };

    let env = runtime::Env::from_env();
    match lead_threads_worker::handle_request(runtime_request, env).await {
        Ok(response) => {
            let (status, response_headers, response_body) = response.into_parts();
            let mut builder = Response::builder()
                .status(StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR));
            for (name, value) in response_headers.entries() {
                if let (Ok(name), Ok(value)) = (
                    HeaderName::from_bytes(name.as_bytes()),
                    HeaderValue::from_str(value),
                ) {
                    builder = builder.header(name, value);
                }
            }
            Ok(builder
                .body(ResponseBody::from(response_body))
                .unwrap_or_else(|_| {
                    error_response(500, "INTERNAL_ERROR", "Could not encode response.")
                }))
        }
        Err(error) => {
            eprintln!("[engine] request failed: {error}");
            Ok(error_response(
                500,
                "INTERNAL_ERROR",
                "Something went wrong. Please try again.",
            ))
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    let service = service_fn(handler);
    run(service).await
}
