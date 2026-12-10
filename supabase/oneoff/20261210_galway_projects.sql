-- One-off. Not a migration: scripts/dev/apply-repo-migrations.sh does not run this.
-- The migrate app publishes this psql output on unauthenticated /status, so
-- the script prints counts and uuids only. No names, emails, or project titles.
--
-- Run only after 0053_galway_reviews.sql is on the database.
-- Through the Orchard migrate app (the image must contain this file):
--
--   MIGRATE_COMMAND=roles
--   MIGRATE_ARGS=-f supabase/oneoff/20261210_galway_projects.sql
--   MIGRATE_RERUN=1
--
-- That psql invocation also applies deploy/postgrest/roles.sql, then this file.
-- One transaction. Idempotent. No Airtable calls, and not the Unified YSWS base.
--
-- Source: Galway's own Postgres table public.submissions
-- (innovation-galway-hackathon). There is no public API. Airtable base
-- appInkJZdtOT67t8l is written only when an approval there is synced, so it
-- is not the full set, and this script does not touch it.
--
-- The snapshot below is what was readable when this file was written. The
-- Galway database is private to its Orchard project. This environment could
-- not open it, so the snapshot has no rows until they are pasted in the
-- INSERT. A second run skips galway_id values already imported and does not
-- overwrite a review that has started.

\set ON_ERROR_STOP on
\set ECHO none
\set VERBOSITY terse

begin;

select set_config('expedition.galway_import', '1', true);

do $$
begin
  if to_regclass('public.galway_review_grants') is null then
    raise exception 'migration 0053 is not applied';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'submission_queue' and column_name = 'origin'
  ) then
    raise exception 'migration 0053 is not applied';
  end if;
end $$;

create temp table galway_grant_result (
  slot text primary key,
  user_id uuid,
  note text
) on commit drop;

do $$
declare
  v_ids uuid[];
  v_id uuid;
  v_note text;
  v_shadow uuid := 'b7226136-59a6-4680-8a4a-67434caa2953';
  -- Slack display name "Amu", Slack id U091M21518T, title includes reviewer(expedition).
  -- Used only together with display_name amu. More than one Expedition row is not a grant.
  v_amu_slack text := 'U091M21518T';
begin
  select array_agg(id order by id) into v_ids
  from users
  where normalise_email(email) = normalise_email('johnny@hackclub.com');
  if coalesce(array_length(v_ids, 1), 0) = 1 then
    v_id := v_ids[1];
    v_note := null;
  elsif coalesce(array_length(v_ids, 1), 0) = 0 then
    v_id := null;
    v_note := 'JOHNNY_UNMATCHED';
  else
    v_id := null;
    v_note := 'JOHNNY_AMBIGUOUS';
  end if;
  insert into galway_grant_result values ('johnny', v_id, v_note);

  select id into v_id from users where id = v_shadow;
  if v_id is null then
    insert into galway_grant_result values ('shadow', null, 'SHADOW_MISSING');
  else
    insert into galway_grant_result values ('shadow', v_id, null);
  end if;

  select array_agg(distinct id order by id) into v_ids
  from users
  where lower(btrim(display_name)) = 'amu'
     or slack_id = v_amu_slack;
  if coalesce(array_length(v_ids, 1), 0) = 1 then
    v_id := v_ids[1];
    v_note := null;
  elsif coalesce(array_length(v_ids, 1), 0) = 0 then
    v_id := null;
    v_note := 'AMU_UNMATCHED';
  else
    v_id := null;
    v_note := 'AMU_AMBIGUOUS';
  end if;
  insert into galway_grant_result values ('amu', v_id, v_note);

  insert into galway_review_grants (slot, user_id, note)
  select slot, user_id, note from galway_grant_result
  on conflict (slot) do update set
    user_id = excluded.user_id,
    note = excluded.note;
end $$;

-- Snapshot columns match Galway public.submissions, minus screenshot bytes.
-- ai_used is true only when elevenlabs_use has text. The current Galway form
-- forces that column to empty and does not ask about AI. There is no AI flag.
create temp table galway_snapshot (
  galway_id bigint primary key,
  hackclub_id text,
  slack_id text,
  email text,
  first_name text,
  last_name text,
  project_name text,
  code_url text,
  playable_url text,
  description text,
  team_members text,
  screenshot_url text,
  birthday date,
  address1 text,
  address2 text,
  city text,
  state text,
  country text,
  zip text,
  ai_used boolean not null,
  created_at timestamptz not null
) on commit drop;

-- No rows. The Galway database was not readable from the machine that wrote
-- this file. Paste one INSERT per project here. Do not add a NOTICE that
-- includes a name or an email. The block below only prints counts and uuids.

create temp table galway_import_result (
  kind text not null,
  id uuid
) on commit drop;

do $$
declare
  s galway_snapshot;
  v_user uuid;
  v_n int;
  v_created int := 0;
  v_imported int := 0;
  v_already int := 0;
  v_unmatched int := 0;
  v_queue uuid;
  v_found int;
begin
  select count(*) into v_found from galway_snapshot;

  for s in select * from galway_snapshot order by galway_id loop
    v_user := null;
    if nullif(btrim(coalesce(s.email, '')), '') is null
      or nullif(btrim(coalesce(s.code_url, '')), '') is null
      or nullif(btrim(coalesce(s.playable_url, '')), '') is null
      or nullif(btrim(coalesce(s.description, '')), '') is null then
      v_unmatched := v_unmatched + 1;
      continue;
    end if;

    if s.hackclub_id is not null and btrim(s.hackclub_id) <> '' then
      select id into v_user from users where hackclub_id = btrim(s.hackclub_id);
    end if;

    if v_user is null and s.email is not null and btrim(s.email) <> '' then
      select count(*) into v_n from users where normalise_email(email) = normalise_email(s.email);
      if v_n = 1 then
        select id into v_user from users where normalise_email(email) = normalise_email(s.email);
      end if;
    end if;

    if v_user is null and s.slack_id is not null and btrim(s.slack_id) <> '' then
      select count(*) into v_n from users where slack_id = btrim(s.slack_id);
      if v_n = 1 then
        select id into v_user from users where slack_id = btrim(s.slack_id);
      end if;
    end if;

    if v_user is null and s.hackclub_id is not null and btrim(s.hackclub_id) <> '' then
      insert into users (hackclub_id, email, slack_id, display_name)
      values (
        btrim(s.hackclub_id),
        nullif(btrim(coalesce(s.email, '')), ''),
        nullif(btrim(coalesce(s.slack_id, '')), ''),
        nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
      )
      on conflict (hackclub_id) do update set
        email = coalesce(users.email, excluded.email),
        slack_id = coalesce(users.slack_id, excluded.slack_id),
        display_name = coalesce(users.display_name, excluded.display_name)
      returning id into v_user;
      if v_user is not null then
        v_created := v_created + 1;
        insert into galway_import_result values ('user', v_user);
      end if;
    end if;

    if v_user is null then
      v_unmatched := v_unmatched + 1;
      continue;
    end if;

    insert into submission_queue (
      user_id, hackatime_user_id, project_name, hackatime_projects, hardware,
      code_url, playable_url, description,
      first_name, last_name, email, github_username,
      birthday, address_line1, address_line2, city, state, country, zip,
      origin, galway_id, team_members, ai_used, screenshot_url,
      justifications, created_at
    ) values (
      v_user,
      '',
      left(coalesce(nullif(btrim(s.project_name), ''), 'Untitled project'), 200),
      '{}',
      false,
      s.code_url,
      s.playable_url,
      s.description,
      left(coalesce(nullif(btrim(s.first_name), ''), 'Unknown'), 100),
      left(coalesce(nullif(btrim(s.last_name), ''), 'Unknown'), 100),
      s.email,
      '',
      s.birthday,
      nullif(btrim(coalesce(s.address1, '')), ''),
      nullif(btrim(coalesce(s.address2, '')), ''),
      nullif(btrim(coalesce(s.city, '')), ''),
      nullif(btrim(coalesce(s.state, '')), ''),
      nullif(btrim(coalesce(s.country, '')), ''),
      nullif(btrim(coalesce(s.zip, '')), ''),
      'galway',
      s.galway_id,
      nullif(btrim(coalesce(s.team_members, '')), ''),
      s.ai_used,
      nullif(btrim(coalesce(s.screenshot_url, '')), ''),
      jsonb_build_object(
        'Justification - Additional Justification',
        case when s.ai_used then
          'Built in person at Expedition Galway. There is no Hackatime. The standard in-person allowance is 5 hours. It was halved to 2.5 hours because AI use was declared.'
        else
          'Built in person at Expedition Galway. There is no Hackatime. The standard in-person allowance is 5 hours.'
        end,
        'Justification - Alternate Tracking Method',
        'In-person attendance at Expedition Galway, PorterShed, Dec 5 and 6 2026'
      ),
      s.created_at
    )
    on conflict (galway_id) where galway_id is not null do nothing
    returning id into v_queue;

    if v_queue is null then
      v_already := v_already + 1;
    else
      v_imported := v_imported + 1;
      insert into galway_import_result values ('project', v_queue);
    end if;
  end loop;

  raise notice 'galway_projects_found %', v_found;
  raise notice 'galway_projects_imported %', v_imported;
  raise notice 'galway_projects_already %', v_already;
  raise notice 'galway_projects_unmatched %', v_unmatched;
  raise notice 'galway_users_created %', v_created;
end $$;

do $$
declare
  r record;
begin
  for r in select slot, user_id, note from galway_grant_result order by slot loop
    raise notice 'grant % %', r.slot, coalesce(r.user_id::text, r.note);
  end loop;
  for r in select kind, id from galway_import_result order by kind, id loop
    raise notice '% %', r.kind, r.id;
  end loop;
end $$;

commit;
