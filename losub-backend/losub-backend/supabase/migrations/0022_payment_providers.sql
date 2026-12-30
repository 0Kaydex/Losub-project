-- Payment provider control (Paystack / Flutterwave) and server-owned Paystack payment intents.
-- Access: Payment Settings is accessible to both 'admin' and 'owner' via public.require_admin().
-- Active provider defaults to 'paystack'. Wallet reference format for Paystack stays the raw reference
-- (same as the original Paystack flow) so old payments can never be credited twice.

create table public.payment_settings (
  id                          smallint primary key default 1 check (id = 1),
  active_provider             text not null default 'paystack' check (active_provider in ('paystack', 'flutterwave')),
  funding_paused              boolean not null default false,
  legacy_paystack_cutover_at  timestamptz not null default now(),
  updated_by                  uuid references public.profiles (id) on delete set null,
  updated_at                  timestamptz not null default now()
);

insert into public.payment_settings (id, active_provider)
values (1, 'paystack')
on conflict (id) do nothing;

alter table public.payment_settings enable row level security;
revoke all on public.payment_settings from public, anon, authenticated;
grant all on public.payment_settings to service_role;

-- Server-owned payment intents bind a Paystack checkout to its initiating user and expected amount.
create table public.paystack_payment_intents (
  reference    text primary key,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  amount_kobo  bigint not null check (amount_kobo > 0),
  created_at   timestamptz not null default now()
);
create index paystack_payment_intents_user_idx
  on public.paystack_payment_intents (user_id, created_at desc);

alter table public.paystack_payment_intents enable row level security;
revoke all on public.paystack_payment_intents from public, anon, authenticated;
grant all on public.paystack_payment_intents to service_role;

-- Internal helpers (service_role only) --------------------------------------------------------------
create function public.get_active_payment_provider()
returns text language sql stable security definer set search_path = '' as $$
  select active_provider from public.payment_settings where id = 1
$$;

create function public.get_payment_settings_internal()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'active_provider', s.active_provider,
    'funding_paused', s.funding_paused,
    'legacy_paystack_cutover_at', s.legacy_paystack_cutover_at,
    'updated_at', s.updated_at,
    'updated_by', s.updated_by
  )
  from public.payment_settings s
  where s.id = 1
$$;

create function public.set_wallet_funding_paused_internal(p_paused boolean, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old boolean;
begin
  if p_paused is null then
    raise exception 'funding_paused must be true or false.' using errcode = 'PT400';
  end if;
  if not exists (select 1 from public.profiles where id = p_actor and role in ('admin', 'owner') and not suspended) then
    raise exception 'Admin access required.' using errcode = 'PT403';
  end if;

  select funding_paused into v_old
    from public.payment_settings
   where id = 1
   for update;

  if not found then
    insert into public.payment_settings (id, active_provider, funding_paused, updated_by, updated_at)
    values (1, 'paystack', p_paused, p_actor, now());
    v_old := false;
  else
    update public.payment_settings
       set funding_paused = p_paused,
           updated_by = p_actor,
           updated_at = now()
     where id = 1;
  end if;

  if v_old is distinct from p_paused then
    perform public.log_audit(
      p_actor,
      case when p_paused then 'payment_funding.pause' else 'payment_funding.resume' end,
      'setting',
      'funding_paused',
      case when p_paused then 'Paused new wallet funding' else 'Resumed wallet funding' end
    );
  end if;

  return public.get_payment_settings_internal();
end $$;

create function public.set_payment_provider_internal(p_provider text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
  v_target text := lower(trim(coalesce(p_provider, '')));
begin
  if v_target not in ('paystack', 'flutterwave') then
    raise exception 'Payment provider must be paystack or flutterwave.' using errcode = 'PT400';
  end if;
  if not exists (select 1 from public.profiles where id = p_actor and role in ('admin', 'owner') and not suspended) then
    raise exception 'Admin access required.' using errcode = 'PT403';
  end if;

  select active_provider into v_old
    from public.payment_settings
   where id = 1
   for update;

  if not found then
    insert into public.payment_settings (id, active_provider, updated_by, updated_at)
    values (1, v_target, p_actor, now());
    v_old := null;
  else
    update public.payment_settings
       set active_provider = v_target,
           updated_by = p_actor,
           updated_at = now()
     where id = 1;
  end if;

  if v_old is distinct from v_target then
    perform public.log_audit(
      p_actor,
      'payment_provider.switch',
      'setting',
      'active_payment_provider',
      format('Switched active payment provider from %s to %s', coalesce(v_old, 'none'), v_target)
    );
  end if;

  return public.get_payment_settings_internal();
end $$;

create function public.register_paystack_intent(p_user uuid, p_reference text, p_amount_kobo bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_min bigint := public.setting('min_funding_kobo');
  v_fee bigint := public.setting('funding_fee_kobo');
begin
  if p_user is null or p_reference is null or p_reference !~ '^losub_ps_[0-9a-f-]{36}$' then
    raise exception 'Invalid Paystack payment reference.' using errcode = 'PT400';
  end if;
  if p_amount_kobo is null or p_amount_kobo < v_min or p_amount_kobo <= v_fee then
    raise exception 'The minimum funding amount is %.', public.naira(v_min) using errcode = 'PT400';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and not suspended) then
    raise exception 'Account not found or suspended.' using errcode = 'PT403';
  end if;

  insert into public.paystack_payment_intents (reference, user_id, amount_kobo)
  values (p_reference, p_user, p_amount_kobo);
end $$;

-- Credits a verified Paystack payment that matches a server-owned intent.
-- Uses the raw p_reference (same format as the original Paystack integration) to guarantee idempotency.
create function public.fund_paystack_wallet(
  p_user uuid, p_reference text, p_amount_kobo bigint
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_expected bigint;
  v_email text;
begin
  if p_user is null or p_reference is null or p_reference !~ '^[\w.=-]{4,100}$'
     or p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'Invalid Paystack transaction details.' using errcode = 'PT400';
  end if;

  select i.amount_kobo, p.email into v_expected, v_email
    from public.paystack_payment_intents i
    join public.profiles p on p.id = i.user_id
   where i.reference = p_reference and i.user_id = p_user and not p.suspended
   for update of i;

  if not found then
    raise exception 'Paystack payment does not match your account.' using errcode = 'PT403';
  end if;
  if p_amount_kobo < v_expected then
    raise exception 'Paystack payment amount is less than the expected amount.' using errcode = 'PT400';
  end if;

  return public.fund_wallet(v_email, p_reference, p_amount_kobo);
end $$;

-- Admin / Owner RPCs --------------------------------------------------------------------------------
create function public.admin_get_payment_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
begin
  return (
    select jsonb_build_object(
      'active_provider', s.active_provider,
      'funding_paused', s.funding_paused,
      'updated_at', s.updated_at,
      'updated_by_id', s.updated_by,
      'updated_by_name', p.full_name,
      'updated_by_email', p.email,
      'legacy_paystack_cutover_at', s.legacy_paystack_cutover_at
    )
    from public.payment_settings s
    left join public.profiles p on p.id = s.updated_by
    where s.id = 1
  );
end $$;

create function public.admin_set_payment_provider(p_provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_old text;
  v_target text := lower(trim(coalesce(p_provider, '')));
begin
  if v_target not in ('paystack', 'flutterwave') then
    raise exception 'Payment provider must be paystack or flutterwave.' using errcode = 'PT400';
  end if;

  select active_provider into v_old
    from public.payment_settings
   where id = 1
   for update;

  if not found then
    insert into public.payment_settings (id, active_provider, updated_by, updated_at)
    values (1, v_target, v_uid, now());
    v_old := null;
  else
    update public.payment_settings
       set active_provider = v_target,
           updated_by = v_uid,
           updated_at = now()
     where id = 1;
  end if;

  if v_old is distinct from v_target then
    perform public.log_audit(
      v_uid,
      'payment_provider.switch',
      'setting',
      'active_payment_provider',
      format('Switched active payment provider from %s to %s', coalesce(v_old, 'none'), v_target)
    );
  end if;

  return public.admin_get_payment_settings();
end $$;

-- Permissions ---------------------------------------------------------------------------------------
revoke all on function public.get_active_payment_provider() from public, anon, authenticated;
revoke all on function public.get_payment_settings_internal() from public, anon, authenticated;
revoke all on function public.set_wallet_funding_paused_internal(boolean, uuid) from public, anon, authenticated;
revoke all on function public.set_payment_provider_internal(text, uuid) from public, anon, authenticated;
revoke all on function public.register_paystack_intent(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.fund_paystack_wallet(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.admin_get_payment_settings() from public, anon, authenticated;
revoke all on function public.admin_set_payment_provider(text) from public, anon, authenticated;

grant execute on function public.get_active_payment_provider() to service_role;
grant execute on function public.get_payment_settings_internal() to service_role;
grant execute on function public.set_wallet_funding_paused_internal(boolean, uuid) to service_role;
grant execute on function public.set_payment_provider_internal(text, uuid) to service_role;
grant execute on function public.register_paystack_intent(uuid, text, bigint) to service_role;
grant execute on function public.fund_paystack_wallet(uuid, text, bigint) to service_role;
grant execute on function public.admin_get_payment_settings() to authenticated;
grant execute on function public.admin_set_payment_provider(text) to authenticated;
