alter table public.confessions
  add column if not exists bg_style text default 'grad-purple';

alter table public.confessions
  drop constraint if exists confessions_bg_style_check;

alter table public.confessions
  add constraint confessions_bg_style_check
  check (
    bg_style is null
    or bg_style in (
      'solid-black',
      'solid-paper',
      'grad-purple',
      'grad-indigo',
      'solid-sunshine',
      'tpl-sunset',
      'grad-midnight',
      'grad-emerald',
      'grad-rose',
      'tpl-aurora'
    )
  );

drop function if exists public.submit_confession_for_review(uuid, uuid, text, text, boolean);

create function public.submit_confession_for_review(
  p_author_id uuid,
  p_school_id uuid,
  p_category text,
  p_content text,
  p_publish_immediately boolean default false,
  p_bg_style text default 'grad-purple'
)
returns table (
  id uuid,
  school_id uuid,
  category text,
  content text,
  created_at timestamptz,
  published_at timestamptz,
  moderation_status text,
  bg_style text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_record public.user_moderation_records%rowtype;
  v_recent_count integer;
  v_bg_style text := coalesce(p_bg_style, 'grad-purple');
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server-side confession submission required.' using errcode = '42501';
  end if;
  if p_author_id is null then
    raise exception 'Author is required.' using errcode = '22023';
  end if;
  if p_category is null then
    raise exception 'Category is required.' using errcode = '22023';
  end if;
  if p_content is null
    or char_length(btrim(p_content)) not between 1 and 300
    or p_category not in ('Crush Confession', 'School Secret', 'Relationship Gist', 'Friendship Gist') then
    raise exception 'Invalid confession details.' using errcode = '22023';
  end if;
  if v_bg_style not in (
    'solid-black',
    'solid-paper',
    'grad-purple',
    'grad-indigo',
    'solid-sunshine',
    'tpl-sunset',
    'grad-midnight',
    'grad-emerald',
    'grad-rose',
    'tpl-aurora'
  ) then
    raise exception 'Unsupported confession background style.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_author_id::text, 0));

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
  insert into public.confessions as inserted_confession (
    author_id, school_id, category, content, moderation_status, published_at, bg_style
  )
  values (
    p_author_id,
    p_school_id,
    p_category,
    btrim(p_content),
    case when coalesce(p_publish_immediately, false) then 'approved' else 'pending' end,
    case when coalesce(p_publish_immediately, false) then pg_catalog.now() else null end,
    v_bg_style
  )
  returning
    inserted_confession.id,
    inserted_confession.school_id,
    inserted_confession.category,
    inserted_confession.content,
    inserted_confession.created_at,
    inserted_confession.published_at,
    inserted_confession.moderation_status,
    inserted_confession.bg_style;
end;
$$;

revoke all on function public.submit_confession_for_review(uuid, uuid, text, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.submit_confession_for_review(uuid, uuid, text, text, boolean, text)
  to service_role;

drop function if exists public.get_my_confessions();

create function public.get_my_confessions()
returns table (
  id uuid,
  school_id uuid,
  category text,
  content text,
  created_at timestamptz,
  published_at timestamptz,
  moderation_status text,
  bg_style text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.id,
    c.school_id,
    c.category,
    c.content,
    c.created_at,
    c.published_at,
    c.moderation_status,
    c.bg_style
  from public.confessions c
  where c.author_id = auth.uid()
  order by c.created_at desc;
$$;

revoke all on function public.get_my_confessions() from public, anon;
grant execute on function public.get_my_confessions() to authenticated;

create or replace view public.public_confessions as
  select
    c.id,
    c.school_id,
    c.category,
    c.content,
    c.created_at,
    c.published_at,
    case when not c.is_anonymous then s.username else null end as seed_username,
    case when not c.is_anonymous then s.full_name else null end as seed_full_name,
    case when not c.is_anonymous then s.avatar_url else null end as seed_avatar_url,
    (not c.is_anonymous and s.id is not null) as is_seed,
    coalesce((
      select array_agg(cm.media_url order by cm.sort_order)
      from public.confession_media cm where cm.confession_id = c.id
    ), array[]::text[]) as media_urls,
    coalesce((
      select array_agg(cm.media_type order by cm.sort_order)
      from public.confession_media cm where cm.confession_id = c.id
    ), array[]::text[]) as media_types,
    (
      select count(*)::bigint
      from public.confession_comments cc
      where cc.confession_id = c.id
    ) as comment_count,
    sch.name as school_name,
    sch.logo_url as school_crest_url,
    c.bg_style
  from public.confessions c
  left join public.admin_seed_profiles s on s.id = c.seed_profile_id
  left join public.schools sch on sch.id = c.school_id
  where c.moderation_status = 'approved';

grant select on public.public_confessions to anon, authenticated;

notify pgrst, 'reload schema';
