-- Reply send source for Automation post insights.
-- Apply after 20261225000002_search_schedule_runs.sql:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261225000004_reply_send_source.sql
--
-- Records whether a published reply came from a manual Send click, the hourly
-- automation sweep, or a manual Run now execution. Existing sent replies keep
-- the safe 'manual' default because their original trigger was not stored.

alter table public.reply_suggestions
  add column if not exists send_source text not null default 'manual';

alter table public.reply_suggestions
  drop constraint if exists reply_suggestions_send_source_check;
alter table public.reply_suggestions
  add constraint reply_suggestions_send_source_check
  check (send_source in ('manual', 'hourly_automation', 'manual_automation'));

create index if not exists reply_suggestions_user_send_source_sent_idx
  on public.reply_suggestions (user_id, send_source, sent_at desc)
  where sent_at is not null;

-- Ask PostgREST to pick up the new column immediately.
notify pgrst, 'reload schema';
