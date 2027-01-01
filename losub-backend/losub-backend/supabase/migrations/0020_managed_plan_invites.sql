-- Managed plan invite workflow: per-plan invite metadata, per-member invite lifecycle tracking,
-- email/link delivery support, expiry handling, and member confirmation / resend requests.

-- 1. Plan-level invite rules -------------------------------------------------------------------
alter table public.plans
  add column if not exists invite_method text not null default 'either'
    check (invite_method in ('link', 'email', 'either')),
  add column if not exists invite_ttl_days smallint
    check (invite_ttl_days is null or invite_ttl_days between 1 and 90),
  add column if not exists requires_service_account boolean not null default false,
  add column if not exists eligibility_note text;

-- Populate sensible defaults for well-known family plans when not already customized.
update public.plans
   set invite_method = case
         when lower(name) like '%apple%' then 'email'
         when lower(name) like '%spotify%' then 'link'
         when lower(name) like '%youtube%' then 'either'
         when lower(name) like '%duolingo%' then 'either'
         else invite_method
       end,
       invite_ttl_days = case
         when invite_ttl_days is not null then invite_ttl_days
         when lower(name) like '%apple%' then 15
         when lower(name) like '%youtube%' then 14
         when lower(name) like '%spotify%' then 7
         else null
       end,
       requires_service_account = case
         when lower(name) like '%apple%' then true
         when lower(name) like '%youtube%' then true
         when lower(name) like '%duolingo%' then true
         else requires_service_account
       end,
       eligibility_note = coalesce(eligibility_note, case
         when lower(name) like '%youtube%' then
           'Google allows switching family groups only once every 12 months. Invites expire after 14 days.'
         when lower(name) like '%spotify%' then
           'Members must use the manager''s household address. Address re-verification requests have a 7-day window; missing it can trigger a 12-month lockout from other Family/Duo plans.'
         when lower(name) like '%apple%' then
           'Invites are sent to your Apple Account email and expire after 15 days. You cannot belong to two Apple Family Sharing groups at once.'
         when lower(name) like '%duolingo%' then
           'You cannot have an active individual Super/Max plan or pending trial when joining a Family plan, and you must not already be in another family group.'
         else null
       end)
 where kind = 'managed';

-- 2. Per-member invite tracking ----------------------------------------------------------------
create table if not exists public.group_member_invites (
  id              bigint generated always as identity primary key,
  group_id        bigint not null references public.groups (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  delivery_method text not null default 'link' check (delivery_method in ('link', 'email')),
  invite_url      text check (invite_url is null or length(invite_url) <= 2000),
  target_email    text check (target_email is null or length(target_email) <= 160),
  manager_note    text check (manager_note is null or length(manager_note) <= 500),
  status          text not null default 'awaiting_manager'
    check (status in ('awaiting_manager', 'sent', 'joined', 'expired', 'resend_requested', 'revoked')),
  sent_at         timestamptz,
  expires_at      timestamptz,
  confirmed_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (group_id, user_id)
);

create index if not exists group_member_invites_group_idx
  on public.group_member_invites (group_id, status);
create index if not exists group_member_invites_expiry_idx
  on public.group_member_invites (expires_at)
  where status = 'sent' and expires_at is not null;

alter table public.group_member_invites enable row level security;
revoke all on public.group_member_invites from anon, authenticated;

-- 3. Backfill awaiting_manager rows for existing paid non-manager members on managed plans -----
insert into public.group_member_invites (group_id, user_id, delivery_method, target_email, status)
select gm.group_id,
       gm.user_id,
       case when p.invite_method = 'email' then 'email' else 'link' end,
       gm.service_account,
       'awaiting_manager'
  from public.group_members gm
  join public.groups g on g.id = gm.group_id
  join public.plans p on p.id = g.plan_id
 where p.kind = 'managed'
   and gm.role = 'member'
   and gm.payment_status = 'paid'
on conflict (group_id, user_id) do nothing;

-- 4. Keep target_email synced when a member updates service_account ----------------------------
create or replace function public.set_service_account(
  p_group_id bigint,
  p_service_account text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_clean text := nullif(trim(coalesce(p_service_account, '')), '');
  v_manager_id uuid;
  v_plan_name text;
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

  update public.group_member_invites
     set target_email = v_clean,
         updated_at = now()
   where group_id = p_group_id
     and user_id = v_uid
     and status <> 'revoked';

  select g.manager_id, p.name into v_manager_id, v_plan_name
    from public.groups g
    join public.plans p on p.id = g.plan_id
   where g.id = p_group_id;

  if v_clean is not null and v_manager_id is not null and v_manager_id <> v_uid then
    perform public.notify(
      v_manager_id,
      format('A member updated their %s account email/username (%s).', v_plan_name, v_clean),
      'group',
      '/manage-group?id=' || p_group_id
    );
  end if;

  return jsonb_build_object('message', 'Plan account saved.', 'serviceAccount', v_clean);
end $$;

-- 5. Update join_group to initialize the invite row on managed plans ---------------------------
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
  if exists (select 1 from public.group_members where group_id = p_id and user_id = v_uid) then
    raise exception 'You''re already in this group.';
  end if;
  select count(*) into v_filled from public.group_members where group_id = p_id;
  if v_filled >= g.seats_total then
    raise exception 'This group is full.';
  end if;
  select * into p from public.plans where id = g.plan_id;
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

-- 6. Revoke invite rows when a member leaves or is removed -------------------------------------
create or replace function public.leave_group(p_id bigint) returns jsonb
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
  update public.group_member_invites
     set status = 'revoked', invite_url = null, updated_at = now()
   where group_id = p_id and user_id = v_uid;
  return jsonb_build_object('message', 'You left the group.');
end $$;

create or replace function public.remove_member(p_id bigint, p_user uuid) returns jsonb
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
  update public.group_member_invites
     set status = 'revoked', invite_url = null, updated_at = now()
   where group_id = p_id and user_id = p_user;
  perform public.notify(p_user, 'You were removed from a group.', 'group');
  return jsonb_build_object('message', 'Member removed.');
end $$;

-- 7. Update get_group and get_group_members with invite metadata -------------------------------
create or replace function public.get_group(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  gm public.group_members;
  inv public.group_member_invites;
  v_manager text;
  v_filled int;
  v_pct bigint := public.setting('manager_charge_percent');
  v_invite_json jsonb := null;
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

  if p.kind = 'managed' and gm.role = 'member' and gm.payment_status = 'paid' then
    select * into inv
      from public.group_member_invites
     where group_id = p_id and user_id = v_uid and status <> 'revoked';

    if found then
      v_invite_json := jsonb_build_object(
        'deliveryMethod', inv.delivery_method,
        'inviteUrl', case when inv.delivery_method = 'link' and inv.status in ('sent', 'joined') and (inv.expires_at is null or inv.expires_at > now())
                          then inv.invite_url else null end,
        'targetEmail', coalesce(inv.target_email, gm.service_account),
        'managerNote', inv.manager_note,
        'status', case when inv.status = 'sent' and inv.expires_at is not null and inv.expires_at <= now()
                       then 'expired' else inv.status end,
        'sentAt', inv.sent_at,
        'expiresAt', inv.expires_at,
        'confirmedAt', inv.confirmed_at
      );
    end if;
  end if;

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
    'inviteMethod', p.invite_method,
    'inviteTtlDays', p.invite_ttl_days,
    'requiresServiceAccount', p.requires_service_account,
    'eligibilityNote', p.eligibility_note,
    'myInvite', v_invite_json,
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
             'joined_at', gm.joined_at,
             'invite', case when gm.role = 'manager' then null
                            when inv.id is null then jsonb_build_object('status', 'awaiting_manager', 'deliveryMethod', null)
                            else jsonb_build_object(
                              'deliveryMethod', inv.delivery_method,
                              'inviteUrl', inv.invite_url,
                              'targetEmail', coalesce(inv.target_email, gm.service_account),
                              'managerNote', inv.manager_note,
                              'status', case when inv.status = 'sent' and inv.expires_at is not null and inv.expires_at <= now()
                                             then 'expired' else inv.status end,
                              'sentAt', inv.sent_at,
                              'expiresAt', inv.expires_at,
                              'confirmedAt', inv.confirmed_at
                            ) end)
           order by (gm.role = 'manager') desc, gm.joined_at)
      from public.group_members gm
      join public.profiles u on u.id = gm.user_id
      left join public.group_member_invites inv
        on inv.group_id = gm.group_id and inv.user_id = gm.user_id and inv.status <> 'revoked'
     where gm.group_id = p_id
  ), '[]'::jsonb));
end $$;

-- 8. Manager sends/marks a member invite -------------------------------------------------------
create or replace function public.send_member_invite(
  p_group_id bigint,
  p_user_id uuid,
  p_delivery_method text,
  p_invite_url text default null,
  p_manager_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  gm public.group_members;
  v_member_email text;
  v_member_name text;
  v_method text := lower(trim(coalesce(p_delivery_method, '')));
  v_url text := nullif(trim(coalesce(p_invite_url, '')), '');
  v_note text := nullif(left(trim(coalesce(p_manager_note, '')), 500), '');
  v_target_email text;
  v_expires_at timestamptz := null;
begin
  select * into g from public.groups where id = p_group_id for update;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if g.manager_id <> v_uid then
    raise exception 'Only the group manager can send invites.' using errcode = 'PT403';
  end if;
  select * into p from public.plans where id = g.plan_id;
  if p.kind <> 'managed' then
    raise exception 'Invites are only used for managed plans.';
  end if;

  select * into gm from public.group_members
   where group_id = p_group_id and user_id = p_user_id;
  if not found then
    raise exception 'That member isn''t in this group.' using errcode = 'PT404';
  end if;
  if gm.role = 'manager' then
    raise exception 'You can''t send an invite to yourself.';
  end if;
  if gm.payment_status <> 'paid' then
    raise exception 'This member''s payment is not up to date.';
  end if;

  if v_method not in ('link', 'email') then
    raise exception 'Delivery method must be link or email.';
  end if;
  if p.invite_method <> 'either' and v_method <> p.invite_method then
    raise exception 'This plan requires % invites.', p.invite_method;
  end if;

  if v_method = 'link' then
    if v_url is null then
      raise exception 'Paste an invite link to send.';
    end if;
    if v_url !~* '^https?://' then
      raise exception 'Invite link must start with http:// or https://.';
    end if;
    if length(v_url) > 2000 then
      raise exception 'That link is too long.';
    end if;
  else
    v_url := null;
    if nullif(trim(coalesce(gm.service_account, '')), '') is null then
      raise exception 'Ask this member to save their % account email on their group page first.', p.name;
    end if;
  end if;

  v_target_email := gm.service_account;
  if p.invite_ttl_days is not null then
    v_expires_at := now() + make_interval(days => p.invite_ttl_days::int);
  end if;

  insert into public.group_member_invites (
    group_id, user_id, delivery_method, invite_url, target_email, manager_note,
    status, sent_at, expires_at, confirmed_at, updated_at
  )
  values (
    p_group_id, p_user_id, v_method, v_url, v_target_email, v_note,
    'sent', now(), v_expires_at, null, now()
  )
  on conflict (group_id, user_id) do update
    set delivery_method = excluded.delivery_method,
        invite_url = excluded.invite_url,
        target_email = excluded.target_email,
        manager_note = excluded.manager_note,
        status = 'sent',
        sent_at = now(),
        expires_at = excluded.expires_at,
        confirmed_at = null,
        updated_at = now();

  select email, full_name into v_member_email, v_member_name
    from public.profiles where id = p_user_id;

  if v_method = 'link' then
    perform public.notify(
      p_user_id,
      format('Your %s invite link is ready.%s', p.name,
             case when p.invite_ttl_days is not null then format(' Accept within %s days.', p.invite_ttl_days) else '' end),
      'group_link',
      '/groups?id=' || p_group_id
    );
  else
    perform public.notify(
      p_user_id,
      format('Your manager marked your %s email invite as sent to %s.%s', p.name, v_target_email,
             case when p.invite_ttl_days is not null then format(' Accept within %s days.', p.invite_ttl_days) else '' end),
      'group_link',
      '/groups?id=' || p_group_id
    );
  end if;

  if v_member_email is not null then
    perform public.enqueue_email(
      v_member_email,
      format('Your %s plan invite is ready', p.name),
      format(
        'Hi %s,%s%s%s',
        coalesce(nullif(v_member_name, ''), 'there'),
        E'\n\n',
        case when v_method = 'link'
             then format('Your manager shared your %s invite link. Open your group page on Losub to accept it.%s',
                         p.name,
                         case when p.invite_ttl_days is not null then format(' This invite expires in %s days.', p.invite_ttl_days) else '' end)
             else format('Your manager sent your %s invite to %s. Check that inbox and accept it before it expires.',
                         p.name, v_target_email)
        end,
        E'\n\nOpen Losub to confirm once you''ve joined.'
      ),
      'group_invite'
    );
  end if;

  return jsonb_build_object(
    'message', case when v_method = 'link' then 'Invite link sent to member.' else 'Email invite marked as sent.' end,
    'status', 'sent',
    'deliveryMethod', v_method,
    'expiresAt', v_expires_at
  );
end $$;

-- 9. Member confirms they joined or requests a resend ------------------------------------------
create or replace function public.confirm_member_invite_joined(p_group_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  v_name text;
begin
  select * into g from public.groups where id = p_group_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  select * into p from public.plans where id = g.plan_id;

  update public.group_member_invites
     set status = 'joined',
         confirmed_at = now(),
         updated_at = now()
   where group_id = p_group_id
     and user_id = v_uid
     and status in ('sent', 'resend_requested', 'expired');

  if not found then
    raise exception 'No active invite found to confirm.';
  end if;

  select full_name into v_name from public.profiles where id = v_uid;
  perform public.notify(
    g.manager_id,
    format('%s confirmed they joined your %s plan.', coalesce(nullif(v_name, ''), 'A member'), p.name),
    'group',
    '/manage-group?id=' || p_group_id
  );
  return jsonb_build_object('message', 'Confirmed! Enjoy your plan.');
end $$;

create or replace function public.request_member_invite_resend(
  p_group_id bigint,
  p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  g public.groups;
  p public.plans;
  v_name text;
  v_reason text := nullif(left(trim(coalesce(p_reason, '')), 250), '');
begin
  select * into g from public.groups where id = p_group_id;
  if not found then
    raise exception 'Group not found.' using errcode = 'PT404';
  end if;
  if not exists (
    select 1 from public.group_members
     where group_id = p_group_id and user_id = v_uid and role = 'member' and payment_status = 'paid'
  ) then
    raise exception 'Only active paid members can request an invite resend.' using errcode = 'PT403';
  end if;
  select * into p from public.plans where id = g.plan_id;

  insert into public.group_member_invites (group_id, user_id, delivery_method, status, manager_note, updated_at)
  values (
    p_group_id,
    v_uid,
    case when p.invite_method = 'email' then 'email' else 'link' end,
    'resend_requested',
    null,
    now()
  )
  on conflict (group_id, user_id) do update
    set status = 'resend_requested',
        updated_at = now();

  select full_name into v_name from public.profiles where id = v_uid;
  perform public.notify(
    g.manager_id,
    format('%s requested a fresh %s invite.%s',
           coalesce(nullif(v_name, ''), 'A member'),
           p.name,
           case when v_reason is not null then ' Note: ' || v_reason else '' end),
    'group_link',
    '/manage-group?id=' || p_group_id
  );
  return jsonb_build_object('message', 'Request sent to your group manager.');
end $$;

-- 10. Scheduled expiry helper (service_role / pg_cron) -----------------------------------------
create or replace function public.expire_member_invites() returns int
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_count int := 0;
begin
  for r in
    update public.group_member_invites inv
       set status = 'expired',
           updated_at = now()
      from public.groups g
      join public.plans p on p.id = g.plan_id
     where inv.group_id = g.id
       and inv.status = 'sent'
       and inv.expires_at is not null
       and inv.expires_at <= now()
    returning inv.group_id, inv.user_id, g.manager_id, p.name as plan_name
  loop
    v_count := v_count + 1;
    perform public.notify(
      r.user_id,
      format('Your %s invite expired. Request a fresh one from your group page.', r.plan_name),
      'group_link',
      '/groups?id=' || r.group_id
    );
    perform public.notify(
      r.manager_id,
      format('A %s member invite expired. Send a fresh invite from Manage group.', r.plan_name),
      'group_link',
      '/manage-group?id=' || r.group_id
    );
  end loop;
  return v_count;
end $$;

-- 11. Grants -----------------------------------------------------------------------------------
revoke execute on function public.send_member_invite(bigint, uuid, text, text, text) from public, anon;
grant execute on function public.send_member_invite(bigint, uuid, text, text, text) to authenticated;

revoke execute on function public.confirm_member_invite_joined(bigint) from public, anon;
grant execute on function public.confirm_member_invite_joined(bigint) to authenticated;

revoke execute on function public.request_member_invite_resend(bigint, text) from public, anon;
grant execute on function public.request_member_invite_resend(bigint, text) to authenticated;

revoke execute on function public.expire_member_invites() from public, anon, authenticated;
grant execute on function public.expire_member_invites() to service_role;
