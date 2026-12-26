-- Owner-only Threads Communities merged into the combined live Threads search:
-- 1. Persist the allowlisted community a post was found in.
-- 2. Persist the owner's selected Threads Communities for hourly automation.
-- Apply after 20261227000001_automation_reliability.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261227000002_threads_community_search.sql

alter table public.posts
  add column if not exists community_id text;

alter table public.posts
  drop constraint if exists posts_community_id_check;
alter table public.posts
  add constraint posts_community_id_check
  check (
    community_id is null
    or community_id in (
      '18399895213044171',
      '18385410463067787',
      '18277495162083069'
    )
  );

alter table public.search_schedules
  add column if not exists community_ids jsonb not null default '[]'::jsonb;

alter table public.search_schedules
  drop constraint if exists search_schedules_community_ids_array;
alter table public.search_schedules
  add constraint search_schedules_community_ids_array
  check (jsonb_typeof(community_ids) = 'array');
