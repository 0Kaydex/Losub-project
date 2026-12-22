-- Keep full unmanaged groups joinable so every Join creates the next Losub-run group.
-- Managed plans keep the existing "group is full" behavior.
-- Existing CapCut rows were created before plan kinds existed and defaulted to managed.
-- Classify those rows as unmanaged so they never offer "Become manager".

update public.plans
set kind = 'login', family_price_kobo = null
where lower(trim(name)) in ('capcut', 'capcut pro');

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
     where g.status = 'active' and p.is_active
       and (p.kind = 'login' or f.n < g.seats_total)
       and not exists (select 1 from public.group_members x where x.group_id = g.id and x.user_id = v_uid)
  ), '[]'::jsonb));
end $$;

create or replace function public.join_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  v_name text;
  v_filled int;
  v_group bigint;
begin
  select * into g from public.groups where id = p_id for update;
  if not found or g.status <> 'active' then
    raise exception 'Group not found or no longer open.' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.group_members where group_id = p_id and user_id = v_uid) then
    raise exception 'You''re already in this group.';
  end if;

  select count(*) into v_filled from public.group_members where group_id = p_id;
  select * into p from public.plans where id = g.plan_id;
  if v_filled >= g.seats_total then
    if p.kind <> 'login' then
      raise exception 'This group is full.';
    end if;

    insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo, access_link)
    values (g.plan_id, g.manager_id, g.seats_total, g.price_per_seat_kobo, g.access_link)
    returning id into v_group;
  else
    v_group := g.id;
  end if;

  select full_name into v_name from public.profiles where id = v_uid;
  perform public.debit_wallet(v_uid, g.price_per_seat_kobo, 'plan_payment', p.name || ' seat payment');
  insert into public.group_members (group_id, user_id, role, payment_status, next_payment_date)
  values (v_group, v_uid, 'member', 'paid', now() + make_interval(days => public.setting('billing_cycle_days')::int));
  delete from public.waitlist where plan_id = g.plan_id and user_id = v_uid;

  perform public.notify(v_uid, format('You joined the %s group.', p.name), 'group');
  perform public.notify(g.manager_id, format('%s joined your %s group.', coalesce(nullif(v_name, ''), 'Someone'), p.name), 'group');
  return jsonb_build_object('id', v_group, 'message', format('You joined the %s group.', p.name));
end $$;
