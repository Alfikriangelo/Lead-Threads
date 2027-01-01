//! AI image generation for content posts through Cloudflare Workers AI.
//!
//! The engine renders a draft's visual with a text-to-image model
//! (`@cf/black-forest-labs/flux-1-schnell` by default) via the Workers AI
//! REST endpoint, then stores the JPEG in a public Supabase Storage bucket so
//! the Threads publisher can attach it with `media_type=IMAGE`.

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use serde_json::{json, Value};
use worker::{Env, Method};

use crate::api::{ApiError, ApiResult};
use crate::http_client;

pub const DEFAULT_IMAGE_MODEL: &str = "@cf/black-forest-labs/flux-2-klein-4b";
pub const IMAGE_STORAGE_BUCKET: &str = "content-images";

pub struct ImageGenConfig {
    pub account_id: String,
    pub api_token: String,
    pub model: String,
}

pub fn image_gen_config(env: &Env) -> Option<ImageGenConfig> {
    let account_id = env_text(env, "CLOUDFLARE_ACCOUNT_ID")?;
    let api_token = env_text(env, "CLOUDFLARE_API_TOKEN")?;
    let model = env_text(env, "WORKERS_AI_IMAGE_MODEL")
        .unwrap_or_else(|| DEFAULT_IMAGE_MODEL.to_string());
    Some(ImageGenConfig {
        account_id,
        api_token,
        model,
    })
}

fn env_text(env: &Env, key: &str) -> Option<String> {
    env.var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Decodes the Workers AI text-to-image response. `payload` is the parsed
/// REST body: `{"result": {"image": "<base64 jpeg>"}, "success": true}`.
pub fn decode_workers_ai_image(payload: &Value) -> ApiResult<Vec<u8>> {
    let base64_image = payload
        .get("result")
        .and_then(|result| result.get("image"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::internal("Workers AI returned no image data."))?;
    BASE64_STANDARD
        .decode(base64_image)
        .map_err(|_| ApiError::internal("Workers AI returned undecodable image data."))
}

/// Maps a Workers AI failure to a user-facing API error.
pub fn image_api_error(status: u16, payload: &Value) -> ApiError {
    let message = payload
        .pointer("/errors/0/message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if status == 400 && (message.contains("NSFW") || message.contains("8007")) {
        return ApiError::conflict(
            "CONTENT_IMAGE_REJECTED",
            "The image prompt was rejected by the safety filter. Try generating the image again.",
        );
    }
    if status == 429 {
        return ApiError::conflict(
            "CONTENT_IMAGE_RATE_LIMITED",
            "The image service is rate limited. Try again in a moment.",
        );
    }
    if status == 410 {
        return ApiError::internal("The configured image model is no longer available.");
    }
    ApiError::internal("Image generation failed. Please try again.")
}

/// FLUX.2 models take `multipart/form-data` with a `prompt` field; the older
/// FLUX.1 schnell takes JSON. Build the right request body for the configured
/// model so `WORKERS_AI_IMAGE_MODEL` can be swapped freely.
fn build_image_request(config: &ImageGenConfig, prompt: &str) -> (String, String) {
    if config.model.contains("flux-2") {
        const BOUNDARY: &str = "----LeadThreadsBoundary7MA4YWxkTrZu0gW";
        let mut body = String::new();
        body.push_str(&format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\n{prompt}\r\n"
        ));
        body.push_str(&format!("--{BOUNDARY}--\r\n"));
        (
            body,
            format!("multipart/form-data; boundary={BOUNDARY}"),
        )
    } else {
        (
            json!({ "prompt": prompt, "steps": 4 }).to_string(),
            "application/json".to_string(),
        )
    }
}

/// Generates a JPEG via the Workers AI REST endpoint.
pub async fn generate_image(
    env: &Env,
    prompt: &str,
    deadline_at: Option<f64>,
) -> ApiResult<Vec<u8>> {
    let config = image_gen_config(env).ok_or_else(|| {
        ApiError::conflict(
            "CONTENT_IMAGE_NOT_CONFIGURED",
            "AI image generation is not configured yet.",
        )
    })?;
    let timeout_ms = remaining_timeout_ms(deadline_at, 55_000.0);
    let url = format!(
        "https://api.cloudflare.com/client/v4/accounts/{}/ai/run/{}",
        url_escape(&config.account_id),
        encode_path_segment(&config.model)
    );
    let (body, content_type) = build_image_request(&config, prompt);
    let authorization = format!("Bearer {}", config.api_token);
    let response = http_client::request_with_timeout(
        Method::Post,
        &url,
        &[
            ("Authorization", &authorization),
            ("Content-Type", &content_type),
            ("Accept", "application/json"),
        ],
        Some(body),
        Some(timeout_ms),
    )
    .await
    .map_err(|error| {
        if error == "timeout" {
            ApiError::conflict(
                "CONTENT_IMAGE_TIMEOUT",
                "Image generation timed out. Try again in a moment.",
            )
        } else {
            ApiError::internal("Image generation failed. Please try again.")
        }
    })?;
    let payload: Value = serde_json::from_str(&response.body)
        .unwrap_or_else(|_| Value::Null);
    if !response.ok() || payload.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(image_api_error(response.status, &payload));
    }
    decode_workers_ai_image(&payload)
}

/// Uploads the generated JPEG to the public Supabase Storage bucket and
/// returns its public URL.
pub async fn upload_to_storage(
    env: &Env,
    user_id: &str,
    post_id: &str,
    bytes: &[u8],
) -> ApiResult<String> {
    let base = env
        .var("SUPABASE_URL")
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .map_err(|_| ApiError::internal("Storage is not configured."))?;
    let key = env_var_any(env, "SUPABASE_SECRET_KEY")
        .or_else(|| env_var_any(env, "SUPABASE_SERVICE_ROLE_KEY"))
        .ok_or_else(|| ApiError::internal("Storage credentials are not configured."))?;
    ensure_storage_bucket(env, &base, &key).await?;

    let path = format!(
        "{}/{}-{}.jpg",
        url_escape(user_id),
        url_escape(post_id),
        now_ms_value()
    );
    let object_url = format!("{base}/storage/v1/object/{IMAGE_STORAGE_BUCKET}/{path}");
    let response = http_client::request_bytes_with_timeout(
        Method::Post,
        &object_url,
        &[
            ("Authorization", &format!("Bearer {key}")),
            ("Content-Type", "image/jpeg"),
            ("x-upsert", "true"),
        ],
        Some(bytes.to_vec()),
        Some(30_000),
    )
    .await
    .map_err(|_| ApiError::internal("Could not store the generated image."))?;
    if !response.ok() {
        return Err(ApiError::internal("Could not store the generated image."));
    }
    Ok(format!(
        "{base}/storage/v1/object/public/{IMAGE_STORAGE_BUCKET}/{path}"
    ))
}

async fn ensure_storage_bucket(env: &Env, base: &str, key: &str) -> ApiResult<()> {
    let bucket_url = format!("{base}/storage/v1/bucket/{IMAGE_STORAGE_BUCKET}");
    let existing = http_client::request_with_timeout(
        Method::Get,
        &bucket_url,
        &[("Authorization", &format!("Bearer {key}"))],
        None,
        Some(15_000),
    )
    .await
    .map_err(|_| ApiError::internal("Could not reach image storage."))?;
    if existing.ok() {
        return Ok(());
    }
    let create = http_client::request_with_timeout(
        Method::Post,
        &format!("{base}/storage/v1/bucket"),
        &[
            ("Authorization", &format!("Bearer {key}")),
            ("Content-Type", "application/json"),
        ],
        Some(json!({ "name": IMAGE_STORAGE_BUCKET, "public": true }).to_string()),
        Some(15_000),
    )
    .await
    .map_err(|_| ApiError::internal("Could not reach image storage."))?;
    // 400 with "Bucket already exists" is fine; anything else is a failure.
    if create.ok() || create.body.contains("already exists") {
        return Ok(());
    }
    Err(ApiError::internal("Could not prepare image storage."))
}

fn env_var_any(env: &Env, key: &str) -> Option<String> {
    env.var(key).ok().map(|value| value.trim().to_string()).filter(|v| !v.is_empty())
}

fn url_escape(value: &str) -> String {
    let mut escaped = String::new();
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                escaped.push(*byte as char)
            }
            _ => escaped.push_str(&format!("%{byte:02X}")),
        }
    }
    escaped
}

fn encode_path_segment(value: &str) -> String {
    // Workers AI model names contain "@" and "/" — REST accepts the literal
    // model path with "/" but "@" must be encoded.
    value.replace('@', "%40")
}

fn remaining_timeout_ms(deadline_at: Option<f64>, cap_ms: f64) -> u32 {
    let remaining = deadline_at
        .map(|deadline| deadline - now_ms_value())
        .unwrap_or(cap_ms);
    remaining.clamp(1_000.0, cap_ms) as u32
}

fn now_ms_value() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decodes_workers_ai_image_payload() {
        let encoded = BASE64_STANDARD.encode(b"jpeg-bytes");
        let payload = json!({ "success": true, "result": { "image": encoded } });
        let bytes = decode_workers_ai_image(&payload).expect("decode");
        assert_eq!(bytes, b"jpeg-bytes");
    }

    #[test]
    fn rejects_missing_image_payload() {
        let error = decode_workers_ai_image(&json!({ "success": true, "result": {} }))
            .expect_err("missing image should fail");
        assert_eq!(error.code, "INTERNAL_ERROR");
    }

    #[test]
    fn maps_nsfw_rejection_to_user_error() {
        let error = image_api_error(
            400,
            &json!({ "errors": [{ "message": "AiError: Input prompt contains NSFW content. (id)" }] }),
        );
        assert_eq!(error.code, "CONTENT_IMAGE_REJECTED");
        assert_eq!(error.status, 409);
    }

    #[test]
    fn maps_rate_limit_to_retry_error() {
        let error = image_api_error(429, &json!({ "errors": [{ "message": "rate limited" }] }));
        assert_eq!(error.code, "CONTENT_IMAGE_RATE_LIMITED");
    }
}
