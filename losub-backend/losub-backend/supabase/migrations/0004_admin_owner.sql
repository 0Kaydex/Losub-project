-- Losub back end, part 4: admin and owner tools.

-- Admin: overview ----------------------------------------------------------------------------------
create function public.admin_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object(
    'totalUsers', (select count(*) from public.profiles),
    'activeGroups', (select count(*) from public.groups where status = 'active'),
    'pendingVerifications', (select count(*) from public.verifications where status = 'pending'),
    'closeRequests', (select count(*) from public.groups where exit_requested and status = 'active'),
    'pendingPurchases', (select count(*) from public.wallet_transactions where status = 'pending' and type in ('airtime', 'data')),
    'defaultedMembers', (select count(*) from public.group_members where payment_status = 'defaulted'));
end $$;

create function public.admin_list_users() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('users', coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'fullname', full_name, 'email', email, 'role', role,
             'suspended', suspended, 'created_at', created_at) order by created_at desc)
      from public.profiles), '[]'::jsonb));
end $$;

create function public.admin_toggle_suspend(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  t public.profiles;
  v_new boolean;
begin
  select * into t from public.profiles where id = p_user for update;
  if not found then
    raise exception 'User not found.' using errcode = 'PT404';
  end if;
  if t.role = 'owner' then
    raise exception 'Owner accounts can''t be suspended.' using errcode = 'PT403';
  end if;
  if t.id = v_uid then
    raise exception 'You can''t suspend your own account.' using errcode = 'PT403';
  end if;
  v_new := not t.suspended;
  update public.profiles set suspended = v_new where id = p_user;
  perform public.log_audit(v_uid, case when v_new then 'user.suspend' else 'user.reinstate' end, 'user', p_user::text,
    (case when v_new then 'Suspended ' else 'Reinstated ' end) || t.email);
  return jsonb_build_object('message', t.email || case when v_new then ' suspended.' else ' reinstated.' end, 'suspended', v_new);
end $$;

-- Admin: groups ------------------------------------------------------------------------------------------
create function public.admin_list_groups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'plan', p.name, 'manager', m.full_name, 'seatsFilled', f.n, 'seatsTotal', g.seats_total,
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

-- Closes and removes a group. Members are told; refunds are NOT automatic.
create function public.admin_close_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  g public.groups;
  v_plan text;
  v_manager text;
begin
  select * into g from public.groups where id = p_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select name into v_plan from public.plans where id = g.plan_id;
  select full_name into v_manager from public.profiles where id = g.manager_id;
  insert into public.notifications (user_id, text, type)
  select user_id, format('Your %s group was closed by Losub.', v_plan), 'group' from public.group_members where group_id = p_id;
  delete from public.groups where id = p_id;
  perform public.log_audit(v_uid, 'group.delete', 'group', p_id::text, format('Closed %s group managed by %s', v_plan, v_manager));
  return jsonb_build_object('message', 'Group closed and removed.');
end $$;

-- Opens a group run by Losub itself. This is how login-type plans (CapCut, VPNs) get their groups: there is
-- no member manager, the admin holds the login and puts the details in the access link.
create function public.admin_create_group(p_plan_id bigint, p_access_link text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  p public.plans;
  v_group bigint;
begin
  select * into p from public.plans where id = p_plan_id and is_active;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  insert into public.groups (plan_id, manager_id, seats_total, price_per_seat_kobo, access_link)
  values (p.id, v_uid, p.default_seats, p.price_per_seat_kobo, nullif(trim(coalesce(p_access_link, '')), ''))
  returning id into v_group;
  perform public.notify_waitlist(p.id, p.name);
  perform public.log_audit(v_uid, 'group.create', 'group', v_group::text, format('Opened a %s group run by Losub', p.name));
  return jsonb_build_object('id', v_group, 'message', 'Group created.');
end $$;

-- Passes the group to a member when the manager has asked to leave.
create function public.admin_reassign_manager(p_group bigint, p_new_manager uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  g public.groups;
  v_plan text;
begin
  select * into g from public.groups where id = p_group for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if not exists (select 1 from public.group_members where group_id = p_group and user_id = p_new_manager and role = 'member') then
    raise exception 'The new manager must already be a member of this group.';
  end if;
  update public.group_members set role = 'member' where group_id = p_group and user_id = g.manager_id;
  update public.group_members set role = 'manager' where group_id = p_group and user_id = p_new_manager;
  update public.groups set manager_id = p_new_manager, exit_requested = false, exit_reason = null, exit_requested_at = null
   where id = p_group;
  select name into v_plan from public.plans where id = g.plan_id;
  perform public.notify(p_new_manager, format('You are now the manager of the %s group.', v_plan), 'group', '/manage-group?id=' || p_group);
  perform public.notify(g.manager_id, format('Your %s group has a new manager.', v_plan), 'group');
  perform public.log_audit(v_uid, 'group.reassign', 'group', p_group::text, format('Reassigned %s group to a new manager', v_plan));
  return jsonb_build_object('message', 'Manager reassigned.');
end $$;

-- Admin: money, audit, support -----------------------------------------------------------------------------
create function public.admin_list_transactions() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('transactions', coalesce((
    select jsonb_agg(jsonb_build_object('date', t.created_at, 'user', u.full_name, 'type', t.type, 'description', t.description,
             'amount', t.amount_kobo / 100.0, 'status', t.status, 'reference', t.reference) order by t.created_at desc, t.id desc)
      from (select * from public.wallet_transactions order by created_at desc, id desc limit 200) t
      join public.profiles u on u.id = t.user_id
  ), '[]'::jsonb));
end $$;

create function public.admin_resolve_purchase(p_request_id text, p_success boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_result jsonb;
begin
  v_result := public.finalize_purchase(p_request_id, p_success);
  perform public.log_audit(v_uid, 'purchase.resolve', 'wallet', p_request_id,
    case when p_success then 'Marked delivered' else 'Marked failed and refunded' end);
  return v_result;
end $$;

create function public.admin_audit_log() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('entries', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'actor', u.full_name, 'actorRole', u.role, 'action', a.action,
             'targetType', a.target_type, 'targetId', a.target_id, 'details', a.details, 'date', a.created_at)
           order by a.created_at desc, a.id desc)
      from (select * from public.audit_log order by created_at desc, id desc limit 200) a
      join public.profiles u on u.id = a.actor_id
  ), '[]'::jsonb));
end $$;

create function public.admin_support_threads() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_ttl bigint := public.setting('message_ttl_hours');
begin
  return jsonb_build_object('threads', coalesce((
    select jsonb_agg(jsonb_build_object('groupId', t.group_id, 'plan', p.name, 'manager', u.full_name,
             'lastMessage', t.body, 'lastAt', t.created_at) order by t.created_at desc)
      from (select distinct on (group_id) group_id, body, created_at from public.messages
             where thread = 'support' and created_at > now() - make_interval(hours => v_ttl::int)
             order by group_id, created_at desc, id desc) t
      join public.groups g on g.id = t.group_id
      join public.plans p on p.id = g.plan_id
      join public.profiles u on u.id = g.manager_id
  ), '[]'::jsonb));
end $$;

create function public.admin_get_support_thread(p_group bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_ttl bigint := public.setting('message_ttl_hours');
  v_plan text;
  v_manager text;
begin
  select p.name, u.full_name into v_plan, v_manager
    from public.groups g join public.plans p on p.id = g.plan_id join public.profiles u on u.id = g.manager_id where g.id = p_group;
  if v_plan is null then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  return jsonb_build_object('plan', v_plan, 'manager', v_manager, 'expiresAfterHours', v_ttl, 'messages', coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'sender_id', m.sender_id, 'sender_role', m.sender_role,
             'sender_name', m.sender_name, 'body', m.body, 'created_at', m.created_at) order by m.created_at, m.id)
      from public.messages m
     where m.group_id = p_group and m.thread = 'support' and m.created_at > now() - make_interval(hours => v_ttl::int)
  ), '[]'::jsonb));
end $$;

create function public.admin_send_support_message(p_group bigint, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_body text := trim(coalesce(p_body, ''));
  g public.groups;
  v_name text;
  v_msg public.messages;
begin
  if v_body = '' then
    raise exception 'Message can''t be empty.';
  end if;
  if length(v_body) > 1000 then
    raise exception 'Message is too long (max 1000 characters).';
  end if;
  select * into g from public.groups where id = p_group;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select full_name into v_name from public.profiles where id = v_uid;
  insert into public.messages (group_id, thread, sender_id, sender_role, sender_name, body)
  values (p_group, 'support', v_uid, 'admin', v_name, v_body) returning * into v_msg;
  perform public.notify(g.manager_id, 'Losub support replied to your message.', 'group_message', '/messages?group=' || p_group || '&thread=support');
  return jsonb_build_object('message', jsonb_build_object('id', v_msg.id, 'sender_role', v_msg.sender_role,
           'sender_name', v_msg.sender_name, 'body', v_msg.body, 'created_at', v_msg.created_at));
end $$;

-- Admin: manager verification ------------------------------------------------------------------------------
create function public.admin_list_verifications() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('verifications', coalesce((
    select jsonb_agg(jsonb_build_object('id', v.id, 'userId', v.user_id, 'fullname', u.full_name, 'email', u.email,
             'status', v.status, 'docPath', v.doc_path, 'note', v.note, 'submittedAt', v.created_at, 'reviewedAt', v.reviewed_at)
           order by (v.status = 'pending') desc, v.created_at desc)
      from public.verifications v join public.profiles u on u.id = v.user_id
  ), '[]'::jsonb));
end $$;

create function public.admin_review_verification(p_id bigint, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v public.verifications;
begin
  select * into v from public.verifications where id = p_id for update;
  if not found then
    raise exception 'Verification not found.' using errcode = 'PT404';
  end if;
  if v.status <> 'pending' then
    raise exception 'This verification was already reviewed.' using errcode = 'PT409';
  end if;
  update public.verifications
     set status = case when p_approve then 'approved' else 'rejected' end,
         note = nullif(trim(coalesce(p_note, '')), ''), reviewed_by = v_uid, reviewed_at = now()
   where id = p_id;
  perform public.notify(v.user_id,
    case when p_approve then 'Your identity was verified. You can now manage a group.'
         else 'Your identity check was not approved. ' || coalesce(nullif(trim(p_note), ''), 'Please submit a clearer document.') end,
    'verification', '/account');
  perform public.log_audit(v_uid, case when p_approve then 'verification.approve' else 'verification.reject' end,
                           'user', v.user_id::text, null);
  return jsonb_build_object('message', case when p_approve then 'Approved.' else 'Rejected.' end);
end $$;

-- Owner ---------------------------------------------------------------------------------------------------------
create function public.owner_list_users() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_owner();
begin
  return jsonb_build_object('users', coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'fullname', p.full_name, 'email', p.email, 'role', p.role,
             'auth_provider', coalesce(u.raw_app_meta_data ->> 'provider', 'email'),
             'email_verified', u.email_confirmed_at is not null, 'created_at', p.created_at) order by p.created_at)
      from public.profiles p join auth.users u on u.id = p.id
  ), '[]'::jsonb));
end $$;

create function public.owner_set_role(p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_owner();
  t public.profiles;
begin
  if p_role not in ('member', 'admin', 'owner') then
    raise exception 'Role must be one of: member, admin, owner.';
  end if;
  select * into t from public.profiles where id = p_user for update;
  if not found then
    raise exception 'User not found.' using errcode = 'PT404';
  end if;
  if t.role = 'owner' and p_role <> 'owner' and (select count(*) from public.profiles where role = 'owner') <= 1 then
    raise exception 'There must always be at least one owner.' using errcode = 'PT409';
  end if;
  update public.profiles set role = p_role::public.user_role where id = p_user;
  perform public.log_audit(v_uid, 'user.role_change', 'user', p_user::text,
    format('Changed %s from %s to %s', t.email, t.role, p_role));
  return jsonb_build_object('message', t.email || ' is now ' || p_role || '.', 'userId', p_user, 'oldRole', t.role, 'newRole', p_role);
end $$;

create function public.owner_get_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_owner();
begin
  return jsonb_build_object('settings', coalesce((
    select jsonb_agg(jsonb_build_object('key', key, 'value', value, 'description', description) order by key)
      from public.app_settings), '[]'::jsonb));
end $$;

create function public.owner_update_setting(p_key text, p_value bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_owner();
  v_old bigint;
begin
  select value into v_old from public.app_settings where key = p_key for update;
  if not found then
    raise exception 'Unknown setting.' using errcode = 'PT404';
  end if;
  if p_value < 0 then
    raise exception 'A setting can''t be negative.';
  end if;
  if p_key = 'manager_charge_percent' and p_value > 100 then
    raise exception 'A percentage can''t be more than 100.';
  end if;
  if p_key in ('billing_cycle_days', 'message_ttl_hours') and p_value < 1 then
    raise exception 'That setting must be at least 1.';
  end if;
  update public.app_settings set value = p_value where key = p_key;
  perform public.log_audit(v_uid, 'settings.update', 'setting', p_key, format('%s: %s -> %s', p_key, v_old, p_value));
  return jsonb_build_object('message', 'Setting updated.');
end $$;
