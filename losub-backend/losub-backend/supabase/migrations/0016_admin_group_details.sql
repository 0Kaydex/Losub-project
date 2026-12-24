-- Let admins identify and assign login details to each unmanaged group.

alter table public.groups
  add column if not exists label text
    check (label is null or length(label) <= 100);

drop function if exists public.admin_create_group(bigint,text);

create or replace function public.admin_list_groups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'planId', g.plan_id, 'plan', p.name, 'kind', p.kind,
             'label', coalesce(nullif(trim(g.label), ''), p.name || ' #' || g.id),
             'accessLink', g.access_link, 'manager', m.full_name,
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
  v_access text;
  v_label text := nullif(trim(coalesce(p_label, '')), '');
begin
  select * into p from public.plans where id = p_plan_id and is_active for share;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  if v_label is not null and length(v_label) > 100 then
    raise exception 'Group label is too long (max 100 characters).';
  end if;
  v_access := coalesce(nullif(trim(coalesce(p_access_link, '')), ''), p.login_details);
  if v_access is not null and length(v_access) > 2000 then
    raise exception 'Login details are too long (max 2000 characters).';
  end if;
  insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo, access_link, label)
  values (p.id, v_uid, p.default_seats, p.price_per_seat_kobo, v_access, v_label)
  returning id into v_group;
  perform public.notify_waitlist(p.id, p.name);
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
  v_access text := nullif(trim(coalesce(p_access_link, '')), '');
  v_label text := nullif(trim(coalesce(p_label, '')), '');
begin
  select * into g from public.groups where id = p_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select * into p from public.plans where id = g.plan_id;
  if p.kind <> 'login' then
    raise exception 'Only unmanaged groups can have Losub login details.';
  end if;
  if v_label is not null and length(v_label) > 100 then
    raise exception 'Group label is too long (max 100 characters).';
  end if;
  if v_access is not null and length(v_access) > 2000 then
    raise exception 'Login details are too long (max 2000 characters).';
  end if;

  update public.groups set access_link = v_access, label = v_label where id = p_id;
  insert into public.notifications (user_id, text, type, link)
  select gm.user_id,
         format('Losub updated the login details for your %s group.', coalesce(v_label, p.name)),
         'group_link', '/groups?id=' || p_id
    from public.group_members gm
   where gm.group_id = p_id
     and (g.access_link is distinct from v_access or g.label is distinct from v_label);

  perform public.log_audit(v_uid, 'group.edit', 'group', p_id::text,
    format('Updated login details and label for %s', coalesce(v_label, p.name)));
  return jsonb_build_object('message', 'Group details updated.');
end $$;

grant execute on function public.admin_set_group_details(bigint,text,text) to authenticated;
grant execute on function public.admin_create_group(bigint,text,text) to authenticated;
