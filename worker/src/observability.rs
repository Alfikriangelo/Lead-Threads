use serde_json::{Map, Value};
use worker::EngineDatabase;

use crate::db;
use crate::reply_quality::{contains_automation_secret, sanitize_automation_text};

fn is_secret_key(key: &str) -> bool {
    let lower = key.to_lowercase();
    [
        "secret",
        "password",
        "passwd",
        "token",
        "cookie",
        "authorization",
        "credential",
        "apikey",
        "api_key",
        "api-key",
        "private",
        "prompt",
        "payload",
        "raw",
        "content",
        "body",
        "email",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Mirrors `sanitizeAutomationMetadata` from `lib/observability.ts`.
pub fn sanitize_automation_metadata(value: Option<&Value>) -> Value {
    let Some(Value::Object(object)) = value else {
        return Value::Object(Map::new());
    };
    let mut result = Map::new();
    for (raw_key, raw_value) in object {
        let key: String = raw_key.trim().chars().take(80).collect();
        if key.is_empty() || is_secret_key(&key) {
            continue;
        }
        match raw_value {
            Value::Null | Value::Bool(_) => {
                result.insert(key, raw_value.clone());
            }
            Value::Number(number) => {
                if number
                    .as_f64()
                    .map(|value| value.is_finite())
                    .unwrap_or(false)
                {
                    result.insert(key, raw_value.clone());
                }
            }
            Value::String(text) => {
                let cleaned: String = text
                    .chars()
                    .map(|ch| {
                        if (ch as u32) < 0x20 || ch == '\u{7f}' {
                            ' '
                        } else {
                            ch
                        }
                    })
                    .collect();
                let cleaned = cleaned.trim();
                if cleaned.is_empty() || cleaned.chars().count() > 240 {
                    continue;
                }
                if contains_automation_secret(cleaned) {
                    continue;
                }
                result.insert(key, Value::String(cleaned.to_string()));
            }
            _ => {}
        }
    }
    Value::Object(result)
}

pub fn sanitize_automation_value(value: Option<&Value>) -> Value {
    sanitize_automation_metadata(value)
}

pub fn safe_error_text(message: Option<&str>, fallback: &str) -> String {
    let sanitized = sanitize_automation_text(message, 240);
    if sanitized.is_empty() {
        fallback.to_string()
    } else {
        sanitized
    }
}

pub fn safe_error_from_api(error: &crate::api::ApiError, fallback: &str) -> String {
    safe_error_text(Some(error.message.as_str()), fallback)
}

pub async fn record_event_safe(
    db: &EngineDatabase,
    user_id: &str,
    kind: &str,
    level: &str,
    message: &str,
    metadata: Option<&Value>,
) {
    let kind = sanitize_automation_text(Some(kind), 80);
    let kind = kind.split_whitespace().collect::<Vec<_>>().join("_");
    let kind = if kind.is_empty() {
        "automation".to_string()
    } else {
        kind
    };
    let message = sanitize_automation_text(Some(message), 240);
    let metadata = sanitize_automation_metadata(metadata);
    let _ = db::record_automation_event(db, user_id, &kind, level, &message, &metadata).await;
}

pub struct AlertInput<'a> {
    pub alert_key: &'a str,
    pub severity: &'a str,
    pub title: &'a str,
    pub message: &'a str,
    pub metadata: Option<&'a Value>,
}

pub async fn raise_alert_safe(db: &EngineDatabase, user_id: &str, input: AlertInput<'_>) {
    let title = sanitize_automation_text(Some(input.title), 160);
    let message = sanitize_automation_text(Some(input.message), 240);
    let metadata = sanitize_automation_metadata(input.metadata);
    let _ = db::record_automation_alert(
        db,
        user_id,
        db::RecordAutomationAlertInput {
            alert_key: input.alert_key,
            severity: Some(input.severity),
            title: &title,
            message: &message,
            metadata: &metadata,
        },
    )
    .await;
}

pub async fn resolve_alert_safe(db: &EngineDatabase, user_id: &str, alert_key: &str) {
    let _ = db::resolve_automation_alert(db, user_id, alert_key).await;
}
