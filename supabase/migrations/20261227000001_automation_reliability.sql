-- Threads Lead Finder - automation observability, atomic reply claims,
-- durable jobs, health monitoring, and reply outcome quality feedback.
-- Apply after 20261226000003_analysis_deferred.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261227000001_automation_reliability.sql
-- or paste into the Supabase SQL editor.

-- ---------------------------------------------------------------------------
-- Observability events and deduplicated alerts
-- ---------------------------------------------------------------------------

create table if not exists public.automation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  level text not null default 'info'
    check (level in ('info', 'warning', 'error')),
  message text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists automation_events_user_created_idx
  on public.automation_events (user_id, created_at desc);
create index if not exists automation_events_user_level_idx
  on public.automation_events (user_id, level, created_at desc);
create index if not exists automation_events_user_kind_idx
  on public.automation_events (user_id, kind, created_at desc);

create table if not exists public.automation_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  alert_key text not null,
  severity text not null default 'warning'
    check (severity in ('warning', 'error')),
  title text not null default '',
  message text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, alert_key)
);

create index if not exists automation_alerts_user_active_idx
  on public.automation_alerts (user_id, resolved_at, last_seen_at desc);

-- ---------------------------------------------------------------------------
-- Atomic per-post reply claims with recoverable leases
-- ---------------------------------------------------------------------------

create table if not exists public.automation_reply_claims (
  user_id uuid not null references auth.users (id) on delete cascade,
  post_id text not null,
  lead_id text not null,
  history_id text not null,
  status text not null default 'claimed'
    check (status in ('claimed', 'sent')),
  claimed_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  reply_id text,
  updated_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create index if not exists automation_reply_claims_lease_idx
  on public.automation_reply_claims (user_id, status, lease_expires_at);

-- Pending reply lookups used by the scheduler retry sweep.
create index if not exists reply_suggestions_pending_idx
  on public.reply_suggestions (user_id, lead_id)
  where sent_at is null;
create index if not exists reply_suggestions_sent_source_idx
  on public.reply_suggestions (user_id, send_source, sent_at desc)
  where sent_at is not null;

-- ---------------------------------------------------------------------------
-- Durable automation jobs (discovery, analysis, reply)
-- ---------------------------------------------------------------------------

create table if not exists public.automation_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('discovery', 'analysis', 'reply')),
  dedupe_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'dead_letter')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 20),
  available_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  last_error text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (user_id, dedupe_key)
);

create index if not exists automation_jobs_claim_idx
  on public.automation_jobs (user_id, status, type, available_at, created_at);
create index if not exists automation_jobs_lease_idx
  on public.automation_jobs (user_id, status, lease_expires_at);
create index if not exists automation_jobs_user_created_idx
  on public.automation_jobs (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Replies as configurable defaults
-- ---------------------------------------------------------------------------

create table if not exists public.reply_outcomes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  reply_id uuid not null references public.reply_suggestions (id) on delete cascade,
  lead_id uuid not null references public.leads (id) on delete cascade,
  sent_at timestamptz,
  evaluation text not null default 'pending'
    check (evaluation in ('pending', 'good', 'bad')),
  rejection_reason text
    check (
      rejection_reason is null or rejection_reason in (
        'off_topic',
        'too_generic',
        'too_salesy',
        'wrong_language',
        'wrong_details',
        'other'
      )
    ),
  rejection_notes text,
  model_provider text not null default 'unknown',
  prompt_version text,
  lead_score integer,
  lead_category text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, reply_id)
);

create index if not exists reply_outcomes_user_created_idx
  on public.reply_outcomes (user_id, created_at desc);
create index if not exists reply_outcomes_user_evaluation_idx
  on public.reply_outcomes (user_id, evaluation, created_at desc);

-- ---------------------------------------------------------------------------
-- Updated-at triggers
-- ---------------------------------------------------------------------------

drop trigger if exists automation_alerts_set_updated_at
  on public.automation_alerts;
create trigger automation_alerts_set_updated_at
  before update on public.automation_alerts
  for each row execute function public.set_updated_at();

drop trigger if exists automation_reply_claims_set_updated_at
  on public.automation_reply_claims;
create trigger automation_reply_claims_set_updated_at
  before update on public.automation_reply_claims
  for each row execute function public.set_updated_at();

drop trigger if exists automation_jobs_set_updated_at
  on public.automation_jobs;
create trigger automation_jobs_set_updated_at
  before update on public.automation_jobs
  for each row execute function public.set_updated_at();

drop trigger if exists reply_outcomes_set_updated_at
  on public.reply_outcomes;
create trigger reply_outcomes_set_updated_at
  before update on public.reply_outcomes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.automation_events enable row level security;
alter table public.automation_alerts enable row level security;
alter table public.automation_reply_claims enable row level security;
alter table public.automation_jobs enable row level security;
alter table public.reply_outcomes enable row level security;

drop policy if exists "automation_events_own" on public.automation_events;
create policy "automation_events_own"
  on public.automation_events
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "automation_alerts_own" on public.automation_alerts;
create policy "automation_alerts_own"
  on public.automation_alerts
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "automation_reply_claims_own" on public.automation_reply_claims;
create policy "automation_reply_claims_own"
  on public.automation_reply_claims
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "automation_jobs_own" on public.automation_jobs;
create policy "automation_jobs_own"
  on public.automation_jobs
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "reply_outcomes_own" on public.reply_outcomes;
create policy "reply_outcomes_own"
  on public.reply_outcomes
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on
  public.automation_events,
  public.automation_alerts,
  public.automation_reply_claims,
  public.automation_jobs,
  public.reply_outcomes
from anon;

grant select, insert, update, delete on
  public.automation_events,
  public.automation_alerts,
  public.automation_reply_claims,
  public.automation_jobs,
  public.reply_outcomes
to authenticated;

-- ---------------------------------------------------------------------------
-- Atomic claim functions
-- ---------------------------------------------------------------------------

create or replace function public.claim_automation_reply(
  p_user_id uuid,
  p_post_id text,
  p_lead_id text,
  p_history_id text,
  p_now timestamptz,
  p_lease_expires_at timestamptz
)
returns setof public.automation_reply_claims
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.automation_reply_claims%rowtype;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not authorized';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':' || p_post_id, 0)
  );

  select *
  into existing
  from public.automation_reply_claims
  where user_id = p_user_id and post_id = p_post_id
  for update;

  if found then
    if existing.status = 'sent' then
      return;
    end if;
    if existing.lease_expires_at is not null
      and existing.lease_expires_at > p_now then
      return;
    end if;
    update public.automation_reply_claims
    set lead_id = p_lead_id,
        history_id = p_history_id,
        status = 'claimed',
        claimed_at = p_now,
        lease_expires_at = p_lease_expires_at,
        reply_id = null,
        updated_at = p_now
    where user_id = p_user_id and post_id = p_post_id
    returning * into existing;
    return next existing;
    return;
  end if;

  insert into public.automation_reply_claims (
    user_id,
    post_id,
    lead_id,
    history_id,
    status,
    claimed_at,
    lease_expires_at,
    updated_at
  )
  values (
    p_user_id,
    p_post_id,
    p_lead_id,
    p_history_id,
    'claimed',
    p_now,
    p_lease_expires_at,
    p_now
  )
  returning * into existing;
  return next existing;
end;
$$;

create or replace function public.claim_automation_job(
  p_user_id uuid,
  p_types text[],
  p_now timestamptz,
  p_lease_expires_at timestamptz,
  p_job_id uuid default null
)
returns setof public.automation_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.automation_jobs%rowtype;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not authorized';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':automation_jobs', 0)
  );

  select *
  into claimed
  from public.automation_jobs
  where user_id = p_user_id
    and (p_job_id is null or id = p_job_id)
    and (p_types is null or type = any (p_types))
    and (
      (status = 'pending' and available_at <= p_now)
      or (
        status = 'running'
        and lease_expires_at is not null
        and lease_expires_at <= p_now
      )
    )
  order by available_at asc, created_at asc
  limit 1
  for update skip locked;

  if not found then
    return;
  end if;

  update public.automation_jobs
  set status = 'running',
      attempts = attempts + 1,
      lease_expires_at = p_lease_expires_at,
      updated_at = p_now
  where id = claimed.id
  returning * into claimed;

  return next claimed;
end;
$$;

revoke all on function public.claim_automation_reply(
  uuid, text, text, text, timestamptz, timestamptz
) from public, anon;
grant execute on function public.claim_automation_reply(
  uuid, text, text, text, timestamptz, timestamptz
) to authenticated, service_role;

revoke all on function public.claim_automation_job(
  uuid, text[], timestamptz, timestamptz, uuid
) from public, anon;
grant execute on function public.claim_automation_job(
  uuid, text[], timestamptz, timestamptz, uuid
) to authenticated, service_role;

notify pgrst, 'reload schema';
