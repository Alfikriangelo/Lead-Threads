-- Threads Lead Finder - reply send tracking
-- Apply after 20261224000003_search_goal_and_post_intent.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000004_reply_send_tracking.sql
-- or paste into the Supabase SQL editor.
--
-- Adds nullable tracking for reply drafts published explicitly by the user
-- through the optional Meta Threads API. Existing drafts remain unsent, and
-- the existing reply_suggestions_own RLS policy covers reading and updating
-- these columns because it applies to all commands for the owning user.

alter table public.reply_suggestions
  add column if not exists sent_at timestamptz,
  add column if not exists remote_reply_id text;

-- Ask PostgREST to pick up the new columns immediately.
notify pgrst, 'reload schema';
