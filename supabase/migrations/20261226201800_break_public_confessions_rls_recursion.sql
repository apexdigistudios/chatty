alter table public.confessions
  add column if not exists bg_style text default 'grad-purple';

create or replace function public.is_public_confession(p_confession_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.confessions c
    where c.id = p_confession_id
      and pg_catalog.lower(c.moderation_status) = 'approved'
  );
$$;

revoke all on function public.is_public_confession(uuid) from public, anon, authenticated;
grant execute on function public.is_public_confession(uuid) to anon, authenticated, service_role;

drop policy if exists "confession comments: public read approved" on public.confession_comments;
create policy "confession comments: public read approved"
  on public.confession_comments for select
  using (public.is_public_confession(confession_comments.confession_id));

drop policy if exists "confession comments: own insert" on public.confession_comments;
create policy "confession comments: own insert"
  on public.confession_comments for insert to authenticated
  with check (
    confession_comments.user_id = auth.uid()
    and public.is_public_confession(confession_comments.confession_id)
  );

drop policy if exists "confession comment likes: own insert" on public.confession_comment_likes;
create policy "confession comment likes: own insert"
  on public.confession_comment_likes for insert to authenticated
  with check (
    confession_comment_likes.user_id = auth.uid()
    and exists (
      select 1
      from public.confession_comments cc
      where cc.id = confession_comment_likes.comment_id
        and public.is_public_confession(cc.confession_id)
    )
  );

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
    sch.logo_url as school_crest_url,
    c.bg_style
  from public.confessions c
  left join public.admin_seed_profiles s on s.id = c.seed_profile_id
  left join public.schools sch on sch.id = c.school_id
  where pg_catalog.lower(c.moderation_status) = 'approved';

alter view public.public_confessions set (security_invoker = false);
grant select on public.public_confessions to anon, authenticated;

notify pgrst, 'reload schema';
