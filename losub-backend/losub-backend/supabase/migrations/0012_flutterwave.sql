-- Server-owned payment intents bind a Flutterwave checkout to its user and expected amount.
create table public.flutterwave_payment_intents (
  tx_ref        text primary key,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  amount_kobo   bigint not null check (amount_kobo > 0),
  created_at    timestamptz not null default now()
);
create index flutterwave_payment_intents_user_idx
  on public.flutterwave_payment_intents (user_id, created_at desc);

alter table public.flutterwave_payment_intents enable row level security;
revoke all on public.flutterwave_payment_intents from public, anon, authenticated;
grant all on public.flutterwave_payment_intents to service_role;

create function public.register_flutterwave_intent(p_user uuid, p_tx_ref text, p_amount_kobo bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_min bigint := public.setting('min_funding_kobo');
  v_fee bigint := public.setting('funding_fee_kobo');
begin
  if p_user is null or p_tx_ref is null or p_tx_ref !~ '^losub_flw_[0-9a-f-]{36}$' then
    raise exception 'Invalid Flutterwave payment reference.' using errcode = 'PT400';
  end if;
  if p_amount_kobo is null or p_amount_kobo < v_min or p_amount_kobo <= v_fee then
    raise exception 'The minimum funding amount is %.', public.naira(v_min) using errcode = 'PT400';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and not suspended) then
    raise exception 'Account not found or suspended.' using errcode = 'PT403';
  end if;

  insert into public.flutterwave_payment_intents (tx_ref, user_id, amount_kobo)
  values (p_tx_ref, p_user, p_amount_kobo);
end $$;

create function public.fund_flutterwave_wallet(
  p_user uuid, p_tx_ref text, p_transaction_id text, p_amount_kobo bigint
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_expected bigint;
  v_email text;
begin
  if p_user is null or p_tx_ref is null or p_transaction_id is null
     or p_transaction_id !~ '^[0-9]{1,30}$' or p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'Invalid Flutterwave transaction details.' using errcode = 'PT400';
  end if;

  select i.amount_kobo, p.email into v_expected, v_email
    from public.flutterwave_payment_intents i
    join public.profiles p on p.id = i.user_id
   where i.tx_ref = p_tx_ref and i.user_id = p_user and not p.suspended
   for update of i;

  if not found then
    raise exception 'Flutterwave payment does not match your account.' using errcode = 'PT403';
  end if;
  if p_amount_kobo < v_expected then
    raise exception 'Flutterwave payment amount is less than the expected amount.' using errcode = 'PT400';
  end if;

  return public.fund_wallet(v_email, 'flutterwave:' || p_transaction_id, p_amount_kobo);
end $$;

revoke all on function public.register_flutterwave_intent(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.fund_flutterwave_wallet(uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.register_flutterwave_intent(uuid, text, bigint) to service_role;
grant execute on function public.fund_flutterwave_wallet(uuid, text, text, bigint) to service_role;
