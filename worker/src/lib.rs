#![recursion_limit = "512"]

mod ai;
mod analysis_queue;
mod api;
mod auth;
mod auto_reply_eligibility;
mod automation_job_recovery;
mod automation_jobs;
mod automation_reply;
mod automation_run_reconcile;
mod automation_run_status;
mod ckelepel;
mod connectors;
mod crypto;
mod db;
mod demo_data;
mod domain;
mod heuristic;
mod http_client;
mod lead_service;
mod learning;
mod models;
mod observability;
mod places;
mod post_language;
mod rate_limit;
mod reply_quality;
mod reply_service;
mod routes;
mod scheduler;
mod search_date_range;
mod search_plan;
mod threads;

use worker::*;

#[event(fetch)]
pub async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    console_error_panic_hook::set_once();
    api::handle(req, env).await
}

/// Cloudflare Cron Triggers mirror the original pg_cron schedule:
/// - `6 * * * *`: hourly learning profile refresh
/// - `7 * * * *`: hourly scheduled search automation
/// - `* * * * *`: queue worker draining scheduled analyses and auto-replies
#[event(scheduled)]
pub async fn scheduled(event: ScheduledEvent, env: Env, _ctx: ScheduleContext) {
    console_error_panic_hook::set_once();
    let cron = event.cron();
    let result: std::result::Result<(), api::ApiError> = match cron.as_str() {
        "6 * * * *" => match env.d1("DB") {
            Ok(db) => learning::run_scheduled_learning(&env, &db).await.map(|_| ()),
            Err(error) => Err(api::ApiError::internal(error)),
        },
        "7 * * * *" => scheduler::run_scheduled_searches(&env).await.map(|_| ()),
        "* * * * *" => scheduler::run_scheduled_analysis_queue(&env)
            .await
            .map(|_| ()),
        _ => Ok(()),
    };
    if let Err(error) = result {
        console_error!("scheduled job failed ({}): {}", cron, error.message);
    }
}
