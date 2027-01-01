-- Restore the two join_group guards from 0017 that 0020 accidentally dropped,
-- while keeping all of 0020's managed-plan invite creation and manager notification behavior.

create or replace function public.join_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  v_name text;
  v_filled int;
begin
  select * into g from public.groups where id = p_id for update;
  if not found or g.status <> 'active' then
    raise exception 'Group not found or no longer open.' using errcode = 'PT404';
  end if;
  select * into p from public.plans where id = g.plan_id;
  if p.kind = 'login' then
    raise exception 'Join this plan from the plans list.';
  end if;
  if exists (select 1 from public.group_members where group_id = p_id and user_id = v_uid) then
    raise exception 'You''re already in this group.';
  end if;
  if exists (
    select 1
      from public.group_members gm
      join public.groups gx on gx.id = gm.group_id
     where gm.user_id = v_uid
       and gx.plan_id = g.plan_id
       and gx.status = 'active'
  ) then
    raise exception 'You are already a member of this plan.';
  end if;
  select count(*) into v_filled from public.group_members where group_id = p_id;
  if v_filled >= g.seats_total then
    raise exception 'This group is full.';
  end if;
  select full_name into v_name from public.profiles where id = v_uid;

  perform public.debit_wallet(v_uid, g.price_per_seat_kobo, 'plan_payment', p.name || ' seat payment');
  insert into public.group_members (group_id, user_id, role, payment_status, next_payment_date)
  values (p_id, v_uid, 'member', 'paid', now() + make_interval(days => public.setting('billing_cycle_days')::int));
  delete from public.waitlist where plan_id = g.plan_id and user_id = v_uid;

  if p.kind = 'managed' then
    insert into public.group_member_invites (group_id, user_id, delivery_method, status)
    values (
      p_id,
      v_uid,
      case when p.invite_method = 'email' then 'email' else 'link' end,
      'awaiting_manager'
    )
    on conflict (group_id, user_id) do update
      set delivery_method = excluded.delivery_method,
          invite_url = null,
          manager_note = null,
          status = 'awaiting_manager',
          sent_at = null,
          expires_at = null,
          confirmed_at = null,
          updated_at = now();

    perform public.notify(
      g.manager_id,
      format('%s joined your %s group. Send their plan invite from Manage group.', coalesce(nullif(v_name, ''), 'Someone'), p.name),
      'group',
      '/manage-group?id=' || p_id
    );
  else
    perform public.notify(
      g.manager_id,
      format('%s joined your %s group.', coalesce(nullif(v_name, ''), 'Someone'), p.name),
      'group',
      '/groups?id=' || p_id
    );
  end if;

  perform public.notify(v_uid, format('You joined the %s group.', p.name), 'group', '/groups?id=' || p_id);
  return jsonb_build_object('id', p_id, 'message', format('You joined the %s group.', p.name));
end $$;
