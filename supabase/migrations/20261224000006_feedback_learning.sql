-- Feedback-driven personalization: feedback timestamps + learned profiles.
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224000006_feedback_learning.sql

alter table public.lead_analysis
  add column if not exists feedback_updated_at timestamptz;

update public.lead_analysis
set feedback_updated_at = created_at
where feedback is not null and feedback_updated_at is null;

create index if not exists lead_analysis_feedback_idx
  on public.lead_analysis (user_id, feedback_updated_at desc)
  where feedback is not null;

create table if not exists public.user_learning_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  feedback_fingerprint text not null,
  feedback_count integer not null default 0 check (feedback_count >= 0),
  relevant_count integer not null default 0 check (relevant_count >= 0),
  irrelevant_count integer not null default 0 check (irrelevant_count >= 0),
  last_learned_at timestamptz not null default now(),
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_learning_profiles enable row level security;

drop policy if exists "user_learning_profiles_own" on public.user_learning_profiles;
create policy "user_learning_profiles_own"
  on public.user_learning_profiles
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists user_learning_profiles_set_updated_at on public.user_learning_profiles;
create trigger user_learning_profiles_set_updated_at
  before update on public.user_learning_profiles
  for each row execute function public.set_updated_at();

revoke all on public.user_learning_profiles from anon;
grant select, insert, update, delete on public.user_learning_profiles to authenticated;

notify pgrst, 'reload schema';
