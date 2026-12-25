-- Frequent queued-analysis worker using Supabase pg_cron + pg_net.
--
-- The hourly schedule job starts a search and drains as much queued analysis
-- as fits in its 40-second budget. AI pacing means some posts remain pending;
-- this worker drains those pending analyses every minute so high-scoring leads
-- are auto-replied the moment their classification completes instead of
-- waiting for the next hourly sweep. Item leases make overlapping runs safe.
--
-- Requires the same Vault secret as the hourly jobs:
--   lead_threads_cron_secret
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226000002_queue_pg_cron.sql

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname in ('minute-automation-queue-process');

select cron.schedule(
  'minute-automation-queue-process',
  '* * * * *',
  $job$
  select net.http_post(
    url := 'https://lead-threads.vercel.app/api/cron/process',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'lead_threads_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $job$
);
