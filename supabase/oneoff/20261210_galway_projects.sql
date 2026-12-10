-- One-off. Not a migration: scripts/dev/apply-repo-migrations.sh does not run this.
-- The migrate app publishes this psql output on unauthenticated /status, so
-- the script prints counts and uuids only. No names, emails, or project titles.
--
-- Run only after 0053_galway_reviews.sql is on the Expedition database.
-- Through the Orchard migrate app (the image contains this file):
--
--   MIGRATE_COMMAND=roles
--   MIGRATE_ARGS=-f supabase/oneoff/20261210_galway_projects.sql
--   MIGRATE_RERUN=1
--   GALWAY_DATABASE_URL=<Galway Postgres URL>
--
-- roles.sql runs first against Expedition. This file then reads Galway
-- public.submissions inside begin read only, \copy to a temp file, reconnects
-- to Expedition, \copy into galway_snapshot, deletes the temp file, and
-- imports. Every Galway status is included, including rejected: review
-- happens here. A second run skips galway_id values already imported.
-- No Airtable calls, and not the Unified YSWS base.
--
-- Uploaded screenshots (bytes in Galway, no screenshot URL) are stored in
-- public.files the same way the app stores an upload: bucket
-- submission-screenshots, path {user_id}/galway-{id}.{ext}, size matching
-- octet_length(bytes). The queue row's screenshot_path points at that file.

\set ON_ERROR_STOP on
\set ECHO none

\getenv galway_url GALWAY_DATABASE_URL
\getenv expedition_url DATABASE_URL
\if :{?galway_url}
\else
\echo galway_import_error missing_galway_database_url
do $$ begin raise exception 'galway_import_error missing_galway_database_url'; end $$;
\endif
\if :{?expedition_url}
\else
\echo galway_import_error missing_database_url
do $$ begin raise exception 'galway_import_error missing_database_url'; end $$;
\endif

\! rm -f /tmp/galway-import.csv
\set QUIET 1
\pset pager off
\connect :galway_url
begin read only;
\copy (SELECT id, hackclub_id, slack_id, email, first_name, last_name, project_name, code_url, playable_url, description, team_members, screenshot_url, birthday, address1, address2, city, state, country, zip, (nullif(btrim(coalesce(elevenlabs_use, '')), '') is not null), created_at, CASE WHEN nullif(btrim(coalesce(screenshot_url, '')), '') IS NOT NULL OR screenshot_bytes IS NULL OR octet_length(screenshot_bytes) = 0 OR octet_length(screenshot_bytes) > 5242880 THEN NULL ELSE encode(screenshot_bytes, 'base64') END, (nullif(btrim(coalesce(screenshot_url, '')), '') IS NULL AND screenshot_bytes IS NOT NULL AND octet_length(screenshot_bytes) > 0) FROM public.submissions ORDER BY id) TO '/tmp/galway-import.csv' WITH (FORMAT csv, HEADER true)
commit;

\connect :expedition_url
begin;

do $$ begin
  perform set_config('expedition.galway_import', '1', true);
end $$;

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

  select array_agg(id order by id) into v_ids
  from users
  where slack_id = v_amu_slack;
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
  created_at timestamptz not null,
  screenshot_b64 text,
  screenshot_bytes_present boolean not null
) on commit drop;

\copy galway_snapshot (galway_id, hackclub_id, slack_id, email, first_name, last_name, project_name, code_url, playable_url, description, team_members, screenshot_url, birthday, address1, address2, city, state, country, zip, ai_used, created_at, screenshot_b64, screenshot_bytes_present) FROM '/tmp/galway-import.csv' WITH (FORMAT csv, HEADER true)
\! rm -f /tmp/galway-import.csv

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
  v_stored int := 0;
  v_skipped int := 0;
  v_queue uuid;
  v_found int;
  v_bytes bytea;
  v_ext text;
  v_type text;
  v_shot text;
begin
  select count(*) into v_found from galway_snapshot;

  for s in select * from galway_snapshot order by galway_id loop
    v_user := null;
    v_bytes := null;
    v_ext := null;
    v_type := null;
    v_shot := null;
    v_queue := null;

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
      if v_user is not null
        and not exists (select 1 from galway_import_result where kind = 'user' and id = v_user)
        and exists (select 1 from users where id = v_user and created_at >= transaction_timestamp())
      then
        v_created := v_created + 1;
        insert into galway_import_result values ('user', v_user);
      end if;
    end if;

    if v_user is null then
      v_unmatched := v_unmatched + 1;
      continue;
    end if;

    if s.screenshot_bytes_present and nullif(btrim(coalesce(s.screenshot_url, '')), '') is null then
      if s.screenshot_b64 is null
        or octet_length(decode(s.screenshot_b64, 'base64')) = 0
        or octet_length(decode(s.screenshot_b64, 'base64')) > 5242880
      then
        v_skipped := v_skipped + 1;
      else
        v_bytes := decode(s.screenshot_b64, 'base64');
        if substring(v_bytes from 1 for 8) = decode('89504e470d0a1a0a', 'hex') then
          v_ext := 'png';
          v_type := 'image/png';
        elsif substring(v_bytes from 1 for 3) = decode('ffd8ff', 'hex') then
          v_ext := 'jpg';
          v_type := 'image/jpeg';
        elsif octet_length(v_bytes) >= 12
          and convert_from(substring(v_bytes from 1 for 4), 'UTF8') = 'RIFF'
          and convert_from(substring(v_bytes from 9 for 4), 'UTF8') = 'WEBP'
        then
          v_ext := 'webp';
          v_type := 'image/webp';
        elsif octet_length(v_bytes) >= 6
          and convert_from(substring(v_bytes from 1 for 6), 'UTF8') in ('GIF87a', 'GIF89a')
        then
          v_ext := 'gif';
          v_type := 'image/gif';
        else
          v_skipped := v_skipped + 1;
        end if;
        if v_type is not null then
          v_shot := v_user::text || '/galway-' || s.galway_id::text || '.' || v_ext;
          insert into public.files (bucket, path, content_type, size, bytes)
          values ('submission-screenshots', v_shot, v_type, octet_length(v_bytes), v_bytes)
          on conflict (bucket, path) do nothing;
        end if;
      end if;
    end if;

    insert into submission_queue (
      user_id, hackatime_user_id, project_name, hackatime_projects, hardware,
      code_url, playable_url, description,
      first_name, last_name, email, github_username,
      birthday, address_line1, address_line2, city, state, country, zip,
      origin, galway_id, team_members, ai_used, screenshot_url,
      screenshot_path, screenshot_type, screenshot_name,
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
      v_shot,
      v_type,
      case when v_ext is null then null else 'screenshot.' || v_ext end,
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
      if v_shot is not null then
        update submission_queue set
          screenshot_path = v_shot,
          screenshot_type = v_type,
          screenshot_name = 'screenshot.' || v_ext
        where galway_id = s.galway_id
          and origin = 'galway'
          and screenshot_path is null
          and screenshot_url is null;
        if found then
          v_stored := v_stored + 1;
        end if;
      end if;
    else
      v_imported := v_imported + 1;
      if v_shot is not null then
        v_stored := v_stored + 1;
      end if;
      insert into galway_import_result values ('project', v_queue);
    end if;
  end loop;

  raise notice 'galway_projects_found %', v_found;
  raise notice 'galway_projects_imported %', v_imported;
  raise notice 'galway_projects_already %', v_already;
  raise notice 'galway_projects_unmatched %', v_unmatched;
  raise notice 'galway_users_created %', v_created;
  raise notice 'galway_screenshots_stored %', v_stored;
  raise notice 'galway_screenshots_skipped %', v_skipped;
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
