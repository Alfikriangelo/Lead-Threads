-- Threads Lead Finder - analysis queue leases and recovery
-- Apply after 20261224000004_reply_send_tracking.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000005_analysis_queue_leases.sql
-- or paste into the Supabase SQL editor.
--
-- AI analysis now runs in bounded batches driven by POST
-- /api/search-history/:id/process. Workers atomically claim pending rows with
-- a short lease; a running row whose lease expired is reclaimed by the next
-- worker so interrupted requests can never leave a post stuck forever.
-- Existing rows stuck in 'running' from the old after() worker are requeued
-- as pending so they are analyzed on the next visit.

alter table public.search_history_results
  add column if not exists lease_expires_at timestamptz;

update public.search_history_results
set analysis_status = 'pending',
    lease_expires_at = null,
    updated_at = now()
where analysis_status = 'running';

create index if not exists search_history_results_analysis_lease_idx
  on public.search_history_results
  (user_id, search_id, analysis_status, lease_expires_at);

-- A post that has appeared in a search is never returned again by later
-- searches for the same user, even after its history entry is deleted.
-- Backfill posts linked to existing search results.
alter table public.posts
  add column if not exists seen_in_search_at timestamptz;

update public.posts p
set seen_in_search_at = coalesce(
  (
    select max(r.updated_at)
    from public.search_history_results r
    where r.post_id = p.id
  ),
  now()
)
where p.seen_in_search_at is null
  and exists (
    select 1
    from public.search_history_results r
    where r.post_id = p.id
  );

-- Ask PostgREST to pick up the new column and index immediately.
notify pgrst, 'reload schema';
