-- One-off. Not a migration: scripts/dev/apply-repo-migrations.sh does not run this.
-- The migrate app publishes its log on unauthenticated /status, so this file
-- does not print names, emails, or a person's balance. Each submission line
-- shows how many hours that review's ledger net lost (hours_removed) and that
-- the net is 0 afterwards.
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

-- users.email is the only email column. Sign-in stores the Hack Club Auth
-- email claim, which is often null. hackclub_id is the OIDC sub. slack_id is
-- a Slack user id (U…), not an email. role = 'admin' is the organiser flag.
create temp table organiser_hit on commit drop as
select id, email, role
from users
where lower(btrim(coalesce(email, ''))) = 'johnny@hackclub.com'
   or lower(btrim(regexp_replace(coalesce(email, ''), '^.*<([^>]+)>.*$', '\1'))) = 'johnny@hackclub.com'
   or lower(btrim(coalesce(hackclub_id, ''))) = 'johnny@hackclub.com'
   or lower(btrim(coalesce(slack_id, ''))) = 'johnny@hackclub.com'
   or lower(btrim(coalesce(display_name, ''))) = 'johnny@hackclub.com';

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
  v_matched int;
  v_actor uuid;
  v_per_row boolean := false;
begin
  select count(*) into v_matched from organiser_hit;
  select count(*) into v_johnny_n from organiser_hit where role = 'admin';

  if v_johnny_n = 1 then
    select id into v_johnny from organiser_hit where role = 'admin';
  elsif v_johnny_n > 1 then
    v_per_row := true;
  elsif v_matched > 0 then
    raise exception 'johnny@hackclub.com matched % user(s) and none have role admin', v_matched;
  else
    select count(*) into v_johnny_n from users where role = 'admin';
    if v_johnny_n = 1 then
      select id into v_johnny from users where role = 'admin';
    elsif v_johnny_n = 0 then
      raise exception 'no user with role admin';
    else
      -- Several admins, and the address is not stored on any of them.
      -- Each submission uses its approving admin when that person is still
      -- an admin; otherwise the earliest admin (created_at, then id).
      v_per_row := true;
    end if;
  end if;

  if not v_per_row then
    select role into v_role from users where id = v_johnny;
    if v_role <> 'admin' then
      raise exception 'resolved reviewer has role %, reverse_approved_review requires admin', v_role;
    end if;
    raise notice 'REVIEWER %', v_johnny;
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

  for r in
    select t.label, t.airtable_record_id, t.reason, t.feedback, t.fraud,
           sr.id as review_id, sr.status, sr.user_id, sr.approved_hours, sr.hackatime_project,
           sr.reviewer_id as original_reviewer
    from reject_six t
    join submission_reviews sr on sr.airtable_record_id = t.airtable_record_id
    order by t.label
  loop
    v_id := r.review_id;
    v_status := r.status;
    v_user := r.user_id;
    v_project := r.hackatime_project;
    v_hours := r.approved_hours;

    if v_per_row then
      select u.id into v_actor
      from users u
      where u.role = 'admin'
        and u.id is distinct from v_user
        and not exists (
          select 1 from referral_attributions a
          where a.referred_id = v_user and a.referrer_id = u.id
        )
      order by (u.id is distinct from r.original_reviewer), u.created_at, u.id
      limit 1;
      if v_actor is null then
        raise exception '% (%) has no admin who can review it', r.label, r.airtable_record_id;
      end if;
    else
      v_actor := v_johnny;
    end if;

    if v_per_row then
      raise notice 'REVIEWER % %', r.airtable_record_id, v_actor;
    end if;

    if v_user = v_actor then
      raise exception '% (%) is owned by the chosen reviewer', r.label, r.airtable_record_id;
    end if;
    if exists (
      select 1 from referral_attributions
      where referred_id = v_user and referrer_id = v_actor
    ) then
      raise exception '% (%) was referred by the chosen reviewer', r.label, r.airtable_record_id;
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
      v_removed := reverse_approved_review(v_id, v_actor, r.reason);
      select internal_notes into v_notes from submission_reviews where id = v_id;
      perform review_hackclub_submission(
        v_id,
        v_actor,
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
        v_actor,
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

end $$;

\echo ---- submissions ----
select label, airtable_record_id, hackatime_project, action, hours_credited, hours_removed, ledger_net, status_after, fraud_flag
from reject_six_result
order by label;

commit;
