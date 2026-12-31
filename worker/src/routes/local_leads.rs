use serde_json::{json, Value};
use worker::*;

use crate::api::{
    into_response, json_success, parse_pagination, query_param, read_json, ApiError, ApiResult,
};
use crate::auth::require_user;
use crate::db;
use crate::domain::find_unknown_keys;
use crate::http_client;
use crate::places::{
    build_google_places_request_body, google_maps_http_error, is_point_in_viewport,
    normalize_local_lead_query, parse_google_places_response, viewport_within_area,
    website_status_matches_filter, LocalLeadViewport, GOOGLE_PLACES_FIELD_MASK,
    GOOGLE_PLACES_TEXT_SEARCH_URL,
};

const GOOGLE_MAPS_TIMEOUT_MS: u32 = 20_000;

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

fn unrecognized_keys_message(keys: &[String]) -> String {
    let quoted: Vec<String> = keys
        .iter()
        .map(|key| format!("\"{key}\""))
        .collect();
    if quoted.len() == 1 {
        format!("Unrecognized key: {}", quoted[0])
    } else {
        format!("Unrecognized keys: {}", quoted.join(", "))
    }
}

fn collapse_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

struct LocalSearchInput {
    query: String,
    location: String,
    website_filter: String,
    require_phone: bool,
    bounds: Option<LocalLeadViewport>,
    limit: i64,
}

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

fn parse_viewport(raw: &Value) -> ApiResult<LocalLeadViewport> {
    let Some(object) = raw.as_object() else {
        return Err(invalid_search_request(expected_type_error(
            "object",
            Some(raw),
        )));
    };
    let mut numbers: [Option<f64>; 4] = [None; 4];
    let names = ["north", "south", "east", "west"];
    for (index, name) in names.iter().enumerate() {
        let Some(value) = object.get(*name) else {
            return Err(invalid_search_request(expected_type_error("number", None)));
        };
        let Some(number) = value.as_f64().filter(|n| n.is_finite()) else {
            return Err(invalid_search_request(expected_type_error(
                "number",
                Some(value),
            )));
        };
        numbers[index] = Some(number);
    }
    let [Some(north), Some(south), Some(east), Some(west)] = numbers else {
        return Err(invalid_search_request(expected_type_error("number", None)));
    };
    for (name, value, lower, upper) in [
        ("north", north, -90.0, 90.0),
        ("south", south, -90.0, 90.0),
        ("east", east, -180.0, 180.0),
        ("west", west, -180.0, 180.0),
    ] {
        let _ = name;
        if value < lower {
            return Err(invalid_search_request(format!(
                "Too small: expected number to be >={}",
                lower as i64
            )));
        }
        if value > upper {
            return Err(invalid_search_request(format!(
                "Too big: expected number to be <={}",
                upper as i64
            )));
        }
    }
    let unknown = find_unknown_keys(object, &names);
    if !unknown.is_empty() {
        return Err(invalid_search_request(unrecognized_keys_message(&unknown)));
    }
    if !(north > south) {
        return Err(invalid_search_request(
            "Map north bound must be greater than south bound.",
        ));
    }
    if !(east > west) {
        return Err(invalid_search_request(
            "Map east bound must be greater than west bound.",
        ));
    }
    Ok(LocalLeadViewport {
        north,
        south,
        east,
        west,
    })
}

fn parse_local_search_input(body: &Value) -> ApiResult<LocalSearchInput> {
    let Some(object) = body.as_object() else {
        return Err(invalid_search_request(expected_type_error(
            "object",
            Some(body),
        )));
    };

    // Order mirrors the Zod object shape so the first reported issue matches.
    let query_raw = object.get("query");
    let Some(Value::String(query_text)) = query_raw else {
        return Err(invalid_search_request(expected_type_error(
            "string", query_raw,
        )));
    };
    let query_trimmed = query_text.trim();
    let query_len = query_trimmed.chars().count();
    if query_len < 2 {
        return Err(invalid_search_request(
            "Enter a business category or keyword (at least 2 characters).",
        ));
    }
    if query_len > 120 {
        return Err(invalid_search_request(
            "Keep the search query under 120 characters.",
        ));
    }
    let query = collapse_whitespace(query_trimmed);

    let location = match object.get("location") {
        None => String::new(),
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.chars().count() > 120 {
                return Err(invalid_search_request(
                    "Keep the location under 120 characters.",
                ));
            }
            collapse_whitespace(trimmed)
        }
        Some(other) => {
            return Err(invalid_search_request(expected_type_error(
                "string",
                Some(other),
            )))
        }
    };

    let website_filter = match object.get("websiteFilter") {
        None => "all".to_string(),
        Some(Value::String(value))
            if ["all", "no_website", "no_real_website", "has_website"].contains(&value.as_str()) =>
        {
            value.clone()
        }
        Some(_) => {
            return Err(invalid_search_request(
                "Invalid option: expected one of \"all\"|\"no_website\"|\"no_real_website\"|\"has_website\"",
            ))
        }
    };

    let require_phone = match object.get("requirePhone") {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(other) => {
            return Err(invalid_search_request(expected_type_error(
                "boolean",
                Some(other),
            )))
        }
    };

    let bounds = match object.get("bounds") {
        None => None,
        Some(Value::Null) => {
            return Err(invalid_search_request(expected_type_error(
                "object",
                Some(&Value::Null),
            )))
        }
        Some(value) => Some(parse_viewport(value)?),
    };

    let limit = match object.get("limit") {
        None => 20,
        Some(value) => {
            let number = parse_number_for_zod(value);
            if number.is_nan() {
                return Err(invalid_search_request(
                    "Invalid input: expected number, received NaN",
                ));
            }
            if number.is_infinite() {
                return Err(invalid_search_request(if number > 0.0 {
                    "Invalid input: expected number, received Infinity"
                } else {
                    "Invalid input: expected number, received -Infinity"
                }));
            }
            if number.fract() != 0.0 || number < i64::MIN as f64 || number > i64::MAX as f64 {
                return Err(invalid_search_request("Limit must be a whole number."));
            }
            let number = number as i64;
            if number < 1 {
                return Err(invalid_search_request("Limit must be at least 1."));
            }
            if number > 20 {
                return Err(invalid_search_request("Limit must be 20 or fewer."));
            }
            number
        }
    };

    let unknown = find_unknown_keys(
        object,
        &[
            "query",
            "location",
            "websiteFilter",
            "requirePhone",
            "bounds",
            "limit",
        ],
    );
    if !unknown.is_empty() {
        return Err(invalid_search_request(unrecognized_keys_message(&unknown)));
    }

    Ok(LocalSearchInput {
        query,
        location,
        website_filter,
        require_phone,
        bounds,
        limit,
    })
}

fn rate_limited() -> ApiError {
    ApiError::new(
        "RATE_LIMITED",
        "Too many requests. Wait a moment and try again.",
        429,
    )
}

pub async fn search(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(search_inner(req, ctx).await))
}

async fn search_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let body: Value = read_json(req).await?;
    let input = parse_local_search_input(&body)?;
    if !crate::rate_limit::enforce(&user.id, "local-leads-search", 10, 60_000.0) {
        return Err(rate_limited());
    }
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let viewport = input.bounds.clone();
    let query_key = normalize_local_lead_query(&input.query);

    if let Some(viewport) = &viewport {
        let areas = db::list_local_lead_search_areas(&db, &user.id)
            .await
            .unwrap_or_default();
        let already_fetched = areas.iter().any(|area| {
            normalize_local_lead_query(&area.query) == query_key
                && area.website_filter == input.website_filter
                && area.require_phone == input.require_phone
                && viewport_within_area(
                    viewport,
                    &LocalLeadViewport {
                        north: area.north,
                        south: area.south,
                        east: area.east,
                        west: area.west,
                    },
                )
        });
        if already_fetched {
            let existing = db::list_local_leads(&db, &user.id).await?;
            let saved_in_area: Vec<&crate::models::LocalBusinessLead> = existing
                .iter()
                .filter(|lead| {
                    is_point_in_viewport(lead.latitude, lead.longitude, viewport)
                        && website_status_matches_filter(
                            &lead.website_status,
                            &input.website_filter,
                        )
                        && (!input.require_phone
                            || lead
                                .phone
                                .as_deref()
                                .map(|value| !value.is_empty())
                                .unwrap_or(false))
                })
                .collect();
            let matched_place_ids: Vec<&str> = saved_in_area
                .iter()
                .map(|lead| lead.place_id.as_str())
                .collect();
            return Ok(json_success(
                json!({
                    "leads": &saved_in_area,
                    "matchedPlaceIds": matched_place_ids,
                    "stats": {
                        "fetchedCount": 0,
                        "matchedCount": 0,
                        "skipped": true,
                        "skipReason": "already_fetched",
                        "savedInAreaCount": saved_in_area.len(),
                    }
                }),
                200,
            ));
        }
    }

    let Some(api_key) = crate::threads::env_text(&ctx.env, "GOOGLE_MAPS_API") else {
        return Err(ApiError::new(
            "GOOGLE_MAPS_NOT_CONFIGURED",
            "Google Maps discovery is not configured on this server. Add GOOGLE_MAPS_API with Places API (New) enabled.",
            503,
        ));
    };

    let request_body =
        build_google_places_request_body(&input.query, &input.location, viewport.as_ref());
    let body_text = serde_json::to_string(&request_body).map_err(ApiError::internal)?;
    let headers = [
        ("Content-Type", "application/json"),
        ("X-Goog-Api-Key", api_key.as_str()),
        ("X-Goog-FieldMask", GOOGLE_PLACES_FIELD_MASK),
    ];
    let response = match http_client::request_with_timeout(
        Method::Post,
        GOOGLE_PLACES_TEXT_SEARCH_URL,
        &headers,
        Some(body_text),
        Some(GOOGLE_MAPS_TIMEOUT_MS),
    )
    .await
    {
        Ok(response) => response,
        Err(error) if error == "timeout" => {
            return Err(ApiError::new(
                "GOOGLE_MAPS_TIMEOUT",
                "Google Maps took too long to respond. Please try again.",
                504,
            ))
        }
        Err(_) => {
            return Err(ApiError::new(
                "GOOGLE_MAPS_PROVIDER_ERROR",
                "Could not reach Google Maps. Please try again shortly.",
                502,
            ))
        }
    };
    if !response.ok() {
        return Err(google_maps_http_error(response.status));
    }
    let Some(payload) = response.json() else {
        return Err(ApiError::new(
            "GOOGLE_MAPS_PROVIDER_ERROR",
            "Google Maps returned an unexpected response.",
            502,
        ));
    };
    let places = parse_google_places_response(&payload).map_err(|_| {
        ApiError::new(
            "GOOGLE_MAPS_PROVIDER_ERROR",
            "Google Maps returned an unexpected response.",
            502,
        )
    })?;

    let limit = input.limit.clamp(1, 20) as usize;
    let matched: Vec<crate::places::LocalLeadUpsert> = places
        .iter()
        .filter(|place| {
            viewport
                .as_ref()
                .map(|view| is_point_in_viewport(place.latitude, place.longitude, view))
                .unwrap_or(true)
                && website_status_matches_filter(&place.website_status, &input.website_filter)
                && (!input.require_phone
                    || place
                        .phone
                        .as_deref()
                        .map(|value| !value.is_empty())
                        .unwrap_or(false))
        })
        .take(limit)
        .cloned()
        .collect();

    let saved = if matched.is_empty() {
        Vec::new()
    } else {
        db::upsert_local_leads(&db, &user.id, &matched).await?
    };
    if let Some(viewport) = &viewport {
        let _ = db::record_local_lead_search_area(
            &db,
            &user.id,
            &query_key,
            &input.website_filter,
            input.require_phone,
            viewport,
        )
        .await;
    }
    let matched_place_ids: Vec<&str> = saved.iter().map(|lead| lead.place_id.as_str()).collect();
    Ok(json_success(
        json!({
            "leads": &saved,
            "matchedPlaceIds": matched_place_ids,
            "stats": {
                "fetchedCount": places.len(),
                "matchedCount": matched.len(),
            }
        }),
        200,
    ))
}

pub async fn list(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(list_inner(req, ctx).await))
}

async fn list_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let (page, limit) = parse_pagination(&req)?;
    let offset = (page - 1) * limit;
    let status = query_param(&req, "status").filter(|value| {
        matches!(
            value.as_str(),
            "NO_WEBSITE" | "SOCIAL_ONLY" | "HAS_WEBSITE"
        )
    });
    let contact = query_param(&req, "contact").filter(|value| {
        matches!(value.as_str(), "contacted" | "uncontacted")
    });
    let q = query_param(&req, "q");
    let sort_contacted = query_param(&req, "sort").as_deref() == Some("contacted");
    let place_ids_param = req.url().ok().and_then(|url| {
        url.query_pairs()
            .find(|(key, _)| key == "placeIds")
            .map(|(_, value)| value.to_string())
    });
    let place_ids: Option<Vec<String>> = place_ids_param.map(|raw| {
        raw.split(',')
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect()
    });
    let query = db::LocalLeadPageQuery {
        place_ids: place_ids.as_deref(),
        status: status.as_deref(),
        contact: contact.as_deref(),
        q: q.as_deref(),
        sort_contacted,
        limit,
        offset,
    };
    let result = db::list_local_leads_page(&db, &user.id, &query).await?;
    let has_more = offset + (result.items.len() as i64) < result.total;
    Ok(json_success(
        json!({
            "items": result.items,
            "page": page,
            "limit": limit,
            "total": result.total,
            "scopeTotal": result.scope_total,
            "hasMore": has_more,
            "statusCounts": {
                "all": result.scope_total,
                "NO_WEBSITE": result.no_website,
                "SOCIAL_ONLY": result.social_only,
                "HAS_WEBSITE": result.has_website,
            },
            "contactCounts": {
                "all": result.scope_total,
                "contacted": result.contacted,
                "uncontacted": result.uncontacted,
            },
        }),
        200,
    ))
}

pub async fn update(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(update_inner(req, ctx).await))
}

async fn update_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let body: Value = read_json(req).await?;
    let Some(object) = body.as_object() else {
        return Err(ApiError::validation("Please check the form and try again."));
    };
    let unknown = find_unknown_keys(object, &["contacted"]);
    if !unknown.is_empty() {
        let refs: Vec<&str> = unknown.iter().map(String::as_str).collect();
        return Err(ApiError::validation(
            crate::domain::unsupported_keys_message(&refs),
        ));
    }
    let contacted = match object.get("contacted") {
        Some(Value::Bool(value)) => *value,
        _ => return Err(ApiError::validation("Contacted must be true or false.")),
    };

    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let Some(lead) = db::update_local_lead_contacted(&db, &user.id, &id, contacted).await? else {
        return Err(ApiError::not_found("Local lead not found."));
    };
    Ok(json_success(json!({ "lead": lead }), 200))
}

pub async fn delete(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(delete_inner(req, ctx).await))
}

async fn delete_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let id = ctx.param("id").cloned().unwrap_or_default();
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let deleted = db::delete_local_lead(&db, &user.id, &id).await?;
    if !deleted {
        return Err(ApiError::not_found("Local lead not found."));
    }
    Ok(json_success(json!({ "deleted": true, "id": id }), 200))
}
