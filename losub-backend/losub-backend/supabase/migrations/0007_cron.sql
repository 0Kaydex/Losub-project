-- Losub back end, part 7: scheduled jobs. Needs the pg_cron extension.
-- Supabase: Database > Extensions > enable "pg_cron" first, then run this file.

create extension if not exists pg_cron with schema pg_catalog;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('losub-renewals', 'losub-prune-messages');
end $$;

-- 05:00 UTC = 06:00 in Lagos. Sends reminders (6, 4, 2 days and on the day), renews seats, flags overdue ones.
select cron.schedule('losub-renewals', '0 5 * * *', $$select public.process_renewals()$$);

-- Deletes chat messages older than the message_ttl_hours setting.
select cron.schedule('losub-prune-messages', '17 * * * *', $$select public.prune_messages()$$);
