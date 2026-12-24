-- Hourly search automation: per-user schedule configuration and last-run summary.
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261225000001_search_schedules.sql

create table if not exists public.search_schedules (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null default false,
  goal text not null default '',
  keywords text[] not null default '{}',
  source text not null default 'ckelepel_threads',
  language text not null default 'all' check (language in ('all', 'id', 'en')),
  result_limit integer not null default 20 check (result_limit between 1 and 100),
  auto_reply boolean not null default false,
  max_replies_per_run integer not null default 3 check (max_replies_per_run between 1 and 20),
  last_run_at timestamptz,
  last_run_status text check (last_run_status in ('success', 'partial', 'failed')),
  last_run_error text,
  last_fetched_count integer not null default 0 check (last_fetched_count >= 0),
  last_replied_count integer not null default 0 check (last_replied_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.search_schedules enable row level security;

drop policy if exists "search_schedules_own" on public.search_schedules;
create policy "search_schedules_own"
  on public.search_schedules
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists search_schedules_set_updated_at on public.search_schedules;
create trigger search_schedules_set_updated_at
  before update on public.search_schedules
  for each row execute function public.set_updated_at();

revoke all on public.search_schedules from anon;
grant select, insert, update, delete on public.search_schedules to authenticated;

notify pgrst, 'reload schema';
