-- Unmanaged plan join flow and plan-level login removal.

create or replace function public.join_plan(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  p public.plans;
  v_group bigint;
  v_login_ready boolean;
  v_manager uuid;
  v_count int;
  v_number int;
  v_label text;
begin
  select * into p from public.plans where id = p_plan_id and is_active for share;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if p.kind <> 'login' then
    raise exception 'Use the group list to join this plan.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(p_plan_id);

  if exists (
    select 1
      from public.group_members gm
      join public.groups g on g.id = gm.group_id
     where gm.user_id = v_uid and g.plan_id = p.id and g.status = 'active'
  ) then
    raise exception 'You are already a member of this plan.';
  end if;

  select g.id, (g.access_link is not null)
    into v_group, v_login_ready
    from public.groups g
    cross join lateral (
      select count(*)::int as n
        from public.group_members gm
       where gm.group_id = g.id
    ) f
   where g.plan_id = p.id
     and g.status = 'active'
     and f.n < g.seats_total
   order by (g.access_link is null), f.n desc, g.created_at asc
   for update of g skip locked
   limit 1;

  perform public.debit_wallet(v_uid, p.price_per_seat_kobo, 'plan_payment', p.name || ' seat payment');

  if v_group is null then
    if p.owner_id is not null then
      v_manager := p.owner_id;
    else
      select id into v_manager
        from public.profiles
       where role = 'owner'
       order by created_at asc
       limit 1;
      if v_manager is null then
        raise exception 'No Losub owner is available to open this group.';
      end if;
    end if;

    select count(*) into v_count from public.groups where plan_id = p.id;
    v_number := v_count + 1;
    loop
      v_label := p.name || ' ' || v_number;
      exit when not exists (
        select 1 from public.groups
         where plan_id = p.id and trim(label) = v_label
      );
      v_number := v_number + 1;
    end loop;

    insert into public.groups (
      plan_id, manager_id, seats_total, price_per_seat_kobo, access_link, label
    )
    values (
      p.id, v_manager, p.default_seats, p.price_per_seat_kobo, null, v_label
    )
    returning id into v_group;
    v_login_ready := false;

    perform public.notify_admins(
      format('%s group %s needs login details.', p.name, v_number),
      'group',
      '/admin-groups?highlight=' || v_group
    );
  end if;

  insert into public.group_members (
    group_id, user_id, role, payment_status, next_payment_date
  )
  values (
    v_group, v_uid, 'member', 'paid',
    now() + make_interval(days => public.setting('billing_cycle_days')::int)
  );
  delete from public.waitlist where plan_id = p.id and user_id = v_uid;
  perform public.notify(v_uid, format('You joined the %s group.', p.name), 'group');

  return jsonb_build_object(
    'id', v_group,
    'loginReady', v_login_ready,
    'message', format('You joined the %s group.', p.name)
  );
end $$;

create or replace function public.create_group(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  p public.plans;
  v_pct bigint := public.setting('manager_charge_percent');
  v_charge bigint;
  v_balance bigint;
  v_group bigint;
begin
  select * into p from public.plans where id = p_plan_id and is_active for share;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if p.kind <> 'managed' then
    raise exception 'Only Losub can open groups for this plan.';
  end if;
  if exists (
    select 1
      from public.group_members gm
      join public.groups g on g.id = gm.group_id
     where gm.user_id = v_uid
       and g.plan_id = p.id
       and g.status = 'active'
  ) then
    raise exception 'You are already a member of this plan.';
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

  perform public.notify(v_uid, format('You joined the %s group.', p.name), 'group');
  perform public.notify(g.manager_id, format('%s joined your %s group.', coalesce(nullif(v_name, ''), 'Someone'), p.name), 'group');
  return jsonb_build_object('id', p_id, 'message', format('You joined the %s group.', p.name));
end $$;

create or replace function public.browse_groups() returns jsonb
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
     where g.status = 'active' and p.is_active and p.kind = 'managed' and f.n < g.seats_total
       and not exists (select 1 from public.group_members x where x.group_id = g.id and x.user_id = v_uid)
        and not exists (
          select 1
            from public.group_members x
            join public.groups gx on gx.id = x.group_id
           where x.user_id = v_uid
             and gx.plan_id = g.plan_id
             and gx.status = 'active'
        )
  ), '[]'::jsonb));
end $$;

create or replace function public.join_waitlist(p_plan_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_kind public.plan_kind;
begin
  select kind into v_kind from public.plans where id = p_plan_id and is_active;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if v_kind = 'login' then
    raise exception 'Unmanaged plans don''t use a waitlist.';
  end if;
  if exists (select 1 from public.groups g where g.plan_id = p_plan_id and g.status = 'active'
             and (select count(*) from public.group_members where group_id = g.id) < g.seats_total) then
    raise exception 'There is an open group for this plan. Join it now.' using errcode = 'PT409';
  end if;
  insert into public.waitlist (plan_id, user_id) values (p_plan_id, v_uid) on conflict do nothing;
  return jsonb_build_object('message', 'You''re on the waitlist. We''ll notify you when a group opens.');
end $$;

create or replace function public.list_plans() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_admin boolean := public.is_admin();
begin
  return jsonb_build_object('plans', coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', p.id, 'name', p.name, 'logo', p.logo, 'color', p.color, 'kind', p.kind,
        'solo_price', p.solo_price_kobo / 100.0, 'price_per_seat', p.price_per_seat_kobo / 100.0,
        'default_seats', p.default_seats, 'training_video_url', p.training_video_url)
      || case when v_admin then jsonb_build_object(
           'family_price', p.family_price_kobo / 100.0,
           'margin', case when p.family_price_kobo is not null
                          then round((p.price_per_seat_kobo * p.default_seats - p.family_price_kobo) / 100.0)
                     end,
           'is_active', p.is_active, 'owner_id', p.owner_id,
           'group_count', (select count(*) from public.groups g where g.plan_id = p.id)) else '{}'::jsonb end
      order by p.name)
    from public.plans p
    where v_admin or p.is_active
  ), '[]'::jsonb));
end $$;

create or replace function public.admin_create_plan(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_name text := trim(coalesce(p ->> 'name', ''));
  v_solo bigint := round(nullif(p ->> 'solo_price', '')::numeric * 100);
  v_seat bigint := round(nullif(p ->> 'price_per_seat', '')::numeric * 100);
  v_family bigint;
  v_seats int := coalesce(nullif(p ->> 'default_seats', '')::int, 4);
  v_kind_text text := coalesce(nullif(p ->> 'kind', ''), 'managed');
  v_kind public.plan_kind;
  v_id bigint;
begin
  if v_kind_text not in ('managed', 'login') then
    raise exception 'Plan type must be managed or unmanaged.';
  end if;
  v_kind := v_kind_text::public.plan_kind;
  if v_name = '' or v_solo is null or v_seat is null then
    raise exception 'name, solo_price, and price_per_seat are all required.';
  end if;
  if v_solo <= 0 or v_seat <= 0 or v_seats < 1 or v_seats > 20 then
    raise exception 'Prices must be positive and seats must be between 1 and 20.';
  end if;

  if v_kind = 'managed' then
    v_family := round(nullif(p ->> 'family_price', '')::numeric * 100);
    if v_family is null then
      raise exception 'name, solo_price, price_per_seat, and family_price are all required.';
    end if;
    if v_family <= 0 then
      raise exception 'Prices must be positive and seats must be between 1 and 20.';
    end if;
  else
    v_family := null;
  end if;

  insert into public.plans (
    name, logo, color, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo,
    default_seats, training_video_url, owner_id
  )
  values (
    v_name, nullif(p ->> 'logo', ''), nullif(p ->> 'color', ''), v_kind, v_solo, v_seat, v_family,
    v_seats, nullif(p ->> 'training_video_url', ''), v_uid
  )
  returning id into v_id;

  if v_kind = 'login' then
    perform public.log_audit(v_uid, 'plan.create', 'plan', v_id::text,
      format('Added "%s" (unmanaged, %s/seat x %s people)', v_name, public.naira(v_seat), v_seats));
  else
    perform public.log_audit(v_uid, 'plan.create', 'plan', v_id::text,
      format('Added "%s" (managed, %s/seat x %s seats, %s family cost, %s margin/mo)', v_name,
             public.naira(v_seat), v_seats, public.naira(v_family), public.naira(v_seat * v_seats - v_family)));
  end if;
  return jsonb_build_object('id', v_id, 'message', v_name || ' added to the plan catalog.');
end $$;

create or replace function public.admin_update_plan(p_id bigint, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_old public.plans;
  v_name text;
  v_solo bigint;
  v_seat bigint;
  v_family bigint;
  v_seats int;
  v_active boolean;
  v_kind public.plan_kind;
  v_kind_text text := nullif(p ->> 'kind', '');
begin
  select * into v_old from public.plans where id = p_id for update;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;

  v_kind := v_old.kind;
  if v_kind_text is not null then
    if v_kind_text not in ('managed', 'login') then
      raise exception 'Plan type must be managed or unmanaged.';
    end if;
    if v_kind_text::public.plan_kind <> v_old.kind then
      if exists (select 1 from public.groups where plan_id = p_id) then
        raise exception 'The plan type can''t be changed while groups exist for this plan.';
      end if;
      v_kind := v_kind_text::public.plan_kind;
    end if;
  end if;

  v_name := coalesce(nullif(trim(p ->> 'name'), ''), v_old.name);
  v_solo := coalesce(round(nullif(p ->> 'solo_price', '')::numeric * 100), v_old.solo_price_kobo);
  v_seat := coalesce(round(nullif(p ->> 'price_per_seat', '')::numeric * 100), v_old.price_per_seat_kobo);
  v_seats := coalesce(nullif(p ->> 'default_seats', '')::int, v_old.default_seats);
  v_active := coalesce((p ->> 'is_active')::boolean, v_old.is_active);

  if v_solo <= 0 or v_seat <= 0 or v_seats < 1 or v_seats > 20 then
    raise exception 'Prices must be positive and seats must be between 1 and 20.';
  end if;

  if v_kind = 'managed' then
    v_family := coalesce(round(nullif(p ->> 'family_price', '')::numeric * 100), v_old.family_price_kobo);
    if v_family is null or v_family <= 0 then
      raise exception 'Family plan cost is required for managed plans.';
    end if;
  else
    v_family := null;
  end if;

  update public.plans set
    name = v_name, kind = v_kind, solo_price_kobo = v_solo, price_per_seat_kobo = v_seat,
    family_price_kobo = v_family, default_seats = v_seats, is_active = v_active,
    logo = case when p ? 'logo' then nullif(p ->> 'logo', '') else logo end,
    color = case when p ? 'color' then nullif(p ->> 'color', '') else color end,
    training_video_url = case when p ? 'training_video_url' then nullif(p ->> 'training_video_url', '') else training_video_url end
   where id = p_id;

  if v_seat <> v_old.price_per_seat_kobo then
    update public.groups set price_per_seat_kobo = v_seat where plan_id = p_id;
    insert into public.notifications (user_id, text, type, link)
    select distinct gm.user_id,
           format('The seat price for %s has changed to %s/month. This affects your group subscription.', v_name, public.naira(v_seat)),
           'plan', '/dashboard'
      from public.group_members gm join public.groups g on g.id = gm.group_id where g.plan_id = p_id;
  end if;

  perform public.log_audit(v_uid, 'plan.edit', 'plan', p_id::text,
    format('Updated "%s" (price per seat: %s -> %s)', v_name, public.naira(v_old.price_per_seat_kobo), public.naira(v_seat)));
  if v_kind <> v_old.kind then
    perform public.log_audit(v_uid, 'plan.kind_change', 'plan', p_id::text,
      format('Changed "%s" from %s to %s', v_name,
             case when v_old.kind = 'login' then 'unmanaged' else 'managed' end,
             case when v_kind = 'login' then 'unmanaged' else 'managed' end));
  end if;
  return jsonb_build_object('message', v_name || ' updated successfully.');
end $$;

create or replace function public.admin_create_group(
  p_plan_id bigint,
  p_access_link text default null,
  p_label text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  p public.plans;
  v_group bigint;
  v_access text := nullif(trim(coalesce(p_access_link, '')), '');
  v_label text := nullif(trim(coalesce(p_label, '')), '');
begin
  select * into p from public.plans where id = p_plan_id and is_active for share;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if p.kind <> 'login' then
    raise exception 'Admins only open groups for unmanaged plans.';
  end if;
  if v_label is not null and length(v_label) > 100 then
    raise exception 'Group label is too long (max 100 characters).';
  end if;
  if v_access is not null and length(v_access) > 2000 then
    raise exception 'Login details are too long (max 2000 characters).';
  end if;

  insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo, access_link, label)
  values (p.id, v_uid, p.default_seats, p.price_per_seat_kobo, v_access, v_label)
  returning id into v_group;
  perform public.log_audit(v_uid, 'group.create', 'group', v_group::text,
    format('Opened a %s group run by Losub', coalesce(v_label, p.name)));
  return jsonb_build_object('id', v_group, 'message', 'Group created.');
end $$;

create or replace function public.admin_set_group_details(
  p_id bigint,
  p_access_link text,
  p_label text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  g public.groups;
  p public.plans;
  v_access text;
  v_label text;
begin
  select * into g from public.groups where id = p_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select * into p from public.plans where id = g.plan_id;
  if p.kind <> 'login' then
    raise exception 'Only unmanaged groups can have Losub login details.';
  end if;

  v_access := case
    when p_access_link = '' then null
    when p_access_link is null then g.access_link
    else nullif(trim(p_access_link), '')
  end if;
  v_label := coalesce(nullif(trim(coalesce(p_label, '')), ''), g.label);

  if v_label is not null and length(v_label) > 100 then
    raise exception 'Group label is too long (max 100 characters).';
  end if;
  if v_access is not null and length(v_access) > 2000 then
    raise exception 'Login details are too long (max 2000 characters).';
  end if;

  update public.groups set access_link = v_access, label = v_label where id = p_id;

  if g.access_link is distinct from v_access or g.label is distinct from v_label then
    insert into public.notifications (user_id, text, type, link)
    select gm.user_id,
           case
             when g.access_link is null and v_access is not null then 'Your login details are ready.'
             when g.access_link is distinct from v_access then
               format('Losub updated the login details for your %s group.', coalesce(v_label, p.name))
             else format('Losub updated the label for your %s group.', coalesce(v_label, p.name))
           end,
           'group_link', '/groups?id=' || p_id
      from public.group_members gm
     where gm.group_id = p_id;
  end if;

  perform public.log_audit(v_uid, 'group.edit', 'group', p_id::text,
    format('Updated login details and label for %s', coalesce(v_label, p.name)));
  return jsonb_build_object('message', 'Group details updated.');
end $$;

create or replace function public.get_group(p_id bigint) returns jsonb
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
    'soloPrice', p.solo_price_kobo / 100.0,
    'manager', case when p.kind = 'login' then null else v_manager end,
    'yourRole', gm.role, 'paymentStatus', gm.payment_status, 'nextPaymentDate', gm.next_payment_date,
    'accessLink', case when gm.role = 'manager' or gm.payment_status = 'paid' then g.access_link end,
    'exitRequested', g.exit_requested, 'exitReason', g.exit_reason,
    'trainingVideoUrl', case when gm.role = 'manager' then p.training_video_url end)
    || case when p.kind = 'login'
            then jsonb_build_object('loginPending', g.access_link is null)
            else '{}'::jsonb end;
end $$;

revoke execute on function public.join_plan(bigint) from public, anon;
grant execute on function public.join_plan(bigint) to authenticated;
revoke execute on function public.admin_set_group_details(bigint,text,text) from public, anon;
grant execute on function public.admin_set_group_details(bigint,text,text) to authenticated;
revoke execute on function public.admin_create_group(bigint,text,text) from public, anon;
grant execute on function public.admin_create_group(bigint,text,text) to authenticated;
