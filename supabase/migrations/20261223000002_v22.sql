-- Threads Lead Finder - PRD v2.2 schema extension
-- Apply after 20261223000001_init.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261223000002_v22.sql
-- or paste into the Supabase SQL editor.
--
-- Preserves existing tables, rows, grants, and row level security policies.
-- Adds v2.2 source identifiers, nullable optional post fields, analysis
-- provenance fields, and search-history completion/error fields.

-- ---------------------------------------------------------------------------
-- search_history
-- ---------------------------------------------------------------------------

alter table public.search_history
  add column if not exists error_code text,
  add column if not exists completed_at timestamptz;

update public.search_history
set completed_at = coalesce(completed_at, created_at)
where completed_at is null;

alter table public.search_history
  drop constraint if exists search_history_data_source_check;
alter table public.search_history
  add constraint search_history_data_source_check
  check (data_source in ('demo', 'threads', 'ckelepel_threads', 'manual'));

alter table public.search_history
  drop constraint if exists search_history_status_check;
alter table public.search_history
  add constraint search_history_status_check
  check (
    status in (
      'queued',
      'running',
      'completed',
      'partial',
      'empty',
      'failed',
      'rate_limited'
    )
  );

-- ---------------------------------------------------------------------------
-- posts
-- ---------------------------------------------------------------------------

alter table public.posts
  add column if not exists retrieved_at timestamptz;

update public.posts
set retrieved_at = coalesce(retrieved_at, created_at)
where retrieved_at is null;

alter table public.posts
  alter column retrieved_at set default now(),
  alter column retrieved_at set not null;

alter table public.posts
  alter column author_identifier drop not null,
  alter column author_identifier drop default;

alter table public.posts
  alter column published_at drop not null,
  alter column published_at drop default;

alter table public.posts
  drop constraint if exists posts_source_check;
alter table public.posts
  add constraint posts_source_check
  check (source in ('demo', 'threads', 'ckelepel_threads', 'manual'));

-- ---------------------------------------------------------------------------
-- lead_analysis
-- ---------------------------------------------------------------------------

alter table public.lead_analysis
  add column if not exists business_context text,
  add column if not exists requirements jsonb not null default '[]'::jsonb,
  add column if not exists model_name text,
  add column if not exists prompt_version text;

-- ---------------------------------------------------------------------------
-- Additional indexes for common ownership and filter queries
-- ---------------------------------------------------------------------------

create index if not exists search_history_user_source_idx
  on public.search_history (user_id, data_source, created_at desc);
create index if not exists posts_user_source_created_idx
  on public.posts (user_id, source, created_at desc);
create index if not exists leads_user_analysis_idx
  on public.leads (user_id, analysis_id);
create index if not exists reply_suggestions_lead_user_idx
  on public.reply_suggestions (user_id, lead_id, created_at desc);

-- Ask PostgREST to pick up the new columns and constraints immediately.
notify pgrst, 'reload schema';
