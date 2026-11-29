alter table public.shoutouts
  add column if not exists description text
    check (description is null or char_length(description) <= 180);

comment on column public.shoutouts.description is 'Optional short description shown with the shoutout letter.';

create or replace function public.release_due_shoutouts()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  released_count integer;
begin
  update public.shoutouts
  set status = 'delivered',
      delivered_at = coalesce(delivered_at, created_at + interval '4 hours')
  where status in ('in_transit', 'arrived')
    and created_at <= now() - interval '4 hours';

  get diagnostics released_count = row_count;
  return released_count;
end;
$$;

create or replace function public.enforce_shoutout_delivery_window()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.created_at is distinct from old.created_at then
    raise exception 'Shoutout dispatch time cannot be changed.';
  end if;

  if new.status is distinct from old.status then
    if new.status <> 'delivered'
      or old.status not in ('in_transit', 'arrived')
      or old.created_at > now() - interval '4 hours' then
      raise exception 'This letter is still in transit.';
    end if;
    new.delivered_at := coalesce(new.delivered_at, old.created_at + interval '4 hours');
  end if;

  if new.opened_at is distinct from old.opened_at
    and new.opened_at is not null
    and (
      new.status <> 'delivered'
      or old.created_at > now() - interval '4 hours'
    ) then
    raise exception 'This letter is still in transit.';
  end if;

  return new;
end;
$$;

drop policy if exists "shoutouts: participant read" on public.shoutouts;
create policy "shoutouts: participant read" on public.shoutouts
  for select to authenticated
  using (
    sender_id = auth.uid()
    or (
      status = 'delivered'
      and created_at <= now() - interval '4 hours'
      and (
        recipient_user_id = auth.uid()
        or exists (
          select 1
          from public.profiles p
          where p.id = auth.uid()
            and p.school_id = recipient_school_id
            and recipient_class = coalesce(p.class_form, '')
            and lower(recipient_name) = lower(coalesce(p.full_name, p.username))
        )
      )
    )
  );

notify pgrst, 'reload schema';
