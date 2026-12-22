-- Fraud checkers earn $0.30 per completed fraud check, paid in cash by an
-- organiser. Completed checks are counted from fraud_ticks (who ticked).
-- A settlement records how many of those checks have been marked paid, so
-- later checks stay owed until the next mark-paid.
--
-- Additive only: a new table. Nothing existing is altered or dropped.

create table if not exists fraud_check_settlements (
  id          uuid primary key default gen_random_uuid(),
  checker_id  uuid not null references users (id) on delete cascade,
  checks      integer not null check (checks > 0),
  usd         numeric(8, 2) not null check (usd > 0),
  paid_at     timestamptz not null default now(),
  paid_by     uuid references users (id) on delete set null
);

create index if not exists fraud_check_settlements_checker_idx
  on fraud_check_settlements (checker_id);

alter table fraud_check_settlements enable row level security;

-- Orchard may not have Supabase's anon/authenticated roles
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on fraud_check_settlements from %I', role_name);
    end if;
  end loop;
end $$;

comment on table fraud_check_settlements is
  'Cash paid to a fraud checker for completed fraud ticks, at $0.30 each.';

-- PostgREST on Orchard doesn't hear this (transaction pooler): restart it
-- after running this file so it can see the new table.
notify pgrst, 'reload schema';
