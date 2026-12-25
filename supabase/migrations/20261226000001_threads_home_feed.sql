-- Owner-only Threads home-feed scraping:
-- 1. Encrypted per-user Threads session cookie table.
-- 2. Allow the owner-only threads_home_feed source on search history and posts.
-- Apply after 20261225000004_reply_send_source.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226000001_threads_home_feed.sql

create table if not exists public.threads_home_feed_cookies (
  user_id uuid primary key references auth.users (id) on delete cascade,
  cookie_encrypted text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.threads_home_feed_cookies enable row level security;

drop policy if exists "threads_home_feed_cookies_own" on public.threads_home_feed_cookies;
create policy "threads_home_feed_cookies_own"
  on public.threads_home_feed_cookies
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists threads_home_feed_cookies_set_updated_at on public.threads_home_feed_cookies;
create trigger threads_home_feed_cookies_set_updated_at
  before update on public.threads_home_feed_cookies
  for each row execute function public.set_updated_at();

revoke all on public.threads_home_feed_cookies from anon;
grant select, insert, update, delete on public.threads_home_feed_cookies to authenticated;

alter table public.search_history
  drop constraint if exists search_history_data_source_check;
alter table public.search_history
  add constraint search_history_data_source_check
  check (
    data_source in (
      'demo',
      'threads',
      'ckelepel_threads',
      'threads_home_feed',
      'manual'
    )
  );

alter table public.posts
  drop constraint if exists posts_source_check;
alter table public.posts
  add constraint posts_source_check
  check (
    source in (
      'demo',
      'threads',
      'ckelepel_threads',
      'threads_home_feed',
      'manual'
    )
  );

notify pgrst, 'reload schema';
