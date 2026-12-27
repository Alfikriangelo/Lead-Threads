-- Local business leads discovered through Google Places API (New).
-- Separate from Threads post leads so they never enter reply automation.
-- Apply after 20261227000002_threads_community_search.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261227000003_local_business_leads.sql

create table if not exists public.local_business_leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  place_id text not null,
  name text not null,
  category text,
  address text,
  phone text,
  website_url text,
  website_status text not null default 'NO_WEBSITE'
    check (website_status in ('NO_WEBSITE', 'SOCIAL_ONLY', 'HAS_WEBSITE')),
  google_maps_url text,
  latitude double precision check (latitude is null or latitude between -90 and 90),
  longitude double precision check (longitude is null or longitude between -180 and 180),
  rating double precision check (rating is null or rating between 0 and 5),
  review_count integer check (review_count is null or review_count >= 0),
  business_status text,
  source text not null default 'google_places'
    check (source in ('google_places')),
  confidence text not null default 'low'
    check (confidence in ('high', 'medium', 'low')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, place_id)
);

create index if not exists local_business_leads_user_updated_idx
  on public.local_business_leads (user_id, updated_at desc);

alter table public.local_business_leads enable row level security;

drop trigger if exists local_business_leads_set_updated_at on public.local_business_leads;
create trigger local_business_leads_set_updated_at
  before update on public.local_business_leads
  for each row execute function public.set_updated_at();

drop policy if exists "local_business_leads_own" on public.local_business_leads;
create policy "local_business_leads_own"
  on public.local_business_leads
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.local_business_leads from anon;
grant select, insert, update, delete on public.local_business_leads to authenticated;

notify pgrst, 'reload schema';
