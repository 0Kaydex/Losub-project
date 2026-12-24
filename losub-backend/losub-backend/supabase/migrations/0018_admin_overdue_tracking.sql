-- Overdue tracking, external plan account identifier, and admin member removal.

alter table public.group_members
  add column if not exists service_account text
    check (service_account is null or length(service_account) <= 160);

-- Members can save the email or username they use on the external service
-- (e.g. Spotify, YouTube, Netflix) so managers and admins know which seat is theirs.
create or replace function public.set_service_account(
  p_group_id bigint,
  p_service_account text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_clean text := nullif(trim(coalesce(p_service_account, '')), '');
begin
  if v_clean is not null and length(v_clean) > 160 then
    raise exception 'Account identifier is too long (max 160 characters).';
  end if;

  update public.group_members
     set service_account = v_clean
   where group_id = p_group_id and user_id = v_uid;

  if not found then
    raise exception 'You''re not part of this group.' using errcode = 'PT403';
  end if;

  return jsonb_build_object('message', 'Plan account saved.', 'serviceAccount', v_clean);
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
    'serviceAccount', gm.service_account,
    'accessLink', case when gm.role = 'manager' or gm.payment_status = 'paid' then g.access_link end,
    'exitRequested', g.exit_requested, 'exitReason', g.exit_reason,
    'trainingVideoUrl', case when gm.role = 'manager' then p.training_video_url end)
    || case when p.kind = 'login'
            then jsonb_build_object('loginPending', g.access_link is null)
            else '{}'::jsonb end;
end $$;

create or replace function public.get_group_members(p_id bigint) returns jsonb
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
    select jsonb_agg(jsonb_build_object(
             'user_id', u.id,
             'fullname', u.full_name,
             'service_account', gm.service_account,
             'role', gm.role,
             'payment_status', gm.payment_status,
             'joined_at', gm.joined_at) order by gm.joined_at)
      from public.group_members gm
      join public.profiles u on u.id = gm.user_id
     where gm.group_id = p_id
  ), '[]'::jsonb));
end $$;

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
             'defaultedCount', f.defaulted_count,
             'monthlyRevenue', g.price_per_seat_kobo * f.n / 100.0,
             'status', case when g.status = 'active' and f.n >= g.seats_total then 'full' else g.status::text end,
             'exitRequested', g.exit_requested, 'exitReason', g.exit_reason, 'exitRequestedAt', g.exit_requested_at)
           order by f.defaulted_count desc, g.exit_requested desc, g.created_at desc)
      from public.groups g
      join public.plans p on p.id = g.plan_id
      join public.profiles m on m.id = g.manager_id
      cross join lateral (
        select count(*)::int as n,
               count(*) filter (where payment_status = 'defaulted')::int as defaulted_count
          from public.group_members
         where group_id = g.id
      ) f
  ), '[]'::jsonb));
end $$;

create or replace function public.admin_list_group_members(p_group_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  g public.groups;
begin
  select * into g from public.groups where id = p_group_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;

  return jsonb_build_object('members', coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', u.id,
             'fullname', u.full_name,
             'email', u.email,
             'service_account', gm.service_account,
             'role', gm.role,
             'payment_status', gm.payment_status,
             'next_payment_date', gm.next_payment_date,
             'joined_at', gm.joined_at)
           order by (gm.payment_status = 'defaulted') desc, gm.role desc, gm.joined_at asc)
      from public.group_members gm
      join public.profiles u on u.id = gm.user_id
     where gm.group_id = p_group_id
  ), '[]'::jsonb));
end $$;

create or replace function public.admin_remove_member(
  p_group_id bigint,
  p_user_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  g public.groups;
  p public.plans;
  v_member_email text;
  v_role public.member_role;
begin
  select * into g from public.groups where id = p_group_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select * into p from public.plans where id = g.plan_id;

  select gm.role, u.email into v_role, v_member_email
    from public.group_members gm
    join public.profiles u on u.id = gm.user_id
   where gm.group_id = p_group_id and gm.user_id = p_user_id;

  if not found then
    raise exception 'That member isn''t in this group.' using errcode = 'PT404';
  end if;

  if v_role = 'manager' and p.kind <> 'login' then
    raise exception 'Reassign the group manager before removing them.';
  end if;

  delete from public.group_members where group_id = p_group_id and user_id = p_user_id;
  perform public.notify(p_user_id, format('You were removed from your %s group.', p.name), 'group');
  perform public.log_audit(v_uid, 'member.remove', 'group', p_group_id::text,
    format('Removed %s from %s group #%s', v_member_email, p.name, p_group_id));
  return jsonb_build_object('message', 'Member removed from group.');
end $$;

revoke execute on function public.set_service_account(bigint, text) from public, anon;
grant execute on function public.set_service_account(bigint, text) to authenticated;
revoke execute on function public.admin_list_group_members(bigint) from public, anon;
grant execute on function public.admin_list_group_members(bigint) to authenticated;
revoke execute on function public.admin_remove_member(bigint, uuid) from public, anon;
grant execute on function public.admin_remove_member(bigint, uuid) to authenticated;
