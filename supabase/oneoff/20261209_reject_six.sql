-- One-off. Not a migration: scripts/dev/apply-repo-migrations.sh does not run this.
--
-- Run only after 0051_reverse_approved_review.sql is on the database.
-- Through the Orchard migrate app (the image must contain this file):
--
--   MIGRATE_COMMAND=roles
--   MIGRATE_ARGS=-f supabase/oneoff/20261209_reject_six.sql
--   MIGRATE_RERUN=1
--
-- That psql invocation also applies deploy/postgrest/roles.sql, then this file.
-- One transaction. No Airtable calls. A second run skips reviews that are
-- already rejected and whose ledger net for that review is already zero.
--
-- Possible-fraud is review_flags (item_kind 'hc', item_key = Airtable record
-- id, reason text). fraud_ticks is the separate "checked" tick and is not set.

\set ON_ERROR_STOP on

begin;

create temp table reject_six (
  airtable_record_id text primary key,
  label text not null,
  reason text not null,
  feedback text not null,
  fraud boolean not null
) on commit drop;

insert into reject_six (airtable_record_id, label, reason, feedback, fraud) values
  (
    'recmtijL4jZ6q2yW7',
    'mysite',
    'double dipping',
    $fb$This project was already submitted and approved in another YSWS, so it can't be counted again for Expedition.$fb$,
    false
  ),
  (
    'reczLkSlYnq7IFWgK',
    'CountYourSteps',
    'double dipping',
    $fb$This project was already submitted and approved in another YSWS, so it can't be counted again for Expedition.$fb$,
    false
  ),
  (
    'recdTCtQYz2cp2SzK',
    'CHAOX-SITE',
    'double dipping',
    $fb$This project was already submitted and approved in another YSWS, so it can't be counted again for Expedition.$fb$,
    false
  ),
  (
    'recNDL9P2vvpiVCaT',
    'Tic-Tac-Toe-ML',
    'double dipping',
    $fb$This project was already submitted and approved in another YSWS, so it can't be counted again for Expedition.$fb$,
    false
  ),
  (
    'recmoSU7VKDJv2C3p',
    'Ultimatrix',
    'fraud',
    $fb$This submission was flagged in our fraud check and has been rejected. If you think this is a mistake, please reach out to the Fraud Squad.$fb$,
    true
  ),
  (
    'recAoDSmjGcR5l3EP',
    'Morse-Code-Game',
    'fraud',
    $fb$This submission was flagged in our fraud check and has been rejected. If you think this is a mistake, please reach out to the Fraud Squad.$fb$,
    true
  );

create temp table reject_six_result (
  label text not null,
  airtable_record_id text not null,
  hackatime_project text,
  review_id uuid not null,
  user_id uuid not null,
  action text not null,
  hours_credited numeric,
  hours_removed numeric not null,
  ledger_net numeric not null,
  status_after submission_status not null,
  fraud_flag text
) on commit drop;

create temp table bal_before (
  user_id uuid primary key,
  email text,
  display_name text,
  hours_earned numeric not null,
  hours_spent numeric not null,
  hours_available numeric not null,
  hours_travel numeric not null,
  travel_visa numeric not null,
  travel_accommodation numeric not null,
  travel_flights numeric not null,
  shop_hours numeric not null
) on commit drop;

do $$
declare
  v_johnny uuid;
  v_role user_role;
  v_johnny_n int;
  r record;
  n int;
  v_id uuid;
  v_status submission_status;
  v_user uuid;
  v_project text;
  v_hours numeric;
  v_notes text;
  v_removed numeric;
  v_net numeric;
  v_action text;
begin
  select count(*) into v_johnny_n
  from users
  where lower(btrim(email)) = 'johnny@hackclub.com';
  if v_johnny_n <> 1 then
    raise exception 'expected exactly one user johnny@hackclub.com, found %', v_johnny_n;
  end if;
  select id, role into v_johnny, v_role
  from users
  where lower(btrim(email)) = 'johnny@hackclub.com';
  if v_role <> 'admin' then
    raise exception 'johnny@hackclub.com has role %, reverse_approved_review requires admin', v_role;
  end if;

  for r in select * from reject_six order by label loop
    perform 1
    from submission_reviews
    where airtable_record_id = r.airtable_record_id
    for update;
    select count(*) into n
    from submission_reviews
    where airtable_record_id = r.airtable_record_id;
    if n <> 1 then
      raise exception '% (%) matched % submission_reviews rows on airtable_record_id, expected exactly 1',
        r.label, r.airtable_record_id, n;
    end if;
  end loop;

  insert into bal_before
  select
    u.id,
    u.email,
    u.display_name,
    b.hours_earned,
    b.hours_spent,
    b.hours_available,
    b.hours_travel,
    coalesce(tb.visa, 0),
    coalesce(tb.accommodation, 0),
    coalesce(tb.flights, 0),
    coalesce((
      select sum(c.hours_cost)
      from reward_claims c
      where c.user_id = u.id
        and c.status <> 'cancelled'
    ), 0)
  from users u
  join user_hour_balances b on b.user_id = u.id
  left join user_travel_buckets tb on tb.user_id = u.id
  where u.id in (
    select sr.user_id
    from submission_reviews sr
    join reject_six t on t.airtable_record_id = sr.airtable_record_id
  );

  for r in
    select t.label, t.airtable_record_id, t.reason, t.feedback, t.fraud,
           sr.id as review_id, sr.status, sr.user_id, sr.approved_hours, sr.hackatime_project
    from reject_six t
    join submission_reviews sr on sr.airtable_record_id = t.airtable_record_id
    order by t.label
  loop
    v_id := r.review_id;
    v_status := r.status;
    v_user := r.user_id;
    v_project := r.hackatime_project;
    v_hours := r.approved_hours;

    if v_user = v_johnny then
      raise exception '% (%) belongs to johnny@hackclub.com; the review function refuses a self-review',
        r.label, r.airtable_record_id;
    end if;
    if exists (
      select 1 from referral_attributions
      where referred_id = v_user and referrer_id = v_johnny
    ) then
      raise exception '% (%) is by someone johnny@hackclub.com referred; the review function would refuse',
        r.label, r.airtable_record_id;
    end if;

    select coalesce(sum(amount), 0) into v_net
    from hour_transactions
    where reference_id = v_id
      and type in ('checkpoint_approved', 'manual_adjustment');

    if v_status = 'rejected' then
      if v_net > 0 then
        raise exception '% (%) is already rejected but still has %h credited on the ledger',
          r.label, r.airtable_record_id, v_net;
      end if;
      v_removed := 0;
      v_action := 'already_rejected';
      raise notice 'SKIP % (%) already rejected, ledger net %', r.label, r.airtable_record_id, v_net;
    elsif v_status = 'approved' then
      v_removed := reverse_approved_review(v_id, v_johnny, r.reason);
      select internal_notes into v_notes from submission_reviews where id = v_id;
      perform review_hackclub_submission(
        v_id,
        v_johnny,
        'rejected',
        null,
        v_notes,
        r.feedback,
        null
      );
      select coalesce(sum(amount), 0) into v_net
      from hour_transactions
      where reference_id = v_id
        and type in ('checkpoint_approved', 'manual_adjustment');
      if v_net <> 0 then
        raise exception '% (%) ledger net is % after reversal, expected 0',
          r.label, r.airtable_record_id, v_net;
      end if;
      v_action := 'reversed_and_rejected';
      raise notice 'REJECTED % (%) removed %h (was approved for %h)',
        r.label, r.airtable_record_id, v_removed, v_hours;
    else
      raise exception '% (%) status is %, expected approved or rejected',
        r.label, r.airtable_record_id, v_status;
    end if;

    if r.fraud then
      insert into review_flags (item_kind, item_key, reason, flagged_by, flagged_at)
      values (
        'hc',
        r.airtable_record_id,
        'The Fraud Squad flagged this submission.',
        v_johnny,
        now()
      )
      on conflict (item_kind, item_key) do update
      set reason = excluded.reason,
          flagged_by = excluded.flagged_by,
          flagged_at = excluded.flagged_at;
      raise notice 'FLAG % (%) possible fraud: The Fraud Squad flagged this submission.',
        r.label, r.airtable_record_id;
    end if;

    insert into reject_six_result (
      label, airtable_record_id, hackatime_project, review_id, user_id,
      action, hours_credited, hours_removed, ledger_net, status_after, fraud_flag
    )
    select
      r.label,
      r.airtable_record_id,
      v_project,
      v_id,
      v_user,
      v_action,
      v_hours,
      v_removed,
      v_net,
      sr.status,
      f.reason
    from submission_reviews sr
    left join review_flags f
      on f.item_kind = 'hc' and f.item_key = sr.airtable_record_id
    where sr.id = v_id;

    if (select status from submission_reviews where id = v_id) <> 'rejected' then
      raise exception '% (%) status is % after the script, expected rejected',
        r.label, r.airtable_record_id, (select status from submission_reviews where id = v_id);
    end if;
    if (select participant_feedback from submission_reviews where id = v_id) is distinct from r.feedback
       and v_action = 'reversed_and_rejected' then
      raise exception '% (%) feedback was not stored', r.label, r.airtable_record_id;
    end if;
  end loop;

  for r in
    select
      b.display_name,
      b.email,
      b.user_id,
      b.hours_available as available_before,
      a.hours_available as available_after,
      b.hours_earned as earned_before,
      a.hours_earned as earned_after,
      b.hours_spent as spent_before,
      a.hours_spent as spent_after,
      b.hours_travel as galway_before,
      a.hours_travel as galway_after,
      b.travel_visa,
      b.travel_accommodation,
      b.travel_flights,
      b.shop_hours
    from bal_before b
    join user_hour_balances a on a.user_id = b.user_id
    order by b.email
  loop
    raise notice 'PARTICIPANT % <%> available % -> %; earned % -> %; spent % -> %; galway % (visa % / accommodation % / flights %); shop claims %h',
      coalesce(r.display_name, '(no name)'),
      coalesce(r.email, r.user_id::text),
      r.available_before, r.available_after,
      r.earned_before, r.earned_after,
      r.spent_before, r.spent_after,
      r.galway_after, r.travel_visa, r.travel_accommodation, r.travel_flights,
      r.shop_hours;
    if r.available_after < 0 or r.shop_hours > 0 or r.galway_after > 0 then
      raise notice 'ATTENTION % <%> available_after=% shop_claims=%h galway=% (not clawed back; those rows were left in place)',
        coalesce(r.display_name, '(no name)'),
        coalesce(r.email, r.user_id::text),
        r.available_after, r.shop_hours, r.galway_after;
    end if;
  end loop;
end $$;

\echo ---- submissions ----
select label, airtable_record_id, hackatime_project, action, hours_credited, hours_removed, ledger_net, status_after, fraud_flag
from reject_six_result
order by label;

\echo ---- participants (before -> after) ----
select
  b.display_name,
  b.email,
  b.hours_available as available_before,
  a.hours_available as available_after,
  b.hours_earned as earned_before,
  a.hours_earned as earned_after,
  b.hours_spent as spent_before,
  a.hours_spent as spent_after,
  b.hours_travel as galway_before,
  a.hours_travel as galway_after,
  b.travel_visa,
  b.travel_accommodation,
  b.travel_flights,
  b.shop_hours as shop_claims
from bal_before b
join user_hour_balances a on a.user_id = b.user_id
order by b.email;

commit;
