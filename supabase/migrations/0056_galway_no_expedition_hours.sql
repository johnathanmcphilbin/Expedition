-- Galway approvals go to Hack Club's Airtable. They never credit Expedition
-- participant hours. The ledger is append-only, so hours already credited
-- from galway:<queue id> reviews are reversed with a negative
-- manual_adjustment, the same correction reverse_approved_review uses.
--
-- Safe to re-run: a review whose net is already zero is left alone, and a
-- referral reward that is already reversed is left alone.
--
-- galway_write no longer moves the ledger when approved hours change.
-- review_hackclub_submission refuses to credit a galway: record, or a real
-- Airtable record that belongs to a Galway queue row.

\set ON_ERROR_STOP on
begin;

-- -------------------------------- reverse hours already credited from Galway

do $$
declare
  r record;
  v_net numeric;
  v_removed numeric;
  v_reward uuid;
begin
  for r in
    select id, user_id, status, approved_hours, internal_notes
    from submission_reviews
    where airtable_record_id like 'galway:%'
    for update
  loop
    select coalesce(sum(amount), 0) into v_net
    from hour_transactions
    where reference_id = r.id
      and type in ('checkpoint_approved', 'manual_adjustment');
    v_removed := round(case when v_net > 0 then v_net else 0 end, 2);
    if v_removed <> 0 then
      insert into hour_transactions (user_id, amount, type, reference_id, note)
      values (
        r.user_id,
        -v_removed,
        'manual_adjustment',
        r.id,
        'Galway hours removed from the Expedition ledger'
      );
    end if;

    select id into v_reward
    from referral_rewards
    where review_id = r.id and status = 'earned'
    for update;
    if v_reward is not null then
      insert into hour_transactions (user_id, amount, type, referral_reward_id, note)
      select referrer_id, -hours, 'referral_reversal', id, 'Referral reward reversed: Galway hours removed from the Expedition ledger'
      from referral_rewards
      where id = v_reward
      on conflict do nothing;
      update referral_rewards
        set status = 'reversed', reversed_at = now(), note = 'Galway hours removed from the Expedition ledger'
        where id = v_reward and status = 'earned';
    end if;

    if r.status = 'approved' or v_removed <> 0 then
      update submission_reviews set
        status = 'pending',
        approved_hours = null,
        participant_feedback = null,
        reviewer_id = null,
        reviewed_at = null,
        internal_notes = nullif(btrim(concat_ws(
          E'\n',
          format(
            '[Galway hours removed %s] Was approved for %s h. Expedition does not credit Galway hours.',
            to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI'),
            coalesce(to_char(r.approved_hours, 'FM999990.00'), '0')
          ),
          r.internal_notes
        )), '')
      where id = r.id
        and status = 'approved';
    end if;
  end loop;
end $$;

-- -------------------------------- galway_write: save hours, never the ledger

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
  p_reopen boolean,
  p_approved_hours numeric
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
  v_role user_role;
  v_needs_check boolean;
begin
  perform set_config('expedition.galway_write', '1', true);
  perform assert_galway_reviewer(p_reviewer_id, p_id);

  select * into v from submission_queue where id = p_id and origin = 'galway' for update;
  if v.id is null then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;

  -- Empty means the 5 hour starting allowance. Anything else is what the
  -- reviewer typed, as long as it is a real amount.
  v_hours := round(coalesce(p_approved_hours, 5), 2);
  if v_hours <= 0 or v_hours > 200 then
    raise exception 'approved hours must be positive' using errcode = '22023';
  end if;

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

  -- approving twice is a no-op so a retry after Airtable can finish
  if p_status = 'sent' and v.status = 'sent' then
    return;
  end if;

  -- Already approved: keep the decision and save the new hours. Expedition
  -- hours are not credited for Galway, so the ledger is left alone.
  if v.status = 'sent' then
    select role, review_needs_check into v_role, v_needs_check
    from users where id = p_reviewer_id;
    if round(coalesce(v.approved_hours, 0), 2) is distinct from v_hours
      and v_role is distinct from 'admin'
      and coalesce(v_needs_check, false) then
      raise exception 'an admin has to check changes to approved Galway hours' using errcode = '42501';
    end if;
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
      when v.status = 'sent' and p_status is null then reviewer_id
      when v_status in ('changes_requested', 'rejected', 'sent') then p_reviewer_id
      else reviewer_id
    end,
    reviewed_at = case
      when v.status = 'sent' and p_status is null then reviewed_at
      when v_status in ('changes_requested', 'rejected', 'sent') then coalesce(reviewed_at, now())
      else reviewed_at
    end,
    sent_at = case when v_status = 'sent' then coalesce(sent_at, now()) else sent_at end
  where id = p_id;
end;
$$;

-- -------------------------------- Airtable id, lock, and personal-data wipe

create or replace function galway_begin_airtable(p_reviewer_id uuid, p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v submission_queue;
  v_stale timestamptz := now() - interval '2 minutes';
begin
  perform set_config('expedition.galway_write', '1', true);
  perform assert_galway_reviewer(p_reviewer_id, p_id);

  select * into v from submission_queue where id = p_id and origin = 'galway' for update;
  if v.id is null then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;
  if v.sending_at is not null and v.sending_at >= v_stale then
    raise exception 'this galway project is already being sent' using errcode = '55000';
  end if;

  update submission_queue set sending_at = now() where id = p_id;
  return v.airtable_record_id;
end;
$$;

create or replace function galway_store_airtable_id(p_reviewer_id uuid, p_id uuid, p_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current text;
begin
  perform set_config('expedition.galway_write', '1', true);
  perform assert_galway_reviewer(p_reviewer_id, p_id);

  if p_record_id is null or p_record_id !~ '^rec[A-Za-z0-9]+$' then
    raise exception 'airtable record id is required' using errcode = '22023';
  end if;

  select airtable_record_id into v_current
  from submission_queue
  where id = p_id and origin = 'galway'
  for update;
  if not found then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;
  if v_current like 'rec%' and v_current is distinct from p_record_id then
    raise exception 'this galway project already has an airtable record' using errcode = '55000';
  end if;

  update submission_queue set airtable_record_id = p_record_id where id = p_id;
end;
$$;

create or replace function galway_finish_airtable(p_reviewer_id uuid, p_id uuid, p_clear_screenshot boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('expedition.galway_write', '1', true);
  perform assert_galway_reviewer(p_reviewer_id, p_id);

  if not exists (select 1 from submission_queue where id = p_id and origin = 'galway') then
    raise exception 'galway project not found' using errcode = 'P0002';
  end if;

  update submission_queue set
    sending_at = null,
    birthday = null,
    address_line1 = null,
    address_line2 = null,
    city = null,
    state = null,
    zip = null,
    screenshot_path = case when p_clear_screenshot then null else screenshot_path end
  where id = p_id and origin = 'galway';
end;
$$;

create or replace function galway_unlock_airtable(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('expedition.galway_write', '1', true);
  update submission_queue set sending_at = null where id = p_id and origin = 'galway';
end;
$$;

-- --------------------- review_hackclub_submission never credits Galway ----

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

  if p_status = 'approved' and (
    v_record like 'galway:%'
    or exists (
      select 1 from submission_queue
      where origin = 'galway' and airtable_record_id = v_record
    )
  ) then
    raise exception 'galway projects do not credit expedition hours' using errcode = '42501';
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

revoke all on function galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean, numeric) from public;
revoke all on function galway_begin_airtable(uuid, uuid) from public;
revoke all on function galway_store_airtable_id(uuid, uuid, text) from public;
revoke all on function galway_finish_airtable(uuid, uuid, boolean) from public;
revoke all on function galway_unlock_airtable(uuid) from public;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean, numeric)',
    'galway_begin_airtable(uuid, uuid)',
    'galway_store_airtable_id(uuid, uuid, text)',
    'galway_finish_airtable(uuid, uuid, boolean)',
    'galway_unlock_airtable(uuid)'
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
