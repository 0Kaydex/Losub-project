-- Unmanaged (shared login) plan details -------------------------------------------------------------
-- Managed plans ('managed') are unchanged: solo_price, price_per_seat, family_price, default_seats.
-- Unmanaged plans ('login'):
--   - No family plan cost required (family_price_kobo is nullable for 'login' plans).
--   - Store account login_details on the plan (admin-only in list_plans; never shown to members).
--   - Default admin_create_group's access_link to the plan's saved login_details when omitted.
--   - Optional sync_login_details flag on admin_update_plan updates active groups and notifies members.
--   - Add kind to admin_list_groups so Admin -> Groups can distinguish unmanaged groups.
--   - Add FOR SHARE lock on public.plans in create_group / admin_create_group to prevent races with kind changes.
-- create or replace keeps all existing execute grants.

alter table public.plans
  alter column family_price_kobo drop not null;

alter table public.plans
  add column if not exists login_details text
    check (login_details is null or length(login_details) <= 2000);

alter table public.plans
  drop constraint if exists plans_managed_family_price_chk;

alter table public.plans
  add constraint plans_managed_family_price_chk
    check (kind = 'login' or family_price_kobo is not null);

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
           'login_details', p.login_details,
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
  v_login text;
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
    v_login := null;
  else
    v_family := null;
    v_login := nullif(trim(coalesce(p ->> 'login_details', '')), '');
    if v_login is not null and length(v_login) > 2000 then
      raise exception 'Login details are too long (max 2000 characters).';
    end if;
  end if;

  insert into public.plans (name, logo, color, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo,
                            default_seats, login_details, training_video_url, owner_id)
  values (v_name, nullif(p ->> 'logo', ''), nullif(p ->> 'color', ''), v_kind, v_solo, v_seat, v_family,
          v_seats, v_login, nullif(p ->> 'training_video_url', ''), v_uid)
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
  v_login text;
  v_sync boolean := coalesce((p ->> 'sync_login_details')::boolean, false);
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

  v_name   := coalesce(nullif(trim(p ->> 'name'), ''), v_old.name);
  v_solo   := coalesce(round(nullif(p ->> 'solo_price', '')::numeric * 100), v_old.solo_price_kobo);
  v_seat   := coalesce(round(nullif(p ->> 'price_per_seat', '')::numeric * 100), v_old.price_per_seat_kobo);
  v_seats  := coalesce(nullif(p ->> 'default_seats', '')::int, v_old.default_seats);
  v_active := coalesce((p ->> 'is_active')::boolean, v_old.is_active);

  if v_solo <= 0 or v_seat <= 0 or v_seats < 1 or v_seats > 20 then
    raise exception 'Prices must be positive and seats must be between 1 and 20.';
  end if;

  if v_kind = 'managed' then
    v_family := coalesce(round(nullif(p ->> 'family_price', '')::numeric * 100), v_old.family_price_kobo);
    if v_family is null or v_family <= 0 then
      raise exception 'Family plan cost is required for managed plans.';
    end if;
    v_login := null;
  else
    v_family := null;
    if p ? 'login_details' then
      v_login := nullif(trim(coalesce(p ->> 'login_details', '')), '');
    else
      v_login := v_old.login_details;
    end if;
    if v_login is not null and length(v_login) > 2000 then
      raise exception 'Login details are too long (max 2000 characters).';
    end if;
  end if;

  update public.plans set
    name = v_name, kind = v_kind, solo_price_kobo = v_solo, price_per_seat_kobo = v_seat, family_price_kobo = v_family,
    default_seats = v_seats, login_details = v_login, is_active = v_active,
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

  if v_sync and v_kind = 'login' and v_login is not null and v_login is distinct from v_old.login_details then
    update public.groups set access_link = v_login where plan_id = p_id and status = 'active';
    insert into public.notifications (user_id, text, type, link)
    select distinct gm.user_id,
           format('Losub updated the login details for your %s group.', v_name),
           'group_link', '/groups?id=' || g.id
      from public.group_members gm join public.groups g on g.id = gm.group_id
     where g.plan_id = p_id and g.status = 'active';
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

create or replace function public.admin_create_group(p_plan_id bigint, p_access_link text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  p public.plans;
  v_group bigint;
  v_access text;
begin
  select * into p from public.plans where id = p_plan_id and is_active for share;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  v_access := coalesce(nullif(trim(coalesce(p_access_link, '')), ''), p.login_details);
  if v_access is not null and length(v_access) > 2000 then
    raise exception 'Login details are too long (max 2000 characters).';
  end if;
  insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo, access_link)
  values (p.id, v_uid, p.default_seats, p.price_per_seat_kobo, v_access)
  returning id into v_group;
  perform public.notify_waitlist(p.id, p.name);
  perform public.log_audit(v_uid, 'group.create', 'group', v_group::text, format('Opened a %s group run by Losub', p.name));
  return jsonb_build_object('id', v_group, 'message', 'Group created.');
end $$;

create or replace function public.admin_list_groups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'planId', g.plan_id, 'plan', p.name, 'kind', p.kind, 'manager', m.full_name,
             'seatsFilled', f.n, 'seatsTotal', g.seats_total,
             'monthlyRevenue', g.price_per_seat_kobo * f.n / 100.0,
             'status', case when g.status = 'active' and f.n >= g.seats_total then 'full' else g.status::text end,
             'exitRequested', g.exit_requested, 'exitReason', g.exit_reason, 'exitRequestedAt', g.exit_requested_at)
           order by g.exit_requested desc, g.created_at desc)
      from public.groups g
      join public.plans p on p.id = g.plan_id
      join public.profiles m on m.id = g.manager_id
      cross join lateral (select count(*)::int as n from public.group_members where group_id = g.id) f
  ), '[]'::jsonb));
end $$;
