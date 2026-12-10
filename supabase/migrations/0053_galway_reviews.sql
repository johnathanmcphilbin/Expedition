-- In-person projects from the Expedition Galway hackathon.
--
-- They live in Galway's own Postgres (innovation-galway-hackathon), not in
-- Hack Club's Unified YSWS Airtable. The import copies them into
-- submission_queue with origin = 'galway'. Review uses the same claim,
-- flags, fraud ticks, and review_hackclub_submission ledger credit as every
-- other queue item. Nothing in this migration writes to Airtable.
--
-- Hours are fixed: 5, or 2.5 when ai_used is set. A local record id
-- galway:<queue uuid> is how the ledger points at the project. Sync must
-- not treat that id as an Airtable row (the app skips ids that do not
-- start with rec).
--
-- Who may review is galway_review_grants, filled by the one-off import.
-- The queue trigger refuses any other write. review_hackclub_submission
-- refuses the hour credit as well.
--
-- One transaction, safe to re-run. A first attempt committed the statements
-- before galway_write (columns, indexes, grants table, and the helper
-- functions) and stopped on that function's signature. This file replaces
-- those objects instead of assuming they are absent.

\set ON_ERROR_STOP on
begin;

alter table submission_queue
  add column if not exists origin text not null default 'expedition',
  add column if not exists galway_id bigint,
  add column if not exists team_members text,
  add column if not exists ai_used boolean not null default false,
  add column if not exists screenshot_url text;

-- Drop every check that mentions origin, whatever it was named. Dropping
-- only submission_queue_origin_check leaves a narrower check in place, and
-- that check still rejects origin = 'galway'.
do $$
declare
  r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_class rel on rel.oid = c.conrelid
    join pg_namespace n on n.oid = rel.relnamespace
    where n.nspname = 'public'
      and rel.relname = 'submission_queue'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~* '\morigin\M'
  loop
    execute format('alter table public.submission_queue drop constraint %I', r.conname);
  end loop;
end $$;

alter table submission_queue
  add constraint submission_queue_origin_check check (origin in ('expedition', 'galway'));

create unique index if not exists submission_queue_galway_id_idx
  on submission_queue (galway_id) where galway_id is not null;

create index if not exists submission_queue_galway_queue_idx
  on submission_queue (created_at) where origin = 'galway';

-- github and hackatime are required for a normal Expedition submission.
-- Galway has neither. Empty string is the stored "none".
-- (columns stay NOT NULL; the import writes ''.)

create table if not exists galway_review_grants (
  slot text primary key check (slot in ('johnny', 'shadow', 'amu')),
  user_id uuid references users (id) on delete set null,
  -- set when the person could not be resolved to exactly one user
  note text,
  constraint galway_review_grants_resolved check (user_id is not null or note is not null)
);

do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_constraint
    where conrelid = 'public.galway_review_grants'::regclass
      and contype = 'c'
  loop
    execute format('alter table public.galway_review_grants drop constraint %I', r.conname);
  end loop;
end $$;

alter table galway_review_grants
  add constraint galway_review_grants_slot_check check (slot in ('johnny', 'shadow', 'amu'));
alter table galway_review_grants
  add constraint galway_review_grants_resolved check (user_id is not null or note is not null);

alter table galway_review_grants enable row level security;
revoke all on galway_review_grants from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on galway_review_grants from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on galway_review_grants from authenticated';
  end if;
end $$;

-- ------------------------------------------------- who may review ----------

create or replace function can_review_galway(p_user_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (
    select 1 from galway_review_grants g where g.user_id = p_user_id
  );
$$;

-- Same folding as src/lib/server/galway.ts wordsOf / namedOnTeam.
create or replace function galway_words(p text)
returns text
language sql
immutable
as $$
  select btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function galway_named_on_team(p_name text, p_team text)
returns boolean
language sql
immutable
as $$
  select length(galway_words(p_name)) >= 2
    and length(galway_words(p_team)) >= 2
    and strpos(' ' || galway_words(p_team) || ' ', ' ' || galway_words(p_name) || ' ') > 0;
$$;

create or replace function galway_is_member(p_reviewer uuid, p_team text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select galway_named_on_team((select display_name from users where id = p_reviewer), p_team)
    or (
      p_reviewer = 'b7226136-59a6-4680-8a4a-67434caa2953'
      and galway_named_on_team('Shadow', p_team)
    );
$$;

create or replace function assert_galway_reviewer(p_reviewer uuid, p_queue uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_team text;
begin
  if not can_review_galway(p_reviewer) then
    raise exception 'not authorised to review galway projects' using errcode = '42501';
  end if;

  select user_id, team_members into v_owner, v_team
  from submission_queue
  where id = p_queue and origin = 'galway';

  if v_owner is null then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;
  if v_owner = p_reviewer then
    raise exception 'cannot review your own submission' using errcode = '42501';
  end if;
  if galway_is_member(p_reviewer, v_team) then
    raise exception 'cannot review a galway project you are on' using errcode = '42501';
  end if;
  if exists (
    select 1 from referral_attributions
    where referred_id = v_owner and referrer_id = p_reviewer
  ) then
    raise exception 'cannot review someone you referred' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------- the only galway write ------

create or replace function galway_write(
  p_reviewer_id uuid,
  p_id uuid,
  p_status text,
  p_ai_used boolean,
  p_internal_notes text,
  p_participant_feedback text,
  p_justifications jsonb,
  p_code_url text,
  p_playable_url text,
  p_description text,
  p_reopen boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v submission_queue;
  v_hours numeric;
  v_status queued_submission_status;
begin
  perform set_config('expedition.galway_write', '1', true);
  perform assert_galway_reviewer(p_reviewer_id, p_id);

  select * into v from submission_queue where id = p_id and origin = 'galway' for update;
  if v.id is null then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;

  v_hours := case when p_ai_used then 2.5 else 5 end;

  if p_reopen then
    if v.status not in ('rejected', 'changes_requested', 'sent') then
      raise exception 'only a decided galway project can be reopened' using errcode = '55000';
    end if;
    update submission_queue set
      status = 'pending',
      reviewer_id = null,
      reviewed_at = null,
      ai_used = p_ai_used,
      approved_hours = v_hours,
      internal_notes = nullif(btrim(coalesce(p_internal_notes, '')), ''),
      participant_feedback = nullif(btrim(coalesce(p_participant_feedback, '')), ''),
      justifications = coalesce(p_justifications, justifications),
      code_url = coalesce(nullif(btrim(coalesce(p_code_url, '')), ''), code_url),
      playable_url = coalesce(nullif(btrim(coalesce(p_playable_url, '')), ''), playable_url),
      description = coalesce(nullif(btrim(coalesce(p_description, '')), ''), description)
    where id = p_id;
    return;
  end if;

  if p_status is not null and p_status not in ('pending', 'changes_requested', 'rejected', 'sent') then
    raise exception 'unknown galway status' using errcode = '22023';
  end if;

  -- approving twice is a no-op so a retry after the ledger credit can finish
  if p_status = 'sent' and v.status = 'sent' then
    return;
  end if;

  v_status := coalesce(p_status::queued_submission_status, v.status);

  update submission_queue set
    status = v_status,
    ai_used = p_ai_used,
    approved_hours = v_hours,
    internal_notes = nullif(btrim(coalesce(p_internal_notes, '')), ''),
    participant_feedback = nullif(btrim(coalesce(p_participant_feedback, '')), ''),
    justifications = coalesce(p_justifications, justifications),
    code_url = coalesce(nullif(btrim(coalesce(p_code_url, '')), ''), code_url),
    playable_url = coalesce(nullif(btrim(coalesce(p_playable_url, '')), ''), playable_url),
    description = coalesce(nullif(btrim(coalesce(p_description, '')), ''), description),
    reviewer_id = case
      when v_status in ('changes_requested', 'rejected', 'sent') then p_reviewer_id
      else reviewer_id
    end,
    reviewed_at = case
      when v_status in ('changes_requested', 'rejected', 'sent') then coalesce(reviewed_at, now())
      else reviewed_at
    end,
    sent_at = case when v_status = 'sent' then coalesce(sent_at, now()) else sent_at end,
    airtable_record_id = case
      when v_status = 'sent' then coalesce(airtable_record_id, 'galway:' || id::text)
      else airtable_record_id
    end
  where id = p_id;
end;
$$;

create or replace function submission_queue_galway_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if new.origin = 'galway'
      and current_setting('expedition.galway_import', true) is distinct from '1' then
      raise exception 'not authorised to add a galway project' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.origin = 'galway'
      and current_setting('expedition.galway_import', true) is distinct from '1'
      and current_setting('expedition.galway_write', true) is distinct from '1' then
      raise exception 'not authorised to review galway projects' using errcode = '42501';
    end if;
    return old;
  end if;

  if old.origin = 'galway' or new.origin = 'galway' then
    if current_setting('expedition.galway_import', true) is distinct from '1'
      and current_setting('expedition.galway_write', true) is distinct from '1' then
      raise exception 'not authorised to review galway projects' using errcode = '42501';
    end if;
    if old.origin = 'galway' and new.origin is distinct from 'galway' then
      raise exception 'a galway project stays a galway project' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists submission_queue_galway_guard on submission_queue;
create trigger submission_queue_galway_guard
  before insert or update or delete on submission_queue
  for each row execute function submission_queue_galway_guard();

-- -------------------------------- ledger credit, same function as 0051 -----
-- Plus: a galway:<uuid> review can only be credited by someone
-- assert_galway_reviewer accepts, and only for 5h or 2.5h.

create or replace function review_hackclub_submission(
  p_review_id             uuid,
  p_reviewer_id           uuid,
  p_status                submission_status,
  p_approved_hours        numeric default null,
  p_internal_notes        text default null,
  p_participant_feedback  text default null,
  p_submitted_hours       numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reviewer_role   user_role;
  v_owner_id        uuid;
  v_current_status  submission_status;
  v_record          text;
  v_queue           uuid;
  v_fixed           numeric;
  v_net             numeric;
  v_delta           numeric;
begin
  select role into v_reviewer_role from users where id = p_reviewer_id;
  if v_reviewer_role is null then
    raise exception 'reviewer not found' using errcode = 'P0002';
  end if;
  if v_reviewer_role not in ('admin', 'reviewer') then
    raise exception 'not authorised to review' using errcode = '42501';
  end if;

  select user_id, status, airtable_record_id
    into v_owner_id, v_current_status, v_record
  from submission_reviews where id = p_review_id for update;
  if v_owner_id is null then
    raise exception 'review not found' using errcode = 'P0002';
  end if;
  if v_owner_id = p_reviewer_id then
    raise exception 'cannot review your own submission' using errcode = '42501';
  end if;
  if exists (select 1 from referral_attributions where referred_id = v_owner_id and referrer_id = p_reviewer_id) then
    raise exception 'cannot review someone you referred' using errcode = '42501';
  end if;

  if v_record like 'galway:%' then
    v_queue := substr(v_record, 8)::uuid;
    perform assert_galway_reviewer(p_reviewer_id, v_queue);
    if p_status = 'approved' then
      select case when ai_used then 2.5 else 5 end into v_fixed
      from submission_queue
      where id = v_queue and origin = 'galway';
      if v_fixed is null or round(coalesce(p_approved_hours, 0), 2) is distinct from round(v_fixed, 2) then
        raise exception 'galway hours are fixed' using errcode = '22023';
      end if;
    end if;
  end if;

  if v_current_status in ('approved', 'rejected') then
    raise exception 'review already %', v_current_status using errcode = '55000';
  end if;
  if p_status = 'approved' then
    if p_approved_hours is null or p_approved_hours <= 0 then
      raise exception 'approved hours must be positive' using errcode = '22023';
    end if;
  end if;
  if p_approved_hours is not null and p_approved_hours > 200 then
    raise exception 'approved hours implausibly large' using errcode = '22023';
  end if;

  update submission_reviews set
    status = p_status,
    approved_hours = coalesce(p_approved_hours, approved_hours),
    submitted_hours = coalesce(p_submitted_hours, submitted_hours),
    internal_notes = nullif(btrim(coalesce(p_internal_notes, '')), ''),
    participant_feedback = nullif(btrim(coalesce(p_participant_feedback, '')), ''),
    reviewer_id = case when p_status <> 'pending' then p_reviewer_id else reviewer_id end,
    reviewed_at = case when p_status <> 'pending' then now() else reviewed_at end
  where id = p_review_id;

  if p_status = 'approved' then
    if exists (
      select 1 from hour_transactions
      where reference_id = p_review_id and type = 'checkpoint_approved'
    ) then
      select coalesce(sum(amount), 0) into v_net
      from hour_transactions
      where reference_id = p_review_id
        and type in ('checkpoint_approved', 'manual_adjustment');
      v_delta := round(p_approved_hours - v_net, 2);
      if v_delta <> 0 then
        insert into hour_transactions (user_id, amount, type, reference_id, note)
        values (
          v_owner_id,
          v_delta,
          'manual_adjustment',
          p_review_id,
          'Hack Club submission approved again after a reversal'
        );
      end if;
    else
      insert into hour_transactions (user_id, amount, type, reference_id, note)
      values (v_owner_id, p_approved_hours, 'checkpoint_approved', p_review_id, 'Hack Club submission approved');
    end if;

    begin
      perform referral_pay_for_review(p_review_id);
    exception when others then
      raise warning 'referral payout skipped for review %: %', p_review_id, sqlerrm;
    end;
  end if;

  return p_review_id;
end;
$$;

revoke all on function can_review_galway(uuid) from public;
revoke all on function assert_galway_reviewer(uuid, uuid) from public;
revoke all on function galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean) from public;
revoke all on function galway_is_member(uuid, text) from public;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'can_review_galway(uuid)',
    'galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean)'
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

commit;
