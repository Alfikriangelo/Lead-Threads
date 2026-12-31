-- Align scheduled automation with WIB quarter hours (:00, :20, :40 WIB).
--
-- WIB is UTC+7, so minute values are identical in UTC and WIB. The schedule
-- sweep runs at minutes 0, 20, and 40; learning runs one minute before it at
-- minutes 19, 39, and 59. This supersedes the minute offset from
-- 20261231000001_twenty_minute_automation.sql.
--
-- Apply with:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql

select cron.unschedule(jobid)
from cron.job
where jobname in (
  'hourly-automation-learn',
  'hourly-automation-schedule'
);

select cron.schedule(
  'hourly-automation-learn',
  '19,39,59 * * * *',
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
  '0,20,40 * * * *',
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
