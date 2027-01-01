//! Persisted pacing and backoff between automated Threads replies.
//! Mirrors `lib/services/reply-pacing.ts`.

use serde_json::Value;
use worker::{EngineDatabase, Env};

use crate::db;

pub const DEFAULT_AUTO_REPLY_MIN_INTERVAL_MS: i64 = 60_000;
pub const DEFAULT_AUTO_REPLY_RATE_LIMIT_BACKOFF_MS: i64 = 5 * 60_000;
pub const DEFAULT_AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS: i64 = 15 * 60_000;
const MAX_REPLY_PACING_MS: i64 = 24 * 60 * 60_000;

#[derive(Debug, Clone, Copy)]
pub struct ReplyPacingConfig {
    pub min_interval_ms: f64,
    pub rate_limit_backoff_ms: f64,
    pub global_error_cooldown_ms: f64,
}

impl Default for ReplyPacingConfig {
    fn default() -> Self {
        Self {
            min_interval_ms: DEFAULT_AUTO_REPLY_MIN_INTERVAL_MS as f64,
            rate_limit_backoff_ms: DEFAULT_AUTO_REPLY_RATE_LIMIT_BACKOFF_MS as f64,
            global_error_cooldown_ms: DEFAULT_AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS as f64,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ReplyPacingState {
    pub allowed: bool,
    pub wait_until_ms: Option<f64>,
    pub reason: Option<String>,
    pub last_reply_sent_at_ms: Option<f64>,
    pub rate_limited_at_ms: Option<f64>,
}

fn parse_clamped_ms(value: Option<&str>, fallback: i64, max: i64) -> i64 {
    let Some(raw) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return fallback;
    };
    if !raw.chars().all(|ch| ch.is_ascii_digit()) {
        return fallback;
    }
    match raw.parse::<i64>() {
        Ok(parsed) if parsed <= 9_007_199_254_740_991 => parsed.clamp(0, max),
        _ => fallback,
    }
}

pub fn config_from_values(
    min_interval: Option<&str>,
    rate_limit_backoff: Option<&str>,
    global_error_cooldown: Option<&str>,
) -> ReplyPacingConfig {
    ReplyPacingConfig {
        min_interval_ms: parse_clamped_ms(
            min_interval,
            DEFAULT_AUTO_REPLY_MIN_INTERVAL_MS,
            MAX_REPLY_PACING_MS,
        ) as f64,
        rate_limit_backoff_ms: parse_clamped_ms(
            rate_limit_backoff,
            DEFAULT_AUTO_REPLY_RATE_LIMIT_BACKOFF_MS,
            MAX_REPLY_PACING_MS,
        ) as f64,
        global_error_cooldown_ms: parse_clamped_ms(
            global_error_cooldown,
            DEFAULT_AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS,
            MAX_REPLY_PACING_MS,
        ) as f64,
    }
}

pub fn config_from_env(env: &Env) -> ReplyPacingConfig {
    let read = |key: &str| env.var(key).ok().map(|value| value.to_string());
    let min_interval = read("AUTO_REPLY_MIN_INTERVAL_MS");
    let rate_limit_backoff = read("AUTO_REPLY_RATE_LIMIT_BACKOFF_MS");
    let global_error_cooldown = read("AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS");
    config_from_values(
        min_interval.as_deref(),
        rate_limit_backoff.as_deref(),
        global_error_cooldown.as_deref(),
    )
}

pub fn compute_reply_pacing_state(
    config: ReplyPacingConfig,
    now_value: f64,
    last_reply_sent_at_ms: Option<f64>,
    rate_limited_at_ms: Option<f64>,
) -> ReplyPacingState {
    let mut rate_limited_at_ms = rate_limited_at_ms.filter(|_| config.rate_limit_backoff_ms > 0.0);
    if let (Some(sent), Some(limited)) = (last_reply_sent_at_ms, rate_limited_at_ms) {
        if sent >= limited {
            rate_limited_at_ms = None;
        }
    }
    let mut wait_until_ms: f64 = 0.0;
    let mut reason: Option<String> = None;
    if let Some(sent) = last_reply_sent_at_ms {
        if config.min_interval_ms > 0.0 {
            let next = sent + config.min_interval_ms;
            if next > wait_until_ms {
                wait_until_ms = next;
                reason = Some(format!(
                    "Reply pacing waits at least {}s between automated replies.",
                    (config.min_interval_ms / 1000.0).ceil() as i64
                ));
            }
        }
    }
    if let Some(limited) = rate_limited_at_ms {
        let next = limited + config.rate_limit_backoff_ms;
        if next > wait_until_ms {
            wait_until_ms = next;
            reason = Some(
                "Threads rate-limit backoff is active before the next automated reply.".to_string(),
            );
        }
    }
    if wait_until_ms > now_value {
        let base = reason.unwrap_or_else(|| "Reply pacing is active.".to_string());
        return ReplyPacingState {
            allowed: false,
            wait_until_ms: Some(wait_until_ms),
            reason: Some(format!(
                "{base} Next allowed at {}.",
                crate::api::date_iso_from_ms(wait_until_ms)
            )),
            last_reply_sent_at_ms,
            rate_limited_at_ms,
        };
    }
    ReplyPacingState {
        allowed: true,
        wait_until_ms: None,
        reason: None,
        last_reply_sent_at_ms,
        rate_limited_at_ms,
    }
}

/// Returns true when a persisted global reply-error alert has outlived the
/// cooldown for its latest failure code (rate limits use the shorter backoff).
pub fn global_error_alert_expired(
    latest_code: Option<&str>,
    latest_error_ms: Option<f64>,
    now_value: f64,
    config: ReplyPacingConfig,
) -> bool {
    let cooldown_ms = if latest_code == Some("rate_limited") {
        config.rate_limit_backoff_ms
    } else {
        config.global_error_cooldown_ms
    };
    cooldown_ms <= 0.0
        || latest_error_ms
            .map(|error_ms| now_value >= error_ms + cooldown_ms)
            .unwrap_or(true)
}

pub async fn get_reply_pacing_state(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    now_value: f64,
) -> ReplyPacingState {
    let config = config_from_env(env);
    let mut last_reply_sent_at_ms: Option<f64> = None;
    if let Ok(replies) = db::list_automation_sent_replies(db, user_id, "all", 1, 0).await {
        last_reply_sent_at_ms = replies
            .iter()
            .filter_map(|reply| crate::http_client::parse_time_ms(&reply.sent_at))
            .fold(None, |latest: Option<f64>, value| match latest {
                Some(current) if current >= value => Some(current),
                _ => Some(value),
            });
    }
    let mut rate_limited_at_ms: Option<f64> = None;
    if config.rate_limit_backoff_ms > 0.0 {
        if let Ok(events) = db::list_automation_events(
            db,
            user_id,
            20,
            0,
            None,
            Some("auto_reply_global_error"),
        )
        .await
        {
            for event in events {
                if event.metadata.get("code").and_then(Value::as_str) != Some("rate_limited") {
                    continue;
                }
                if let Some(created_ms) = crate::http_client::parse_time_ms(&event.created_at) {
                    rate_limited_at_ms = Some(created_ms);
                    break;
                }
            }
        }
    }
    compute_reply_pacing_state(config, now_value, last_reply_sent_at_ms, rate_limited_at_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pacing_env_with_defaults_and_clamps() {
        let defaults = config_from_values(None, Some("bad"), Some(""));
        assert_eq!(defaults.min_interval_ms, 60_000.0);
        assert_eq!(defaults.rate_limit_backoff_ms, 300_000.0);
        assert_eq!(defaults.global_error_cooldown_ms, 900_000.0);
        let custom = config_from_values(Some("0"), Some("5000"), Some("999999999999"));
        assert_eq!(custom.min_interval_ms, 0.0);
        assert_eq!(custom.rate_limit_backoff_ms, 5_000.0);
        assert_eq!(custom.global_error_cooldown_ms, (24 * 60 * 60_000) as f64);
    }

    #[test]
    fn spacing_and_backoff_are_persisted_and_resolved_after_success() {
        let config = ReplyPacingConfig {
            min_interval_ms: 60_000.0,
            rate_limit_backoff_ms: 300_000.0,
            global_error_cooldown_ms: 900_000.0,
        };
        let spacing = compute_reply_pacing_state(config, 1_050_000.0, Some(1_000_000.0), None);
        assert!(!spacing.allowed);
        assert_eq!(spacing.wait_until_ms, Some(1_060_000.0));
        let backoff =
            compute_reply_pacing_state(config, 1_100_000.0, Some(900_000.0), Some(1_000_000.0));
        assert!(!backoff.allowed);
        assert_eq!(backoff.wait_until_ms, Some(1_300_000.0));
        let recovered =
            compute_reply_pacing_state(config, 1_300_000.0, Some(900_000.0), Some(1_000_000.0));
        assert!(recovered.allowed);
        let after_success =
            compute_reply_pacing_state(config, 1_400_000.0, Some(1_300_000.0), Some(1_000_000.0));
        assert!(after_success.allowed);
        let stale_backoff = compute_reply_pacing_state(
            ReplyPacingConfig {
                min_interval_ms: 0.0,
                rate_limit_backoff_ms: 300_000.0,
                global_error_cooldown_ms: 900_000.0,
            },
            1_100_000.0,
            Some(1_050_000.0),
            Some(1_000_000.0),
        );
        assert!(
            stale_backoff.allowed,
            "a successful send after a rate-limit event must clear the stale backoff"
        );
    }

    #[test]
    fn global_alert_cooldown_uses_rate_limit_backoff_and_global_window() {
        let config = ReplyPacingConfig {
            min_interval_ms: 60_000.0,
            rate_limit_backoff_ms: 300_000.0,
            global_error_cooldown_ms: 900_000.0,
        };
        assert!(!global_error_alert_expired(
            Some("rate_limited"),
            Some(1_000_000.0),
            1_299_999.0,
            config
        ));
        assert!(global_error_alert_expired(
            Some("rate_limited"),
            Some(1_000_000.0),
            1_300_000.0,
            config
        ));
        assert!(!global_error_alert_expired(
            Some("not_authorized"),
            Some(1_000_000.0),
            1_300_000.0,
            config
        ));
        assert!(global_error_alert_expired(
            Some("not_authorized"),
            Some(1_000_000.0),
            1_900_000.0,
            config
        ));
        assert!(global_error_alert_expired(None, None, 0.0, config));
        let disabled = ReplyPacingConfig {
            min_interval_ms: 0.0,
            rate_limit_backoff_ms: 0.0,
            global_error_cooldown_ms: 0.0,
        };
        assert!(global_error_alert_expired(
            Some("rate_limited"),
            Some(1_000_000.0),
            1_000_001.0,
            disabled
        ));
    }
}
