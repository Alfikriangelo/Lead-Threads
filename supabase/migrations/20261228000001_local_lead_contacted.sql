-- Track whether a saved local business lead has been contacted.
-- Contacted local leads appear in a separate group on the Leads page; they
-- stay in local_business_leads and never enter Threads reply automation.
-- Apply after 20261227000004_local_lead_search_areas.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261228000001_local_lead_contacted.sql

alter table public.local_business_leads
  add column if not exists contacted boolean not null default false,
  add column if not exists contacted_at timestamptz;

create index if not exists local_business_leads_user_contacted_idx
  on public.local_business_leads (user_id, contacted, contacted_at desc);

notify pgrst, 'reload schema';
