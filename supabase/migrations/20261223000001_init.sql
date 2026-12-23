-- Threads Lead Finder - initial schema (PRD v2.0 MVP)
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261223000001_init.sql
-- or paste into the Supabase SQL editor.
--
-- Every table is owned by a user and protected by row level security:
-- authenticated users can only read and mutate rows where auth.uid() matches.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.connected_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('threads')),
  provider_user_id text not null,
  username text not null,
  access_token_encrypted text not null,
  token_expires_at timestamptz,
  connection_status text not null default 'connected'
    check (connection_status in ('connected', 'expired', 'disconnected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table if not exists public.search_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  data_source text not null check (data_source in ('demo', 'threads', 'manual')),
  keyword text not null,
  parameters jsonb not null default '{}'::jsonb,
  status text not null
    check (status in ('completed', 'empty', 'failed', 'rate_limited')),
  result_count integer not null default 0 check (result_count >= 0),
  error_message text,
  created_at timestamptz not null default now()
);

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null check (source in ('demo', 'threads', 'manual')),
  external_post_id text not null,
  author_identifier text not null default '',
  content text not null,
  permalink text,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, source, external_post_id)
);

create table if not exists public.lead_analysis (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null unique references public.posts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  is_relevant boolean not null,
  classification text not null
    check (
      classification in (
        'Website Development Needed',
        'Website Redesign Needed',
        'E-commerce Website Needed',
        'Web Application Needed',
        'Looking for Web Developer',
        'General Business Discussion',
        'Not Relevant'
      )
    ),
  intent text not null,
  intent_score integer not null check (intent_score between 0 and 100),
  relevance_score integer not null check (relevance_score between 0 and 100),
  specificity_score integer not null check (specificity_score between 0 and 100),
  opportunity_score integer not null check (opportunity_score between 0 and 100),
  score integer not null check (score between 0 and 100),
  priority text not null check (priority in ('High', 'Medium', 'Low')),
  explanation text not null,
  suggested_reply text,
  model_provider text not null,
  feedback text check (feedback in ('relevant', 'irrelevant')),
  created_at timestamptz not null default now()
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  analysis_id uuid not null references public.lead_analysis (id) on delete cascade,
  status text not null default 'New'
    check (status in ('New', 'Qualified', 'Contacted', 'Converted', 'Not Interested')),
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, post_id)
);

create table if not exists public.reply_suggestions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  generated_content text not null,
  model_provider text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

create index if not exists connected_accounts_user_idx
  on public.connected_accounts (user_id);
create index if not exists search_history_user_created_idx
  on public.search_history (user_id, created_at desc);
create index if not exists posts_user_source_idx
  on public.posts (user_id, source);
create index if not exists lead_analysis_user_idx
  on public.lead_analysis (user_id);
create index if not exists leads_user_created_idx
  on public.leads (user_id, created_at desc);
create index if not exists leads_user_status_idx
  on public.leads (user_id, status);
create index if not exists reply_suggestions_lead_idx
  on public.reply_suggestions (lead_id, created_at desc);
create index if not exists reply_suggestions_user_idx
  on public.reply_suggestions (user_id);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists connected_accounts_set_updated_at on public.connected_accounts;
create trigger connected_accounts_set_updated_at
  before update on public.connected_accounts
  for each row execute function public.set_updated_at();

drop trigger if exists leads_set_updated_at on public.leads;
create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

drop trigger if exists reply_suggestions_set_updated_at on public.reply_suggestions;
create trigger reply_suggestions_set_updated_at
  before update on public.reply_suggestions
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- New auth user -> profile (and backfill existing users)
-- ---------------------------------------------------------------------------

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

insert into public.profiles (id, email, full_name)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(u.raw_user_meta_data ->> 'full_name', '')
from auth.users u
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.connected_accounts enable row level security;
alter table public.search_history enable row level security;
alter table public.posts enable row level security;
alter table public.lead_analysis enable row level security;
alter table public.leads enable row level security;
alter table public.reply_suggestions enable row level security;

drop policy if exists "profiles_own" on public.profiles;
create policy "profiles_own"
  on public.profiles
  for all
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "connected_accounts_own" on public.connected_accounts;
create policy "connected_accounts_own"
  on public.connected_accounts
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "search_history_own" on public.search_history;
create policy "search_history_own"
  on public.search_history
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "posts_own" on public.posts;
create policy "posts_own"
  on public.posts
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "lead_analysis_own" on public.lead_analysis;
create policy "lead_analysis_own"
  on public.lead_analysis
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "leads_own" on public.leads;
create policy "leads_own"
  on public.leads
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "reply_suggestions_own" on public.reply_suggestions;
create policy "reply_suggestions_own"
  on public.reply_suggestions
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Grants (anon gets nothing; authenticated goes through RLS)
-- ---------------------------------------------------------------------------

revoke all on
  public.profiles,
  public.connected_accounts,
  public.search_history,
  public.posts,
  public.lead_analysis,
  public.leads,
  public.reply_suggestions
from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.profiles,
  public.connected_accounts,
  public.search_history,
  public.posts,
  public.lead_analysis,
  public.leads,
  public.reply_suggestions
to authenticated;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Ask PostgREST to pick up the new schema immediately.
notify pgrst, 'reload schema';
