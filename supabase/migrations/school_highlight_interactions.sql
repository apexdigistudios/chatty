create table if not exists public.school_highlight_reactions (
  id uuid primary key default gen_random_uuid(),
  highlight_id uuid not null references public.school_highlights(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text not null check (emoji in ('❤️', '🔥', '😂', '👏', '😮', '💯')),
  created_at timestamptz not null default now(),
  constraint school_highlight_reactions_unique_user unique (highlight_id, user_id)
);

create table if not exists public.school_highlight_comments (
  id uuid primary key default gen_random_uuid(),
  highlight_id uuid not null references public.school_highlights(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 280),
  created_at timestamptz not null default now()
);

create index if not exists school_highlight_reactions_highlight_idx
  on public.school_highlight_reactions (highlight_id);
create index if not exists school_highlight_comments_highlight_created_idx
  on public.school_highlight_comments (highlight_id, created_at);

alter table public.school_highlight_reactions enable row level security;
alter table public.school_highlight_comments enable row level security;

drop policy if exists "active school highlight reactions are public" on public.school_highlight_reactions;
create policy "active school highlight reactions are public"
  on public.school_highlight_reactions
  for select to anon, authenticated
  using (
    exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  );

drop policy if exists "users react to active school highlights" on public.school_highlight_reactions;
create policy "users react to active school highlights"
  on public.school_highlight_reactions
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  );

drop policy if exists "users update their active highlight reaction" on public.school_highlight_reactions;
create policy "users update their active highlight reaction"
  on public.school_highlight_reactions
  for update to authenticated
  using (
    user_id = auth.uid()
    and exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  )
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  );

drop policy if exists "users remove their highlight reaction" on public.school_highlight_reactions;
create policy "users remove their highlight reaction"
  on public.school_highlight_reactions
  for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists "active school highlight comments are public" on public.school_highlight_comments;
create policy "active school highlight comments are public"
  on public.school_highlight_comments
  for select to anon, authenticated
  using (
    exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  );

drop policy if exists "users comment on active school highlights" on public.school_highlight_comments;
create policy "users comment on active school highlights"
  on public.school_highlight_comments
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.school_highlights highlight
      where highlight.id = highlight_id
        and highlight.expires_at > current_timestamp
    )
  );

revoke all on public.school_highlight_reactions from public, anon, authenticated;
grant select on public.school_highlight_reactions to anon, authenticated;
grant insert, update, delete on public.school_highlight_reactions to authenticated;

revoke all on public.school_highlight_comments from public, anon, authenticated;
grant select on public.school_highlight_comments to anon, authenticated;
grant insert on public.school_highlight_comments to authenticated;

notify pgrst, 'reload schema';
