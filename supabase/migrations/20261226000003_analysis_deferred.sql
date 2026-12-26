-- Threads Lead Finder - deferred AI analysis queue metadata
-- Apply after 20261226000002_queue_pg_cron.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226000003_analysis_deferred.sql
-- or paste into the Supabase SQL editor.
--
-- Posts beyond the per-search priority cap are no longer permanently skipped.
-- They stay pending with analysis_deferred = true and unseen until background
-- batches drain the queue and complete their analysis.

alter table public.search_history_results
  add column if not exists analysis_deferred boolean not null default false;

-- Ask PostgREST to pick up the new column immediately.
notify pgrst, 'reload schema';
