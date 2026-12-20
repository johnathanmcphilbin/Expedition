-- A reviewer can be allowed to tick a submission as fraud-checked without
-- becoming an admin. Admins can do it without the flag. The tick still does
-- not hold an approval back.
--
-- Additive: one column, default false, so nobody gains the permission until
-- it is set on their row.

alter table users add column if not exists can_fraud_check boolean not null default false;

comment on column users.can_fraud_check is
  'Reviewer may give or remove a fraud tick. Not an admin. Admins can do this without the flag. A participant with the column set still cannot.';

notify pgrst, 'reload schema';
