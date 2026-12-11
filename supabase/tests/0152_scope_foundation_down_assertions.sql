-- Transactional rehearsal of the exact 0152 down migration. The current chain
-- includes 0153, so remove that dependent layer first inside the same rollback.
BEGIN;

GRANT scope_authorizer TO CURRENT_USER
  WITH SET FALSE, INHERIT TRUE, ADMIN FALSE
  GRANTED BY CURRENT_USER;
CREATE TEMP TABLE expected_0152_public_create_acl ON COMMIT DROP AS
SELECT role_name, is_grantable FROM scope_internal.pre_0152_public_create_acl;
REVOKE scope_authorizer FROM CURRENT_USER
  GRANTED BY CURRENT_USER
  RESTRICT;

SELECT plan(20);

SELECT ok(
  (SELECT NOT rolsuper AND rolcreaterole
   FROM pg_catalog.pg_roles
   WHERE rolname = CURRENT_USER)
  AND NOT pg_catalog.pg_has_role(CURRENT_USER, 'scope_authorizer', 'SET')
  AND NOT pg_catalog.pg_has_role(CURRENT_USER, 'scope_authorizer', 'USAGE'),
  'pre-down executor is non-superuser CREATEROLE without SET or inherited scope-authorizer privileges'
);

\ir ../migrations/down/0153_stock_ledger.down.sql
\ir ../migrations/down/0152_scope_foundation.down.sql

SELECT is(pg_catalog.to_regnamespace('scope_internal'), NULL::oid,
  'down removes private helper schema');
SELECT is(pg_catalog.to_regrole('scope_authorizer'), NULL::regrole,
  'down removes dedicated helper role');
SELECT is(
  (SELECT count(*)::integer
   FROM pg_catalog.pg_class c
   JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants')),
  0, 'down removes all seven foundation relations'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('pilot_groups','pilot_businesses','pilot_venues','pilot_actor_grants',
       'pilot_producers','pilot_wines','pilot_releases','pilot_packages',
       'pilot_catalog_approvals','pilot_approval_costs')),
  10, 'down restores all ten post-0151 pilot policies'
);
SELECT ok(
  (SELECT confrelid = 'public.pilot_venues'::regclass
   FROM pg_catalog.pg_constraint
   WHERE conname = 'pilot_catalog_approvals_venue_business_fk'),
  'down restores pilot approval scope FK to pilot venues'
);
SELECT ok(
  (SELECT bool_and(reloptions @> ARRAY['security_invoker=true','security_barrier=true'])
   FROM pg_catalog.pg_class c
   JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('pilot_v1_approved_catalog','pilot_v1_approved_catalog_cost')),
  'down restores both security-invoker pilot views'
);
SELECT is(
  (SELECT count(*)::integer
   FROM (VALUES
     ('pilot_groups'),('pilot_businesses'),('pilot_venues'),('pilot_actor_grants'),
     ('pilot_producers'),('pilot_wines'),('pilot_releases'),('pilot_packages'),
     ('pilot_catalog_approvals'),('pilot_approval_costs'),
     ('pilot_v1_approved_catalog'),('pilot_v1_approved_catalog_cost')
   ) relation(rel)
   WHERE has_table_privilege('authenticated', format('public.%I', rel), 'select')),
  12, 'down restores authenticated reads on exact post-0151 pilot surfaces'
);
SELECT is(
  (SELECT count(*)::integer
   FROM (VALUES
     ('pilot_groups'),('pilot_businesses'),('pilot_venues'),('pilot_actor_grants'),
     ('pilot_producers'),('pilot_wines'),('pilot_releases'),('pilot_packages'),
     ('pilot_catalog_approvals'),('pilot_approval_costs')
   ) relation(rel)
   WHERE has_table_privilege('service_role', format('public.%I', rel), 'select')
     AND has_table_privilege('service_role', format('public.%I', rel), 'insert')
     AND has_table_privilege('service_role', format('public.%I', rel), 'update')
     AND has_table_privilege('service_role', format('public.%I', rel), 'delete')),
  10, 'down restores service-role DML on post-0151 pilot tables'
);
SELECT ok(
  has_table_privilege('service_role', 'public.pilot_v1_approved_catalog', 'select')
  AND has_table_privilege('service_role', 'public.pilot_v1_approved_catalog_cost', 'select'),
  'down restores service-role reads on both post-0151 views'
);
SELECT is(
  (SELECT array_agg(role_name || ':' || is_grantable::text ORDER BY role_name)
   FROM expected_0152_public_create_acl),
  (SELECT array_agg(candidate.role_name || ':' || acl.is_grantable::text ORDER BY candidate.role_name)
   FROM (VALUES
     ('PUBLIC'::text, 0::oid),
     ('anon'::text, pg_catalog.to_regrole('anon')::oid),
     ('authenticated'::text, pg_catalog.to_regrole('authenticated')::oid),
     ('service_role'::text, pg_catalog.to_regrole('service_role')::oid)
   ) AS candidate(role_name, role_oid)
   JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
   CROSS JOIN LATERAL pg_catalog.aclexplode(
     COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
   ) acl
   WHERE acl.grantee = candidate.role_oid
     AND acl.privilege_type = 'CREATE'),
  'down restores the exact captured public-schema CREATE ACL subset'
);
SELECT has_table('public', 'pilot_groups', 'down retains pilot groups');
SELECT has_table('public', 'pilot_businesses', 'down retains pilot businesses');
SELECT has_table('public', 'pilot_venues', 'down retains pilot venues');
SELECT has_table('public', 'pilot_actor_grants', 'down retains pilot actor grants');
SELECT has_table('public', 'pilot_producers', 'down retains pilot producers');
SELECT has_table('public', 'pilot_wines', 'down retains pilot wines');
SELECT has_table('public', 'pilot_releases', 'down retains pilot releases');
SELECT has_table('public', 'pilot_packages', 'down retains pilot packages');
SELECT has_table('public', 'pilot_catalog_approvals', 'down retains pilot approvals');

SELECT * FROM finish();
ROLLBACK;
