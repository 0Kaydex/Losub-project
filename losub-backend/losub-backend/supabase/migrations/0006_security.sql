-- Losub back end, part 6: who can touch what.
-- Rule: the browser may read its own rows in a few tables. Everything else goes through the functions above,
-- which check the user, their role and the data before they do anything.

alter table public.profiles            enable row level security;
alter table public.wallets             enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.plans               enable row level security;
alter table public.groups              enable row level security;
alter table public.group_members       enable row level security;
alter table public.waitlist            enable row level security;
alter table public.messages            enable row level security;
alter table public.notifications       enable row level security;
alter table public.audit_log           enable row level security;
alter table public.verifications       enable row level security;
alter table public.app_settings        enable row level security;
alter table public.email_outbox        enable row level security;
alter table public.reminder_log        enable row level security;

-- No direct table access by default.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on public.profiles, public.wallets, public.wallet_transactions, public.notifications, public.waitlist to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;   -- role and suspended can never be edited here
grant update (read) on public.notifications to authenticated;

create policy "read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "update own profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "read own wallet" on public.wallets
  for select to authenticated using (user_id = (select auth.uid()));
create policy "read own transactions" on public.wallet_transactions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "read own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "mark own notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "read own waitlist" on public.waitlist
  for select to authenticated using (user_id = (select auth.uid()));

-- Functions: closed by default, then opened one by one.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- Callable by signed-in users (each one checks the user and role itself).
do $$
declare f text;
begin
  foreach f in array array[
    'list_plans', 'wallet_summary', 'accept_terms',
    'browse_groups', 'get_my_groups', 'get_group', 'get_group_members',
    'create_group', 'join_group', 'leave_group', 'set_access_link', 'remove_member', 'request_group_close',
    'join_waitlist', 'leave_waitlist', 'my_waitlist',
    'get_messages', 'send_message', 'submit_verification', 'my_verification',
    'admin_stats', 'admin_list_users', 'admin_toggle_suspend', 'admin_list_groups', 'admin_close_group',
    'admin_create_group', 'admin_reassign_manager', 'admin_list_transactions', 'admin_resolve_purchase', 'admin_audit_log',
    'admin_support_threads', 'admin_get_support_thread', 'admin_send_support_message',
    'admin_list_verifications', 'admin_review_verification', 'admin_create_plan', 'admin_update_plan',
    'owner_list_users', 'owner_set_role', 'owner_get_settings', 'owner_update_setting', 'owner_delete_plan'
  ] loop
    execute (select format('grant execute on function %s to authenticated', p.oid::regprocedure)
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = f);
  end loop;
end $$;

-- Server only (Edge Functions with the service role key, and pg_cron).
do $$
declare f text;
begin
  foreach f in array array['fund_wallet', 'reserve_purchase', 'finalize_purchase', 'process_renewals',
                           'prune_messages', 'claim_outbox', 'mark_outbox']
  loop
    execute (select format('grant execute on function %s to service_role', p.oid::regprocedure)
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = f);
  end loop;
end $$;
