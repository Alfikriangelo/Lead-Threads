-- AI Content Intelligence & Generation System (PRD v1.0).
--
-- Extends the existing Tech Content tables in place (content_posts stays the
-- generated content / draft management table) and adds the PRD's brief,
-- review, and generation-run tables plus audience/writing configuration.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20270101000003_content_intelligence.sql

-- ---------------------------------------------------------------------------
-- Audience context + writing style configuration (FR-02, section 7.2)
-- ---------------------------------------------------------------------------
ALTER TABLE engine.content_schedules
  ALTER COLUMN language SET DEFAULT 'id';

ALTER TABLE engine.content_schedules
  ADD COLUMN IF NOT EXISTS tone TEXT NOT NULL DEFAULT 'casual',
  ADD COLUMN IF NOT EXISTS writing_style TEXT NOT NULL DEFAULT 'conversational',
  ADD COLUMN IF NOT EXISTS technical_depth TEXT NOT NULL DEFAULT 'intermediate',
  ADD COLUMN IF NOT EXISTS max_characters INTEGER NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS auto_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS max_revision INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS duplicate_detection INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS human_approval INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS primary_audience TEXT NOT NULL DEFAULT 'Software developers',
  ADD COLUMN IF NOT EXISTS secondary_audience TEXT NOT NULL DEFAULT 'Tech enthusiasts, freelancers, startup founders, business owners, digital product builders',
  ADD COLUMN IF NOT EXISTS writing_personality TEXT NOT NULL DEFAULT 'Hands-on builder sharing practical observations';

-- ---------------------------------------------------------------------------
-- Content generation runs: incremental persistence + unique request ids +
-- token/cost tracking (sections 10.3 and 11)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS engine.content_generations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',
  slot_key TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  stage TEXT NOT NULL DEFAULT 'queued',
  topic_input TEXT NOT NULL DEFAULT '',
  topic_analysis TEXT NOT NULL DEFAULT '',
  angles TEXT NOT NULL DEFAULT '[]',
  selected_angle TEXT NOT NULL DEFAULT '',
  brief TEXT NOT NULL DEFAULT '',
  draft TEXT NOT NULL DEFAULT '',
  review TEXT NOT NULL DEFAULT '',
  content_post_id TEXT REFERENCES engine.content_posts(id) ON DELETE SET NULL,
  error_code TEXT,
  error_message TEXT,
  prompt_version TEXT NOT NULL DEFAULT 'v1.0',
  model_provider TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso(),
  UNIQUE (user_id, request_id)
);
CREATE INDEX IF NOT EXISTS content_generations_user_created_idx
  ON engine.content_generations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS content_generations_status_idx
  ON engine.content_generations (status, updated_at);
-- Prevent two simultaneous AI generations for the same user; a crashed run is
-- marked failed before the next attempt.
CREATE UNIQUE INDEX IF NOT EXISTS content_generations_user_running_idx
  ON engine.content_generations (user_id)
  WHERE status = 'running';

-- ---------------------------------------------------------------------------
-- Content briefs (PRD 8.1 + topic analysis / angles / hooks metadata)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS engine.content_briefs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  content_post_id TEXT REFERENCES engine.content_posts(id) ON DELETE CASCADE,
  generation_id TEXT REFERENCES engine.content_generations(id) ON DELETE SET NULL,
  topic_id TEXT,
  topic TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  topic_analysis TEXT NOT NULL DEFAULT '{}',
  audience TEXT NOT NULL,
  pillar TEXT NOT NULL,
  format TEXT NOT NULL,
  angle TEXT NOT NULL,
  angle_type TEXT NOT NULL DEFAULT '',
  angles_json TEXT NOT NULL DEFAULT '[]',
  pain_point TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  key_message TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT 'casual',
  technical_depth TEXT NOT NULL DEFAULT 'intermediate',
  cta TEXT NOT NULL DEFAULT 'None',
  max_characters INTEGER NOT NULL DEFAULT 500,
  hook_alternatives TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT engine.now_iso(),
  updated_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS content_briefs_user_created_idx
  ON engine.content_briefs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS content_briefs_post_idx
  ON engine.content_briefs (content_post_id);
CREATE INDEX IF NOT EXISTS content_briefs_generation_idx
  ON engine.content_briefs (generation_id);

-- ---------------------------------------------------------------------------
-- Content reviews (PRD 8.3) with weighted quality score + revision round
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS engine.content_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES engine.users(id) ON DELETE CASCADE,
  content_post_id TEXT REFERENCES engine.content_posts(id) ON DELETE CASCADE,
  generation_id TEXT REFERENCES engine.content_generations(id) ON DELETE SET NULL,
  review_round INTEGER NOT NULL DEFAULT 0,
  coherence_score INTEGER NOT NULL DEFAULT 0,
  relevance_score INTEGER NOT NULL DEFAULT 0,
  naturalness_score INTEGER NOT NULL DEFAULT 0,
  readability_score INTEGER NOT NULL DEFAULT 0,
  originality_score INTEGER NOT NULL DEFAULT 0,
  accuracy_score INTEGER NOT NULL DEFAULT 0,
  quality_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  quality_tier TEXT NOT NULL DEFAULT '',
  is_publishable INTEGER NOT NULL DEFAULT 0,
  feedback TEXT NOT NULL DEFAULT '{}',
  prompt_version TEXT NOT NULL DEFAULT 'v1.0',
  model_provider TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT engine.now_iso()
);
CREATE INDEX IF NOT EXISTS content_reviews_post_idx
  ON engine.content_reviews (content_post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS content_reviews_user_idx
  ON engine.content_reviews (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Generated content metadata on content_posts (FR-11 additional metadata)
-- ---------------------------------------------------------------------------
ALTER TABLE engine.content_posts
  ADD COLUMN IF NOT EXISTS topic_category TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS content_angle TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS angle_type TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS objective TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS key_message TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS pain_point TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS content_brief TEXT NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS brief_id TEXT,
  ADD COLUMN IF NOT EXISTS generation_id TEXT,
  ADD COLUMN IF NOT EXISTS hook TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS hook_type TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS hooks_json TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS quality_score DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS quality_tier TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS revision_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS model_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS prompt_version TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS duplicate_info TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS is_publishable INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS content_posts_user_generation_idx
  ON engine.content_posts (user_id, generation_id)
  WHERE generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_posts_user_quality_idx
  ON engine.content_posts (user_id, quality_score DESC)
  WHERE quality_score IS NOT NULL;
