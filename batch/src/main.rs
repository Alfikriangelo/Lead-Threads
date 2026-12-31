//! Hourly batch runner for the shared Lead Threads Rust engine.
//!
//! Usage:
//!   batch hourly            # learn + schedule + process
//!   batch learn|schedule|process|check [...]
//!
//! Uses the same database/env as the Vercel Rust function. Configure
//! SUPABASE_DB_URL (or DATABASE_URL/POSTGRES_URL) plus the engine's existing
//! secrets (GROQ_API_KEY, THREADS_*, etc.) in the GitHub Actions environment.

use std::process::ExitCode;

use serde_json::json;

fn print_usage() {
    println!(
        "Usage: batch <command> [command...]\n\n\
Commands:\n  \
hourly     Run learn, schedule, process, and content in order\n  \
learn      Refresh feedback learning profiles\n  \
schedule   Run hourly scheduled searches (and enqueue analysis)\n  \
process    Drain queued analysis/reply work\n  \
check      Verify the database connection and engine schema\n\n\
With no arguments, runs `hourly`."
    );
}

async fn run_check() -> runtime::Result<serde_json::Value> {
    let env = runtime::Env::from_env();
    let db = env.db()?;
    let row = db
        .prepare(
            "SELECT \
               (SELECT COUNT(*) FROM users) AS users, \
               (SELECT COUNT(*) FROM search_history) AS search_history, \
               (SELECT COUNT(*) FROM leads) AS leads",
        )
        .first::<serde_json::Value>(None)
        .await?;
    Ok(json!({ "database": "ok", "counts": row }))
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        print_usage();
        return ExitCode::SUCCESS;
    }

    let raw_commands: Vec<String> = if args.is_empty() {
        vec!["hourly".to_string()]
    } else {
        args
    };

    let mut commands = Vec::new();
    for command in raw_commands {
        match command.as_str() {
            "hourly" | "all" => {
                commands.extend([
                    "learn".to_string(),
                    "schedule".to_string(),
                    "process".to_string(),
                    "content".to_string(),
                ]);
            }
            other => commands.push(other.to_string()),
        }
    }

    let env = runtime::Env::from_env();
    let mut failed = false;
    for command in commands {
        let result = match command.as_str() {
            "learn" => lead_threads_worker::run_learning(&env).await,
            "schedule" => lead_threads_worker::run_scheduled_searches(&env).await,
            "process" => lead_threads_worker::run_scheduled_analysis_queue(&env).await,
            "content" => lead_threads_worker::run_scheduled_content(&env).await,
            "check" => run_check().await,
            unknown => {
                eprintln!("[batch] unknown command: {unknown}\n");
                print_usage();
                return ExitCode::from(2);
            }
        };
        match result {
            Ok(value) => {
                println!(
                    "[batch] {command}: {}",
                    serde_json::to_string(&value).unwrap_or_else(|_| "null".to_string())
                );
            }
            Err(error) => {
                failed = true;
                eprintln!("[batch] {command} failed: {error}");
            }
        }
    }

    if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
