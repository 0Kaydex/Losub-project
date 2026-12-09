-- Keep the profile email used by payments in sync after a user confirms an Auth email change.
create function public.sync_profile_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is not null and new.email is distinct from old.email then
    update public.profiles set email = lower(new.email) where id = new.id;
  end if;
  return new;
end $$;

create trigger on_auth_user_email_updated
  after update of email on auth.users
  for each row
  when (new.email is distinct from old.email)
  execute function public.sync_profile_email();

revoke all on function public.sync_profile_email() from public, anon, authenticated;

-- Supply admins with pending manager-exit requests and eligible in-group replacements.
create function public.admin_reassignment_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.require_admin();
begin
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object(
      'groupId', g.id,
      'plan', p.name,
      'outgoingManager', manager.full_name,
      'exitReason', g.exit_reason,
      'flaggedSince', g.exit_requested_at,
      'candidates', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', gm.user_id,
          'fullname', member.full_name,
          'paymentStatus', gm.payment_status
        ) order by gm.joined_at)
        from public.group_members gm
        join public.profiles member on member.id = gm.user_id
        where gm.group_id = g.id and gm.role = 'member'
      ), '[]'::jsonb)
    ) order by g.exit_requested_at)
    from public.groups g
    join public.plans p on p.id = g.plan_id
    join public.profiles manager on manager.id = g.manager_id
    where g.status = 'active' and g.exit_requested
  ), '[]'::jsonb));
end $$;

revoke all on function public.admin_reassignment_queue() from public, anon, authenticated;
grant execute on function public.admin_reassignment_queue() to authenticated;
