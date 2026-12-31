-- Tech content automation (Phases 1-3): schedules, generated posts, trend
-- snapshots, and per-post insight snapshots. Uses the same `engine` schema and
-- text/JSON/integer conventions as the shared Rust engine.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20270101000001_content_automation.sql

CREATE SCHEMA IF NOT EXISTS engine;

-- Per-user content automation settings. Two posts per day are always planned;
-- the WIB publication hours are chosen from insight data when enough exists,
-- otherwise the 09:00 and 19:00 WIB defaults are used.
CREATE TABLE IF NOT EXISTS engine.content_schedules (
  user_id TEXT PRIMARY KEY REFERENCES engine.users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  auto_publish INTEGER NOT NULL DEFAULT 0,
  region TEXT NOT NULL DEFAULT 'US',
  language TEXT NOT NULL DEFAULT 'en',
  topic_focus TEXT NOT NULL DEFAULT '',
  last_run_at TEXT,
  last_run_status TEXT,
  last_run_error TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso()
);

-- One row per scheduled content slot. `slot_key` is `${wibDate}|slot-{1|2}` so
-- each WIB day can have at most two content posts per user, even if the learned
-- publication hours change later.
CREATE TABLE IF NOT EXISTS engine.content_posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  slot_key TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  wib_date TEXT NOT NULL,
  wib_hour INTEGER NOT NULL DEFAULT 0,
  pillar TEXT NOT NULL,
  format TEXT NOT NULL,
  topic TEXT NOT NULL,
  content TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  model_provider TEXT NOT NULL DEFAULT 'demo-fallback',
  source_trend_id TEXT,
  source_trend_title TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  attempts INTEGER NOT NULL DEFAULT 0,
  remote_post_id TEXT,
  permalink TEXT,
  published_at TEXT,
  error_message TEXT,
  delete_error TEXT,
  deleted_at TEXT,
  publish_claimed_at TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, slot_key)
);
CREATE INDEX IF NOT EXISTS content_posts_user_created_idx
  ON engine.content_posts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS content_posts_user_status_idx
  ON engine.content_posts (user_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS content_posts_user_wib_date_idx
  ON engine.content_posts (user_id, wib_date);
CREATE INDEX IF NOT EXISTS content_posts_user_published_idx
  ON engine.content_posts (user_id, published_at DESC)
  WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS content_posts_user_remote_post_idx
  ON engine.content_posts (user_id, remote_post_id)
  WHERE remote_post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_posts_publishing_idx
  ON engine.content_posts (status, publish_claimed_at)
  WHERE status = 'publishing';

-- Insight snapshots around T+1h, T+24h, and T+72h (plus manual refreshes).
-- Rows with fetched_at NULL are failed/pending attempts tracked with attempts
-- and next_attempt_at so failures are audited and retried safely.
CREATE TABLE IF NOT EXISTS engine.content_post_insights (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  content_post_id TEXT NOT NULL REFERENCES engine.content_posts(id) ON DELETE CASCADE,
  remote_post_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0,
  reposts INTEGER NOT NULL DEFAULT 0,
  quotes INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  engagement INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (content_post_id, stage)
);
CREATE INDEX IF NOT EXISTS content_post_insights_user_idx
  ON engine.content_post_insights (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS content_post_insights_post_idx
  ON engine.content_post_insights (content_post_id, fetched_at DESC);

-- Trending topic snapshots. Meta's Trending Topics API is only available in
-- BR/JP/TW/US/VN, so unsupported regions (for example ID) and API failures
-- store curated tech topic snapshots with source = 'fallback'.
CREATE TABLE IF NOT EXISTS engine.content_trends (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  region TEXT NOT NULL DEFAULT 'US',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  trend_id TEXT,
  source TEXT NOT NULL DEFAULT 'meta',
  rank INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT engine.now_iso(),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS content_trends_user_fetched_idx
  ON engine.content_trends (user_id, fetched_at DESC);
