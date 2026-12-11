-- 0151 candidate M1 source contract.
--
-- Fixtures are inserted as the database owner, then every permission assertion
-- runs as anon or authenticated with a concrete JWT sub claim. This proves the
-- PostgreSQL grant/RLS boundary. A later O3 runtime step must still prove real
-- GoTrue-issued JWTs through PostgREST; SET ROLE alone is not Auth transport proof.
begin;

select plan(42);

-- Seven real auth.users fixture rows deliberately fire handle_new_user, so every
-- actor also receives the automatic legacy restaurant-owner membership. Candidate
-- permission must still come only from pilot_actor_grants.
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('10000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'pilot-a1@test.invalid', '{}', '{"restaurant_name":"Legacy A1"}', now(), now()),
  ('10000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'pilot-a1-cost@test.invalid', '{}', '{"restaurant_name":"Legacy A1 Cost"}', now(), now()),
  ('10000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'pilot-a2@test.invalid', '{}', '{"restaurant_name":"Legacy A2"}', now(), now()),
  ('10000000-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'pilot-b1@test.invalid', '{}', '{"restaurant_name":"Legacy B1"}', now(), now()),
  ('10000000-0000-0000-0000-000000000005', 'authenticated', 'authenticated', 'pilot-revoked@test.invalid', '{}', '{"restaurant_name":"Legacy Revoked"}', now(), now()),
  ('10000000-0000-0000-0000-000000000006', 'authenticated', 'authenticated', 'pilot-legacy-only@test.invalid', '{}', '{"restaurant_name":"Legacy Only"}', now(), now()),
  ('10000000-0000-0000-0000-000000000007', 'authenticated', 'authenticated', 'pilot-no-catalog@test.invalid', '{}', '{"restaurant_name":"Legacy No Catalog"}', now(), now());

insert into public.pilot_groups (id, name)
values ('20000000-0000-0000-0000-000000000001', 'Synthetic Group');

insert into public.pilot_businesses (id, group_id, name)
values
  ('21000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'Business A'),
  ('21000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'Business B');

insert into public.pilot_venues (id, business_id, name)
values
  ('22000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'Venue A1'),
  ('22000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', 'Venue A2'),
  ('22000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000002', 'Venue B1');

insert into public.pilot_actor_grants
  (id, user_id, business_id, venue_id, role, can_view_catalog, view_cost, granted_by, revoked_at, revoked_by)
values
  ('23000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'staff', true, false, '10000000-0000-0000-0000-000000000002', null, null),
  ('23000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'owner', true, true, '10000000-0000-0000-0000-000000000002', null, null),
  ('23000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000002', 'staff', true, false, '10000000-0000-0000-0000-000000000002', null, null),
  ('23000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000003', 'owner', true, true, '10000000-0000-0000-0000-000000000004', null, null),
  ('23000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000005', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'owner', true, true, '10000000-0000-0000-0000-000000000002', now(), '10000000-0000-0000-0000-000000000002'),
  ('23000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000007', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'staff', false, true, '10000000-0000-0000-0000-000000000002', null, null);

insert into public.pilot_producers (id, canonical_key, source_system, source_id, name, country_code)
values ('30000000-0000-0000-0000-000000000001', 'producer-one', 'synthetic', 'producer-1', 'Producer One', 'FR');

insert into public.pilot_wines (id, producer_id, canonical_key, source_system, source_id, name)
values ('31000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'producer-one/wine-one', 'synthetic', 'wine-1', 'Wine One');

insert into public.pilot_releases
  (id, wine_id, canonical_key, source_system, source_id, vintage_kind, vintage_year)
values
  ('32000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001', 'producer-one/wine-one/unknown', 'synthetic', 'release-unknown', 'unknown', null),
  ('32000000-0000-0000-0000-000000000002', '31000000-0000-0000-0000-000000000001', 'producer-one/wine-one/nv', 'synthetic', 'release-nv', 'non_vintage', null),
  ('32000000-0000-0000-0000-000000000003', '31000000-0000-0000-0000-000000000001', 'producer-one/wine-one/2019', 'synthetic', 'release-2019', 'year', 2019);

insert into public.pilot_packages
  (id, release_id, canonical_key, source_system, source_id, package_kind, volume_ml)
values
  ('33000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001', 'producer-one/wine-one/unknown/750', 'synthetic', 'unknown-750', 'bottle', 750),
  ('33000000-0000-0000-0000-000000000002', '32000000-0000-0000-0000-000000000002', 'producer-one/wine-one/nv/750', 'synthetic', 'nv-750', 'bottle', 750),
  ('33000000-0000-0000-0000-000000000003', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/375', 'synthetic', '2019-375', 'bottle', 375),
  ('33000000-0000-0000-0000-000000000004', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/750', 'synthetic', '2019-750', 'bottle', 750),
  ('33000000-0000-0000-0000-000000000005', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/1500', 'synthetic', '2019-1500', 'bottle', 1500),
  ('33000000-0000-0000-0000-000000000006', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/500', 'synthetic', '2019-500-future', 'bottle', 500),
  ('33000000-0000-0000-0000-000000000007', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/620', 'synthetic', '2019-620-expired', 'bottle', 620),
  ('33000000-0000-0000-0000-000000000008', '32000000-0000-0000-0000-000000000003', 'producer-one/wine-one/2019/640', 'synthetic', '2019-640-unapproved', 'bottle', 640);

insert into public.pilot_catalog_approvals
  (id, package_id, business_id, venue_id, source_system, source_ref, approved_by, effective_from, effective_to)
values
  ('34000000-0000-0000-0000-000000000001', '33000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 unknown 750', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000002', '33000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 NV 750', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000003', '33000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 2019 375', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000004', '33000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 2019 750', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000005', '33000000-0000-0000-0000-000000000005', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 2019 1500', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000006', '33000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000002', 'synthetic', 'A2 NV 750', '10000000-0000-0000-0000-000000000002', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000007', '33000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000003', 'synthetic', 'B1 2019 750', '10000000-0000-0000-0000-000000000004', current_date - 1, null),
  ('34000000-0000-0000-0000-000000000008', '33000000-0000-0000-0000-000000000006', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 future', '10000000-0000-0000-0000-000000000002', current_date + 30, null),
  ('34000000-0000-0000-0000-000000000009', '33000000-0000-0000-0000-000000000007', '21000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'synthetic', 'A1 expired', '10000000-0000-0000-0000-000000000002', current_date - 30, current_date - 1);

insert into public.pilot_approval_costs
  (approval_id, cost_minor, currency, recorded_by)
values
  ('34000000-0000-0000-0000-000000000004', 4250, 'USD', '10000000-0000-0000-0000-000000000002');

-- Structural containment.
select ok(
  (select count(*) = 10 from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in (
     'pilot_groups', 'pilot_businesses', 'pilot_venues', 'pilot_actor_grants',
     'pilot_producers', 'pilot_wines', 'pilot_releases', 'pilot_packages',
     'pilot_catalog_approvals', 'pilot_approval_costs') and c.relrowsecurity),
  'all ten pilot tables have RLS enabled'
);

select ok(
  (select bool_and(has_table_privilege('authenticated', format('public.%I', rel), 'select')
                   and not has_table_privilege('authenticated', format('public.%I', rel), 'insert')
                   and not has_table_privilege('authenticated', format('public.%I', rel), 'update')
                   and not has_table_privilege('authenticated', format('public.%I', rel), 'delete'))
   from unnest(array['pilot_groups','pilot_businesses','pilot_venues','pilot_actor_grants',
     'pilot_producers','pilot_wines','pilot_releases','pilot_packages',
     'pilot_catalog_approvals','pilot_approval_costs',
     'pilot_v1_approved_catalog','pilot_v1_approved_catalog_cost']) rel),
  'authenticated receives read-only privileges on every pilot relation'
);

select ok(
  (select bool_and(not has_table_privilege('anon', format('public.%I', rel), 'select'))
   from unnest(array['pilot_groups','pilot_businesses','pilot_venues','pilot_actor_grants',
     'pilot_producers','pilot_wines','pilot_releases','pilot_packages',
     'pilot_catalog_approvals','pilot_approval_costs',
     'pilot_v1_approved_catalog','pilot_v1_approved_catalog_cost']) rel),
  'anon has no pilot relation privileges'
);

select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'pilot\_%' escape '\' and p.prosecdef),
  0,
  'no pilot SECURITY DEFINER function exists'
);

select is(
  (select count(*)::int from pg_policies
   where schemaname = 'public' and tablename like 'pilot\_%' escape '\'
     and (coalesce(qual, '') ~ '(memberships|is_member|restaurants)'
       or coalesce(with_check, '') ~ '(memberships|is_member|restaurants)')),
  0,
  'pilot policies never reference legacy authority'
);

select ok(
  not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pilot_v1_approved_catalog'
      and column_name in ('cost_minor', 'currency', 'cost_basis')
  ),
  'ordinary approved catalog projection structurally contains no cost fields'
);

select ok(
  (select bool_and(reloptions @> array['security_invoker=true','security_barrier=true'])
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('pilot_v1_approved_catalog','pilot_v1_approved_catalog_cost')),
  'both V1 projections are security-invoker security-barrier views'
);

select throws_ok(
  $$insert into public.pilot_releases (wine_id, canonical_key, source_system, source_id, vintage_kind)
    values ('31000000-0000-0000-0000-000000000001', 'bad-year-null', 'synthetic', 'bad-year-null', 'year')$$,
  '23514', null, 'declared year requires vintage_year'
);

select throws_ok(
  $$insert into public.pilot_releases (wine_id, canonical_key, source_system, source_id, vintage_kind, vintage_year)
    values ('31000000-0000-0000-0000-000000000001', 'bad-nv-year', 'synthetic', 'bad-nv-year', 'non_vintage', 2019)$$,
  '23514', null, 'non-vintage cannot carry a declared year'
);

select throws_ok(
  $$insert into public.pilot_releases (wine_id, canonical_key, source_system, source_id, vintage_kind, vintage_year)
    values ('31000000-0000-0000-0000-000000000001', 'bad-unknown-year', 'synthetic', 'bad-unknown-year', 'unknown', 2019)$$,
  '23514', null, 'unknown vintage cannot carry a declared year'
);

select throws_ok(
  $$insert into public.pilot_releases (wine_id, canonical_key, source_system, source_id, vintage_kind)
    values ('31000000-0000-0000-0000-000000000001', 'other-source-unknown', 'other-source', 'duplicate-unknown', 'unknown')$$,
  '23505', null, 'unknown release identity cannot be duplicated under another source key'
);

select throws_ok(
  $$insert into public.pilot_packages (release_id, canonical_key, source_system, source_id, package_kind, volume_ml)
    values ('32000000-0000-0000-0000-000000000003', 'other-source-package-750', 'other-source', 'duplicate-750', 'bottle', 750)$$,
  '23505', null, 'same release/package kind/volume cannot be duplicated'
);

select throws_ok(
  $$insert into public.pilot_producers (canonical_key, source_system, source_id, name)
    values ('producer-one', 'other-source', 'producer-one-elsewhere', 'Producer One Alternate')$$,
  '23505', null, 'reviewed canonical key prevents a second producer identity from another source'
);

select throws_ok(
  $$insert into public.pilot_actor_grants
    (user_id,business_id,venue_id,role,granted_by)
    values ('10000000-0000-0000-0000-000000000001','21000000-0000-0000-0000-000000000001',
      '22000000-0000-0000-0000-000000000002','staff','10000000-0000-0000-0000-000000000002')$$,
  '23505', null, 'one actor cannot hold two active venue assignments in fixed-context S'
);

select throws_ok(
  $$insert into public.pilot_actor_grants
    (user_id,business_id,venue_id,role,granted_by)
    values ('10000000-0000-0000-0000-000000000006','21000000-0000-0000-0000-000000000002',
      '22000000-0000-0000-0000-000000000001','staff','10000000-0000-0000-0000-000000000002')$$,
  '23503', null, 'grant cannot pair venue A1 with business B'
);

select throws_ok(
  $$insert into public.pilot_catalog_approvals
    (package_id,business_id,venue_id,source_system,source_ref,approved_by)
    values ('33000000-0000-0000-0000-000000000008','21000000-0000-0000-0000-000000000002',
      '22000000-0000-0000-0000-000000000001','synthetic','mismatch',
      '10000000-0000-0000-0000-000000000002')$$,
  '23503', null, 'approval cannot pair venue A1 with business B'
);

-- Signed out has no relation privileges.
set local role anon;
select throws_ok(
  $$select * from public.pilot_v1_approved_catalog$$,
  '42501', null, 'signed-out actor cannot read approved catalog'
);
select throws_ok(
  $$select * from public.pilot_v1_approved_catalog_cost$$,
  '42501', null, 'signed-out actor cannot read cost projection'
);
reset role;

-- Authenticated role with no JWT sub fails closed.
set local role authenticated;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*)::int from public.pilot_v1_approved_catalog), 0,
  'authenticated role without a JWT subject sees no catalog');
reset role;

-- A1 staff: exact venue, catalog access, no cost.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
select is((select count(*)::int from public.pilot_v1_approved_catalog), 5,
  'A1 staff sees five current A1 approvals');
select is((select count(distinct venue_id)::int from public.pilot_v1_approved_catalog
  where venue_id = '22000000-0000-0000-0000-000000000001'), 1,
  'A1 staff sees only venue A1');
select results_eq(
  $$select distinct volume_ml from public.pilot_v1_approved_catalog order by volume_ml$$,
  $$values (375), (750), (1500)$$,
  '375, 750 and 1500 ml packages remain distinct'
);
select isnt(
  (select release_id from public.pilot_v1_approved_catalog where vintage_kind = 'unknown' limit 1),
  (select release_id from public.pilot_v1_approved_catalog where vintage_kind = 'non_vintage' limit 1),
  'unknown and non-vintage are distinct release identities'
);
select is((select count(*)::int from public.pilot_v1_approved_catalog_cost), 0,
  'A1 staff without view_cost sees no cost projection rows');
select is((select count(*)::int from public.pilot_approval_costs), 0,
  'A1 staff cannot bypass the projection by reading the cost base table');
select is((select count(*)::int from public.pilot_catalog_approvals
  where id in ('34000000-0000-0000-0000-000000000008','34000000-0000-0000-0000-000000000009')), 0,
  'future and expired approvals are denied by direct base-table RLS');
select is((select count(*)::int from public.pilot_packages
  where id in ('33000000-0000-0000-0000-000000000006','33000000-0000-0000-0000-000000000007')), 0,
  'packages reachable only through future or expired approvals are denied directly');
select is((select count(*)::int from public.pilot_actor_grants), 1,
  'A1 staff sees only their own candidate grant');
reset role;

-- A1 owner with explicit cost capability.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000002', true);
select results_eq(
  $$select cost_minor, currency from public.pilot_v1_approved_catalog_cost$$,
  $$values (4250::bigint, 'USD'::text)$$,
  'A1 owner with view_cost sees the exact A1 cost'
);
reset role;

-- A2 is the same business as A1 but a foreign venue.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000003', true);
select is((select count(*)::int from public.pilot_v1_approved_catalog), 1,
  'A2 staff sees only the single A2 approval');
select is((select count(*)::int from public.pilot_v1_approved_catalog
  where venue_id = '22000000-0000-0000-0000-000000000001'), 0,
  'A2 staff cannot read same-business venue A1');
select is((select count(*)::int from public.pilot_v1_approved_catalog_cost), 0,
  'A2 staff sees no A1 cost');
reset role;

-- B1 is a foreign business in the same group, with view_cost but no B1 cost row.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000004', true);
select is((select count(*)::int from public.pilot_v1_approved_catalog), 1,
  'B1 owner sees only the single B1 approval');
select is((select count(*)::int from public.pilot_v1_approved_catalog
  where business_id = '21000000-0000-0000-0000-000000000001'), 0,
  'B1 owner cannot read foreign business A');
select is((select count(*)::int from public.pilot_approval_costs), 0,
  'B1 view_cost does not reveal the A1 cost row');
select ok(
  (select count(*) = 1 from public.pilot_groups)
  and (select count(*) = 1 from public.pilot_businesses),
  'B1 sees its shared group and only its granted business'
);
reset role;

-- Revocation wins over role and both capabilities; the self grant remains visible
-- as audit evidence rather than disappearing.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000005', true);
select is((select count(*)::int from public.pilot_actor_grants), 1,
  'revoked actor can see their revoked grant row');
select ok(
  (select count(*) = 0 from public.pilot_v1_approved_catalog)
  and (select count(*) = 0 from public.pilot_v1_approved_catalog_cost)
  and (select count(*) = 0 from public.pilot_producers)
  and (select count(*) = 0 from public.pilot_wines)
  and (select count(*) = 0 from public.pilot_releases)
  and (select count(*) = 0 from public.pilot_packages)
  and (select count(*) = 0 from public.pilot_catalog_approvals)
  and (select count(*) = 0 from public.pilot_approval_costs),
  'revoked actor sees no catalog, identity, approval or cost rows'
);
reset role;

-- Legacy-only owner is a decisive negative control: the automatic legacy grant
-- exists, but every candidate surface remains empty.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000006', true);
select is((select count(*)::int from public.memberships
  where user_id = (select auth.uid())), 1,
  'legacy-only actor really has the automatic legacy owner membership');
select ok(
  (select count(*) = 0 from public.pilot_groups)
  and (select count(*) = 0 from public.pilot_businesses)
  and (select count(*) = 0 from public.pilot_venues)
  and (select count(*) = 0 from public.pilot_actor_grants)
  and (select count(*) = 0 from public.pilot_producers)
  and (select count(*) = 0 from public.pilot_wines)
  and (select count(*) = 0 from public.pilot_releases)
  and (select count(*) = 0 from public.pilot_packages)
  and (select count(*) = 0 from public.pilot_catalog_approvals)
  and (select count(*) = 0 from public.pilot_approval_costs)
  and (select count(*) = 0 from public.pilot_v1_approved_catalog)
  and (select count(*) = 0 from public.pilot_v1_approved_catalog_cost),
  'legacy owner membership confers no access to any candidate scope, catalog, identity, approval or cost relation'
);
reset role;

-- An explicit view_cost bit cannot bypass an explicit catalog denial.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000007', true);
select ok(
  (select count(*) = 0 from public.pilot_v1_approved_catalog)
  and (select count(*) = 0 from public.pilot_v1_approved_catalog_cost)
  and (select count(*) = 0 from public.pilot_approval_costs),
  'view_cost without can_view_catalog reveals neither catalog nor cost'
);

select throws_ok(
  $$insert into public.pilot_venues (business_id, name)
    values ('21000000-0000-0000-0000-000000000001', 'Client write')$$,
  '42501', null, 'authenticated actors cannot write pilot scope tables directly'
);
reset role;

select * from finish();
rollback;
