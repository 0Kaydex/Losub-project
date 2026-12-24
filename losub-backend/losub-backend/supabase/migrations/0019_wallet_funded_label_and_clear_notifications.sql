-- Change wallet funding description from 'Wallet funded via Paystack' to 'Wallet funded'
-- and allow signed-in users to clear (delete) their own notifications.

create or replace function public.fund_wallet(p_email text, p_reference text, p_amount_kobo bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_fee bigint := public.setting('funding_fee_kobo');
  v_min bigint := public.setting('min_funding_kobo');
  v_balance bigint;
begin
  if p_amount_kobo < v_min or p_amount_kobo <= v_fee then
    raise exception 'The minimum funding amount is %.', public.naira(v_min);
  end if;
  select id into v_user from public.profiles where lower(email) = lower(p_email);
  if v_user is null then
    raise exception 'No Losub account matches that payment.' using errcode = 'PT404';
  end if;

  insert into public.wallet_transactions (user_id, type, description, amount_kobo, reference)
  values (v_user, 'fund', 'Wallet funded', p_amount_kobo, p_reference)
  on conflict (reference) where reference is not null do nothing;

  if not found then
    select balance_kobo into v_balance from public.wallets where user_id = v_user;
    return jsonb_build_object('processed', false, 'balance', v_balance / 100.0);
  end if;

  insert into public.wallet_transactions (user_id, type, description, amount_kobo, reference)
  values (v_user, 'fund_fee', 'Wallet funding fee', -v_fee, p_reference || '_fee');

  update public.wallets set balance_kobo = balance_kobo + p_amount_kobo - v_fee, updated_at = now()
   where user_id = v_user returning balance_kobo into v_balance;

  perform public.notify(v_user,
    format('Your wallet was funded with %s (%s funding fee applied, %s credited).',
           public.naira(p_amount_kobo), public.naira(v_fee), public.naira(p_amount_kobo - v_fee)), 'wallet');
  return jsonb_build_object('processed', true, 'balance', v_balance / 100.0);
end $$;

update public.wallet_transactions
   set description = 'Wallet funded'
 where description = 'Wallet funded via Paystack';

grant delete on public.notifications to authenticated;
create policy "delete own notifications" on public.notifications
  for delete to authenticated using (user_id = (select auth.uid()));
