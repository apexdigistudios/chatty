alter table public.profiles
  add column if not exists phone_number text,
  add column if not exists phone_verified boolean not null default false,
  add column if not exists sms_consent boolean not null default false,
  add column if not exists sms_consent_at timestamptz,
  add column if not exists last_sms_sent_at timestamptz;

alter table public.posts
  add column if not exists is_campus_announcement boolean not null default false,
  add column if not exists campus_announcement_school_id uuid references public.schools (id) on delete set null;

create table if not exists public.phone_otps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  phone_number text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now()
);

create index if not exists phone_otps_user_created_idx
  on public.phone_otps (user_id, created_at desc);

alter table public.phone_otps enable row level security;
revoke all on public.phone_otps from public, anon, authenticated;
grant all on public.phone_otps to service_role;

create table if not exists public.sms_notification_claims (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  event_key text not null unique,
  created_at timestamptz not null default now()
);

alter table public.sms_notification_claims enable row level security;
revoke all on public.sms_notification_claims from public, anon, authenticated;
grant all on public.sms_notification_claims to service_role;

create table if not exists public.sms_notification_events (
  event_key text primary key,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.sms_notification_events enable row level security;
revoke all on public.sms_notification_events from public, anon, authenticated;
grant all on public.sms_notification_events to service_role;

revoke select on public.profiles from public, anon, authenticated;
do $$
declare
  public_profile_columns text;
begin
  select string_agg(format('%I', column_name), ', ' order by ordinal_position)
    into public_profile_columns
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'profiles'
    and column_name = any(array[
      'id',
      'username',
      'school_id',
      'avatar_url',
      'cover_url',
      'bio',
      'last_seen_at',
      'is_admin',
      'created_at',
      'updated_at',
      'username_last_changed_at',
      'full_name',
      'class_form',
      'website',
      'is_verified',
      'verified_title',
      'verified_expires_at',
      'role',
      'is_ambassador'
    ]);
  if public_profile_columns is null then
    raise exception 'Could not identify public profile columns for client access.';
  end if;
  execute format(
    'grant select (%s) on public.profiles to anon, authenticated',
    public_profile_columns
  );
end
$$;
revoke insert (phone_number, phone_verified, sms_consent, sms_consent_at, last_sms_sent_at)
  on public.profiles from public, anon, authenticated;
revoke update (phone_number, phone_verified, sms_consent, sms_consent_at, last_sms_sent_at)
  on public.profiles from public, anon, authenticated;
grant all on public.profiles to service_role;

create or replace function public.guard_profile_sms_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if tg_op = 'INSERT' then
      if new.phone_number is not null
        or new.phone_verified
        or new.sms_consent
        or new.sms_consent_at is not null
        or new.last_sms_sent_at is not null then
        raise exception 'Phone verification and SMS consent can only be changed by the server.';
      end if;
    elsif new.phone_number is distinct from old.phone_number
      or new.phone_verified is distinct from old.phone_verified
      or new.sms_consent is distinct from old.sms_consent
      or new.sms_consent_at is distinct from old.sms_consent_at
      or new.last_sms_sent_at is distinct from old.last_sms_sent_at then
      raise exception 'Phone verification and SMS consent can only be changed by the server.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_sms_fields on public.profiles;
create trigger profiles_guard_sms_fields
  before insert or update on public.profiles
  for each row execute function public.guard_profile_sms_fields();

create or replace function public.guard_campus_announcement_flag()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if tg_op = 'INSERT'
      and (new.is_campus_announcement or new.campus_announcement_school_id is not null) then
      raise exception 'Campus announcements can only be created by the server.';
    elsif tg_op = 'UPDATE'
      and (
        new.is_campus_announcement is distinct from old.is_campus_announcement
        or new.campus_announcement_school_id is distinct from old.campus_announcement_school_id
      ) then
      raise exception 'Campus announcements can only be changed by the server.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists posts_guard_campus_announcement_flag on public.posts;
create trigger posts_guard_campus_announcement_flag
  before insert or update on public.posts
  for each row execute function public.guard_campus_announcement_flag();

create or replace function public.enforce_phone_otp_hourly_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  recent_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.user_id::text, 0)
  );
  delete from public.phone_otps
  where user_id = new.user_id
    and created_at < pg_catalog.now() - interval '24 hours';
  select count(*) into recent_count
  from public.phone_otps
  where user_id = new.user_id
    and created_at >= pg_catalog.now() - interval '1 hour';
  if recent_count >= 3 then
    raise exception 'OTP request limit reached';
  end if;
  return new;
end;
$$;

drop trigger if exists phone_otps_hourly_limit on public.phone_otps;
create trigger phone_otps_hourly_limit
  before insert on public.phone_otps
  for each row execute function public.enforce_phone_otp_hourly_limit();

create or replace function public.consume_phone_otp_attempt(p_user_id uuid, p_otp_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_attempt integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server access required';
  end if;

  update public.phone_otps
  set attempts = attempts + 1
  where id = p_otp_id
    and user_id = p_user_id
    and expires_at > pg_catalog.now()
    and attempts < 5
  returning attempts into next_attempt;
  return next_attempt;
end;
$$;

create or replace function public.complete_phone_verification(p_user_id uuid, p_otp_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  verified_phone text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server access required';
  end if;

  select phone_number into verified_phone
  from public.phone_otps
  where id = p_otp_id
    and user_id = p_user_id
    and expires_at > pg_catalog.now()
    and attempts between 1 and 5
  for update;
  if verified_phone is null then
    raise exception 'Verification code is expired or unavailable';
  end if;

  update public.profiles
  set phone_number = verified_phone,
      phone_verified = true,
      sms_consent = true,
      sms_consent_at = pg_catalog.now()
  where id = p_user_id;
  if not found then
    raise exception 'Profile not found';
  end if;

  delete from public.phone_otps where user_id = p_user_id;
end;
$$;

create or replace function public.claim_sms_notification(
  p_user_id uuid,
  p_event_key text
)
returns table(phone_number text, username text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claim_id uuid;
  recipient_phone text;
  recipient_username text;
  verified boolean;
  consented boolean;
  last_sent timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server access required';
  end if;

  select p.phone_number, p.username, p.phone_verified, p.sms_consent, p.last_sms_sent_at
    into recipient_phone, recipient_username, verified, consented, last_sent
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
  return query select recipient_phone, recipient_username;
end;
$$;

create or replace function public.claim_sms_notification_event(
  p_actor_id uuid,
  p_event_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server access required';
  end if;
  if pg_catalog.length(p_event_key) < 1 or pg_catalog.length(p_event_key) > 250 then
    raise exception 'Invalid notification event key';
  end if;

  insert into public.sms_notification_events (event_key, actor_id)
  values (p_event_key, p_actor_id)
  on conflict (event_key) do nothing
  returning true into claimed;
  return coalesce(claimed, false);
end;
$$;

revoke all on function public.enforce_phone_otp_hourly_limit() from public, anon, authenticated;
revoke all on function public.guard_profile_sms_fields() from public, anon, authenticated;
revoke all on function public.guard_campus_announcement_flag() from public, anon, authenticated;
revoke all on function public.consume_phone_otp_attempt(uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_phone_verification(uuid, uuid) from public, anon, authenticated;
revoke all on function public.claim_sms_notification(uuid, text) from public, anon, authenticated;
revoke all on function public.claim_sms_notification_event(uuid, text) from public, anon, authenticated;
grant execute on function public.consume_phone_otp_attempt(uuid, uuid) to service_role;
grant execute on function public.complete_phone_verification(uuid, uuid) to service_role;
grant execute on function public.claim_sms_notification(uuid, text) to service_role;
grant execute on function public.claim_sms_notification_event(uuid, text) to service_role;
