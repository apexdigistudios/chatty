create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  confessions_require_review boolean not null default false,
  updated_at timestamptz not null default pg_catalog.now()
);

insert into public.app_settings (id, confessions_require_review)
values (1, false)
on conflict (id) do nothing;

alter table public.confessions
  add column if not exists ai_categories jsonb,
  add column if not exists ai_scores jsonb,
  add column if not exists ai_flags text[] not null default '{}' ,
  add column if not exists is_urgent_safeguarding boolean not null default false,
  add column if not exists report_count integer not null default 0;

update public.confessions
set moderation_status = lower(moderation_status)
where moderation_status is not null;

alter table public.confessions
  drop constraint if exists confessions_moderation_status_check;

alter table public.confessions
  add constraint confessions_moderation_status_check
  check (moderation_status in ('pending', 'approved', 'rejected'));

create table if not exists public.user_moderation_records (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  warning_count integer not null default 0 check (warning_count >= 0),
  strike_count integer not null default 0 check (strike_count >= 0),
  restriction_level text not null default 'NONE'
    check (restriction_level in ('NONE', 'WARNING', 'TEMP_RESTRICTED', 'SUSPENDED')),
  restricted_until timestamptz,
  updated_at timestamptz not null default pg_catalog.now()
);

drop function if exists public.submit_confession_for_review(uuid, uuid, text, text);

create function public.submit_confession_for_review(
  p_author_id uuid,
  p_school_id uuid,
  p_category text,
  p_content text,
  p_publish_immediately boolean default false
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
  insert into public.confessions as inserted_confession (
    author_id, school_id, category, content, moderation_status, published_at
  )
  values (
    p_author_id,
    p_school_id,
    p_category,
    btrim(p_content),
    case when coalesce(p_publish_immediately, false) then 'approved' else 'pending' end,
    case when coalesce(p_publish_immediately, false) then pg_catalog.now() else null end
  )
  returning
    inserted_confession.id,
    inserted_confession.school_id,
    inserted_confession.category,
    inserted_confession.content,
    inserted_confession.created_at,
    inserted_confession.published_at,
    inserted_confession.moderation_status;
end;
$$;

revoke all on function public.submit_confession_for_review(uuid, uuid, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.submit_confession_for_review(uuid, uuid, text, text, boolean)
  to service_role;

create or replace function public.finalize_confession_moderation(
  p_confession_id uuid,
  p_moderation_status text,
  p_ai_categories jsonb,
  p_ai_scores jsonb,
  p_ai_flags text[],
  p_is_urgent_safeguarding boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server-side moderation finalization required.' using errcode = '42501';
  end if;
  if p_moderation_status is null
    or lower(p_moderation_status) not in ('approved', 'pending', 'rejected') then
    raise exception 'Unsupported automated moderation status.' using errcode = '22023';
  end if;

  update public.confessions
  set moderation_status = lower(p_moderation_status),
      ai_categories = p_ai_categories,
      ai_scores = p_ai_scores,
      ai_flags = coalesce(p_ai_flags, array[]::text[]),
      is_urgent_safeguarding = coalesce(p_is_urgent_safeguarding, false),
      published_at = case
        when lower(p_moderation_status) = 'approved' then pg_catalog.now()
        else null
      end
  where id = p_confession_id
    and moderation_status = 'pending';

  if not found then
    raise exception 'Private confession submission could not be finalized.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.finalize_confession_moderation(uuid, text, jsonb, jsonb, text[], boolean)
  from public, anon, authenticated;
grant execute on function public.finalize_confession_moderation(uuid, text, jsonb, jsonb, text[], boolean)
  to service_role;

create or replace function public.admin_moderate_confession(
  p_confession_id uuid,
  p_status text,
  p_decision_notes text default null
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_published_at timestamptz;
  v_previous_status text;
  v_author_id uuid;
  v_new_status text;
begin
  if not public.is_confession_admin(auth.uid()) then
    raise exception 'Administrator access required.';
  end if;
  if p_status is null then
    raise exception 'A moderation decision is required.';
  end if;
  v_new_status := lower(p_status);
  if v_new_status not in ('approved', 'rejected') then
    raise exception 'Unsupported confession moderation status.';
  end if;

  select c.moderation_status, c.author_id
  into v_previous_status, v_author_id
  from public.confessions c
  where c.id = p_confession_id
  for update;
  if not found then
    raise exception 'Confession not found.';
  end if;

  update public.confessions
  set moderation_status = v_new_status,
      published_at = case
        when v_new_status = 'approved' then coalesce(published_at, pg_catalog.now())
        else null
      end,
      reviewed_by = auth.uid()
  where id = p_confession_id
  returning published_at into v_published_at;

  insert into public.confession_moderation_logs (
    confession_id, moderator_id, action, decision_notes, previous_status, new_status
  ) values (
    p_confession_id, auth.uid(),
    case when v_new_status = 'approved' then 'APPROVED' else 'REJECTED' end,
    nullif(btrim(p_decision_notes), ''),
    v_previous_status,
    v_new_status
  );

  return v_published_at;
end;
$$;

revoke all on function public.admin_moderate_confession(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_moderate_confession(uuid, text, text)
  to authenticated;

alter table public.app_settings enable row level security;
drop policy if exists "app settings: global admins read" on public.app_settings;
create policy "app settings: global admins read"
  on public.app_settings for select to authenticated
  using (public.is_global_admin(auth.uid()));
drop policy if exists "app settings: global admins update" on public.app_settings;
create policy "app settings: global admins update"
  on public.app_settings for all to authenticated
  using (public.is_global_admin(auth.uid()))
  with check (public.is_global_admin(auth.uid()));

revoke all on public.app_settings from public, anon, authenticated;
grant select, insert, update on public.app_settings to authenticated;
grant all on public.app_settings to service_role;

alter table public.user_moderation_records enable row level security;
drop policy if exists "user moderation records: global admins only" on public.user_moderation_records;
create policy "user moderation records: global admins only"
  on public.user_moderation_records for all to authenticated
  using (public.is_global_admin(auth.uid()))
  with check (public.is_global_admin(auth.uid()));

revoke all on public.user_moderation_records from public, anon, authenticated;
grant select, insert, update on public.user_moderation_records to authenticated;
grant all on public.user_moderation_records to service_role;

alter table public.confession_moderation_logs enable row level security;
drop policy if exists "confession moderation logs: admins read" on public.confession_moderation_logs;
create policy "confession moderation logs: admins read"
  on public.confession_moderation_logs for select to authenticated
  using (public.is_confession_admin(auth.uid()));
grant select on public.confession_moderation_logs to authenticated;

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
      from public.confession_media cm
      where cm.confession_id = c.id
    ), array[]::text[]) as media_urls,
    coalesce((
      select array_agg(cm.media_type order by cm.sort_order)
      from public.confession_media cm
      where cm.confession_id = c.id
    ), array[]::text[]) as media_types,
    (
      select count(*)::bigint
      from public.confession_comments cc
      where cc.confession_id = c.id
    ) as comment_count,
    sch.name as school_name,
    sch.logo_url as school_crest_url
  from public.confessions c
  left join public.admin_seed_profiles s on s.id = c.seed_profile_id
  left join public.schools sch on sch.id = c.school_id
  where c.moderation_status = 'approved';

grant select on public.public_confessions to anon, authenticated;

notify pgrst, 'reload schema';
