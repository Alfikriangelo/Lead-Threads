-- Run scheduled automation (discovery and auto-reply windows) every 20 minutes.
--
-- Supabase pg_cron + pg_net still drive the Vercel Rust routes at
-- https://lead-threads.vercel.app/api/cron/* (protected by CRON_SECRET).
-- This migration is idempotent and supersedes the hourly cadence from
-- 20261230000003_reinstate_pg_cron_engine_triggers.sql. Requires the
-- lead_threads_cron_secret entry in Supabase Vault.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261231000001_twenty_minute_automation.sql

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
  '6,26,46 * * * *',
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
  '7,27,47 * * * *',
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
