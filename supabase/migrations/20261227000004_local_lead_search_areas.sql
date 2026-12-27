-- Cache of map viewports already fetched from Google Places so panning back
-- to a saved area does not call Google again. Scoped per owner and query.
-- Apply after 20261227000003_local_business_leads.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261227000004_local_lead_search_areas.sql

create table if not exists public.local_lead_search_areas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  query text not null,
  website_filter text not null default 'all'
    check (website_filter in ('all', 'no_website', 'no_real_website', 'has_website')),
  require_phone boolean not null default false,
  north double precision not null check (north between -90 and 90),
  south double precision not null check (south between -90 and 90),
  east double precision not null check (east between -180 and 180),
  west double precision not null check (west between -180 and 180),
  fetched_at timestamptz not null default now(),
  check (north > south),
  check (east > west)
);

create index if not exists local_lead_search_areas_user_fetched_idx
  on public.local_lead_search_areas (user_id, fetched_at desc);

alter table public.local_lead_search_areas enable row level security;

drop policy if exists "local_lead_search_areas_own" on public.local_lead_search_areas;
create policy "local_lead_search_areas_own"
  on public.local_lead_search_areas
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.local_lead_search_areas from anon;
grant select, insert, update, delete on public.local_lead_search_areas to authenticated;

notify pgrst, 'reload schema';
