alter table public.confessions
  alter column school_id drop not null;

create or replace function public.submit_confession_for_review(
  p_author_id uuid,
  p_school_id uuid,
  p_category text,
  p_content text
)
returns table (
  id uuid,
  school_id uuid,
  category text,
  content text,
  created_at timestamptz,
  published_at timestamptz,
  moderation_status text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_record public.user_moderation_records%rowtype;
  v_recent_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server-side confession submission required.' using errcode = '42501';
  end if;
  if p_author_id is null or p_content is null
    or char_length(btrim(p_content)) not between 1 and 300
    or p_category not in ('Crush Confession', 'School Secret', 'Relationship Gist', 'Friendship Gist') then
    raise exception 'Invalid confession details.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_author_id::text, 0));
  insert into public.user_moderation_records (user_id)
  values (p_author_id)
  on conflict (user_id) do nothing;
  select * into v_record
  from public.user_moderation_records
  where user_id = p_author_id
  for update;

  if v_record.restriction_level = 'SUSPENDED'
    or (v_record.restriction_level = 'TEMP_RESTRICTED'
      and (v_record.restricted_until is null or v_record.restricted_until > pg_catalog.now())) then
    raise exception 'Your account is restricted from submitting confessions.' using errcode = 'P0001';
  end if;

  select count(*)::integer into v_recent_count
  from public.confessions c
  where c.author_id = p_author_id
    and c.created_at >= pg_catalog.now() - interval '1 hour';
  if v_recent_count >= 3 then
    raise exception 'Confession rate limit reached. You can submit up to 3 confessions per hour.' using errcode = 'P0001';
  end if;

  return query
  insert into public.confessions as new_confession (
    author_id, school_id, category, content, moderation_status, published_at
  )
  values (
    p_author_id, p_school_id, p_category, btrim(p_content), 'PENDING_REVIEW', null
  )
  returning
    new_confession.id,
    new_confession.school_id,
    new_confession.category,
    new_confession.content,
    new_confession.created_at,
    new_confession.published_at,
    new_confession.moderation_status;
end;
$$;

revoke all on function public.submit_confession_for_review(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_confession_for_review(uuid, uuid, text, text)
  to service_role;

notify pgrst, 'reload schema';
