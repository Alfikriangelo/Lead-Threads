-- Shared Rust search engine schema (Postgres counterpart of the Cloudflare D1
-- schema in worker/migrations/0001_init.sql + 0002_query_indexes.sql).
--
-- The engine connects with `search_path=engine,public` so unqualified table
-- names in the shared Rust code resolve inside this dedicated schema. All
-- columns intentionally keep the D1 text/integer/real shapes (timestamps are
-- ISO-8601 TEXT, JSON and arrays are TEXT JSON, booleans are INTEGER 0/1) so
-- the same SQL and JSON models work against both backends.

CREATE SCHEMA IF NOT EXISTS engine;

CREATE OR REPLACE FUNCTION engine.now_iso()
RETURNS text
LANGUAGE sql
VOLATILE
AS $$
  SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
$$;

-- ---------------------------------------------------------------------------
-- Auth (replaces Supabase auth.users)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso()
);

CREATE TABLE IF NOT EXISTS engine.sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON engine.sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON engine.sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Connected accounts and Threads home feed
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.connected_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'threads',
  provider_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  access_token_encrypted TEXT NOT NULL,
  token_expires_at TEXT,
  connection_status TEXT NOT NULL DEFAULT 'connected',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, provider)
);
CREATE INDEX IF NOT EXISTS connected_accounts_user_idx ON engine.connected_accounts (user_id);

CREATE TABLE IF NOT EXISTS engine.threads_home_feed_cookies (
  user_id TEXT PRIMARY KEY REFERENCES engine.users(id) ON DELETE CASCADE,
  cookie_encrypted TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso()
);

-- ---------------------------------------------------------------------------
-- Search history and results
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.search_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  data_source TEXT NOT NULL,
  keyword TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  result_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  error_code TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS search_history_user_created_idx ON engine.search_history (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS search_history_user_source_idx ON engine.search_history (user_id, data_source);

CREATE TABLE IF NOT EXISTS engine.posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_post_id TEXT NOT NULL,
  author_identifier TEXT,
  content TEXT NOT NULL,
  permalink TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  retrieved_at TEXT NOT NULL DEFAULT engine.now_iso(),
  seen_in_search_at TEXT,
  community_id TEXT,
  UNIQUE (user_id, source, external_post_id)
);
CREATE INDEX IF NOT EXISTS posts_user_source_idx ON engine.posts (user_id, source);
CREATE INDEX IF NOT EXISTS posts_user_source_created_idx ON engine.posts (user_id, source, created_at);

CREATE TABLE IF NOT EXISTS engine.search_history_results (
  search_id TEXT NOT NULL REFERENCES engine.search_history(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES engine.posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  analysis_error_code TEXT,
  analysis_error_message TEXT,
  analysis_attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  lease_expires_at TEXT,
  analysis_deferred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (search_id, post_id)
);
CREATE INDEX IF NOT EXISTS search_history_results_user_search_idx ON engine.search_history_results (user_id, search_id, position);
CREATE INDEX IF NOT EXISTS search_history_results_post_idx ON engine.search_history_results (post_id);
CREATE INDEX IF NOT EXISTS search_history_results_analysis_status_idx ON engine.search_history_results (user_id, analysis_status);
CREATE INDEX IF NOT EXISTS search_history_results_analysis_lease_idx ON engine.search_history_results (user_id, analysis_status, lease_expires_at);

-- ---------------------------------------------------------------------------
-- Lead analysis, leads, and reply suggestions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.lead_analysis (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL UNIQUE REFERENCES engine.posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  is_relevant INTEGER NOT NULL,
  classification TEXT NOT NULL,
  intent TEXT NOT NULL,
  intent_score INTEGER NOT NULL,
  relevance_score INTEGER NOT NULL,
  specificity_score INTEGER NOT NULL,
  opportunity_score INTEGER NOT NULL,
  score INTEGER NOT NULL,
  priority TEXT NOT NULL,
  explanation TEXT NOT NULL,
  suggested_reply TEXT,
  model_provider TEXT NOT NULL,
  feedback TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  business_context TEXT,
  requirements TEXT NOT NULL DEFAULT '[]',
  model_name TEXT,
  prompt_version TEXT,
  post_intent TEXT,
  topics TEXT NOT NULL DEFAULT '[]',
  feedback_updated_at TEXT
);
CREATE INDEX IF NOT EXISTS lead_analysis_user_idx ON engine.lead_analysis (user_id);
CREATE INDEX IF NOT EXISTS lead_analysis_feedback_idx ON engine.lead_analysis (user_id, feedback) WHERE feedback IS NOT NULL;

CREATE TABLE IF NOT EXISTS engine.leads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES engine.posts(id) ON DELETE CASCADE,
  analysis_id TEXT NOT NULL REFERENCES engine.lead_analysis(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'New',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS leads_user_created_idx ON engine.leads (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_user_status_idx ON engine.leads (user_id, status);
CREATE INDEX IF NOT EXISTS leads_user_analysis_idx ON engine.leads (user_id, analysis_id);

CREATE TABLE IF NOT EXISTS engine.reply_suggestions (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES engine.leads(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  generated_content TEXT NOT NULL,
  model_provider TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  sent_at TEXT,
  remote_reply_id TEXT,
  send_source TEXT NOT NULL DEFAULT 'manual'
);
CREATE INDEX IF NOT EXISTS reply_suggestions_lead_idx ON engine.reply_suggestions (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reply_suggestions_user_idx ON engine.reply_suggestions (user_id);
CREATE INDEX IF NOT EXISTS reply_suggestions_lead_user_idx ON engine.reply_suggestions (lead_id, user_id);
CREATE INDEX IF NOT EXISTS reply_suggestions_pending_idx ON engine.reply_suggestions (user_id, lead_id) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS reply_suggestions_sent_source_idx ON engine.reply_suggestions (user_id, send_source, sent_at DESC) WHERE sent_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Feedback learning
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.user_learning_profiles (
  user_id TEXT PRIMARY KEY REFERENCES engine.users(id) ON DELETE CASCADE,
  feedback_fingerprint TEXT NOT NULL,
  feedback_count INTEGER NOT NULL DEFAULT 0,
  relevant_count INTEGER NOT NULL DEFAULT 0,
  irrelevant_count INTEGER NOT NULL DEFAULT 0,
  last_learned_at TEXT NOT NULL DEFAULT engine.now_iso(),
  preferences TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso()
);

-- ---------------------------------------------------------------------------
-- Schedules and run history
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.search_schedules (
  user_id TEXT PRIMARY KEY REFERENCES engine.users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  goal TEXT NOT NULL DEFAULT '',
  keywords TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'ckelepel_threads',
  language TEXT NOT NULL DEFAULT 'all',
  result_limit INTEGER NOT NULL DEFAULT 20,
  auto_reply INTEGER NOT NULL DEFAULT 0,
  max_replies_per_run INTEGER NOT NULL DEFAULT 3,
  last_run_at TEXT,
  last_run_status TEXT,
  last_run_error TEXT,
  last_fetched_count INTEGER NOT NULL DEFAULT 0,
  last_replied_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  community_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS engine.search_schedule_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL DEFAULT 'hourly',
  status TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  keywords TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'ckelepel_threads',
  auto_reply INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT engine.now_iso(),
  finished_at TEXT NOT NULL DEFAULT engine.now_iso(),
  fetched_count INTEGER NOT NULL DEFAULT 0,
  leads_saved_count INTEGER NOT NULL DEFAULT 0,
  replied_count INTEGER NOT NULL DEFAULT 0,
  analysis_pending INTEGER NOT NULL DEFAULT 0,
  search_history_id TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS search_schedule_runs_user_started_idx ON engine.search_schedule_runs (user_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- Automation reliability, jobs, and reply outcomes
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.automation_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS automation_events_user_created_idx ON engine.automation_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS automation_events_user_level_idx ON engine.automation_events (user_id, level, created_at DESC);
CREATE INDEX IF NOT EXISTS automation_events_user_kind_idx ON engine.automation_events (user_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS engine.automation_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  alert_key TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  first_seen_at TEXT NOT NULL DEFAULT engine.now_iso(),
  last_seen_at TEXT NOT NULL DEFAULT engine.now_iso(),
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, alert_key)
);
CREATE INDEX IF NOT EXISTS automation_alerts_user_active_idx ON engine.automation_alerts (user_id, resolved_at, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS engine.automation_reply_claims (
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  history_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed',
  claimed_at TEXT NOT NULL DEFAULT engine.now_iso(),
  lease_expires_at TEXT,
  reply_id TEXT,
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS automation_reply_claims_lease_idx ON engine.automation_reply_claims (user_id, status, lease_expires_at);

CREATE TABLE IF NOT EXISTS engine.automation_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  available_at TEXT NOT NULL DEFAULT engine.now_iso(),
  lease_expires_at TEXT,
  last_error TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  completed_at TEXT,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS automation_jobs_claim_idx ON engine.automation_jobs (user_id, status, type, available_at, created_at);
CREATE INDEX IF NOT EXISTS automation_jobs_lease_idx ON engine.automation_jobs (user_id, status, lease_expires_at);
CREATE INDEX IF NOT EXISTS automation_jobs_user_created_idx ON engine.automation_jobs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS engine.reply_outcomes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  reply_id TEXT NOT NULL REFERENCES engine.reply_suggestions(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES engine.leads(id) ON DELETE CASCADE,
  sent_at TEXT,
  evaluation TEXT NOT NULL DEFAULT 'pending',
  rejection_reason TEXT,
  rejection_notes TEXT,
  model_provider TEXT NOT NULL DEFAULT 'unknown',
  prompt_version TEXT,
  lead_score INTEGER,
  lead_category TEXT,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, reply_id)
);
CREATE INDEX IF NOT EXISTS reply_outcomes_user_created_idx ON engine.reply_outcomes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reply_outcomes_user_evaluation_idx ON engine.reply_outcomes (user_id, evaluation, created_at DESC);

-- ---------------------------------------------------------------------------
-- Local business leads (Google Places)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS engine.local_business_leads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  place_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT,
  address TEXT,
  phone TEXT,
  website_url TEXT,
  website_status TEXT NOT NULL DEFAULT 'NO_WEBSITE',
  google_maps_url TEXT,
  latitude REAL,
  longitude REAL,
  rating REAL,
  review_count INTEGER,
  business_status TEXT,
  source TEXT NOT NULL DEFAULT 'google_places',
  confidence TEXT NOT NULL DEFAULT 'low',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  contacted INTEGER NOT NULL DEFAULT 0,
  contacted_at TEXT,
  UNIQUE (user_id, place_id)
);
CREATE INDEX IF NOT EXISTS local_business_leads_user_updated_idx ON engine.local_business_leads (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS local_business_leads_user_contacted_idx ON engine.local_business_leads (user_id, contacted);

CREATE TABLE IF NOT EXISTS engine.local_lead_search_areas (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  website_filter TEXT NOT NULL DEFAULT 'all',
  require_phone INTEGER NOT NULL DEFAULT 0,
  north REAL NOT NULL,
  south REAL NOT NULL,
  east REAL NOT NULL,
  west REAL NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS local_lead_search_areas_user_fetched_idx ON engine.local_lead_search_areas (user_id, fetched_at DESC);

-- ---------------------------------------------------------------------------
-- Composite indexes for hot query paths (worker/migrations/0002_query_indexes.sql)
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS automation_jobs_user_created_id_idx
  ON engine.automation_jobs (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS automation_jobs_user_status_created_idx
  ON engine.automation_jobs (user_id, status, created_at, id);
CREATE INDEX IF NOT EXISTS search_schedule_runs_user_started_full_idx
  ON engine.search_schedule_runs (user_id, started_at DESC, finished_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS search_history_results_post_user_search_idx
  ON engine.search_history_results (post_id, user_id, search_id);
