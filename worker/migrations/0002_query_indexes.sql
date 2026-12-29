-- Composite indexes for hot worker query paths.

-- Ordered automation job listings and status-filtered queue health/recovery.
CREATE INDEX IF NOT EXISTS automation_jobs_user_created_id_idx
  ON automation_jobs (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS automation_jobs_user_status_created_idx
  ON automation_jobs (user_id, status, created_at, id);

-- Schedule run ordering (started_at, then finished_at, then id).
CREATE INDEX IF NOT EXISTS search_schedule_runs_user_started_full_idx
  ON search_schedule_runs (user_id, started_at DESC, finished_at DESC, id DESC);

-- History link lookups by post without scanning the user's result rows.
CREATE INDEX IF NOT EXISTS search_history_results_post_user_search_idx
  ON search_history_results (post_id, user_id, search_id);
