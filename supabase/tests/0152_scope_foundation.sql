-- Live pgTAP contract for canonical scope foundation and pilot read cutover.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;

SELECT plan(82);
\ir fixtures/0152_scope_foundation.sql

SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r'
     AND c.relname IN ('actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants')),
  7, 'all seven canonical foundation tables exist'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relrowsecurity
     AND c.relname IN ('actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants')),
  7, 'all canonical foundation tables enable RLS'
);
SELECT ok(
  (SELECT bool_and(has_table_privilege('authenticated', format('public.%I', rel), 'select')
                   AND NOT has_table_privilege('authenticated', format('public.%I', rel), 'insert')
                   AND NOT has_table_privilege('authenticated', format('public.%I', rel), 'update')
                   AND NOT has_table_privilege('authenticated', format('public.%I', rel), 'delete'))
   FROM unnest(ARRAY['actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants']) rel),
  'authenticated has read-only canonical table grants'
);
SELECT ok(
  (SELECT bool_and(NOT has_table_privilege('anon', format('public.%I', rel), 'select'))
   FROM unnest(ARRAY['actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants']) rel),
  'anon has no canonical table reads'
);
SELECT ok(
  (SELECT bool_and(NOT has_table_privilege('service_role', format('public.%I', rel), 'select'))
   FROM unnest(ARRAY['actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants']) rel),
  'service_role has no canonical table reads'
);
SELECT is(
  (SELECT count(*)::integer
   FROM pg_catalog.pg_class c
   JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants')
     AND c.relowner = 'postgres'::regrole),
  7, 'postgres owns all seven canonical foundation tables'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(c.relacl, pg_catalog.acldefault('r'::"char", c.relowner))
    ) acl
    WHERE n.nspname = 'public'
      AND c.relname IN ('actors','tenants','operating_groups','businesses','personal_contexts','venues','scope_grants')
      AND acl.grantee = 0
  ),
  'PUBLIC has no effective canonical relation privilege'
);
SELECT ok(
  (SELECT rolbypassrls AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT rolreplication AND NOT rolcanlogin
   FROM pg_catalog.pg_roles WHERE rolname = 'scope_authorizer'),
  'scope_authorizer has only NOLOGIN BYPASSRLS among powerful attributes'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_auth_members m
   WHERE m.roleid = 'scope_authorizer'::regrole),
  1, 'scope_authorizer retains exactly one incoming creator membership'
);
SELECT is(
  (SELECT count(*)::integer
   FROM pg_catalog.pg_auth_members m
   JOIN pg_catalog.pg_roles member_role ON member_role.oid = m.member
   JOIN pg_catalog.pg_roles grantor_role ON grantor_role.oid = m.grantor
   WHERE m.roleid = 'scope_authorizer'::regrole
     AND member_role.oid = CURRENT_USER::regrole
     AND grantor_role.rolsuper
     AND grantor_role.oid <> member_role.oid
     AND m.admin_option
     AND NOT m.inherit_option
     AND NOT m.set_option),
  1, 'creator membership is bootstrap-granted ADMIN without SET or INHERIT'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_auth_members m
   WHERE m.roleid = 'scope_authorizer'::regrole
     AND (m.set_option OR m.inherit_option)),
  0, 'scope_authorizer has no incoming SET or INHERIT membership'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members m
    WHERE m.member = 'scope_authorizer'::regrole
  )
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles member_role ON member_role.oid = m.member
    WHERE m.roleid = 'scope_authorizer'::regrole
      AND member_role.rolname IN ('anon', 'authenticated', 'service_role')
  ),
  'scope_authorizer has no outgoing or application-role memberships'
);
SELECT ok(
  NOT pg_catalog.pg_has_role(CURRENT_USER, 'scope_authorizer', 'SET')
  AND NOT pg_catalog.pg_has_role('anon', 'scope_authorizer', 'SET')
  AND NOT pg_catalog.pg_has_role('authenticated', 'scope_authorizer', 'SET')
  AND NOT pg_catalog.pg_has_role('service_role', 'scope_authorizer', 'SET'),
  'migration executor and application roles cannot SET ROLE scope_authorizer'
);
SELECT ok(
  (SELECT nspowner = 'scope_authorizer'::regrole
   FROM pg_catalog.pg_namespace WHERE nspname = 'scope_internal')
  AND has_schema_privilege('scope_authorizer', 'scope_internal', 'create')
  AND NOT has_schema_privilege('scope_authorizer', 'public', 'create'),
  'scope_authorizer owns and can create only in its internal schema');
SELECT is(
  (SELECT count(*)::integer
   FROM (VALUES ('actors'),('tenants'),('businesses'),('personal_contexts'),('venues'),('scope_grants')) allowed(rel)
   WHERE has_table_privilege('scope_authorizer', format('public.%I', rel), 'select')
     AND NOT has_table_privilege('scope_authorizer', format('public.%I', rel), 'insert')
     AND NOT has_table_privilege('scope_authorizer', format('public.%I', rel), 'update')
     AND NOT has_table_privilege('scope_authorizer', format('public.%I', rel), 'delete')),
  6, 'scope_authorizer has read-only access to exactly its six helper relations'
);
SELECT ok(NOT has_table_privilege('scope_authorizer', 'public.operating_groups', 'select'),
  'scope_authorizer cannot read operating groups');
SELECT is(
  (SELECT count(*)::integer
   FROM information_schema.role_table_grants
   WHERE grantee = 'scope_authorizer'),
  6, 'scope_authorizer has exactly six explicit relation grants'
);
SELECT ok(
  has_schema_privilege('authenticated', 'scope_internal', 'usage')
  AND NOT has_schema_privilege('authenticated', 'scope_internal', 'create')
  AND NOT has_schema_privilege('anon', 'scope_internal', 'usage')
  AND NOT has_schema_privilege('anon', 'scope_internal', 'create')
  AND NOT has_schema_privilege('service_role', 'scope_internal', 'usage')
  AND NOT has_schema_privilege('service_role', 'scope_internal', 'create'),
  'private helper schema is exposed only for authenticated execution'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'scope_internal'
     AND p.proname IN ('current_actor_id','scope_visible','scope_capability')
     AND p.prosecdef
     AND p.proowner = 'scope_authorizer'::regrole
     AND p.proconfig @> ARRAY['search_path=""'] AND p.proconfig <@ ARRAY['search_path=""','plan_cache_mode=force_generic_plan']),
  3, 'three public-callable helpers are definer-owned with empty search path'
);
SELECT ok(
  has_function_privilege('authenticated', 'scope_internal.current_actor_id()', 'execute')
  AND has_function_privilege('authenticated', 'scope_internal.scope_visible(uuid,uuid)', 'execute')
  AND has_function_privilege('authenticated', 'scope_internal.scope_capability(uuid,uuid,text)', 'execute'),
  'authenticated can execute only the three intended helpers'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'scope_internal.assert_tenant_subtype()', 'execute')
  AND NOT has_function_privilege('authenticated', 'scope_internal.assert_personal_grant_owner()', 'execute')
  AND NOT has_function_privilege('authenticated', 'scope_internal.reject_foundation_identity_mutation()', 'execute'),
  'authenticated cannot execute integrity helpers'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_indexes
   WHERE schemaname = 'public' AND indexname IN (
     'businesses_group_idx','personal_contexts_owner_idx','venues_business_name_idx',
     'scope_grants_actor_idx','scope_grants_tenant_idx','scope_grants_venue_tenant_idx',
     'scope_grants_granted_by_idx','scope_grants_revoked_by_idx',
     'scope_grants_active_business_all_uq','scope_grants_active_venue_uq','scope_grants_active_personal_uq')),
  11, 'all named FK, lookup and active-scope indexes exist'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_trigger
   WHERE NOT tgisinternal AND tgname IN (
     'tenants_subtype_integrity_ct','businesses_subtype_integrity_ct','personal_contexts_subtype_integrity_ct')),
  3, 'all three deferred subtype triggers exist'
);
SELECT ok(
  (SELECT bool_and(t.tgdeferrable AND t.tginitdeferred)
   FROM pg_catalog.pg_trigger t
   WHERE NOT t.tgisinternal AND t.tgname IN (
     'tenants_subtype_integrity_ct','businesses_subtype_integrity_ct','personal_contexts_subtype_integrity_ct')),
  'subtype triggers are initially deferred'
);
-- Scope for the next three: tenants tied to the fixture (its operating group, its auth users' actors, its tenant ids), all
-- inserted by this transaction, so other runs' committed tenants never count while one a trigger added for the fixture would.
-- Proves the fixture holds exactly three tenants, each with its subtype row past the deferred subtype triggers.
SELECT is((SELECT count(*)::integer FROM public.tenants t
  WHERE (t.id IN ('14000000-0000-0000-0000-000000000001','14000000-0000-0000-0000-000000000002','14000000-0000-0000-0000-000000000003')
    OR t.id IN (SELECT id FROM public.businesses WHERE group_id = '13000000-0000-0000-0000-000000000001')
    OR t.id IN (SELECT id FROM public.personal_contexts WHERE owner_actor_id IN (SELECT id FROM public.actors WHERE auth_user_id IN ('11000000-0000-0000-0000-000000000001','11000000-0000-0000-0000-000000000002','11000000-0000-0000-0000-000000000003','11000000-0000-0000-0000-000000000004','11000000-0000-0000-0000-000000000005','11000000-0000-0000-0000-000000000006','11000000-0000-0000-0000-000000000007'))))
  AND (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = t.id)
    OR EXISTS (SELECT 1 FROM public.personal_contexts p WHERE p.id = t.id))), 3, 'fixture has three complete tenants');
-- Proves the fixture's operating group holds exactly two businesses.
SELECT is((SELECT count(*)::integer FROM public.businesses WHERE group_id = '13000000-0000-0000-0000-000000000001'), 2, 'fixture has two businesses');
-- Proves the fixture's auth users own exactly one personal context.
SELECT is((SELECT count(*)::integer FROM public.personal_contexts WHERE owner_actor_id IN (SELECT id FROM public.actors WHERE auth_user_id IN ('11000000-0000-0000-0000-000000000001','11000000-0000-0000-0000-000000000002','11000000-0000-0000-0000-000000000003','11000000-0000-0000-0000-000000000004','11000000-0000-0000-0000-000000000005','11000000-0000-0000-0000-000000000006','11000000-0000-0000-0000-000000000007'))), 1, 'fixture has one personal context');
SELECT is(
  (SELECT count(*)::integer FROM public.scope_grants
   WHERE actor_id = '12000000-0000-0000-0000-000000000001'),
  3, 'one actor can retain personal and multiple business histories'
);

SELECT throws_ok(
  $$DO $do$ BEGIN
      INSERT INTO public.tenants (id,kind,name) VALUES ('19000000-0000-0000-0000-000000000001','business','Missing Subtype');
      SET CONSTRAINTS ALL IMMEDIATE;
    END $do$;$$,
  '23514', 'tenant_subtype_incomplete', 'business tenant without subtype fails at constraint boundary'
);
SET CONSTRAINTS ALL DEFERRED;
SELECT throws_ok(
  $$INSERT INTO public.personal_contexts (id,owner_actor_id)
    VALUES ('14000000-0000-0000-0000-000000000001','12000000-0000-0000-0000-000000000001')$$,
  '23503', NULL, 'business tenant cannot take a personal subtype'
);
SELECT throws_ok(
  $$DO $do$ BEGIN
      DELETE FROM public.businesses WHERE id='14000000-0000-0000-0000-000000000001';
      SET CONSTRAINTS ALL IMMEDIATE;
    END $do$;$$,
  '23503', NULL, 'referenced business subtype cannot be deleted'
);
SET CONSTRAINTS ALL DEFERRED;
SELECT throws_ok(
  $$UPDATE public.tenants SET kind='personal' WHERE id='14000000-0000-0000-0000-000000000001'$$,
  '55000', 'tenant_identity_immutable', 'tenant kind is immutable'
);
SELECT throws_ok(
  $$UPDATE public.personal_contexts SET owner_actor_id='12000000-0000-0000-0000-000000000002'
    WHERE id='14000000-0000-0000-0000-000000000003'$$,
  '55000', 'personal_context_identity_immutable', 'personal owner is immutable'
);
SELECT throws_ok(
  $$UPDATE public.venues SET business_id='14000000-0000-0000-0000-000000000002'
    WHERE id='15000000-0000-0000-0000-000000000001'$$,
  '55000', 'venue_identity_immutable', 'venue cannot move businesses'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET actor_id='12000000-0000-0000-0000-000000000002'
    WHERE id='16000000-0000-0000-0000-000000000001'$$,
  '55000', 'scope_grant_identity_immutable', 'grant attribution is immutable'
);
SELECT throws_ok(
  $$INSERT INTO public.scope_grants
      (actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
    VALUES ('12000000-0000-0000-0000-000000000002','14000000-0000-0000-0000-000000000003',
      'personal','personal','owner','12000000-0000-0000-0000-000000000001')$$,
  '23514', 'personal_grant_owner_only', 'nonowner cannot receive personal grant'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET can_view_catalog=true
    WHERE id='16000000-0000-0000-0000-000000000004'$$,
  '23514', 'personal_grant_owner_only', 'personal grant cannot receive commercial catalog capability'
);
SELECT throws_ok(
  $$INSERT INTO public.scope_grants
      (actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,granted_by_actor_id)
    VALUES ('12000000-0000-0000-0000-000000000006','14000000-0000-0000-0000-000000000002',
      'business','venue','15000000-0000-0000-0000-000000000001','staff','12000000-0000-0000-0000-000000000003')$$,
  '23503', NULL, 'venue and business mismatch is rejected'
);
SELECT throws_ok(
  $$INSERT INTO public.scope_grants
      (actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
    VALUES ('12000000-0000-0000-0000-000000000002','14000000-0000-0000-0000-000000000001',
      'business','business_all','staff','12000000-0000-0000-0000-000000000002')$$,
  '23505', NULL, 'duplicate active business-wide grant is rejected'
);
SELECT throws_ok(
  $$INSERT INTO public.scope_grants
      (actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,granted_by_actor_id)
    VALUES ('12000000-0000-0000-0000-000000000001','14000000-0000-0000-0000-000000000001',
      'business','venue','15000000-0000-0000-0000-000000000001','staff','12000000-0000-0000-0000-000000000002')$$,
  '23505', NULL, 'duplicate active venue grant is rejected'
);
SELECT throws_ok(
  $$INSERT INTO public.scope_grants
      (actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
    VALUES ('12000000-0000-0000-0000-000000000001','14000000-0000-0000-0000-000000000003',
      'personal','personal','owner','12000000-0000-0000-0000-000000000001')$$,
  '23505', NULL, 'duplicate active personal grant is rejected'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET revoked_at=now()
    WHERE id='16000000-0000-0000-0000-000000000001'$$,
  '23514', NULL, 'revocation actor and time must be paired'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET revoked_at=granted_at-interval '1 second',
      revoked_by_actor_id='12000000-0000-0000-0000-000000000002'
    WHERE id='16000000-0000-0000-0000-000000000001'$$,
  '23514', NULL, 'revocation cannot predate grant'
);

SELECT throws_ok(
  $$UPDATE public.scope_grants SET revoked_at=NULL, revoked_by_actor_id=NULL
    WHERE id='16000000-0000-0000-0000-000000000007'$$,
  '55000', 'scope_grant_revocation_immutable', 'revoked grant cannot be reactivated'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET revoked_at=revoked_at+interval '1 second'
    WHERE id='16000000-0000-0000-0000-000000000007'$$,
  '55000', 'scope_grant_revocation_immutable', 'revocation time cannot be rewritten'
);
SELECT throws_ok(
  $$UPDATE public.scope_grants SET revoked_by_actor_id='12000000-0000-0000-0000-000000000002'
    WHERE id='16000000-0000-0000-0000-000000000007'$$,
  '55000', 'scope_grant_revocation_immutable', 'revocation actor cannot be rewritten'
);
SELECT lives_ok(
  $$UPDATE public.scope_grants SET revoked_at=revoked_at, revoked_by_actor_id=revoked_by_actor_id
    WHERE id='16000000-0000-0000-0000-000000000007'$$,
  'unchanged revocation evidence remains valid'
);

-- Signed out.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(scope_internal.current_actor_id(), NULL::uuid, 'signed-out request has no actor');
SELECT is((SELECT count(*)::integer FROM public.tenants), 0, 'signed-out request sees no tenants');
RESET ROLE;

-- Actor A has exact Venue A1 plus its private personal context; revoked B history does not grant access.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000001', true);
SELECT is(scope_internal.current_actor_id(), '12000000-0000-0000-0000-000000000001'::uuid,
  'auth identity resolves to durable actor');
SELECT is((SELECT count(*)::integer FROM public.actors), 1, 'actor sees only own actor row');
SELECT is((SELECT count(*)::integer FROM public.tenants), 2, 'actor sees one business and own personal tenant');
SELECT is((SELECT count(*)::integer FROM public.businesses), 1, 'actor sees only Business A');
SELECT is((SELECT count(*)::integer FROM public.personal_contexts), 1, 'actor sees own personal context');
SELECT is((SELECT count(*)::integer FROM public.venues), 1, 'exact venue grant sees only Venue A1');
SELECT is((SELECT count(*)::integer FROM public.operating_groups), 1, 'group metadata follows visible business');
SELECT is((SELECT count(*)::integer FROM public.scope_grants), 3, 'actor sees own active and revoked grant history');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog), 1, 'exact venue grant sees one approved package row');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog_cost), 0, 'ordinary actor sees no cost rows');
SELECT ok(scope_internal.scope_capability('14000000-0000-0000-0000-000000000001','15000000-0000-0000-0000-000000000001','catalog'),
  'exact venue grant carries catalog capability');
SELECT ok(NOT scope_internal.scope_capability('14000000-0000-0000-0000-000000000001','15000000-0000-0000-0000-000000000002','catalog'),
  'exact venue grant does not cover sibling venue');
SELECT ok(NOT scope_internal.scope_capability('14000000-0000-0000-0000-000000000003',NULL,'catalog'),
  'personal scope never carries commercial catalog capability');
RESET ROLE;

SELECT ok(
  NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='pilot_v1_approved_catalog'
      AND column_name IN ('cost_minor','currency','cost_basis')),
  'ordinary catalog view structurally omits cost'
);

-- Business-wide grant covers both venues and requires both flags on the same row for costs.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000002', true);
SELECT is((SELECT count(*)::integer FROM public.venues), 2, 'business-wide grant sees both Business A venues');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog), 2, 'business-wide catalog grant sees two approvals');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog_cost), 2, 'same-grant catalog and cost flags reveal both costs');
SELECT ok(scope_internal.scope_capability('14000000-0000-0000-0000-000000000001',NULL,'catalog_cost'),
  'business-wide grant authorizes tenant-level cost capability');
SELECT ok(NOT scope_internal.scope_capability('14000000-0000-0000-0000-000000000001',NULL,'unknown'),
  'unknown capability fails closed');
RESET ROLE;

-- view_cost alone cannot be unioned with another row or imply catalog access.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000004', true);
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog), 0, 'view_cost alone sees no catalog');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog_cost), 0, 'view_cost alone sees no costs');
RESET ROLE;

-- Disabled actor and old pilot authority both fail.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000005', true);
SELECT is(scope_internal.current_actor_id(), NULL::uuid, 'disabled actor does not authenticate into scope');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog), 0, 'disabled actor sees no catalog');
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11000000-0000-0000-0000-000000000006', true);
SELECT throws_ok($$SELECT * FROM public.pilot_actor_grants$$, '42501', NULL,
  'old pilot grant table has no admitted read privilege');
SELECT is((SELECT count(*)::integer FROM public.pilot_v1_approved_catalog), 0,
  'old pilot grant alone confers no catalog access');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT * FROM public.tenants$$, '42501', NULL,
  'service_role bypass does not substitute for canonical table privilege');
SELECT throws_ok($$SELECT scope_internal.current_actor_id()$$, '42501', NULL,
  'service_role cannot execute private authorization helpers');
RESET ROLE;

DELETE FROM auth.users WHERE id='11000000-0000-0000-0000-000000000007';
SELECT is(
  (SELECT count(*)::integer FROM public.actors
   WHERE id='12000000-0000-0000-0000-000000000007' AND auth_user_id IS NULL),
  1, 'Auth deletion clears binding but preserves durable actor'
);

SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_policies
   WHERE schemaname='public'
     AND tablename IN ('pilot_catalog_approvals','pilot_approval_costs','pilot_packages','pilot_releases','pilot_wines','pilot_producers')
     AND (coalesce(qual,'') ~ 'pilot_actor_grants' OR coalesce(with_check,'') ~ 'pilot_actor_grants')),
  0, 'admitted pilot policies no longer consult old pilot grants'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_policies
   WHERE schemaname='public' AND tablename IN ('pilot_groups','pilot_businesses','pilot_venues','pilot_actor_grants')),
  0, 'old pilot organization tables have no policies'
);
SELECT ok(
  (SELECT bool_and(reloptions @> ARRAY['security_invoker=true','security_barrier=true'])
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relname IN ('pilot_v1_approved_catalog','pilot_v1_approved_catalog_cost')),
  'both pilot views retain invoker and barrier options'
);
SELECT ok(
  (SELECT confrelid = 'public.venues'::regclass FROM pg_catalog.pg_constraint
   WHERE conname='pilot_catalog_approvals_venue_business_fk'),
  'pilot approvals now reference canonical venues'
);
SELECT is(
  (SELECT count(*)::integer FROM pg_catalog.pg_indexes
   WHERE schemaname='public' AND indexname IN (
     'scope_grants_active_business_all_uq','scope_grants_active_venue_uq','scope_grants_active_personal_uq')),
  3, 'three active-scope uniqueness indexes are present'
);

SELECT * FROM finish();
