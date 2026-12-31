-- Drive tech content automation (draft generation, publish windows, and
-- T+1h/T+24h/T+72h insight snapshots) every minute via pg_cron + pg_net.
-- Idempotent so it can be re-applied safely on fresh and existing databases.
-- Requires the lead_threads_cron_secret entry in Supabase Vault.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20270101000002_content_cron.sql

select cron.unschedule(jobid)
from cron.job
where jobname = 'minute-content-automation';

select cron.schedule(
  'minute-content-automation',
  '* * * * *',
  $job$
  select net.http_post(
    url := 'https://lead-threads.vercel.app/api/cron/content',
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
