-- Fixed C5 fresh Auth/PostgREST fixture. The admitted controller creates the
-- five local Auth users, supplies their IDs, and runs exactly one phase.
\set ON_ERROR_STOP on
\if :{?c5_apply}
\else
  \echo 'C5_AUTH_MODE_MISSING'
  \quit 3
\endif
\if :{?c5_revoke}
\else
  \echo 'C5_AUTH_MODE_MISSING'
  \quit 3
\endif
\if :{?c5_verify}
\else
  \echo 'C5_AUTH_MODE_MISSING'
  \quit 3
\endif
\if :{?c5_venue_reader_user_id}
\else
  \echo 'C5_AUTH_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c5_cost_reader_user_id}
\else
  \echo 'C5_AUTH_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c5_sibling_reader_user_id}
\else
  \echo 'C5_AUTH_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c5_no_grant_user_id}
\else
  \echo 'C5_AUTH_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c5_revoked_reader_user_id}
\else
  \echo 'C5_AUTH_USER_IDS_MISSING'
  \quit 3
\endif

\if :c5_apply
  \if :c5_revoke
    \echo 'C5_AUTH_MODE_INVALID'
    \quit 3
  \endif
  \if :c5_verify
    \echo 'C5_AUTH_MODE_INVALID'
    \quit 3
  \endif
\else
  \if :c5_revoke
    \if :c5_verify
      \echo 'C5_AUTH_MODE_INVALID'
      \quit 3
    \endif
  \else
    \if :c5_verify
    \else
      \echo 'C5_AUTH_MODE_INVALID'
      \quit 3
    \endif
  \endif
\endif

BEGIN;
CREATE FUNCTION pg_temp.c5_auth_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE=p_message;
  END IF;
END $$;
COMMIT;

\if :c5_apply
BEGIN;
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=5 AND count(DISTINCT id)=5
   FROM auth.users
   WHERE (id,email) IN (
     (:'c5_venue_reader_user_id'::uuid,'c5-venue-reader@terroir.test'),
     (:'c5_cost_reader_user_id'::uuid,'c5-cost-reader@terroir.test'),
     (:'c5_sibling_reader_user_id'::uuid,'c5-sibling-reader@terroir.test'),
     (:'c5_no_grant_user_id'::uuid,'c5-no-grant@terroir.test'),
     (:'c5_revoked_reader_user_id'::uuid,'c5-revoked-reader@terroir.test')
   )),
  'C5_AUTH_USERS_INVALID'
);
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=3 FROM public.actors WHERE id IN (
    'c7100000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000002','c7100000-0000-4000-8000-000000000003'))
  AND (SELECT count(*)=2 FROM public.scope_grants WHERE id IN (
    'c7500000-0000-4000-8000-000000000001','c7500000-0000-4000-8000-000000000002'))
  AND (SELECT count(*)=3 FROM public.stock_operations WHERE operation_key IN (
    'c7700000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000002','c7700000-0000-4000-8000-000000000003')),
  'C5_AUTH_REQUIRES_PASSED_C7_RESTORE'
);
SELECT pg_temp.c5_auth_assert(
  NOT EXISTS (SELECT 1 FROM public.actors WHERE id IN (
    'c5100000-0000-4000-8000-000000000001','c5100000-0000-4000-8000-000000000002','c5100000-0000-4000-8000-000000000003','c5100000-0000-4000-8000-000000000004','c5100000-0000-4000-8000-000000000005'))
  AND NOT EXISTS (SELECT 1 FROM public.tenants WHERE id='c5300000-0000-4000-8000-000000000001')
  AND NOT EXISTS (SELECT 1 FROM public.venues WHERE id IN ('c5400000-0000-4000-8000-000000000001','c5400000-0000-4000-8000-000000000002'))
  AND NOT EXISTS (SELECT 1 FROM public.scope_grants WHERE id IN ('c5500000-0000-4000-8000-000000000001','c5500000-0000-4000-8000-000000000002','c5500000-0000-4000-8000-000000000003','c5500000-0000-4000-8000-000000000004'))
  AND NOT EXISTS (SELECT 1 FROM public.pilot_producers WHERE id='c5600000-0000-4000-8000-000000000001'),
  'C5_AUTH_FIXTURE_ALREADY_EXISTS'
);

CREATE TEMP TABLE c5_auth_signup_restaurants ON COMMIT DROP AS
SELECT m.user_id,m.restaurant_id
FROM public.memberships m
JOIN public.restaurants r ON r.id=m.restaurant_id
WHERE (m.user_id,r.name) IN (
  (:'c5_venue_reader_user_id'::uuid,'C5 signup debris venue_reader'),
  (:'c5_cost_reader_user_id'::uuid,'C5 signup debris cost_reader'),
  (:'c5_sibling_reader_user_id'::uuid,'C5 signup debris sibling_reader'),
  (:'c5_no_grant_user_id'::uuid,'C5 signup debris no_grant'),
  (:'c5_revoked_reader_user_id'::uuid,'C5 signup debris revoked_reader')
)
AND m.role='owner';
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=5 AND count(DISTINCT user_id)=5 AND count(DISTINCT restaurant_id)=5 FROM c5_auth_signup_restaurants),
  'C5_AUTH_SIGNUP_DEBRIS_INVALID'
);
DELETE FROM public.memberships m USING c5_auth_signup_restaurants d
WHERE m.user_id=d.user_id AND m.restaurant_id=d.restaurant_id;
DELETE FROM public.restaurants r USING c5_auth_signup_restaurants d
WHERE r.id=d.restaurant_id;
SELECT pg_temp.c5_auth_assert(
  NOT EXISTS (SELECT 1 FROM public.memberships m JOIN c5_auth_signup_restaurants d USING(user_id,restaurant_id))
  AND NOT EXISTS (SELECT 1 FROM public.restaurants r JOIN c5_auth_signup_restaurants d ON d.restaurant_id=r.id),
  'C5_AUTH_SIGNUP_DEBRIS_REMAINS'
);

INSERT INTO public.actors(id,auth_user_id) VALUES
 ('c5100000-0000-4000-8000-000000000001',:'c5_venue_reader_user_id'::uuid),
 ('c5100000-0000-4000-8000-000000000002',:'c5_cost_reader_user_id'::uuid),
 ('c5100000-0000-4000-8000-000000000003',:'c5_sibling_reader_user_id'::uuid),
 ('c5100000-0000-4000-8000-000000000004',:'c5_no_grant_user_id'::uuid),
 ('c5100000-0000-4000-8000-000000000005',:'c5_revoked_reader_user_id'::uuid);
INSERT INTO public.operating_groups(id,name) VALUES
 ('c5200000-0000-4000-8000-000000000001','C5 Auth Synthetic Group');
INSERT INTO public.tenants(id,kind,name) VALUES
 ('c5300000-0000-4000-8000-000000000001','business','C5 Auth Synthetic Business');
INSERT INTO public.businesses(id,group_id) VALUES
 ('c5300000-0000-4000-8000-000000000001','c5200000-0000-4000-8000-000000000001');
INSERT INTO public.venues(id,business_id,name) VALUES
 ('c5400000-0000-4000-8000-000000000001','c5300000-0000-4000-8000-000000000001','C5 Auth Venue A'),
 ('c5400000-0000-4000-8000-000000000002','c5300000-0000-4000-8000-000000000001','C5 Auth Venue B');
INSERT INTO public.scope_grants
  (id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,granted_by_actor_id)
VALUES
 ('c5500000-0000-4000-8000-000000000001','c5100000-0000-4000-8000-000000000001','c5300000-0000-4000-8000-000000000001','business','venue','c5400000-0000-4000-8000-000000000001','staff',true,false,'c5100000-0000-4000-8000-000000000002'),
 ('c5500000-0000-4000-8000-000000000002','c5100000-0000-4000-8000-000000000002','c5300000-0000-4000-8000-000000000001','business','venue','c5400000-0000-4000-8000-000000000001','owner',true,true,'c5100000-0000-4000-8000-000000000002'),
 ('c5500000-0000-4000-8000-000000000003','c5100000-0000-4000-8000-000000000003','c5300000-0000-4000-8000-000000000001','business','venue','c5400000-0000-4000-8000-000000000002','staff',true,false,'c5100000-0000-4000-8000-000000000002'),
 ('c5500000-0000-4000-8000-000000000004','c5100000-0000-4000-8000-000000000005','c5300000-0000-4000-8000-000000000001','business','venue','c5400000-0000-4000-8000-000000000001','staff',true,false,'c5100000-0000-4000-8000-000000000002');

INSERT INTO public.pilot_producers(id,canonical_key,source_system,source_id,name,country_code) VALUES
 ('c5600000-0000-4000-8000-000000000001','c5/auth/producer','c5-synthetic','c5/auth/producer','C5 Auth Producer','FR');
INSERT INTO public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name) VALUES
 ('c5610000-0000-4000-8000-000000000001','c5600000-0000-4000-8000-000000000001','c5/auth/wine','c5-synthetic','c5/auth/wine','C5 Auth Wine');
INSERT INTO public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) VALUES
 ('c5620000-0000-4000-8000-000000000001','c5610000-0000-4000-8000-000000000001','c5/auth/wine/2022','c5-synthetic','c5/auth/wine/2022','year',2022);
INSERT INTO public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml) VALUES
 ('c5630000-0000-4000-8000-000000000001','c5620000-0000-4000-8000-000000000001','c5/auth/wine/2022/750','c5-synthetic','c5/auth/wine/2022/750','bottle',750);
INSERT INTO public.pilot_catalog_approvals
  (id,package_id,business_id,venue_id,source_system,source_ref,approved_by,effective_from)
VALUES
 ('c5640000-0000-4000-8000-000000000001','c5630000-0000-4000-8000-000000000001','c5300000-0000-4000-8000-000000000001','c5400000-0000-4000-8000-000000000001','c5-synthetic','C5 Auth approval A',:'c5_cost_reader_user_id'::uuid,current_date-1),
 ('c5640000-0000-4000-8000-000000000002','c5630000-0000-4000-8000-000000000001','c5300000-0000-4000-8000-000000000001','c5400000-0000-4000-8000-000000000002','c5-synthetic','C5 Auth approval B',:'c5_cost_reader_user_id'::uuid,current_date-1);
INSERT INTO public.pilot_approval_costs(approval_id,cost_minor,currency,recorded_by) VALUES
 ('c5640000-0000-4000-8000-000000000001',4250,'USD',:'c5_cost_reader_user_id'::uuid),
 ('c5640000-0000-4000-8000-000000000002',4300,'USD',:'c5_cost_reader_user_id'::uuid);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
SELECT 'C5_AUTH_SQL_RESULT=' || jsonb_build_object('action','apply','status','PASS','actors',5,'active_grants',4,'venues',2,'approvals',2)::text;
\endif

\if :c5_revoke
BEGIN;
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=1 AND bool_and(revoked_at IS NULL AND revoked_by_actor_id IS NULL)
   FROM public.scope_grants
   WHERE id='c5500000-0000-4000-8000-000000000004'
     AND actor_id='c5100000-0000-4000-8000-000000000005'
     AND tenant_id='c5300000-0000-4000-8000-000000000001'
     AND venue_id='c5400000-0000-4000-8000-000000000001'),
  'C5_AUTH_REVOCATION_PRECONDITION_INVALID'
);
UPDATE public.scope_grants
SET revoked_at=clock_timestamp(),revoked_by_actor_id='c5100000-0000-4000-8000-000000000002'
WHERE id='c5500000-0000-4000-8000-000000000004';
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=1 AND bool_and(revoked_at IS NOT NULL AND revoked_by_actor_id='c5100000-0000-4000-8000-000000000002')
   FROM public.scope_grants WHERE id='c5500000-0000-4000-8000-000000000004'),
  'C5_AUTH_REVOCATION_FAILED'
);
COMMIT;
SELECT 'C5_AUTH_SQL_RESULT=' || jsonb_build_object('action','revoke','status','PASS','grant_id','c5500000-0000-4000-8000-000000000004')::text;
\endif

\if :c5_verify
BEGIN;
SELECT pg_temp.c5_auth_assert(
  (SELECT array_agg(id ORDER BY id)=ARRAY[
    'c5100000-0000-4000-8000-000000000001'::uuid,
    'c5100000-0000-4000-8000-000000000002'::uuid,
    'c5100000-0000-4000-8000-000000000003'::uuid,
    'c5100000-0000-4000-8000-000000000004'::uuid,
    'c5100000-0000-4000-8000-000000000005'::uuid
  ] FROM public.actors WHERE id IN (
    'c5100000-0000-4000-8000-000000000001','c5100000-0000-4000-8000-000000000002','c5100000-0000-4000-8000-000000000003','c5100000-0000-4000-8000-000000000004','c5100000-0000-4000-8000-000000000005')),
  'C5_AUTH_ACTOR_SET_INVALID'
);
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=4 AND count(*) FILTER (WHERE revoked_at IS NULL)=3
     AND count(*) FILTER (WHERE revoked_at IS NOT NULL AND revoked_by_actor_id='c5100000-0000-4000-8000-000000000002')=1
   FROM public.scope_grants WHERE id IN (
    'c5500000-0000-4000-8000-000000000001','c5500000-0000-4000-8000-000000000002','c5500000-0000-4000-8000-000000000003','c5500000-0000-4000-8000-000000000004')),
  'C5_AUTH_GRANT_SET_INVALID'
);
SELECT pg_temp.c5_auth_assert(
  (SELECT array_agg(id ORDER BY id)=ARRAY[
    'c5400000-0000-4000-8000-000000000001'::uuid,
    'c5400000-0000-4000-8000-000000000002'::uuid
  ] FROM public.venues WHERE id IN ('c5400000-0000-4000-8000-000000000001','c5400000-0000-4000-8000-000000000002')),
  'C5_AUTH_VENUE_SET_INVALID'
);
SELECT pg_temp.c5_auth_assert(
  (SELECT array_agg(id ORDER BY id)=ARRAY[
    'c5640000-0000-4000-8000-000000000001'::uuid,
    'c5640000-0000-4000-8000-000000000002'::uuid
  ] FROM public.pilot_catalog_approvals WHERE id IN ('c5640000-0000-4000-8000-000000000001','c5640000-0000-4000-8000-000000000002'))
  AND (SELECT count(*)=2 FROM public.pilot_approval_costs WHERE approval_id IN ('c5640000-0000-4000-8000-000000000001','c5640000-0000-4000-8000-000000000002')),
  'C5_AUTH_CATALOG_SET_INVALID'
);
SELECT pg_temp.c5_auth_assert(
  (SELECT count(*)=3 FROM public.actors WHERE id IN (
    'c7100000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000002','c7100000-0000-4000-8000-000000000003'))
  AND (SELECT count(*)=2 FROM public.scope_grants WHERE id IN (
    'c7500000-0000-4000-8000-000000000001','c7500000-0000-4000-8000-000000000002'))
  AND (SELECT count(*)=3 FROM public.stock_operations WHERE operation_key IN (
    'c7700000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000002','c7700000-0000-4000-8000-000000000003')),
  'C5_AUTH_C7_SENTINELS_CHANGED'
);
COMMIT;
SELECT 'C5_AUTH_SQL_RESULT=' || jsonb_build_object('action','verify','status','PASS','actors',5,'active_grants',3,'revoked_grants',1,'venues',2,'approvals',2,'costs',2)::text;
\endif
