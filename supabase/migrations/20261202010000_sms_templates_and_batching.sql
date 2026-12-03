drop function if exists public.claim_sms_notification(uuid, text);

create function public.claim_sms_notification(p_user_id uuid, p_event_key text)
returns table(
  phone_number text,
  username text,
  recipient_name text,
  school_id uuid,
  last_sms_sent_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claim_id uuid;
  recipient_phone text;
  recipient_username text;
  display_name text;
  recipient_school_id uuid;
  verified boolean;
  consented boolean;
  last_sent timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server access required';
  end if;

  select
    p.phone_number,
    p.username,
    coalesce(
      nullif(btrim(to_jsonb(p)->>'first_name'), ''),
      nullif(btrim(p.full_name), ''),
      nullif(btrim(p.username), ''),
      'Student'
    ),
    p.school_id,
    p.phone_verified,
    p.sms_consent,
    p.last_sms_sent_at
    into recipient_phone, recipient_username, display_name, recipient_school_id, verified, consented, last_sent
  from public.profiles p
  where p.id = p_user_id
  for update;
  if not found
    or recipient_phone is null
    or not verified
    or not consented
    or (
      last_sent is not null
      and last_sent > pg_catalog.now() - interval '20 minutes'
    ) then
    return;
  end if;

  insert into public.sms_notification_claims (recipient_id, event_key)
  values (p_user_id, p_event_key)
  on conflict (event_key) do nothing
  returning id into claim_id;
  if claim_id is null then
    return;
  end if;

  update public.profiles
  set last_sms_sent_at = pg_catalog.now()
  where id = p_user_id;
  return query
  select recipient_phone, recipient_username, display_name, recipient_school_id, last_sent;
end;
$$;

revoke all on function public.claim_sms_notification(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_sms_notification(uuid, text) to service_role;
