-- Threads Lead Finder - search history results
-- Apply after 20261223000002_v22.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000001_search_history_results.sql
-- or paste into the Supabase SQL editor.
--
-- Stores which posts each search returned (and their order) so a search
-- history entry can reopen its results, including posts that were never saved
-- as leads. Deleting a history record removes only its result links; stored
-- posts and analyses remain until workspace data deletion.

-- ---------------------------------------------------------------------------
-- search_history_results
-- ---------------------------------------------------------------------------

create table if not exists public.search_history_results (
  search_id uuid not null references public.search_history (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  position integer not null default 0 check (position >= 0),
  primary key (search_id, post_id)
);

create index if not exists search_history_results_user_search_idx
  on public.search_history_results (user_id, search_id, position);
create index if not exists search_history_results_post_idx
  on public.search_history_results (post_id);

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.search_history_results enable row level security;

drop policy if exists "search_history_results_own" on public.search_history_results;
create policy "search_history_results_own"
  on public.search_history_results
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Grants (anon gets nothing; authenticated goes through RLS)
-- ---------------------------------------------------------------------------

revoke all on public.search_history_results from anon;

grant select, insert, update, delete on public.search_history_results
  to authenticated;

-- Ask PostgREST to pick up the new table immediately.
notify pgrst, 'reload schema';
