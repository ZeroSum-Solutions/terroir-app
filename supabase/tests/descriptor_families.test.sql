-- The seeded descriptor vocabulary, read by the service role, against the family list the UI groups by.
-- Moved from the retired live vitest suite src/domains/notes/descriptor-families.test.ts.
-- pg_temp.ui_families() mirrors DESCRIPTOR_FAMILIES in src/domains/notes/descriptor-families.ts;
-- src/domains/notes/descriptor-families.unit.test.ts reads it from this file and fails when the two drift.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(5);

create function pg_temp.ui_families() returns text[] language sql immutable as $$ select array['fruit','floral','herbal','oak','earth','spice','fault'] $$;

set local role service_role;
select ok((select count(*) from public.descriptors) > 0, 'descriptors: a vocabulary is seeded at all');
select is((select coalesce(string_agg(slug||' -> '||family, ', ' order by slug), '') from public.descriptors where family <> all (pg_temp.ui_families())), '',
 'descriptors: every descriptor has a family the UI knows how to group');
select is((select coalesce(string_agg(f, ', ' order by f), '') from unnest(pg_temp.ui_families()) f where not exists (select 1 from public.descriptors d where d.family = f)), '',
 'descriptors: every family the UI declares is used, so no group is dead');
select is((select count(distinct label) from public.descriptors), (select count(*) from public.descriptors), 'descriptors: every slug has a distinct label');
select is((select count(distinct sort) from public.descriptors), (select count(*) from public.descriptors), 'descriptors: every descriptor has a distinct sort, so the order is deterministic');
reset role;

select * from finish();
