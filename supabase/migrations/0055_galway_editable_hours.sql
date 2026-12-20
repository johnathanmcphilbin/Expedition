-- Galway hours start at 5 and can be any other positive amount.
-- The AI-use checkbox stays, and it no longer forces the hours to 2.5.
-- An already-approved project can be edited too: the original credit stays,
-- and the difference is a ledger adjustment.
--
-- galway_write gains p_approved_hours. Postgres cannot replace a function
-- with a different argument list, so the previous signature is dropped.
-- No argument defaults: PostgREST treats those as a second overload.

\set ON_ERROR_STOP on
begin;

drop function if exists galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean);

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
  v_review_id uuid;
  v_owner uuid;
  v_net numeric;
  v_delta numeric;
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

  -- approving twice is a no-op so a retry after the ledger credit can finish
  if p_status = 'sent' and v.status = 'sent' then
    return;
  end if;

  -- Already approved: keep the decision, and move the balance to the new amount.
  -- A hours-only edit passes a null status, so it does not take the retry path above.
  if v.status = 'sent' then
    select id, user_id into v_review_id, v_owner
    from submission_reviews
    where airtable_record_id = 'galway:' || p_id::text
      and status = 'approved'
    order by reviewed_at desc nulls last
    limit 1
    for update;

    if v_review_id is not null then
      select coalesce(sum(amount), 0) into v_net
      from hour_transactions
      where reference_id = v_review_id
        and type in ('checkpoint_approved', 'manual_adjustment');
      v_delta := round(v_hours - v_net, 2);
      -- A reviewer whose approvals wait for an admin cannot move credited hours.
      -- The same hours are still saved, so a retry of an approval can finish.
      select role, review_needs_check into v_role, v_needs_check
      from users where id = p_reviewer_id;
      if v_delta <> 0 and v_role is distinct from 'admin' and coalesce(v_needs_check, false) then
        raise exception 'an admin has to check changes to approved Galway hours' using errcode = '42501';
      end if;
      if v_delta <> 0 then
        insert into hour_transactions (user_id, amount, type, reference_id, note)
        values (
          v_owner,
          v_delta,
          'manual_adjustment',
          v_review_id,
          'Galway hours set to ' || to_char(v_hours, 'FM999990.00')
        );
      end if;
      update submission_reviews
        set approved_hours = v_hours
        where id = v_review_id;
      begin
        perform referral_pay_for_review(v_review_id);
      exception when others then
        raise warning 'referral payout skipped for galway review %: %', v_review_id, sqlerrm;
      end;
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
    sent_at = case when v_status = 'sent' then coalesce(sent_at, now()) else sent_at end,
    airtable_record_id = case
      when v_status = 'sent' then coalesce(airtable_record_id, 'galway:' || id::text)
      else airtable_record_id
    end
  where id = p_id;
end;
$$;

-- Credit whatever hours were saved on the project. They still have to match
-- the queue row, so a review cannot credit a different amount than it saved.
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
      select approved_hours into v_fixed
      from submission_queue
      where id = v_queue and origin = 'galway';
      if v_fixed is null or round(coalesce(p_approved_hours, 0), 2) is distinct from round(v_fixed, 2) then
        raise exception 'galway hours do not match the saved review' using errcode = '22023';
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

revoke all on function galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean, numeric) from public;

do $$
declare
  fn text := 'galway_write(uuid, uuid, text, boolean, text, text, jsonb, text, text, text, boolean, numeric)';
begin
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
end $$;

notify pgrst, 'reload schema';

commit;
