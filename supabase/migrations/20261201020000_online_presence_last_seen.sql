alter table public.profiles
  add column if not exists last_seen_at timestamptz;

create or replace function public.touch_my_last_seen()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  update public.profiles
  set last_seen_at = statement_timestamp()
  where id = auth.uid();
end;
$$;

revoke all on function public.touch_my_last_seen() from public, anon;
grant execute on function public.touch_my_last_seen() to authenticated;
