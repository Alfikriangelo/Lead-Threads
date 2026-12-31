-- Restore reliable pg_cron + pg_net triggers for the shared Rust engine.
--
-- The automation routes are served by the Vercel Rust function at
-- https://lead-threads.vercel.app/api/cron/* (protected by CRON_SECRET), so
-- Postgres can drive the hourly learning/schedule sweep and the per-minute
-- analysis/reply queue again. GitHub Actions scheduled workflows were not
-- firing reliably, which left queued manual/scheduled analyses undrained.
--
-- The earlier unschedule migration remains in history; this migration is
-- idempotent so it can be applied safely on fresh and existing databases.
-- Requires the lead_threads_cron_secret entry in Supabase Vault.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261230000003_reinstate_pg_cron_engine_triggers.sql

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname in (
  'hourly-automation-learn',
  'hourly-automation-schedule',
  'minute-automation-queue-process'
);

select cron.schedule(
  'hourly-automation-learn',
  '6 * * * *',
  $job$
  select net.http_post(
    url := 'https://lead-threads.vercel.app/api/cron/learn',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'lead_threads_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $job$
);

select cron.schedule(
  'hourly-automation-schedule',
  '7 * * * *',
  $job$
  select net.http_post(
    url := 'https://lead-threads.vercel.app/api/cron/schedule',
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
