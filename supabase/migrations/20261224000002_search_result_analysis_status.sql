-- Threads Lead Finder - per-post AI analysis status
-- Apply after 20261224000001_search_history_results.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000002_search_result_analysis_status.sql
-- or paste into the Supabase SQL editor.
--
-- Tracks background AI analysis per stored search result so the UI can show
-- pending/running/failed states and retry only unfinished or failed posts.
-- Existing result links with a stored analysis are backfilled as completed;
-- links from searches with analysis turned off are marked skipped.

-- ---------------------------------------------------------------------------
-- search_history_results
-- ---------------------------------------------------------------------------

alter table public.search_history_results
  add column if not exists analysis_status text not null default 'pending',
  add column if not exists analysis_error_code text,
  add column if not exists analysis_error_message text,
  add column if not exists analysis_attempts integer not null default 0,
  add column if not exists updated_at timestamptz not null default now();

alter table public.search_history_results
  drop constraint if exists search_history_results_analysis_status_check;
alter table public.search_history_results
  add constraint search_history_results_analysis_status_check
  check (
    analysis_status in (
      'pending',
      'running',
      'completed',
      'failed',
      'skipped'
    )
  );

alter table public.search_history_results
  drop constraint if exists search_history_results_analysis_attempts_check;
alter table public.search_history_results
  add constraint search_history_results_analysis_attempts_check
  check (analysis_attempts >= 0);

-- Backfill completed when an analysis already exists for the same owner/post.
update public.search_history_results r
set analysis_status = 'completed',
    updated_at = now()
where r.analysis_status = 'pending'
  and exists (
    select 1
    from public.lead_analysis a
    where a.user_id = r.user_id
      and a.post_id = r.post_id
  );

-- Backfill skipped for searches recorded with AI analysis turned off.
update public.search_history_results r
set analysis_status = 'skipped',
    updated_at = now()
from public.search_history h
where h.id = r.search_id
  and h.user_id = r.user_id
  and coalesce((h.parameters ->> 'analyze')::boolean, true) = false
  and r.analysis_status = 'pending';

create index if not exists search_history_results_analysis_status_idx
  on public.search_history_results (user_id, search_id, analysis_status);

-- Ask PostgREST to pick up the new columns and constraints immediately.
notify pgrst, 'reload schema';
