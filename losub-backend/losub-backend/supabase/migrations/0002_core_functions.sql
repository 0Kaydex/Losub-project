-- Losub back end, part 2: helpers, wallet, plans.
-- Errors use PostgREST status codes: PT403 = forbidden, PT404 = not found, PT409 = conflict,
-- anything else raised here is a 400 with a readable message.

-- Helpers -----------------------------------------------------------------------------
create function public.app_role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = (select auth.uid())
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.app_role() in ('admin', 'owner'), false)
$$;

create function public.setting(p_key text) returns bigint
language sql stable security definer set search_path = '' as $$
  select value from public.app_settings where key = p_key
$$;

-- The signed-in, not-suspended user. Every write function starts here.
create function public.require_user() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_suspended boolean;
begin
  if v_uid is null then
    raise exception 'Please log in to continue.' using errcode = '28000';
  end if;
  select suspended into v_suspended from public.profiles where id = v_uid;
  if v_suspended is null then
    raise exception 'Account not found.' using errcode = 'PT404';
  end if;
  if v_suspended then
    raise exception 'Your account is suspended. Contact Losub support.' using errcode = 'PT403';
  end if;
  return v_uid;
end $$;

create function public.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  if not public.is_admin() then
    raise exception 'Admin access required.' using errcode = 'PT403';
  end if;
  return v_uid;
end $$;

create function public.require_owner() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  if public.app_role() <> 'owner' then
    raise exception 'Owner access required.' using errcode = 'PT403';
  end if;
  return v_uid;
end $$;

create function public.notify(p_user uuid, p_text text, p_type text default 'general', p_link text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, text, type, link) values (p_user, p_text, p_type, p_link)
$$;

create function public.notify_admins(p_text text, p_type text default 'general', p_link text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, text, type, link)
  select id, p_text, p_type, p_link from public.profiles where role in ('admin', 'owner')
$$;

create function public.notify_waitlist(p_plan_id bigint, p_plan_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, text, type, link)
  select user_id, format('A new %s group just opened. Join it before the seats fill up.', p_plan_name), 'group', '/browse'
    from public.waitlist where plan_id = p_plan_id;
  update public.waitlist set notified_at = now() where plan_id = p_plan_id;
end $$;

create function public.log_audit(p_actor uuid, p_action text, p_target_type text, p_target_id text, p_details text)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor_id, action, target_type, target_id, details)
  values (p_actor, p_action, p_target_type, p_target_id, p_details)
$$;

create function public.enqueue_email(p_to text, p_subject text, p_body text, p_kind text default 'general')
returns void language sql security definer set search_path = '' as $$
  insert into public.email_outbox (to_email, subject, body, kind) values (p_to, p_subject, p_body, p_kind)
$$;

create function public.naira(p_kobo bigint) returns text
language sql immutable set search_path = '' as $$
  select '₦' || trim(to_char(p_kobo / 100.0, 'FM999,999,999,990.##'))
$$;

-- Wallet (internal) -----------------------------------------------------------------------
-- Takes money out atomically: the UPDATE locks the wallet row, so two requests can never overspend.
create function public.debit_wallet(p_user uuid, p_amount bigint, p_type text, p_description text, p_reference text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_amount <= 0 then
    raise exception 'Amount must be positive.';
  end if;
  update public.wallets set balance_kobo = balance_kobo - p_amount, updated_at = now()
   where user_id = p_user and balance_kobo >= p_amount;
  if not found then
    raise exception 'Insufficient wallet balance. Fund your wallet first.';
  end if;
  insert into public.wallet_transactions (user_id, type, description, amount_kobo, reference)
  values (p_user, p_type, p_description, -p_amount, p_reference);
end $$;

create function public.credit_wallet(p_user uuid, p_amount bigint, p_type text, p_description text, p_reference text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_amount <= 0 then
    raise exception 'Amount must be positive.';
  end if;
  update public.wallets set balance_kobo = balance_kobo + p_amount, updated_at = now() where user_id = p_user;
  insert into public.wallet_transactions (user_id, type, description, amount_kobo, reference)
  values (p_user, p_type, p_description, p_amount, p_reference);
end $$;

-- Wallet (server only: called by the payment Edge Functions with the service role) -------------
-- Credits a verified Paystack payment exactly once. Safe to call again with the same reference.
create function public.fund_wallet(p_email text, p_reference text, p_amount_kobo bigint)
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
  values (v_user, 'fund', 'Wallet funded via Paystack', p_amount_kobo, p_reference)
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

-- Reserve the money for an airtime or data purchase before calling the provider.
create function public.reserve_purchase(p_user uuid, p_cost_kobo bigint, p_fee_kobo bigint, p_type text,
                                        p_description text, p_request_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_type not in ('airtime', 'data') then
    raise exception 'Unknown purchase type.';
  end if;
  if exists (select 1 from public.wallet_transactions where reference = p_request_id) then
    raise exception 'This purchase has already been processed.' using errcode = 'PT409';
  end if;
  update public.wallets set balance_kobo = balance_kobo - (p_cost_kobo + p_fee_kobo), updated_at = now()
   where user_id = p_user and balance_kobo >= p_cost_kobo + p_fee_kobo;
  if not found then
    raise exception 'Insufficient wallet balance. Fund your wallet first.';
  end if;
  insert into public.wallet_transactions (user_id, type, description, amount_kobo, status, reference)
  values (p_user, p_type, p_description, -p_cost_kobo, 'pending', p_request_id);
  if p_fee_kobo > 0 then
    insert into public.wallet_transactions (user_id, type, description, amount_kobo, status, reference)
    values (p_user, p_type || '_fee', 'Service fee', -p_fee_kobo, 'pending', p_request_id || '_fee');
  end if;
end $$;

-- Settle a reserved purchase. On failure the money goes back to the wallet, once.
create function public.finalize_purchase(p_request_id text, p_success boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_total bigint;
  v_balance bigint;
begin
  select user_id into v_user from public.wallet_transactions where reference = p_request_id and status = 'pending';
  if v_user is null then
    return jsonb_build_object('status', 'already_settled');
  end if;
  select coalesce(sum(-amount_kobo), 0) into v_total
    from public.wallet_transactions where reference in (p_request_id, p_request_id || '_fee') and status = 'pending';
  update public.wallet_transactions set status = case when p_success then 'success' else 'failed' end
   where reference in (p_request_id, p_request_id || '_fee') and status = 'pending';
  if not p_success then
    update public.wallets set balance_kobo = balance_kobo + v_total, updated_at = now() where user_id = v_user;
    insert into public.wallet_transactions (user_id, type, description, amount_kobo, reference)
    values (v_user, 'refund', 'Refund for a failed purchase', v_total, p_request_id || '_refund')
    on conflict (reference) where reference is not null do nothing;
  end if;
  select balance_kobo into v_balance from public.wallets where user_id = v_user;
  return jsonb_build_object('status', case when p_success then 'success' else 'failed' end, 'balance', v_balance / 100.0);
end $$;

-- Wallet (members) -------------------------------------------------------------------------------
create function public.wallet_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_user();
begin
  return jsonb_build_object(
    'balance', (select balance_kobo / 100.0 from public.wallets where user_id = v_uid),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'type', t.type, 'description', t.description,
               'amount', t.amount_kobo / 100.0, 'status', t.status, 'created_at', t.created_at) order by t.created_at desc, t.id desc)
        from (select * from public.wallet_transactions where user_id = v_uid order by created_at desc, id desc limit 50) t
    ), '[]'::jsonb));
end $$;

create function public.accept_terms() returns void
language sql security definer set search_path = '' as $$
  update public.profiles set terms_accepted_at = now() where id = (select auth.uid()) and terms_accepted_at is null
$$;

-- Plans -------------------------------------------------------------------------------------------
-- Members see prices per seat. Admins and owners also see Losub's cost and the margin.
create function public.list_plans() returns jsonb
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
           'is_active', p.is_active, 'owner_id', p.owner_id) else '{}'::jsonb end
      order by p.name)
    from public.plans p
    where v_admin or p.is_active
  ), '[]'::jsonb));
end $$;

create function public.admin_create_plan(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_admin();
  v_solo bigint := round((p ->> 'solo_price')::numeric * 100);
  v_seat bigint := round((p ->> 'price_per_seat')::numeric * 100);
  v_family bigint := round((p ->> 'family_price')::numeric * 100);
  v_seats int := coalesce(nullif(p ->> 'default_seats', '')::int, 4);
  v_kind public.plan_kind := coalesce(nullif(p ->> 'kind', ''), 'managed')::public.plan_kind;
  v_id bigint;
begin
  if coalesce(trim(p ->> 'name'), '') = '' or v_solo is null or v_seat is null or v_family is null then
    raise exception 'name, solo_price, price_per_seat, and family_price are all required.';
  end if;
  insert into public.plans (name, logo, color, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo,
                            default_seats, training_video_url, owner_id)
  values (trim(p ->> 'name'), nullif(p ->> 'logo', ''), nullif(p ->> 'color', ''), v_kind, v_solo, v_seat, v_family,
          v_seats, nullif(p ->> 'training_video_url', ''), v_uid)
  returning id into v_id;
  perform public.log_audit(v_uid, 'plan.create', 'plan', v_id::text,
    format('Added "%s" (%s/seat x %s seats, %s family cost, %s margin/mo)', trim(p ->> 'name'),
           public.naira(v_seat), v_seats, public.naira(v_family), public.naira(v_seat * v_seats - v_family)));
  return jsonb_build_object('id', v_id, 'message', (trim(p ->> 'name')) || ' added to the plan catalog.');
end $$;

create function public.admin_update_plan(p_id bigint, p jsonb) returns jsonb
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

  update public.plans set
    name = v_name, solo_price_kobo = v_solo, price_per_seat_kobo = v_seat, family_price_kobo = v_family,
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
  return jsonb_build_object('message', v_name || ' updated successfully.');
end $$;

-- Owner only. Without p_force it refuses to delete a plan that still has groups.
create function public.owner_delete_plan(p_id bigint, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.require_owner();
  v_plan public.plans;
  v_groups int;
begin
  select * into v_plan from public.plans where id = p_id;
  if not found then
    raise exception 'Plan not found.' using errcode = 'PT404';
  end if;
  select count(*) into v_groups from public.groups where plan_id = p_id;
  if v_groups > 0 and not p_force then
    raise exception '% has % group(s) using it. Deleting will remove those groups and their members, and no refunds happen automatically.',
      v_plan.name, v_groups using errcode = 'PT409';
  end if;
  delete from public.plans where id = p_id;
  perform public.log_audit(v_uid, 'plan.delete', 'plan', p_id::text,
    format('Deleted "%s" and %s linked group(s)', v_plan.name, v_groups));
  return jsonb_build_object('message', format('%s and %s linked group(s) deleted.', v_plan.name, v_groups));
end $$;
