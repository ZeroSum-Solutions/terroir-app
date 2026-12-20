-- What the reference-profile reads (src/domains/wine-profile/resolve-reference-profile.ts and the roster
-- read in src/lib/team/restaurant-member-names.ts) return when the service role runs them. Fixture rows
-- are written as postgres; every read runs as service_role.
-- Moved from the retired live vitest suite src/domains/wine-profile/resolve-reference-profile.db.test.ts.
-- The selection rules and the override author naming are covered by resolve-reference-profile.unit.test.ts;
-- the auth admin user lookup itself is an auth service call and has no SQL equivalent.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(8);

-- Ids: f7a40000 restaurants (1 home, 2 outsider), f7a41000 users (1 member, 2 outsider), f7a43000 canonical wines (1 target, 2 neighbour).
create function pg_temp.id(kind text, i integer) returns uuid language sql immutable as $$
 select (case kind when 'restaurant' then 'f7a40000' when 'user' then 'f7a41000' when 'canonical' then 'f7a43000'
  end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;

insert into auth.users (id, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
 (pg_temp.id('user',1), 'authenticated', 'authenticated', '{}', '{"full_name":"Cellar Lead"}', now(), now()),
 (pg_temp.id('user',2), 'authenticated', 'authenticated', '{}', '{"full_name":"Outside Lead"}', now(), now());
insert into public.restaurants (id, name) values (pg_temp.id('restaurant',1), 'Reference Home'), (pg_temp.id('restaurant',2), 'Reference Outsider');
insert into public.memberships (user_id, restaurant_id, role) values
 (pg_temp.id('user',1), pg_temp.id('restaurant',1), 'owner'), (pg_temp.id('user',2), pg_temp.id('restaurant',2), 'owner');
insert into public.canonical_wines (id, producer, cuvee) values
 (pg_temp.id('canonical',1), 'Reference Estate', 'Target Cuvee'), (pg_temp.id('canonical',2), 'Reference Estate', 'Neighbour Cuvee');
insert into public.wine_reference_notes (canonical_wine_id, vintage, source_kind, source_name, source_url, fetched_at, body, score, score_scale, drink_window_start, drink_window_end) values
 (pg_temp.id('canonical',1), 2019, 'producer', 'Reference Estate Sheet', 'https://example.test/2019.pdf', '2026-08-14T00:00:00Z', 'The 2019, tight now.', 93, 100, 2023, 2033),
 -- Same wine, wrong vintage.
 (pg_temp.id('canonical',1), 2015, 'retailer', 'A Shop', 'https://example.test/2015', '2026-08-14T00:00:00Z', 'The 2015, drinking now.', 88, 100, 2017, 2024),
 -- Right vintage, wrong wine.
 (pg_temp.id('canonical',2), 2019, 'retailer', 'Another Shop', 'https://example.test/neighbour', '2026-08-14T00:00:00Z', 'A different cuvee entirely.', 99, 100, 2020, 2040);

set local role service_role;
select is((select count(*)::int from public.wine_reference_notes where canonical_wine_id in (pg_temp.id('canonical',1), pg_temp.id('canonical',2))), 3,
 'reference fixture: the wrong-vintage and wrong-wine rows are present to be refused');
-- The note read: canonical_wine_id and vintage filters.
select results_eq(
 $$select vintage, source_kind, source_name, source_url, body, score, score_scale, drink_window_start, drink_window_end
   from public.wine_reference_notes where canonical_wine_id = pg_temp.id('canonical',1) and vintage = 2019$$,
 $$values (2019, 'producer'::text, 'Reference Estate Sheet'::text, 'https://example.test/2019.pdf'::text, 'The 2019, tight now.'::text, 93::numeric, 100::smallint, 2023, 2033)$$,
 'reference note read: only this wine''s own vintage comes back, with its score, scale, window and source url');
select is((select fetched_at from public.wine_reference_notes where canonical_wine_id = pg_temp.id('canonical',1) and vintage = 2019),
 '2026-08-14T00:00:00Z'::timestamptz, 'reference note read: the fetch time is kept');
select is((select count(*)::int from public.wine_reference_notes where canonical_wine_id = pg_temp.id('canonical',1) and vintage = 2021), 0,
 'reference note read: a vintage nobody published on reads nothing');
-- The roster read in front of the name lookup: memberships.user_id by restaurant.
select results_eq($$select user_id from public.memberships where restaurant_id = pg_temp.id('restaurant',1)$$, $$values (pg_temp.id('user',1))$$,
 'reference roster read: the home roster holds the member');
select is((select count(*)::int from public.memberships where restaurant_id = pg_temp.id('restaurant',1) and user_id = pg_temp.id('user',2)), 0,
 'reference roster read: the outsider is not on the home roster, so their name is never looked up');
reset role;
select throws_ok($$insert into public.wine_reference_notes (canonical_wine_id, vintage, source_kind, source_name, source_url, fetched_at, score)
  values (pg_temp.id('canonical',1), 2020, 'producer', 'Scaleless Sheet', 'https://example.test/x', now(), 90)$$, '23514', null,
 'reference notes: a score without a scale is refused, so a read never meets one');
select throws_ok($$insert into public.wine_reference_notes (canonical_wine_id, vintage, source_kind, source_name, source_url, fetched_at)
  values (pg_temp.id('canonical',1), 2019, 'producer', 'Reference Estate Sheet', 'https://example.test/again', now())$$, '23505', null,
 'reference notes: one row per wine, vintage and source, so the read never returns a duplicate');

select * from finish();
