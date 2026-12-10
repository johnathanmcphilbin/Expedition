-- Two things the review queue needs before a person has signed in, or without
-- making them an admin.
--
-- 1. pending_roles. Sign-in finds an account only by users.hackclub_id (the
--    Hack Club Auth subject). That column is NOT NULL, and we do not know it
--    until the first login, so a users row cannot be reserved by email.
--    users.email is whatever the identity provider sent and is often null.
--    An operator inserts a lowercase email here. The BEFORE INSERT/UPDATE
--    trigger copies the role onto the user when that email is first stored,
--    then deletes the pending row so a later demotion is not undone.
--    The pending role can only be reviewer. It never grants admin.
--
-- 2. users.can_admin_check. A reviewer with this flag may release a held
--    approval (the admin-check queue): send it on, or put it back. They are
--    not an admin. They cannot release a decision they made themselves, their
--    own project, or someone they referred.
--
-- The app's database role owns these tables (or has BYPASSRLS), so row
-- security does not apply to it. anon/authenticated stay revoked and have
-- no policy. The check that role actually runs is the security-definer
-- functions below, which PostgREST exposes and which re-read can_admin_check
-- from users. Releasing or editing a hold goes through those functions.

alter table users add column if not exists can_admin_check boolean not null default false;

comment on column users.can_admin_check is
  'Reviewer may release held approvals (approval_checks). Not an admin. Admins can do this without the flag.';

create table if not exists pending_roles (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null unique,
  role                user_role not null,
  review_needs_check  boolean not null default false,
  created_at          timestamptz not null default now(),
  constraint pending_roles_email_lower check (email = lower(btrim(email)) and position('@' in email) > 1),
  -- reviewer only: this table must not be a way to grant admin
  constraint pending_roles_reviewer_only check (role = 'reviewer')
);

alter table pending_roles enable row level security;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on pending_roles from %I', role_name);
    end if;
  end loop;
end $$;

-- Apply a pending reviewer role when sign-in first stores this email.
-- Insert: the new row. Update: only a participant, so signing in again after
-- the address arrives still lands the role, and an admin or an existing
-- reviewer is left alone.
create or replace function apply_pending_role()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_email text;
  v_role user_role;
  v_needs boolean;
begin
  v_email := nullif(lower(btrim(new.email)), '');
  if v_email is null then
    return new;
  end if;

  -- Sign-in inserts the default participant role and does not set one.
  -- An explicit admin or reviewer insert is left alone, and so is any
  -- later change away from participant.
  if tg_op = 'INSERT' and new.role is distinct from 'participant' then
    return new;
  end if;
  if tg_op = 'UPDATE' and not (old.role = 'participant' and new.role = 'participant') then
    return new;
  end if;

  delete from pending_roles
  where email = v_email
  returning role, review_needs_check into v_role, v_needs;

  if not found then
    return new;
  end if;

  -- belt: the check constraint already rejects anything else
  if v_role is distinct from 'reviewer' then
    return new;
  end if;

  new.role := 'reviewer';
  new.review_needs_check := v_needs;
  return new;
end;
$$;

drop trigger if exists users_apply_pending_role on users;
create trigger users_apply_pending_role
  before insert or update of email on users
  for each row execute function apply_pending_role();

-- Who may act on a held approval. Re-reads the user. A non-admin cannot act
-- on a row they approved.
create or replace function assert_approval_checker(p_actor uuid, p_approved_by uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role user_role;
  v_flag boolean;
begin
  select role, can_admin_check into v_role, v_flag from users where id = p_actor;
  if v_role is distinct from 'admin' and not (v_role = 'reviewer' and v_flag) then
    raise exception 'not authorised to check' using errcode = '42501';
  end if;
  if v_role is distinct from 'admin' and p_approved_by = p_actor then
    raise exception 'cannot check your own decision' using errcode = '42501';
  end if;
end;
$$;

create or replace function assert_not_own_submission(p_actor uuid, p_kind text, p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  if p_kind = 'new' then
    if p_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid submission' using errcode = '22023';
    end if;
    select user_id into v_owner from submission_queue where id = p_key::uuid;
  elsif p_kind = 'hc' then
    select user_id into v_owner from hackclub_submissions where airtable_record_id = p_key;
  else
    raise exception 'invalid kind' using errcode = '22023';
  end if;

  if v_owner is not null and v_owner = p_actor then
    raise exception 'cannot check your own project' using errcode = '42501';
  end if;
  if v_owner is not null and exists (
    select 1 from referral_attributions
    where referred_id = v_owner and referrer_id = p_actor
  ) then
    raise exception 'cannot check someone you referred' using errcode = '42501';
  end if;
end;
$$;

-- Lock the held row and authorise the actor. Null when it is already gone.
create or replace function open_approval_check(p_actor uuid, p_kind text, p_key text)
returns approval_checks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check approval_checks%rowtype;
begin
  if p_kind not in ('hc', 'new') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;

  -- Refuse before revealing whether a hold exists. The nil id is not a user.
  perform assert_approval_checker(p_actor, '00000000-0000-0000-0000-000000000000');

  select * into v_check
  from approval_checks
  where item_kind = p_kind and item_key = p_key
  for update;

  if not found then
    return null;
  end if;

  perform assert_approval_checker(p_actor, v_check.approved_by);
  perform assert_not_own_submission(p_actor, p_kind, p_key);
  return v_check;
end;
$$;

-- Delete a held approval so it can be sent or returned to the queue.
-- Only one caller gets the row.
create or replace function take_approval_check(p_actor uuid, p_kind text, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check approval_checks%rowtype;
begin
  v_check := open_approval_check(p_actor, p_kind, p_key);
  if v_check is null then
    return null;
  end if;
  delete from approval_checks where item_kind = p_kind and item_key = p_key;
  return to_jsonb(v_check);
end;
$$;

create or replace function update_held_approval_check(
  p_actor uuid,
  p_kind text,
  p_key text,
  p_approved_hours numeric,
  p_tracked_hours numeric,
  p_hackatime_project text,
  p_touch_project boolean,
  p_internal_notes text,
  p_participant_feedback text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check approval_checks%rowtype;
  v_n int;
begin
  if p_approved_hours is null or p_approved_hours <= 0 or p_approved_hours > 200 then
    raise exception 'approved hours must be positive' using errcode = '22023';
  end if;
  if p_participant_feedback is null or length(btrim(p_participant_feedback)) = 0 then
    raise exception 'feedback required' using errcode = '22023';
  end if;

  v_check := open_approval_check(p_actor, p_kind, p_key);
  if v_check is null then
    raise exception 'already dealt with' using errcode = 'P0002';
  end if;

  update approval_checks set
    approved_hours = p_approved_hours,
    tracked_hours = p_tracked_hours,
    internal_notes = p_internal_notes,
    participant_feedback = btrim(p_participant_feedback),
    hackatime_project = case when p_touch_project then p_hackatime_project else hackatime_project end
  where item_kind = p_kind and item_key = p_key;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'already dealt with' using errcode = 'P0002';
  end if;
end;
$$;

-- Put a hold back after sending it failed. Same authorisation as taking it.
create or replace function restore_approval_check(
  p_actor uuid,
  p_kind text,
  p_key text,
  p_approved_by uuid,
  p_approved_hours numeric,
  p_tracked_hours numeric,
  p_hackatime_project text,
  p_internal_notes text,
  p_participant_feedback text,
  p_held_at timestamptz
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_kind not in ('hc', 'new') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  perform assert_approval_checker(p_actor, p_approved_by);
  perform assert_not_own_submission(p_actor, p_kind, p_key);

  insert into approval_checks (
    item_kind, item_key, approved_by, approved_hours, tracked_hours,
    hackatime_project, internal_notes, participant_feedback, held_at
  ) values (
    p_kind, p_key, p_approved_by, p_approved_hours, p_tracked_hours,
    p_hackatime_project, p_internal_notes, p_participant_feedback, coalesce(p_held_at, now())
  )
  on conflict (item_kind, item_key) do update set
    approved_by = excluded.approved_by,
    approved_hours = excluded.approved_hours,
    tracked_hours = excluded.tracked_hours,
    hackatime_project = excluded.hackatime_project,
    internal_notes = excluded.internal_notes,
    participant_feedback = excluded.participant_feedback,
    held_at = excluded.held_at;
end;
$$;

revoke all on function apply_pending_role() from public;
revoke all on function assert_approval_checker(uuid, uuid) from public;
revoke all on function assert_not_own_submission(uuid, text, text) from public;
revoke all on function open_approval_check(uuid, text, text) from public;
revoke all on function take_approval_check(uuid, text, text) from public;
revoke all on function update_held_approval_check(uuid, text, text, numeric, numeric, text, boolean, text, text) from public;
revoke all on function restore_approval_check(uuid, text, text, uuid, numeric, numeric, text, text, text, timestamptz) from public;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'take_approval_check(uuid, text, text)',
    'update_held_approval_check(uuid, text, text, numeric, numeric, text, boolean, text, text)',
    'restore_approval_check(uuid, text, text, uuid, numeric, numeric, text, text, text, timestamptz)'
  ]
  loop
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'expedition') then
      execute format('grant execute on function %s to expedition', fn);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
