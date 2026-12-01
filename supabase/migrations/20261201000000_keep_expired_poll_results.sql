drop policy if exists "polls: read visible public posts" on public.polls;
create policy "polls: read visible public posts" on public.polls
  for select using (
    exists (
      select 1
      from public.posts post
      where post.id = polls.post_id
        and post.post_type = 'public'
        and (
          post.status = 'active'
          or post.user_id = (select auth.uid())
          or public.is_school_moderator(post.school_id)
          or public.is_global_admin()
        )
    )
  );

drop policy if exists "poll options: read visible public posts" on public.poll_options;
create policy "poll options: read visible public posts" on public.poll_options
  for select using (
    exists (
      select 1
      from public.polls poll
      join public.posts post on post.id = poll.post_id
      where poll.id = poll_options.poll_id
        and post.post_type = 'public'
        and (
          post.status = 'active'
          or post.user_id = (select auth.uid())
          or public.is_school_moderator(post.school_id)
          or public.is_global_admin()
        )
    )
  );
