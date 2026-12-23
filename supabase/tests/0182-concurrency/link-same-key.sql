-- Clean-up check: account 2 sets up a business under the key of create-own.sql, with other names. Stays open, so the
-- refusal undoes it.
begin;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1829000-0000-4000-8000-000000000002","role":"authenticated"}',true) claims;
select public.pilot_setup_create_restaurant('f1829000-0000-4000-8000-0000000000ab','Race 0182 elsewhere','Other room','[]')->>'kind' made;
reset role;
select 'linked' answer;
