-- Losub: manager identity checks (NIN + selfie + agreement).
-- Run in the Supabase SQL Editor, or save as supabase/migrations/0010_manager_kyc.sql.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.manager_kyc (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  nin_hash   text not null unique,      -- one NIN can only back one account
  nin_last4  text not null,             -- the full NIN is never stored
  selfie_path text not null,
  agreed_at  timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.manager_kyc enable row level security;   -- no policies: browsers cannot read it
revoke all on public.manager_kyc from anon, authenticated;
grant all on public.manager_kyc to service_role;

create or replace function public.submit_manager_kyc(p_nin text, p_selfie_path text, p_agreed boolean)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := auth.uid(); v_hash text;
begin
  if v_uid is null then raise exception 'Please log in.'; end if;
  if p_nin is null or p_nin !~ '^[0-9]{11}$' then raise exception 'Enter a valid 11-digit NIN.'; end if;
  if not coalesce(p_agreed, false) then raise exception 'You must accept the manager agreement.'; end if;
  if p_selfie_path is null or p_selfie_path not like v_uid::text || '/%' then raise exception 'Upload your selfie first.'; end if;
  v_hash := encode(digest('losub-nin:' || p_nin, 'sha256'), 'hex');
  if exists (select 1 from public.manager_kyc where nin_hash = v_hash and user_id <> v_uid) then
    raise exception 'This NIN is already linked to another account.';
  end if;
  insert into public.manager_kyc (user_id, nin_hash, nin_last4, selfie_path)
  values (v_uid, v_hash, right(p_nin, 4), p_selfie_path)
  on conflict (user_id) do update
    set nin_hash = excluded.nin_hash, nin_last4 = excluded.nin_last4,
        selfie_path = excluded.selfie_path, agreed_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_kyc_details(p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k public.manager_kyc;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','owner')) then
    raise exception 'Admins only.';
  end if;
  select * into k from public.manager_kyc where user_id = p_user;
  if not found then return null; end if;
  return jsonb_build_object('nin_last4', k.nin_last4, 'selfie_path', k.selfie_path);
end $$;

revoke all on function public.submit_manager_kyc(text, text, boolean) from public;
revoke all on function public.admin_kyc_details(uuid) from public;
grant execute on function public.submit_manager_kyc(text, text, boolean) to authenticated;
grant execute on function public.admin_kyc_details(uuid) to authenticated;
