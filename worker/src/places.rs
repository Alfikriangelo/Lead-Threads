use serde_json::{json, Value};

use crate::api::ApiError;

pub const GOOGLE_PLACES_TEXT_SEARCH_URL: &str = "https://places.googleapis.com/v1/places:searchText";
pub const GOOGLE_PLACES_PAGE_SIZE: i64 = 20;
pub const GOOGLE_PLACES_FIELD_MASK: &str = "places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.googleMapsUri,places.location,places.primaryType,places.primaryTypeDisplayName,places.rating,places.userRatingCount,places.businessStatus";

const SOCIAL_HOSTS: [&str; 30] = [
    "instagram.com",
    "facebook.com",
    "fb.com",
    "fb.me",
    "m.me",
    "threads.net",
    "threads.com",
    "tiktok.com",
    "twitter.com",
    "x.com",
    "linkedin.com",
    "youtube.com",
    "youtu.be",
    "wa.me",
    "wa.link",
    "whatsapp.com",
    "t.me",
    "telegram.me",
    "line.me",
    "linktr.ee",
    "linkin.bio",
    "beacons.ai",
    "bio.link",
    "taplink.cc",
    "taplink.at",
    "lynk.id",
    "s.id",
    "stan.store",
    "solo.to",
    "linkfly.to",
];

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLeadViewport {
    pub north: f64,
    pub south: f64,
    pub east: f64,
    pub west: f64,
}

#[derive(Debug, Clone)]
pub struct LocalLeadUpsert {
    pub place_id: String,
    pub name: String,
    pub category: Option<String>,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub website_url: Option<String>,
    pub website_status: String,
    pub google_maps_url: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub rating: Option<f64>,
    pub review_count: Option<i64>,
    pub business_status: Option<String>,
    pub source: String,
    pub confidence: String,
}

fn normalize_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_text_value(value: Option<&Value>, max_length: usize) -> Option<String> {
    let text = value?.as_str()?;
    let normalized = normalize_whitespace(text);
    if normalized.is_empty() {
        return None;
    }
    Some(normalized.chars().take(max_length).collect())
}

pub fn sanitize_http_url(value: Option<&Value>, max_length: usize) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() || text.chars().count() > max_length {
        return None;
    }
    let parsed = worker::Url::parse(text).ok()?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    Some(parsed.to_string())
}

pub fn classify_website_url(raw_url: Option<&str>) -> &'static str {
    let Some(url) = raw_url else {
        return "NO_WEBSITE";
    };
    let parsed = match worker::Url::parse(url) {
        Ok(parsed) => parsed,
        Err(_) => return "NO_WEBSITE",
    };
    let Some(host) = parsed.host_str() else {
        return "NO_WEBSITE";
    };
    let host = host.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let social = SOCIAL_HOSTS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
    if social {
        "SOCIAL_ONLY"
    } else {
        "HAS_WEBSITE"
    }
}

pub fn website_status_matches_filter(status: &str, filter: &str) -> bool {
    match filter {
        "no_website" => status == "NO_WEBSITE",
        "no_real_website" => status != "HAS_WEBSITE",
        "has_website" => status == "HAS_WEBSITE",
        _ => true,
    }
}

pub fn build_places_text_query(query: &str, location: &str) -> String {
    let clean_query = normalize_whitespace(query);
    let clean_location = normalize_whitespace(location);
    if clean_location.is_empty() {
        return clean_query;
    }
    if clean_query
        .to_lowercase()
        .contains(&clean_location.to_lowercase())
    {
        return clean_query;
    }
    format!("{clean_query} in {clean_location}")
}

pub fn build_google_places_request_body(
    query: &str,
    location: &str,
    viewport: Option<&LocalLeadViewport>,
) -> Value {
    match viewport {
        Some(viewport) => json!({
            "textQuery": normalize_whitespace(query),
            "pageSize": GOOGLE_PLACES_PAGE_SIZE,
            "languageCode": "id",
            "locationRestriction": {
                "rectangle": {
                    "low": { "latitude": viewport.south, "longitude": viewport.west },
                    "high": { "latitude": viewport.north, "longitude": viewport.east }
                }
            },
            "rankPreference": "DISTANCE"
        }),
        None => json!({
            "textQuery": build_places_text_query(query, location),
            "pageSize": GOOGLE_PLACES_PAGE_SIZE,
            "languageCode": "id"
        }),
    }
}

pub fn is_point_in_viewport(
    latitude: Option<f64>,
    longitude: Option<f64>,
    viewport: &LocalLeadViewport,
) -> bool {
    let (Some(latitude), Some(longitude)) = (latitude, longitude) else {
        return false;
    };
    latitude >= viewport.south
        && latitude <= viewport.north
        && longitude >= viewport.west
        && longitude <= viewport.east
}

pub fn normalize_local_lead_query(query: &str) -> String {
    normalize_whitespace(query).to_lowercase()
}

pub fn viewport_within_area(viewport: &LocalLeadViewport, area: &LocalLeadViewport) -> bool {
    let epsilon = 1e-6;
    viewport.north <= area.north + epsilon
        && viewport.south >= area.south - epsilon
        && viewport.east <= area.east + epsilon
        && viewport.west >= area.west - epsilon
}

fn localized_text(value: Option<&Value>, max_length: usize) -> Option<String> {
    let object = value?.as_object()?;
    clean_text_value(object.get("text"), max_length)
}

fn read_coordinate(value: Option<&Value>, min: f64, max: f64) -> Option<f64> {
    let number = value?.as_f64()?;
    if !number.is_finite() || number < min || number > max {
        return None;
    }
    Some(number)
}

fn read_rating(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    if !number.is_finite() || !(0.0..=5.0).contains(&number) {
        return None;
    }
    Some((number * 10.0).round() / 10.0)
}

fn read_review_count(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_f64()?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    Some(number.floor() as i64)
}

fn compute_confidence(
    address: &Option<String>,
    phone: &Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    rating: Option<f64>,
    review_count: Option<i64>,
) -> &'static str {
    let has_coordinates = latitude.is_some() && longitude.is_some();
    let has_address = address.is_some();
    if !has_coordinates || !has_address {
        return "low";
    }
    let has_contact = phone.is_some();
    let has_rating = rating.is_some() && review_count.unwrap_or(0) > 0;
    if has_contact || has_rating {
        "high"
    } else {
        "medium"
    }
}

fn parse_google_place(raw: &Value) -> Option<LocalLeadUpsert> {
    let record = raw.as_object()?;
    let place_id = clean_text_value(record.get("id"), 300)?;
    let name = localized_text(record.get("displayName"), 200)?;
    let address = clean_text_value(record.get("formattedAddress"), 500);
    let phone = clean_text_value(record.get("nationalPhoneNumber"), 80)
        .or_else(|| clean_text_value(record.get("internationalPhoneNumber"), 80));
    let website_uri = sanitize_http_url(record.get("websiteUri"), 1000);
    let google_maps_url = sanitize_http_url(record.get("googleMapsUri"), 1000).unwrap_or_else(|| {
        let encoded = js_sys::encode_uri_component(&place_id)
            .as_string()
            .unwrap_or_else(|| place_id.clone());
        format!("https://www.google.com/maps/place/?q=place_id:{encoded}")
    });
    let location = record.get("location").and_then(Value::as_object);
    let raw_latitude = read_coordinate(location.and_then(|l| l.get("latitude")), -90.0, 90.0);
    let raw_longitude = read_coordinate(location.and_then(|l| l.get("longitude")), -180.0, 180.0);
    let has_coordinates = raw_latitude.is_some() && raw_longitude.is_some();
    let latitude = if has_coordinates { raw_latitude } else { None };
    let longitude = if has_coordinates { raw_longitude } else { None };
    let rating = read_rating(record.get("rating"));
    let review_count = read_review_count(record.get("userRatingCount"));
    let primary_display = localized_text(record.get("primaryTypeDisplayName"), 120);
    let primary_type = clean_text_value(record.get("primaryType"), 120);
    let category = primary_display.or_else(|| {
        primary_type.map(|value| value.replace('_', " ").chars().take(120).collect())
    });
    let business_status = clean_text_value(record.get("businessStatus"), 40)
        .map(|value| value.to_uppercase())
        .filter(|value| !value.is_empty());
    let website_status = classify_website_url(website_uri.as_deref());
    let confidence = compute_confidence(
        &address,
        &phone,
        latitude,
        longitude,
        rating,
        review_count,
    )
    .to_string();

    Some(LocalLeadUpsert {
        place_id,
        name,
        category,
        address,
        phone,
        website_url: website_uri,
        website_status: website_status.to_string(),
        google_maps_url,
        latitude,
        longitude,
        rating,
        review_count,
        business_status,
        source: "google_places".to_string(),
        confidence,
    })
}

pub fn parse_google_places_response(payload: &Value) -> Result<Vec<LocalLeadUpsert>, ()> {
    let object = payload.as_object().ok_or(())?;
    let raw_places = match object.get("places") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(()),
    };
    let mut seen = std::collections::HashSet::new();
    let mut places = Vec::new();
    for item in raw_places {
        if let Some(parsed) = parse_google_place(item) {
            if seen.insert(parsed.place_id.clone()) {
                places.push(parsed);
            }
        }
    }
    Ok(places)
}

pub fn google_maps_http_error(status: u16) -> ApiError {
    match status {
        400 => ApiError::new(
            "INVALID_SEARCH_REQUEST",
            "Google Maps rejected the search. Try a simpler category and location.",
            400,
        ),
        401 | 403 => ApiError::new(
            "GOOGLE_MAPS_UNAVAILABLE",
            "Google Maps is not authorized on this server. Check that Places API (New) is enabled and billing is active for GOOGLE_MAPS_API.",
            503,
        ),
        429 => ApiError::new(
            "RATE_LIMITED",
            "Google Maps rate limit reached. Wait a moment and try again.",
            429,
        ),
        _ => ApiError::new(
            "GOOGLE_MAPS_PROVIDER_ERROR",
            "Google Maps is temporarily unavailable. Please try again shortly.",
            502,
        ),
    }
}
