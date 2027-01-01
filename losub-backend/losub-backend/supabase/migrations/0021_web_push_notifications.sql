-- Web Push lock-screen notifications: subscriptions + push outbox + trigger on notifications.
-- Every row inserted into public.notifications automatically queues a push notification
-- for the user's subscribed devices (Android, desktop, and iOS 16.4+ Home Screen PWA).

create table if not exists public.push_subscriptions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  endpoint   text not null unique check (length(endpoint) <= 2000),
  p256dh     text not null check (length(p256dh) <= 500),
  auth       text not null check (length(auth) <= 200),
  user_agent text check (user_agent is null or length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

create table if not exists public.push_outbox (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  title      text not null default 'Losub',
  body       text not null,
  url        text not null default '/notifications',
  kind       text not null default 'general',
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  attempts   int not null default 0,
  last_error text
);

create index if not exists push_outbox_pending_idx
  on public.push_outbox (created_at)
  where sent_at is null and attempts < 5;

alter table public.push_outbox enable row level security;
revoke all on public.push_outbox from anon, authenticated;

-- Automatically queue a lock-screen push whenever any in-app notification is created
-- (only if the user has at least one active push subscription).
create or replace function public.enqueue_push_from_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_title text;
begin
  if exists (select 1 from public.push_subscriptions ps where ps.user_id = new.user_id) then
    v_title := case new.type
      when 'group_link'    then 'Losub Plan Invite'
      when 'group'         then 'Losub Group Update'
      when 'group_message' then 'New Group Message'
      when 'payment'       then 'Losub Payment Alert'
      when 'wallet'        then 'Losub Wallet'
      else 'Losub'
    end;

    insert into public.push_outbox (user_id, title, body, url, kind)
    values (
      new.user_id,
      v_title,
      new.text,
      coalesce(nullif(new.link, ''), '/notifications'),
      coalesce(nullif(new.type, ''), 'general')
    );
  end if;
  return new;
end $$;

drop trigger if exists on_notification_enqueue_push on public.notifications;
create trigger on_notification_enqueue_push
  after insert on public.notifications
  for each row execute function public.enqueue_push_from_notification();

-- Authenticated device subscription RPCs -------------------------------------------------------
create or replace function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
  v_endpoint text := trim(coalesce(p_endpoint, ''));
  v_p256dh text := trim(coalesce(p_p256dh, ''));
  v_auth text := trim(coalesce(p_auth, ''));
begin
  if v_endpoint = '' or v_endpoint !~* '^https://' then
    raise exception 'Invalid push subscription endpoint.';
  end if;
  if v_p256dh = '' or v_auth = '' then
    raise exception 'Missing push encryption keys.';
  end if;

  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, updated_at)
  values (v_uid, v_endpoint, v_p256dh, v_auth, left(nullif(trim(coalesce(p_user_agent, '')), ''), 300), now())
  on conflict (endpoint) do update
    set user_id = v_uid,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        updated_at = now();

  return jsonb_build_object('ok', true, 'message', 'Phone notifications enabled.');
end $$;

create or replace function public.remove_push_subscription(p_endpoint text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_user();
begin
  delete from public.push_subscriptions
   where user_id = v_uid and endpoint = trim(coalesce(p_endpoint, ''));
  return jsonb_build_object('ok', true, 'message', 'Phone notifications disabled.');
end $$;

-- Service-role worker RPCs ---------------------------------------------------------------------
create or replace function public.claim_push_outbox(p_limit int default 25)
returns setof public.push_outbox
language plpgsql security definer set search_path = '' as $$
begin
  return query
    update public.push_outbox o
       set attempts = o.attempts + 1
     where o.id in (
       select id
         from public.push_outbox
        where sent_at is null and attempts < 5
        order by created_at
        limit greatest(1, least(coalesce(p_limit, 25), 100))
        for update skip locked
     )
    returning o.*;
end $$;

create or replace function public.mark_push_outbox(p_id bigint, p_error text default null)
returns void language sql security definer set search_path = '' as $$
  update public.push_outbox
     set sent_at = case when p_error is null then now() else sent_at end,
         last_error = left(p_error, 300)
   where id = p_id
$$;

create or replace function public.get_user_push_subscriptions(p_user_id uuid)
returns table (endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select endpoint, p256dh, auth
    from public.push_subscriptions
   where user_id = p_user_id
$$;

create or replace function public.delete_stale_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint
$$;

-- Grants ---------------------------------------------------------------------------------------
revoke execute on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

revoke execute on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.remove_push_subscription(text) to authenticated;

revoke execute on function public.claim_push_outbox(int) from public, anon, authenticated;
grant execute on function public.claim_push_outbox(int) to service_role;

revoke execute on function public.mark_push_outbox(bigint, text) from public, anon, authenticated;
grant execute on function public.mark_push_outbox(bigint, text) to service_role;

revoke execute on function public.get_user_push_subscriptions(uuid) from public, anon, authenticated;
grant execute on function public.get_user_push_subscriptions(uuid) to service_role;

revoke execute on function public.delete_stale_push_subscription(text) from public, anon, authenticated;
grant execute on function public.delete_stale_push_subscription(text) to service_role;
