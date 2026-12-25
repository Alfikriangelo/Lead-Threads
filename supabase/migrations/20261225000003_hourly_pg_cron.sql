-- Reliable hourly automation trigger using Supabase pg_cron + pg_net.
--
-- Vercel Hobby only allows daily cron and GitHub Actions scheduled workflows
-- were not firing reliably for this repository, so the hourly calls live in
-- Postgres. The CRON_SECRET must be stored once in Supabase Vault:
--   select vault.create_secret('<CRON_SECRET>', 'lead_threads_cron_secret', '...');
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261225000003_hourly_pg_cron.sql

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname in ('hourly-automation-learn', 'hourly-automation-schedule');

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
