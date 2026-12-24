-- Threads Lead Finder - universal post intent + goal search support
-- Apply after 20261224000002_search_result_analysis_status.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000003_search_goal_and_post_intent.sql
-- or paste into the Supabase SQL editor.
--
-- Adds nullable/normalized analysis signals used by goal-based (natural
-- language) search filtering. Goal text and the generated search plan are
-- stored in the existing search_history.parameters jsonb column, so no new
-- columns are needed there. Existing analyses stay valid: rows with a null
-- post_intent fall back to their category and post content when filtering.

-- ---------------------------------------------------------------------------
-- lead_analysis
-- ---------------------------------------------------------------------------

alter table public.lead_analysis
  add column if not exists post_intent text,
  add column if not exists topics text[] not null default '{}'::text[];

alter table public.lead_analysis
  drop constraint if exists lead_analysis_post_intent_check;
alter table public.lead_analysis
  add constraint lead_analysis_post_intent_check
  check (
    post_intent is null
    or post_intent in (
      'needs_service',
      'hiring',
      'offering_service',
      'discussion',
      'other'
    )
  );

-- Ask PostgREST to pick up the new columns and constraints immediately.
notify pgrst, 'reload schema';
