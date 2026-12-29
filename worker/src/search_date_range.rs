//! WIB date-range helpers mirroring `lib/search-date-range.ts`.

use crate::http_client::parse_time_ms;

pub fn get_wib_date_string(now_ms: f64) -> String {
    let wib_ms = now_ms + 7.0 * 3600.0 * 1000.0;
    let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(wib_ms));
    let year = date.get_utc_full_year();
    let month = date.get_utc_month() + 1;
    let day = date.get_utc_date();
    format!("{year:04}-{month:02}-{day:02}")
}

fn parse_iso_date(date: &str) -> (i32, u32, u32) {
    let mut parts = date.split('-');
    let year = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1970);
    let month = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
    let day = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
    (year, month, day)
}

fn shift_iso_days(date: &str, days: i64) -> String {
    let (year, month, day) = parse_iso_date(date);
    let base = chrono::NaiveDate::from_ymd_opt(year, month, day)
        .unwrap_or_else(|| chrono::NaiveDate::from_ymd_opt(1970, 1, 1).expect("valid epoch"))
        + chrono::Duration::days(days);
    base.format("%Y-%m-%d").to_string()
}

fn shift_iso_months(date: &str, months: i64) -> String {
    let (year, month, day) = parse_iso_date(date);
    let target_index = month as i64 - 1 + months;
    let target_year = year as i64 + target_index.div_euclid(12);
    let target_month = target_index.rem_euclid(12) as u32 + 1;
    let target_year = target_year as i32;
    let first_next = if target_month == 12 {
        chrono::NaiveDate::from_ymd_opt(target_year + 1, 1, 1)
    } else {
        chrono::NaiveDate::from_ymd_opt(target_year, target_month + 1, 1)
    };
    let last_day = first_next
        .and_then(|next| next.pred_opt())
        .map(|last| last.format("%d").to_string().parse::<u32>().unwrap_or(day))
        .unwrap_or(day);
    let resolved_day = day.min(last_day).max(1);
    let target = chrono::NaiveDate::from_ymd_opt(target_year, target_month, resolved_day)
        .unwrap_or_else(|| chrono::NaiveDate::from_ymd_opt(1970, 1, 1).expect("valid epoch"));
    target.format("%Y-%m-%d").to_string()
}

/// Resolves a quick date preset to inclusive WIB calendar dates.
/// Mirrors `getQuickSearchDateRange` from `lib/search-date-range.ts`.
pub fn get_quick_search_date_range(preset: &str, now_ms: f64) -> (String, String) {
    let today = get_wib_date_string(now_ms);
    match preset {
        "24h" => (shift_iso_days(&today, -1), today),
        "1w" => (shift_iso_days(&today, -6), today),
        _ => (shift_iso_months(&today, -1), today),
    }
}

/// Checks whether a timestamp falls on an inclusive WIB calendar date range.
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
    let Some(ms) = parse_time_ms(published_at) else {
        return false;
    };
    let day = get_wib_date_string(ms);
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
