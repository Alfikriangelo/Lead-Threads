//! Aggregated dashboard summary so the workspace overview does not need to
//! transfer every saved lead to compute counts and recent items.

use serde_json::{json, Map, Value};
use worker::*;

use crate::api::{into_response, json_success, ApiError, ApiResult};
use crate::auth::require_user;
use crate::db;

pub async fn get(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(get_inner(req, ctx).await))
}

async fn get_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let user = require_user(&req, &ctx.env).await?;
    let db = ctx.env.d1("DB").map_err(ApiError::internal)?;
    let filters = db::LeadPageFilters {
        status: None,
        priority: None,
        category: None,
        source: None,
        query: None,
    };
    let counts_fut = db::lead_dashboard_counts(&db, &user.id);
    let recent_fut = db::list_lead_slice(&db, &user.id, &filters, 5, 0);
    let (counts, recent) = futures_util::future::join(counts_fut, recent_fut).await;
    let counts = counts?;
    let recent_leads = recent?;

    let total: i64 = counts.statuses.values().sum();
    let high_priority = counts.priorities.get("High").copied().unwrap_or(0);
    let in_progress = counts.statuses.get("Qualified").copied().unwrap_or(0)
        + counts.statuses.get("Contacted").copied().unwrap_or(0);
    let converted = counts.statuses.get("Converted").copied().unwrap_or(0);

    fn map_values(values: &std::collections::HashMap<String, i64>) -> Value {
        let mut map = Map::new();
        for (key, count) in values {
            map.insert(key.clone(), json!(count));
        }
        Value::Object(map)
    }

    Ok(json_success(
        json!({
            "total": total,
            "highPriority": high_priority,
            "inProgress": in_progress,
            "converted": converted,
            "statusCounts": map_values(&counts.statuses),
            "priorityCounts": map_values(&counts.priorities),
            "categoryCounts": map_values(&counts.categories),
            "recentLeads": recent_leads,
        }),
        200,
    ))
}
