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
mod content;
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

use serde_json::Value;
use worker::*;

/// Native HTTP entrypoint for the shared Rust search engine.
pub async fn handle_request(req: Request, env: Env) -> Result<Response> {
    api::handle(req, env).await
}

/// Scheduled learning profile refresh (every 20 minutes).
pub async fn run_learning(env: &Env) -> Result<Value> {
    let db = env
        .db()
        .map_err(|error| Error::new(error.to_string()))?;
    learning::run_scheduled_learning(env, &db)
        .await
        .map_err(|error| Error::new(error.message))
}

/// Scheduled search automation (every 20 minutes).
pub async fn run_scheduled_searches(env: &Env) -> Result<Value> {
    let summary = scheduler::run_scheduled_searches(env)
        .await
        .map_err(|error| Error::new(error.message))?;
    serde_json::to_value(summary).map_err(Error::from)
}

/// Analysis/reply queue drain.
pub async fn run_scheduled_analysis_queue(env: &Env) -> Result<Value> {
    let summary = scheduler::run_scheduled_analysis_queue(env)
        .await
        .map_err(|error| Error::new(error.message))?;
    serde_json::to_value(summary).map_err(Error::from)
}

/// Scheduled tech content automation tick (cron + batch).
pub async fn run_scheduled_content(env: &Env) -> Result<Value> {
    let summary = content::run_scheduled_content(env)
        .await
        .map_err(|error| Error::new(error.message))?;
    serde_json::to_value(summary).map_err(Error::from)
}
