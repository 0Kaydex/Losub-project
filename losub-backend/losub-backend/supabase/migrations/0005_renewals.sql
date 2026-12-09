-- Losub back end, part 5: renewals, reminders and the email queue.
-- Run once a day by pg_cron (see 0007_cron.sql). Safe to run more than once a day.

create function public.process_renewals() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_cycle int := public.setting('billing_cycle_days')::int;
  v_pct bigint := public.setting('manager_charge_percent');
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_charge bigint;
  v_text text;
  v_reminders int := 0;
  v_renewed int := 0;
  v_defaulted int := 0;
begin
  -- Never let two runs overlap.
  if not pg_try_advisory_xact_lock(727401) then
    return jsonb_build_object('skipped', true);
  end if;

  -- 1) Reminders: 6, 4 and 2 days before the due date, and on the day.
  for r in
    select * from (
      select gm.id as member_id, gm.user_id, gm.role, gm.next_payment_date, p.name as plan, g.price_per_seat_kobo,
             u.email, w.balance_kobo,
             ((gm.next_payment_date at time zone 'Africa/Lagos')::date - v_today) as days_left
        from public.group_members gm
        join public.groups g on g.id = gm.group_id and g.status = 'active'
        join public.plans p on p.id = g.plan_id
        join public.profiles u on u.id = gm.user_id
        join public.wallets w on w.user_id = gm.user_id
       where gm.next_payment_date is not null
    ) due
    where days_left in (6, 4, 2, 0)
  loop
    insert into public.reminder_log (member_id, due_date, days_before)
    values (r.member_id, (r.next_payment_date at time zone 'Africa/Lagos')::date, r.days_left)
    on conflict do nothing;
    continue when not found;

    v_charge := case when r.role = 'manager' then round(r.price_per_seat_kobo * v_pct / 100.0) else r.price_per_seat_kobo end;
    v_text := case when r.days_left = 0
        then format('Your %s payment of %s is due today.', r.plan, public.naira(v_charge))
        else format('Your %s payment of %s is due in %s days (%s).', r.plan, public.naira(v_charge), r.days_left,
                    to_char(r.next_payment_date at time zone 'Africa/Lagos', 'DD Mon')) end
      || format(' Wallet balance: %s.', public.naira(r.balance_kobo))
      || case when r.balance_kobo < v_charge then ' Fund your wallet to keep your seat.' else ' It will be taken from your wallet automatically.' end;
    perform public.notify(r.user_id, v_text, 'payment', '/wallet');
    perform public.enqueue_email(r.email, format('Your %s payment is coming up', r.plan), v_text, 'renewal_reminder');
    v_reminders := v_reminders + 1;
  end loop;

  -- 2) Renewals: take the payment from the wallet, or mark the seat as overdue.
  for r in
    select gm.id as member_id, gm.user_id, gm.role, gm.payment_status, gm.next_payment_date, g.manager_id,
           g.price_per_seat_kobo, p.name as plan, u.email
      from public.group_members gm
      join public.groups g on g.id = gm.group_id and g.status = 'active'
      join public.plans p on p.id = g.plan_id
      join public.profiles u on u.id = gm.user_id
     where gm.next_payment_date <= now()
     order by gm.next_payment_date
       for update of gm skip locked
  loop
    v_charge := case when r.role = 'manager' then round(r.price_per_seat_kobo * v_pct / 100.0) else r.price_per_seat_kobo end;

    update public.wallets set balance_kobo = balance_kobo - v_charge, updated_at = now()
     where user_id = r.user_id and balance_kobo >= v_charge;

    if found then
      insert into public.wallet_transactions (user_id, type, description, amount_kobo)
      values (r.user_id, 'plan_payment', r.plan || ' renewal', -v_charge);
      update public.group_members
         set payment_status = 'paid',
             next_payment_date = (case when r.payment_status = 'defaulted' then now() else r.next_payment_date end)
                                 + make_interval(days => v_cycle)
       where id = r.member_id;
      if r.payment_status = 'defaulted' then
        perform public.notify(r.user_id, format('Your %s seat is active again. Thanks for paying.', r.plan), 'payment');
      end if;
      v_renewed := v_renewed + 1;
    elsif r.payment_status <> 'defaulted' then
      update public.group_members set payment_status = 'defaulted' where id = r.member_id;
      v_text := format('We couldn''t renew your %s seat because your wallet balance is too low. Fund your wallet to restore access.', r.plan);
      perform public.notify(r.user_id, v_text, 'payment', '/wallet');
      perform public.enqueue_email(r.email, format('Your %s payment is overdue', r.plan), v_text, 'payment_overdue');
      if r.manager_id <> r.user_id then
        perform public.notify(r.manager_id, format('A member''s %s payment is overdue.', r.plan), 'payment', '/manage-group');
      end if;
      v_defaulted := v_defaulted + 1;
    end if;
  end loop;

  return jsonb_build_object('reminders', v_reminders, 'renewed', v_renewed, 'defaulted', v_defaulted);
end $$;

-- Email queue: the send-emails Edge Function claims a batch, sends it, and marks each one.
create function public.claim_outbox(p_limit int default 25) returns setof public.email_outbox
language sql security definer set search_path = '' as $$
  update public.email_outbox o set attempts = o.attempts + 1
   where o.id in (select id from public.email_outbox where sent_at is null and attempts < 5
                   order by created_at limit p_limit for update skip locked)
  returning o.*
$$;

create function public.mark_outbox(p_id bigint, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.email_outbox set sent_at = case when p_error is null then now() end, last_error = p_error where id = p_id
$$;
