-- An organiser can pull an approved review back to pending.
--
-- Approved used to be final: review_hackclub_submission rejects a second
-- decision, and reopen_review only accepts rejected (those never paid). The
-- hours live in hour_transactions, which is append-only, so a reversal does
-- not delete or edit the original checkpoint_approved row. It inserts a
-- negative manual_adjustment — the same correction type the admin ledger
-- uses — with reference_id pointing at the review. The balance views below
-- count that row against the approval, so spendable hours and expedition
-- progress both drop, and the original credit stays in the ledger.
--
-- A referral reward paid for this approval is undone with referral_reverse.
-- reopen_review is unchanged. A pending review that was never approved still
-- takes its first credit as checkpoint_approved.

-- ------------------------------------------------ balances and progress ----
-- Reviewer pay, refunds and ordinary admin corrections are manual_adjustment
-- rows with no review id. They keep their old meaning. Only an adjustment
-- whose reference_id is a submission review counts as undoing (or re-doing)
-- that approval.

create or replace view user_hour_balances as
select
  u.id as user_id,
  coalesce(sum(t.amount) filter (
    where t.type <> 'travel_allocation'
      and (
        t.amount > 0
        or (
          t.type = 'manual_adjustment'
          and t.amount < 0
          and t.reference_id is not null
          and t.reference_id in (select id from submission_reviews)
        )
      )
  ), 0) as hours_earned,
  coalesce(-sum(t.amount) filter (
    where t.amount < 0
      and t.type <> 'travel_allocation'
      and not (
        t.type = 'manual_adjustment'
        and t.reference_id is not null
        and t.reference_id in (select id from submission_reviews)
      )
  ), 0) as hours_spent,
  coalesce(sum(t.amount), 0) as hours_available,
  coalesce(-sum(t.amount) filter (where t.type = 'travel_allocation'), 0) as hours_travel,
  u.travel_locked_at
from users u
left join hour_transactions t on t.user_id = u.id
group by u.id;

create or replace view user_expedition_progress with (security_invoker = true) as
select
  u.id as user_id,
  coalesce(sum(t.amount), 0) as hours_earned,
  40::numeric as hours_target,
  least(floor(coalesce(sum(t.amount), 0) / 5), 8)::int as checkpoints_reached,
  8 as checkpoints_total,
  least(round(coalesce(sum(t.amount), 0) / 40 * 100, 1), 100) as percent_complete,
  greatest(40 - coalesce(sum(t.amount), 0), 0) as hours_remaining,
  coalesce(sum(t.amount), 0) >= 40 as finished
from users u
left join hour_transactions t
  on t.user_id = u.id
 and (
   t.type in ('checkpoint_approved', 'referral_reward', 'referral_reversal')
   or (
     t.type = 'manual_adjustment'
     and t.reference_id is not null
     and t.reference_id in (select id from submission_reviews)
   )
 )
group by u.id;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on user_hour_balances from anon';
    execute 'revoke all on user_expedition_progress from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on user_hour_balances from authenticated';
    execute 'revoke all on user_expedition_progress from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'expedition') then
    execute 'grant select on user_hour_balances, user_expedition_progress to expedition';
  end if;
end $$;

-- ----------------------------------------------- reverse one approval ----

create or replace function reverse_approved_review(
  p_review_id uuid,
  p_admin_id  uuid,
  p_reason    text
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role        user_role;
  v_status      submission_status;
  v_owner       uuid;
  v_hours       numeric;
  v_reviewer    uuid;
  v_reviewed_at timestamptz;
  v_feedback    text;
  v_notes       text;
  v_reason      text;
  v_net         numeric;
  v_removed     numeric;
  v_reward      uuid;
begin
  select role into v_role from users where id = p_admin_id;
  if v_role is null or v_role <> 'admin' then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  if length(v_reason) > 500 then
    raise exception 'reason is too long' using errcode = '22023';
  end if;

  select user_id, status, approved_hours, reviewer_id, reviewed_at, participant_feedback, internal_notes
    into v_owner, v_status, v_hours, v_reviewer, v_reviewed_at, v_feedback, v_notes
  from submission_reviews
  where id = p_review_id
  for update;

  if v_status is null then
    raise exception 'review not found' using errcode = 'P0002';
  end if;
  if v_status <> 'approved' then
    raise exception 'only an approved review can be reversed (this one is %)', v_status using errcode = '55000';
  end if;

  -- Net of the original credit and any earlier reversal or re-approval on
  -- this same review. The checkpoint row itself is left in place.
  select coalesce(sum(amount), 0) into v_net
  from hour_transactions
  where reference_id = p_review_id
    and type in ('checkpoint_approved', 'manual_adjustment');
  v_removed := round(case when v_net > 0 then v_net else 0 end, 2);
  if v_removed <> 0 then
    insert into hour_transactions (user_id, amount, type, reference_id, note)
    values (
      v_owner,
      -v_removed,
      'manual_adjustment',
      p_review_id,
      'Approval reversed: ' || v_reason
    );
  end if;

  select id into v_reward
  from referral_rewards
  where review_id = p_review_id and status = 'earned'
  for update;
  if v_reward is not null then
    perform referral_reverse(v_reward, p_admin_id, 'Approval reversed: ' || v_reason);
  end if;

  insert into admin_actions (admin_id, action, target, note)
  values (
    p_admin_id,
    'reverse_approved_review',
    p_review_id::text,
    format(
      'previous decision approved for %s h by %s at %s; hours removed %s; reason: %s%s',
      coalesce(to_char(v_hours, 'FM999990.00'), '0'),
      coalesce(v_reviewer::text, 'unknown'),
      coalesce(to_char(v_reviewed_at at time zone 'utc', 'YYYY-MM-DD HH24:MI'), 'unknown'),
      to_char(v_removed, 'FM999990.00'),
      v_reason,
      case
        when v_feedback is null or btrim(v_feedback) = '' then ''
        else '; previous feedback: ' || left(btrim(v_feedback), 240)
      end
    )
  );

  update submission_reviews set
    status = 'pending',
    approved_hours = null,
    participant_feedback = null,
    reviewer_id = null,
    reviewed_at = null,
    internal_notes = nullif(btrim(concat_ws(
      E'\n',
      format(
        '[Approval reversed %s] Was approved for %s h. Reason: %s',
        to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI'),
        coalesce(to_char(v_hours, 'FM999990.00'), '0'),
        v_reason
      ),
      v_notes
    )), '')
  where id = p_review_id;

  return v_removed;
end;
$$;

revoke all on function reverse_approved_review(uuid, uuid, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function reverse_approved_review(uuid, uuid, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function reverse_approved_review(uuid, uuid, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function reverse_approved_review(uuid, uuid, text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'expedition') then
    execute 'grant execute on function reverse_approved_review(uuid, uuid, text) to expedition';
  end if;
end $$;

-- -------------------------------- re-approval after a reversal ------------
-- Same function as 0023, except an approval of a review that already has its
-- checkpoint credit (because a reversal put it back to pending) writes the
-- difference as a manual_adjustment. A second checkpoint_approved row would
-- hit hour_transactions_one_credit_per_submission and roll the decision back.
-- A review that has never been approved still inserts checkpoint_approved
-- exactly as before, and approved/rejected stay terminal until reversed.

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

  select user_id, status into v_owner_id, v_current_status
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

-- Same function as 0050, plus: lock the review row so a referral payout cannot
-- land after this transaction has decided the approval is no longer approved.
-- Without the lock, referral_pay_for_review reads the pre-reversal row and can
-- still pay.
create or replace function referral_pay_for_review(p_review_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  cfg      referral_config;
  r        submission_reviews;
  a        referral_attributions;
  names    text[];
  n        integer;
  hrs      numeric;
  rid      uuid;
  ref_u    users;
  red_u    users;
begin
  select * into cfg from referral_config where id;
  if not cfg.active then return 'program off'; end if;

  select * into r from submission_reviews where id = p_review_id for update;
  if r.id is null or r.status <> 'approved' then return 'not approved'; end if;

  select * into a from referral_attributions where referred_id = r.user_id for update;
  if a.referred_id is null then return 'not referred'; end if;
  if a.status <> 'active' then return 'attribution ' || a.status; end if;
  if coalesce(r.approved_hours, 0) < cfg.min_approved_hours then return 'under minimum hours'; end if;
  if r.reviewed_at is not null and r.reviewed_at < a.attributed_at then return 'approved before referral'; end if;

  if exists (select 1 from review_flags f where (f.item_kind = 'hc' and f.item_key = r.airtable_record_id)
       or (f.item_kind = 'new' and f.item_key in (select q.id::text from submission_queue q where q.airtable_record_id = r.airtable_record_id))) then
    return 'flagged';
  end if;

  select * into ref_u from users where id = a.referrer_id;
  select * into red_u from users where id = a.referred_id;
  if (normalise_email(ref_u.email) is not null and normalise_email(ref_u.email) = normalise_email(red_u.email))
     or (ref_u.slack_id is not null and ref_u.slack_id = red_u.slack_id) then
    update referral_attributions set status = 'held', flag = 'same email or Slack ID as referrer' where referred_id = a.referred_id;
    return 'held: same person';
  end if;

  if ref_u.banned_at is not null and ref_u.role = 'participant' then
    return 'referrer banned';
  end if;
  if red_u.banned_at is not null and red_u.role = 'participant' then
    return 'referred banned';
  end if;

  names := array(select distinct lower(btrim(x)) from unnest(coalesce(nullif(r.hackatime_projects, '{}'), array[r.hackatime_project])) x where btrim(x) <> '');
  if exists (select 1 from referral_rewards w where w.referred_id = r.user_id and w.rule_version = 2) then
    return 'builder already earned';
  end if;

  select count(*) + 1 into n from referral_rewards where referrer_id = a.referrer_id;
  hrs := round(n * cfg.reward_cents::numeric / cfg.hour_value_cents, 2) - round((n - 1) * cfg.reward_cents::numeric / cfg.hour_value_cents, 2);

  insert into referral_rewards (referrer_id, referred_id, review_id, project_names, approved_hours, amount_cents, hours)
  values (a.referrer_id, r.user_id, r.id, names, r.approved_hours, cfg.reward_cents, hrs)
  on conflict do nothing
  returning id into rid;
  if rid is null then return 'already paid'; end if;

  insert into referral_reward_projects (referred_id, project_key, reward_id)
  select r.user_id, x, rid from unnest(names) x on conflict do nothing;

  insert into hour_transactions (user_id, amount, type, referral_reward_id, note)
  values (a.referrer_id, hrs, 'referral_reward', rid, 'Referral reward: a friend''s project was approved')
  on conflict do nothing;

  return 'paid';
end $$;

notify pgrst, 'reload schema';
