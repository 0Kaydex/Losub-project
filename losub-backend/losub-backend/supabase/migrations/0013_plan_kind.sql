-- Plan type (managed / unmanaged) -------------------------------------------------------------------
-- plans.kind: 'managed' = a member manages the group; 'login' = unmanaged, Losub holds one shared login.
-- 1. admin_create_plan rejects an unknown type with a clear message.
-- 2. admin_update_plan can change the type, but only while the plan has no groups.
-- 3. list_plans tells admins how many groups a plan has, so the form can lock the type.
-- create or replace keeps the existing execute grants.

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
           'margin', round((p.price_per_seat_kobo * p.default_seats - p.family_price_kobo) / 100.0),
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
  v_solo bigint := round((p ->> 'solo_price')::numeric * 100);
  v_seat bigint := round((p ->> 'price_per_seat')::numeric * 100);
  v_family bigint := round((p ->> 'family_price')::numeric * 100);
  v_seats int := coalesce(nullif(p ->> 'default_seats', '')::int, 4);
  v_kind_text text := coalesce(nullif(p ->> 'kind', ''), 'managed');
  v_kind public.plan_kind;
  v_id bigint;
begin
  if v_kind_text not in ('managed', 'login') then
    raise exception 'Plan type must be managed or unmanaged.';
  end if;
  v_kind := v_kind_text::public.plan_kind;
  if coalesce(trim(p ->> 'name'), '') = '' or v_solo is null or v_seat is null or v_family is null then
    raise exception 'name, solo_price, price_per_seat, and family_price are all required.';
  end if;
  insert into public.plans (name, logo, color, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo,
                            default_seats, training_video_url, owner_id)
  values (trim(p ->> 'name'), nullif(p ->> 'logo', ''), nullif(p ->> 'color', ''), v_kind, v_solo, v_seat, v_family,
          v_seats, nullif(p ->> 'training_video_url', ''), v_uid)
  returning id into v_id;
  perform public.log_audit(v_uid, 'plan.create', 'plan', v_id::text,
    format('Added "%s" (%s, %s/seat x %s seats, %s family cost, %s margin/mo)', trim(p ->> 'name'),
           case when v_kind = 'login' then 'unmanaged' else 'managed' end,
           public.naira(v_seat), v_seats, public.naira(v_family), public.naira(v_seat * v_seats - v_family)));
  return jsonb_build_object('id', v_id, 'message', (trim(p ->> 'name')) || ' added to the plan catalog.');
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
  v_name   := coalesce(nullif(trim(p ->> 'name'), ''), v_old.name);
  v_solo   := coalesce(round((p ->> 'solo_price')::numeric * 100), v_old.solo_price_kobo);
  v_seat   := coalesce(round((p ->> 'price_per_seat')::numeric * 100), v_old.price_per_seat_kobo);
  v_family := coalesce(round((p ->> 'family_price')::numeric * 100), v_old.family_price_kobo);
  v_seats  := coalesce((p ->> 'default_seats')::int, v_old.default_seats);
  v_active := coalesce((p ->> 'is_active')::boolean, v_old.is_active);
  if v_solo <= 0 or v_seat <= 0 or v_family <= 0 or v_seats < 1 then
    raise exception 'Prices must be positive and seats must be at least 1.';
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

  update public.plans set
    name = v_name, kind = v_kind, solo_price_kobo = v_solo, price_per_seat_kobo = v_seat, family_price_kobo = v_family,
    default_seats = v_seats, is_active = v_active,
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
