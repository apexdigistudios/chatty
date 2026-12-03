create or replace function public.get_school_member_counts(p_school_ids uuid[] default null)
returns table(school_id uuid, member_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.school_id, count(*)::bigint
  from public.profiles p
  where p.school_id is not null
    and (p_school_ids is null or p.school_id = any(p_school_ids))
  group by p.school_id;
$$;

revoke all on function public.get_school_member_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.get_school_member_counts(uuid[]) to anon, authenticated, service_role;
