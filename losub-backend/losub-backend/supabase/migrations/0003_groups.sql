-- Losub back end, part 3: groups, waitlist, messages, manager verification.
-- Response shapes match the old Express API (camelCase, naira) so the front end changes as little as possible.

-- Browsing and reading ---------------------------------------------------------------------------
create function public.browse_groups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'planId', g.plan_id, 'plan', p.name, 'logo', p.logo, 'color', p.color, 'kind', p.kind,
             'soloPrice', p.solo_price_kobo / 100.0, 'yourPrice', g.price_per_seat_kobo / 100.0,
             'seatsTotal', g.seats_total, 'seatsFilled', f.n, 'manager', m.full_name, 'role', null)
           order by g.created_at desc)
      from public.groups g
      join public.plans p on p.id = g.plan_id
      join public.profiles m on m.id = g.manager_id
      cross join lateral (select count(*)::int as n from public.group_members where group_id = g.id) f
     where g.status = 'active' and p.is_active and f.n < g.seats_total
       and not exists (select 1 from public.group_members x where x.group_id = g.id and x.user_id = v_uid)
  ), '[]'::jsonb));
end $$;

create function public.get_my_groups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'planId', g.plan_id, 'plan', p.name, 'logo', p.logo, 'color', p.color, 'kind', p.kind,
             'soloPrice', p.solo_price_kobo / 100.0, 'yourPrice', g.price_per_seat_kobo / 100.0,
             'seatsTotal', g.seats_total, 'seatsFilled', f.n, 'manager', m.full_name,
             'role', gm.role, 'paymentStatus', gm.payment_status, 'nextPaymentDate', gm.next_payment_date)
           order by gm.joined_at desc)
      from public.group_members gm
      join public.groups g on g.id = gm.group_id
      join public.plans p on p.id = g.plan_id
      join public.profiles m on m.id = g.manager_id
      cross join lateral (select count(*)::int as n from public.group_members where group_id = g.id) f
     where gm.user_id = v_uid
  ), '[]'::jsonb));
end $$;

-- The access link is only shown to the manager and to members whose payment is up to date.
create function public.get_group(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  gm public.group_members;
  v_manager text;
  v_filled int;
  v_pct bigint := public.setting('manager_charge_percent');
begin
  select * into g from public.groups where id = p_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select * into gm from public.group_members where group_id = p_id and user_id = v_uid;
  if not found then
    raise exception 'You''re not part of this group.' using errcode = 'PT403';
  end if;
  select * into p from public.plans where id = g.plan_id;
  select full_name into v_manager from public.profiles where id = g.manager_id;
  select count(*) into v_filled from public.group_members where group_id = p_id;
  return jsonb_build_object(
    'id', g.id, 'plan', p.name, 'logo', p.logo, 'color', p.color, 'kind', p.kind,
    'seatsTotal', g.seats_total, 'seatsFilled', v_filled,
    'yourPrice', g.price_per_seat_kobo / 100.0,
    'yourCharge', (case when gm.role = 'manager' then round(g.price_per_seat_kobo * v_pct / 100.0) else g.price_per_seat_kobo end) / 100.0,
    'soloPrice', p.solo_price_kobo / 100.0, 'manager', v_manager,
    'yourRole', gm.role, 'paymentStatus', gm.payment_status, 'nextPaymentDate', gm.next_payment_date,
    'accessLink', case when gm.role = 'manager' or gm.payment_status = 'paid' then g.access_link end,
    'exitRequested', g.exit_requested, 'exitReason', g.exit_reason,
    'trainingVideoUrl', case when gm.role = 'manager' then p.training_video_url end);
end $$;

create function public.get_group_members(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
begin
  select * into g from public.groups where id = p_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id <> v_uid then
    raise exception 'Only the group manager can view this.' using errcode = 'PT403';
  end if;
  return jsonb_build_object('members', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', u.id, 'fullname', u.full_name, 'role', gm.role,
             'payment_status', gm.payment_status, 'joined_at', gm.joined_at) order by gm.joined_at)
      from public.group_members gm join public.profiles u on u.id = gm.user_id where gm.group_id = p_id
  ), '[]'::jsonb));
end $$;

-- Becoming a manager, joining, leaving -------------------------------------------------------------
create function public.create_group(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  p public.plans;
  v_pct bigint := public.setting('manager_charge_percent');
  v_charge bigint;
  v_balance bigint;
  v_group bigint;
begin
  select * into p from public.plans where id = p_plan_id and is_active;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if p.kind <> 'managed' then
    raise exception 'Only Losub can open groups for this plan.';
  end if;
  if public.setting('require_manager_verification') = 1
     and not exists (select 1 from public.verifications where user_id = v_uid and status = 'approved') then
    raise exception 'Your identity must be verified before you can manage a group.' using errcode = 'PT403';
  end if;

  v_charge := round(p.price_per_seat_kobo * v_pct / 100.0);
  select balance_kobo into v_balance from public.wallets where user_id = v_uid;
  if v_balance < v_charge then
    raise exception 'Insufficient wallet balance. Starting this group costs % (% of the seat price) as manager. Fund your wallet first.',
      public.naira(v_charge), v_pct || '%';
  end if;

  perform public.debit_wallet(v_uid, v_charge, 'plan_payment', format('%s manager seat payment (%s%%)', p.name, v_pct));
  insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo)
  values (p.id, v_uid, p.default_seats, p.price_per_seat_kobo) returning id into v_group;
  insert into public.group_members (group_id, user_id, role, payment_status, next_payment_date)
  values (v_group, v_uid, 'manager', 'paid', now() + make_interval(days => public.setting('billing_cycle_days')::int));

  delete from public.waitlist where plan_id = p.id and user_id = v_uid;
  perform public.notify_waitlist(p.id, p.name);
  return jsonb_build_object('id', v_group, 'message', 'Group created.');
end $$;

create function public.join_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  v_plan text;
  v_name text;
  v_filled int;
begin
  select * into g from public.groups where id = p_id for update;   -- one at a time per group, so seats can't oversell
  if not found or g.status <> 'active' then
    raise exception 'Group not found or no longer open.' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.group_members where group_id = p_id and user_id = v_uid) then
    raise exception 'You''re already in this group.';
  end if;
  select count(*) into v_filled from public.group_members where group_id = p_id;
  if v_filled >= g.seats_total then
    raise exception 'This group is full.';
  end if;
  select name into v_plan from public.plans where id = g.plan_id;
  select full_name into v_name from public.profiles where id = v_uid;

  perform public.debit_wallet(v_uid, g.price_per_seat_kobo, 'plan_payment', v_plan || ' seat payment');
  insert into public.group_members (group_id, user_id, role, payment_status, next_payment_date)
  values (p_id, v_uid, 'member', 'paid', now() + make_interval(days => public.setting('billing_cycle_days')::int));
  delete from public.waitlist where plan_id = g.plan_id and user_id = v_uid;

  perform public.notify(v_uid, format('You joined the %s group.', v_plan), 'group');
  perform public.notify(g.manager_id, format('%s joined your %s group.', coalesce(nullif(v_name, ''), 'Someone'), v_plan), 'group');
  return jsonb_build_object('id', p_id, 'message', format('You joined the %s group.', v_plan));
end $$;

create function public.leave_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
begin
  select * into g from public.groups where id = p_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id = v_uid then
    raise exception 'Managers can''t leave directly. Use "Request to close this group" instead.';
  end if;
  delete from public.group_members where group_id = p_id and user_id = v_uid;
  if not found then
    raise exception 'You''re not in this group.' using errcode = 'PT404';
  end if;
  return jsonb_build_object('message', 'You left the group.');
end $$;

-- Manager tools ----------------------------------------------------------------------------------------
create function public.set_access_link(p_id bigint, p_link text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  v_link text := trim(coalesce(p_link, ''));
begin
  if v_link = '' then
    raise exception 'A link is required.';
  end if;
  if length(v_link) > 2000 then
    raise exception 'That link is too long.';
  end if;
  select * into g from public.groups where id = p_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id <> v_uid then
    raise exception 'Only the group manager can set the access link.' using errcode = 'PT403';
  end if;
  update public.groups set access_link = v_link where id = p_id;
  insert into public.notifications (user_id, text, type, link)
  select user_id, 'Your group manager shared/updated the account access link.', 'group_link', '/groups?id=' || p_id
    from public.group_members where group_id = p_id and user_id <> v_uid;
  return jsonb_build_object('message', 'Access link sent to the group.', 'accessLink', v_link);
end $$;

create function public.remove_member(p_id bigint, p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
begin
  select * into g from public.groups where id = p_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id <> v_uid then
    raise exception 'Only the group manager can remove members.' using errcode = 'PT403';
  end if;
  if p_user = g.manager_id then
    raise exception 'The manager can''t remove themselves from their own group.';
  end if;
  delete from public.group_members where group_id = p_id and user_id = p_user;
  if not found then
    raise exception 'That member isn''t in this group.' using errcode = 'PT404';
  end if;
  perform public.notify(p_user, 'You were removed from a group.', 'group');
  return jsonb_build_object('message', 'Member removed.');
end $$;

create function public.request_group_close(p_id bigint, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  v_name text;
  v_reason text := nullif(left(trim(coalesce(p_reason, '')), 500), '');
begin
  select * into g from public.groups where id = p_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id <> v_uid then
    raise exception 'Only the group manager can request to close this group.' using errcode = 'PT403';
  end if;
  if g.exit_requested then
    raise exception 'A close request is already pending review.' using errcode = 'PT409';
  end if;
  select full_name into v_name from public.profiles where id = v_uid;
  update public.groups set exit_requested = true, exit_reason = v_reason, exit_requested_at = now() where id = p_id;
  insert into public.messages (group_id, thread, sender_id, sender_role, sender_name, body)
  values (p_id, 'support', v_uid, 'manager', v_name,
          'Requested to close this group and exit as manager.' || coalesce(' Reason: ' || v_reason, ''));
  perform public.notify_admins(format('%s requested to close a group.', v_name), 'group_message', '/admin-groups?highlight=' || p_id);
  return jsonb_build_object('message', 'Request sent. Losub will review and close out the group.');
end $$;

-- Waitlist ---------------------------------------------------------------------------------------------------
create function public.join_waitlist(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.plans where id = p_plan_id and is_active) then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.groups g where g.plan_id = p_plan_id and g.status = 'active'
             and (select count(*) from public.group_members where group_id = g.id) < g.seats_total) then
    raise exception 'There is an open group for this plan. Join it now.' using errcode = 'PT409';
  end if;
  insert into public.waitlist (plan_id, user_id) values (p_plan_id, v_uid) on conflict do nothing;
  return jsonb_build_object('message', 'You''re on the waitlist. We''ll notify you when a group opens.');
end $$;

create function public.leave_waitlist(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  delete from public.waitlist where plan_id = p_plan_id and user_id = v_uid;
  return jsonb_build_object('message', 'You''re off the waitlist.');
end $$;

create function public.my_waitlist() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  return jsonb_build_object('waitlist', coalesce((
    select jsonb_agg(jsonb_build_object('planId', w.plan_id, 'plan', p.name, 'position', r.pos, 'since', w.created_at) order by w.created_at)
      from public.waitlist w
      join public.plans p on p.id = w.plan_id
      cross join lateral (select count(*)::int as pos from public.waitlist x
                           where x.plan_id = w.plan_id and (x.created_at, x.user_id) <= (w.created_at, w.user_id)) r
     where w.user_id = v_uid
  ), '[]'::jsonb));
end $$;

-- Messages (deleted after message_ttl_hours) ------------------------------------------------------------
create function public.get_messages(p_group bigint, p_thread text default 'group') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_thread text := case when p_thread = 'support' then 'support' else 'group' end;
  v_role public.member_role;
  v_ttl bigint := public.setting('message_ttl_hours');
begin
  if not exists (select 1 from public.groups where id = p_group) then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select role into v_role from public.group_members where group_id = p_group and user_id = v_uid;
  if v_role is null then
    raise exception 'You''re not part of this group.' using errcode = 'PT403';
  end if;
  if v_thread = 'support' and v_role <> 'manager' then
    raise exception 'Only the group manager can view messages to Losub.' using errcode = 'PT403';
  end if;
  return jsonb_build_object('expiresAfterHours', v_ttl, 'messages', coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'sender_id', m.sender_id, 'sender_role', m.sender_role,
             'sender_name', m.sender_name, 'body', m.body, 'created_at', m.created_at) order by m.created_at, m.id)
      from public.messages m
     where m.group_id = p_group and m.thread = v_thread and m.created_at > now() - make_interval(hours => v_ttl::int)
  ), '[]'::jsonb));
end $$;

create function public.send_message(p_group bigint, p_thread text, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_thread text := case when p_thread = 'support' then 'support' else 'group' end;
  v_body text := trim(coalesce(p_body, ''));
  v_role public.member_role;
  v_name text;
  v_plan text;
  v_msg public.messages;
begin
  if v_body = '' then
    raise exception 'Message can''t be empty.';
  end if;
  if length(v_body) > 1000 then
    raise exception 'Message is too long (max 1000 characters).';
  end if;
  if not exists (select 1 from public.groups where id = p_group) then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select role into v_role from public.group_members where group_id = p_group and user_id = v_uid;
  if v_role is null then
    raise exception 'You''re not part of this group.' using errcode = 'PT403';
  end if;
  if v_thread = 'support' and v_role <> 'manager' then
    raise exception 'Only the group manager can message Losub.' using errcode = 'PT403';
  end if;
  select full_name into v_name from public.profiles where id = v_uid;
  insert into public.messages (group_id, thread, sender_id, sender_role, sender_name, body)
  values (p_group, v_thread, v_uid, v_role::text, v_name, v_body) returning * into v_msg;

  if v_thread = 'group' then
    insert into public.notifications (user_id, text, type, link)
    select user_id, v_name || ': ' || left(v_body, 80), 'group_message', '/messages?group=' || p_group
      from public.group_members where group_id = p_group and user_id <> v_uid;
  else
    perform public.notify_admins(v_name || ' messaged Losub support about a group.', 'group_message', '/admin-messaging?group=' || p_group);
  end if;
  return jsonb_build_object('message', jsonb_build_object('id', v_msg.id, 'sender_id', v_msg.sender_id,
           'sender_role', v_msg.sender_role, 'sender_name', v_msg.sender_name, 'body', v_msg.body, 'created_at', v_msg.created_at));
end $$;

create function public.prune_messages() returns int
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  delete from public.messages where created_at < now() - make_interval(hours => public.setting('message_ttl_hours')::int);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Manager identity check -----------------------------------------------------------------------------------
create function public.submit_verification(p_doc_path text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_name text;
begin
  if split_part(coalesce(p_doc_path, ''), '/', 1) <> v_uid::text then
    raise exception 'Upload your document to your own folder first.';
  end if;
  if exists (select 1 from public.verifications where user_id = v_uid and status = 'pending') then
    raise exception 'You already have a verification waiting for review.' using errcode = 'PT409';
  end if;
  insert into public.verifications (user_id, doc_path) values (v_uid, p_doc_path);
  select full_name into v_name from public.profiles where id = v_uid;
  perform public.notify_admins(v_name || ' submitted an ID for verification.', 'verification', '/admin-verification');
  return jsonb_build_object('message', 'Submitted. We''ll review it shortly.');
end $$;

create function public.my_verification() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  return coalesce((select jsonb_build_object('status', status, 'note', note, 'submittedAt', created_at)
                     from public.verifications where user_id = v_uid order by created_at desc, id desc limit 1),
                  jsonb_build_object('status', 'none'));
end $$;
