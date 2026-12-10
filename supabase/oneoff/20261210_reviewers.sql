-- One-off. Not a migration: scripts/dev/apply-repo-migrations.sh does not run this.
-- The migrate app publishes this psql output on unauthenticated /status, so
-- the script prints no emails, names, or other PII. Counts and uuids only.
--
-- Run only after 0052_pending_roles_and_admin_check.sql is on the database.
-- Through the Orchard migrate app (the image must contain this file):
--
--   MIGRATE_COMMAND=roles
--   MIGRATE_ARGS=-f supabase/oneoff/20261210_reviewers.sql
--   MIGRATE_RERUN=1
--
-- That psql invocation also applies deploy/postgrest/roles.sql, then this file.
-- One transaction. Idempotent. Does not grant admin and does not change
-- anyone except the two pending reviewer emails and the one checker id.
--
-- Sign-in matches users.hackclub_id, not email, and that id is unknown until
-- the first login. A missing account is stored in pending_roles (lowercase
-- email). The 0052 trigger copies it onto the user when the email is first
-- stored. An account that already has that email is updated in place.

\set ON_ERROR_STOP on
\set ECHO none
\set VERBOSITY terse

begin;

create temp table reviewer_grant_result (
  kind text not null,
  id uuid,
  role text,
  review_needs_check boolean,
  can_admin_check boolean,
  action text not null
) on commit drop;

do $$
declare
  -- The only user the review queue labels "Shadow" (guards.ts reviewerName).
  -- display_name is overwritten from Hack Club Auth, so the id is the match.
  v_checker uuid := 'b7226136-59a6-4680-8a4a-67434caa2953';
  v_ids uuid[];
  v_id uuid;
  v_role user_role;
  v_needs boolean;
  v_flag boolean;
  v_email text;
  v_want_check boolean;
  v_pending uuid;
  v_action text;
  v_n int;
begin
  if to_regclass('public.pending_roles') is null then
    raise exception 'migration 0052 is not applied';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'can_admin_check'
  ) then
    raise exception 'migration 0052 is not applied';
  end if;

  -- Checker flag. Does not change role. Does not touch any other id.
  select id, role, can_admin_check, review_needs_check
  into v_id, v_role, v_flag, v_needs
  from users
  where id = v_checker
  for update;

  if v_id is null then
    raise exception 'checker grant matched 0 users';
  end if;
  if v_role = 'participant' then
    raise exception 'checker grant found role %', v_role;
  end if;
  if v_role = 'admin' then
    v_action := 'unchanged_admin';
  elsif v_flag then
    v_action := 'already';
  else
    update users
    set can_admin_check = true
    where id = v_checker
      and role = 'reviewer'
      and role <> 'admin';
    if not found then
      raise exception 'checker grant updated 0 users';
    end if;
    v_flag := true;
    v_action := 'granted';
  end if;

  insert into reviewer_grant_result (kind, id, role, review_needs_check, can_admin_check, action)
  values ('checker', v_id, v_role::text, v_needs, v_flag, v_action);

  -- Two reviewer grants. The addresses stay in this block and never in a
  -- notice or a result row. Unexpected errors are re-raised as a sqlstate.
  for v_email, v_want_check in
    select g.email, g.needs
    from (values
      ('varung2235@gmail.com'::text, false),
      ('talk2ved11@gmail.com'::text, true)
    ) as g(email, needs)
  loop
    begin
      if v_email <> lower(btrim(v_email)) then
        raise exception 'reviewer grant email was not lowercase' using errcode = '22023';
      end if;

      select coalesce(array_agg(id order by id), '{}') into v_ids
      from users
      where lower(btrim(coalesce(email, ''))) = v_email;

      if coalesce(array_length(v_ids, 1), 0) > 1 then
        raise exception 'one reviewer grant matched % accounts', array_length(v_ids, 1);
      end if;

      if coalesce(array_length(v_ids, 1), 0) = 1 then
        select id, role, review_needs_check, can_admin_check
        into v_id, v_role, v_needs, v_flag
        from users
        where id = v_ids[1]
        for update;

        delete from pending_roles where email = v_email;

        if v_role = 'admin' then
          v_action := 'unchanged_admin';
        elsif v_role = 'reviewer' and v_needs is not distinct from v_want_check then
          v_action := 'already';
        else
          update users
          set role = 'reviewer',
              review_needs_check = v_want_check
          where id = v_id
            and role <> 'admin';
          if not found then
            raise exception 'reviewer grant updated 0 users';
          end if;
          v_role := 'reviewer';
          v_needs := v_want_check;
          v_action := 'granted';
        end if;

        insert into reviewer_grant_result (kind, id, role, review_needs_check, can_admin_check, action)
        values ('user', v_id, v_role::text, v_needs, v_flag, v_action);
      else
        insert into pending_roles (email, role, review_needs_check)
        values (v_email, 'reviewer', v_want_check)
        on conflict (email) do update
        set role = excluded.role,
            review_needs_check = excluded.review_needs_check
        where pending_roles.role is distinct from excluded.role
           or pending_roles.review_needs_check is distinct from excluded.review_needs_check;

        -- A signup that committed while this transaction ran.
        select coalesce(array_agg(id order by id), '{}') into v_ids
        from users
        where lower(btrim(coalesce(email, ''))) = v_email;

        if coalesce(array_length(v_ids, 1), 0) > 1 then
          raise exception 'one reviewer grant matched % accounts', array_length(v_ids, 1);
        elsif coalesce(array_length(v_ids, 1), 0) = 1 then
          select id, role, review_needs_check, can_admin_check
          into v_id, v_role, v_needs, v_flag
          from users
          where id = v_ids[1]
          for update;

          delete from pending_roles where email = v_email;

          if v_role = 'admin' then
            v_action := 'unchanged_admin';
          elsif v_role = 'reviewer' and v_needs is not distinct from v_want_check then
            v_action := 'already';
          else
            update users
            set role = 'reviewer',
                review_needs_check = v_want_check
            where id = v_id
              and role <> 'admin';
            v_role := 'reviewer';
            v_needs := v_want_check;
            v_action := 'granted';
          end if;

          insert into reviewer_grant_result (kind, id, role, review_needs_check, can_admin_check, action)
          values ('user', v_id, v_role::text, v_needs, v_flag, v_action);
        else
          select id, role, review_needs_check into v_pending, v_role, v_needs
          from pending_roles
          where email = v_email;

          if v_pending is null or v_role is distinct from 'reviewer' or v_needs is distinct from v_want_check then
            raise exception 'pending reviewer row was not stored';
          end if;

          insert into reviewer_grant_result (kind, id, role, review_needs_check, can_admin_check, action)
          values ('pending', v_pending, 'reviewer', v_want_check, false, 'pending');
        end if;
      end if;
    exception
      when others then
        -- Messages this block raises itself name a count or a sqlstate, never an address.
        if sqlstate in ('P0001', '22023') then
          raise;
        end if;
        raise exception 'reviewer grant failed (%)', sqlstate;
    end;
  end loop;

  select count(*) into v_n from reviewer_grant_result;
  if v_n <> 3 then
    raise exception 'expected 3 grant rows, got %', v_n;
  end if;

  if exists (
    select 1 from reviewer_grant_result
    where action = 'granted' and role = 'admin'
  ) then
    raise exception 'refusing to grant admin';
  end if;

  raise notice 'grant_rows %', v_n;
end $$;

\echo ---- reviewer grants ----
select kind, id, role, review_needs_check, can_admin_check, action
from reviewer_grant_result
order by kind, review_needs_check, action;

commit;
