-- Hourly automation run history for the sidebar Automation page.
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261225000002_search_schedule_runs.sql

create table if not exists public.search_schedule_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  trigger text not null default 'hourly' check (trigger in ('hourly', 'manual')),
  status text not null check (status in ('success', 'partial', 'failed')),
  goal text not null default '',
  keywords text[] not null default '{}',
  source text not null default 'ckelepel_threads',
  auto_reply boolean not null default false,
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now(),
  fetched_count integer not null default 0 check (fetched_count >= 0),
  leads_saved_count integer not null default 0 check (leads_saved_count >= 0),
  replied_count integer not null default 0 check (replied_count >= 0),
  analysis_pending boolean not null default false,
  search_history_id uuid references public.search_history (id) on delete set null,
  error_message text,
  created_at timestamptz not null default now()
);

create index if not exists search_schedule_runs_user_started_idx
  on public.search_schedule_runs (user_id, started_at desc);

alter table public.search_schedule_runs enable row level security;

drop policy if exists "search_schedule_runs_own" on public.search_schedule_runs;
create policy "search_schedule_runs_own"
  on public.search_schedule_runs
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.search_schedule_runs from anon;
grant select, insert, update, delete on public.search_schedule_runs to authenticated;

notify pgrst, 'reload schema';
