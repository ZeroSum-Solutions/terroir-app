-- Fixed C7 fresh-only stock fixture. The admitted C7 controller supplies three
-- Auth-Admin user IDs and exactly one of c7_apply/c7_verify as psql booleans.
\set ON_ERROR_STOP on
\if :{?c7_apply}
\else
  \echo 'C7_FIXTURE_MODE_MISSING'
  \quit 3
\endif
\if :{?c7_verify}
\else
  \echo 'C7_FIXTURE_MODE_MISSING'
  \quit 3
\endif
\if :{?c7_actor_a_user_id}
\else
  \echo 'C7_FIXTURE_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c7_actor_b_user_id}
\else
  \echo 'C7_FIXTURE_USER_IDS_MISSING'
  \quit 3
\endif
\if :{?c7_actor_c_user_id}
\else
  \echo 'C7_FIXTURE_USER_IDS_MISSING'
  \quit 3
\endif

\if :c7_apply
  \if :c7_verify
    \echo 'C7_FIXTURE_MODE_INVALID'
    \quit 3
  \endif
\else
  \if :c7_verify
  \else
    \echo 'C7_FIXTURE_MODE_INVALID'
    \quit 3
  \endif
\endif

BEGIN;
CREATE FUNCTION pg_temp.c7_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE=p_message;
  END IF;
END $$;

CREATE FUNCTION pg_temp.c7_ledger_hash()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'custody_locations',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.custody_locations x WHERE x.tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'operations',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.stock_operations x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'receipts',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.receipts x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'receipt_lines',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.receipt_lines x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'dispositions',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.receipt_line_dispositions x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'lots',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.stock_lots x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'accounts',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.stock_accounts x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'movements',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.stock_movements x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'postings',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.stock_postings x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'balances',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.lot_id,x.account_id),'[]'::jsonb) FROM public.stock_balances x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
      'money',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.receipt_money_components x WHERE x.owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002'))
    )::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION pg_temp.c7_ledger_hash() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.c7_ledger_hash() TO authenticated;
COMMIT;

\if :c7_apply
BEGIN;
SELECT pg_temp.c7_assert(
  (SELECT count(*)=3 AND count(DISTINCT id)=3 FROM auth.users WHERE id IN (:'c7_actor_a_user_id'::uuid,:'c7_actor_b_user_id'::uuid,:'c7_actor_c_user_id'::uuid)),
  'C7_AUTH_USERS_INVALID'
);
INSERT INTO public.actors(id,auth_user_id) VALUES
 ('c7100000-0000-4000-8000-000000000001',:'c7_actor_a_user_id'::uuid),
 ('c7100000-0000-4000-8000-000000000002',:'c7_actor_b_user_id'::uuid),
 ('c7100000-0000-4000-8000-000000000003',:'c7_actor_c_user_id'::uuid);
INSERT INTO public.operating_groups(id,name) VALUES
 ('c7200000-0000-4000-8000-000000000001','C7 Synthetic Group A'),
 ('c7200000-0000-4000-8000-000000000002','C7 Synthetic Group B');
INSERT INTO public.tenants(id,kind,name) VALUES
 ('c7300000-0000-4000-8000-000000000001','business','C7 Synthetic Tenant A'),
 ('c7300000-0000-4000-8000-000000000002','business','C7 Synthetic Tenant B');
INSERT INTO public.businesses(id,group_id) VALUES
 ('c7300000-0000-4000-8000-000000000001','c7200000-0000-4000-8000-000000000001'),
 ('c7300000-0000-4000-8000-000000000002','c7200000-0000-4000-8000-000000000002');
INSERT INTO public.venues(id,business_id,name) VALUES
 ('c7400000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000001','C7 Venue A'),
 ('c7400000-0000-4000-8000-000000000002','c7300000-0000-4000-8000-000000000002','C7 Venue B');
INSERT INTO public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,can_receive,can_correct,enter_cost,granted_by_actor_id) VALUES
 ('c7500000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000001','business','venue','c7400000-0000-4000-8000-000000000001','owner',true,true,true,true,true,'c7100000-0000-4000-8000-000000000001'),
 ('c7500000-0000-4000-8000-000000000002','c7100000-0000-4000-8000-000000000002','c7300000-0000-4000-8000-000000000002','business','venue','c7400000-0000-4000-8000-000000000002','staff',true,false,true,false,false,'c7100000-0000-4000-8000-000000000002');

INSERT INTO public.pilot_producers(id,canonical_key,source_system,source_id,name) VALUES
 ('c7600000-0000-4000-8000-000000000001','c7/tenant-a/producer','synthetic','c7/tenant-a/producer','C7 Producer A'),
 ('c7600000-0000-4000-8000-000000000002','c7/tenant-b/producer','synthetic','c7/tenant-b/producer','C7 Producer B');
INSERT INTO public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name) VALUES
 ('c7610000-0000-4000-8000-000000000001','c7600000-0000-4000-8000-000000000001','c7/tenant-a/wine','synthetic','c7/tenant-a/wine','C7 Wine A'),
 ('c7610000-0000-4000-8000-000000000002','c7600000-0000-4000-8000-000000000002','c7/tenant-b/wine','synthetic','c7/tenant-b/wine','C7 Wine B');
INSERT INTO public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) VALUES
 ('c7620000-0000-4000-8000-000000000001','c7610000-0000-4000-8000-000000000001','c7/tenant-a/release','synthetic','c7/tenant-a/release','year',2021),
 ('c7620000-0000-4000-8000-000000000002','c7610000-0000-4000-8000-000000000002','c7/tenant-b/release','synthetic','c7/tenant-b/release','non_vintage',null);
INSERT INTO public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml) VALUES
 ('c7630000-0000-4000-8000-000000000001','c7620000-0000-4000-8000-000000000001','c7/tenant-a/package','synthetic','c7/tenant-a/package','bottle',750),
 ('c7630000-0000-4000-8000-000000000002','c7620000-0000-4000-8000-000000000002','c7/tenant-b/package','synthetic','c7/tenant-b/package','bottle',1500);
INSERT INTO public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by) VALUES
 ('c7640000-0000-4000-8000-000000000001','c7630000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','synthetic','C7 approval A',:'c7_actor_a_user_id'::uuid),
 ('c7640000-0000-4000-8000-000000000002','c7630000-0000-4000-8000-000000000002','c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','synthetic','C7 approval B',:'c7_actor_b_user_id'::uuid);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_a_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE first_result jsonb; replay_result jsonb;
BEGIN
  first_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000001',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','2','source_ref','C7 A receive','cost',jsonb_build_object('cost_minor','111','currency','USD')));
  replay_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000001',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','2','source_ref','C7 A receive','cost',jsonb_build_object('cost_minor','111','currency','USD')));
  IF first_result IS DISTINCT FROM replay_result THEN RAISE EXCEPTION 'C7_RECEIVE_REPLAY_MISMATCH'; END IF;
END $$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_a_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE original_receipt uuid;
BEGIN
  SELECT r.id INTO STRICT original_receipt FROM public.receipts r
    WHERE r.owner_tenant_id='c7300000-0000-4000-8000-000000000001' AND r.source_ref='C7 A receive' AND r.corrects_receipt_id IS NULL;
  PERFORM public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000002',
    jsonb_build_object('version',1,'kind','replace','receipt_id',original_receipt,'reason','C7 replace correction','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','1','source_ref','C7 A replacement','cost',null));
END $$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_b_user_id'::text,'role','authenticated')::text,true);
SELECT public.pilot_commit_receipt(
  'c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','c7700000-0000-4000-8000-000000000003',
  jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000002','package_id','c7630000-0000-4000-8000-000000000002','package_count','3','source_ref','C7 B receive','cost',null));
COMMIT;
\endif

-- Run the owner-private semantic checker over each exact operation after source
-- apply and, on the restore path, before any idempotent replay can short-circuit.
BEGIN;
SELECT pg_temp.c7_assert(
  (SELECT p.proowner=pg_catalog.to_regrole('postgres')::oid
     AND (SELECT count(*)=1
            AND pg_catalog.bool_and(acl.grantor=p.proowner
              AND acl.grantee=p.proowner
              AND acl.privilege_type='EXECUTE'
              AND NOT acl.is_grantable)
          FROM pg_catalog.aclexplode(coalesce(
            p.proacl,
            pg_catalog.acldefault('f',p.proowner)
          )) AS acl)
   FROM pg_catalog.pg_proc p
   WHERE p.oid=pg_catalog.to_regprocedure('stock_internal.check_operation(uuid)')),
  'C7_CHECK_OPERATION_AUTHORITY_INVALID'
);
SELECT pg_temp.c7_assert(
  (SELECT pg_catalog.array_agg(operation_key ORDER BY operation_key)=ARRAY[
    'c7700000-0000-4000-8000-000000000001'::uuid,
    'c7700000-0000-4000-8000-000000000002'::uuid,
    'c7700000-0000-4000-8000-000000000003'::uuid
  ]
  FROM public.stock_operations
  WHERE owner_tenant_id IN (
    'c7300000-0000-4000-8000-000000000001',
    'c7300000-0000-4000-8000-000000000002'
  )),
  'C7_OPERATION_KEYS_INVALID'
);
DO $$
DECLARE operation_id uuid;
BEGIN
  FOR operation_id IN
    SELECT id
    FROM public.stock_operations
    WHERE operation_key IN (
      'c7700000-0000-4000-8000-000000000001',
      'c7700000-0000-4000-8000-000000000002',
      'c7700000-0000-4000-8000-000000000003'
    )
    ORDER BY id
  LOOP
    PERFORM stock_internal.check_operation(operation_id);
  END LOOP;
END $$;
COMMIT;

-- Successful-key replay runs after source creation and again after restore.
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_a_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE before_hash text:=pg_temp.c7_ledger_hash(); first_result jsonb; second_result jsonb; original_receipt uuid;
BEGIN
  first_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000001',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','2','source_ref','C7 A receive','cost',jsonb_build_object('cost_minor','111','currency','USD')));
  second_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000001',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','2','source_ref','C7 A receive','cost',jsonb_build_object('cost_minor','111','currency','USD')));
  IF first_result IS DISTINCT FROM second_result THEN RAISE EXCEPTION 'C7_RECEIVE_REPLAY_MISMATCH'; END IF;
  SELECT r.id INTO STRICT original_receipt FROM public.receipts r
    WHERE r.owner_tenant_id='c7300000-0000-4000-8000-000000000001' AND r.source_ref='C7 A receive' AND r.corrects_receipt_id IS NULL;
  first_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000002',
    jsonb_build_object('version',1,'kind','replace','receipt_id',original_receipt,'reason','C7 replace correction','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','1','source_ref','C7 A replacement','cost',null));
  second_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7700000-0000-4000-8000-000000000002',
    jsonb_build_object('version',1,'kind','replace','receipt_id',original_receipt,'reason','C7 replace correction','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','1','source_ref','C7 A replacement','cost',null));
  IF first_result IS DISTINCT FROM second_result OR before_hash IS DISTINCT FROM pg_temp.c7_ledger_hash() THEN RAISE EXCEPTION 'C7_SUCCESS_REPLAY_MUTATED'; END IF;
END $$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_b_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE before_hash text:=pg_temp.c7_ledger_hash(); first_result jsonb; second_result jsonb;
BEGIN
  first_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','c7700000-0000-4000-8000-000000000003',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000002','package_id','c7630000-0000-4000-8000-000000000002','package_count','3','source_ref','C7 B receive','cost',null));
  second_result:=public.pilot_commit_receipt(
    'c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','c7700000-0000-4000-8000-000000000003',
    jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000002','package_id','c7630000-0000-4000-8000-000000000002','package_count','3','source_ref','C7 B receive','cost',null));
  IF first_result IS DISTINCT FROM second_result OR before_hash IS DISTINCT FROM pg_temp.c7_ledger_hash() THEN RAISE EXCEPTION 'C7_SUCCESS_REPLAY_MUTATED'; END IF;
END $$;
COMMIT;

-- Each expected denial owns its transaction and proves a byte-stable ledger.
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_a_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE before_hash text:=pg_temp.c7_ledger_hash(); denied boolean:=false;
BEGIN
  BEGIN
    PERFORM public.pilot_commit_receipt(
      'c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','c7790000-0000-4000-8000-000000000001',
      jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000002','package_id','c7630000-0000-4000-8000-000000000002','package_count','1','source_ref','C7 cross tenant denial','cost',null));
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM<>'STOCK_PERMISSION_DENIED' THEN RAISE; END IF;
    denied:=true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'C7_CROSS_TENANT_DENIAL_MISSING'; END IF;
  IF before_hash IS DISTINCT FROM pg_temp.c7_ledger_hash() THEN RAISE EXCEPTION 'C7_DENIAL_MUTATED_LEDGER'; END IF;
END $$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_b_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE before_hash text:=pg_temp.c7_ledger_hash(); denied boolean:=false; target_receipt uuid;
BEGIN
  SELECT r.id INTO STRICT target_receipt FROM public.receipts r
    WHERE r.owner_tenant_id='c7300000-0000-4000-8000-000000000002' AND r.source_ref='C7 B receive';
  BEGIN
    PERFORM public.pilot_commit_receipt(
      'c7300000-0000-4000-8000-000000000002','c7400000-0000-4000-8000-000000000002','c7790000-0000-4000-8000-000000000002',
      jsonb_build_object('version',1,'kind','replace','receipt_id',target_receipt,'reason','C7 B denied correction','approval_id','c7640000-0000-4000-8000-000000000002','package_id','c7630000-0000-4000-8000-000000000002','package_count','1','source_ref','C7 B denied correction','cost',null));
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM<>'STOCK_PERMISSION_DENIED' THEN RAISE; END IF;
    denied:=true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'C7_CORRECTION_DENIAL_MISSING'; END IF;
  IF before_hash IS DISTINCT FROM pg_temp.c7_ledger_hash() THEN RAISE EXCEPTION 'C7_DENIAL_MUTATED_LEDGER'; END IF;
END $$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_c_user_id'::text,'role','authenticated')::text,true);
DO $$
DECLARE before_hash text:=pg_temp.c7_ledger_hash(); denied boolean:=false;
BEGIN
  BEGIN
    PERFORM public.pilot_commit_receipt(
      'c7300000-0000-4000-8000-000000000001','c7400000-0000-4000-8000-000000000001','c7790000-0000-4000-8000-000000000003',
      jsonb_build_object('version',1,'kind','receive','approval_id','c7640000-0000-4000-8000-000000000001','package_id','c7630000-0000-4000-8000-000000000001','package_count','1','source_ref','C7 ungranted denial','cost',null));
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM<>'STOCK_PERMISSION_DENIED' THEN RAISE; END IF;
    denied:=true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'C7_UNGRANTED_DENIAL_MISSING'; END IF;
  IF before_hash IS DISTINCT FROM pg_temp.c7_ledger_hash() THEN RAISE EXCEPTION 'C7_DENIAL_MUTATED_LEDGER'; END IF;
END $$;
COMMIT;

BEGIN;
SELECT pg_temp.c7_assert(
  (SELECT count(*)=3
     AND count(*) FILTER (WHERE id IN (
       :'c7_actor_a_user_id'::uuid,:'c7_actor_b_user_id'::uuid,:'c7_actor_c_user_id'::uuid
     ))=3
   FROM auth.users),
  'C7_AUTH_USERS_INVALID'
);
SELECT pg_temp.c7_assert(
  (SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
    'c7100000-0000-4000-8000-000000000001'::uuid,
    'c7100000-0000-4000-8000-000000000002'::uuid,
    'c7100000-0000-4000-8000-000000000003'::uuid
  ] FROM public.actors)
  AND NOT EXISTS(
    SELECT * FROM (VALUES
      ('c7100000-0000-4000-8000-000000000001'::uuid,:'c7_actor_a_user_id'::uuid),
      ('c7100000-0000-4000-8000-000000000002'::uuid,:'c7_actor_b_user_id'::uuid),
      ('c7100000-0000-4000-8000-000000000003'::uuid,:'c7_actor_c_user_id'::uuid)
    ) AS expected(id,auth_user_id)
    EXCEPT SELECT id,auth_user_id FROM public.actors
  ),
  'C7_ACTOR_SET_INVALID'
);
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7200000-0000-4000-8000-000000000001'::uuid,
  'c7200000-0000-4000-8000-000000000002'::uuid
] FROM public.operating_groups),'C7_OPERATING_GROUP_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7300000-0000-4000-8000-000000000001'::uuid,
  'c7300000-0000-4000-8000-000000000002'::uuid
] FROM public.tenants),'C7_TENANT_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7300000-0000-4000-8000-000000000001'::uuid,
  'c7300000-0000-4000-8000-000000000002'::uuid
] FROM public.businesses),'C7_BUSINESS_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=0 FROM public.personal_contexts),'C7_PERSONAL_CONTEXT_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7400000-0000-4000-8000-000000000001'::uuid,
  'c7400000-0000-4000-8000-000000000002'::uuid
] FROM public.venues),'C7_VENUE_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7500000-0000-4000-8000-000000000001'::uuid,
  'c7500000-0000-4000-8000-000000000002'::uuid
] FROM public.scope_grants WHERE revoked_at IS NULL)
  AND (SELECT count(*)=2 FROM public.scope_grants),
  'C7_GRANT_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7600000-0000-4000-8000-000000000001'::uuid,
  'c7600000-0000-4000-8000-000000000002'::uuid
] FROM public.pilot_producers),'C7_PRODUCER_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7610000-0000-4000-8000-000000000001'::uuid,
  'c7610000-0000-4000-8000-000000000002'::uuid
] FROM public.pilot_wines),'C7_WINE_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7620000-0000-4000-8000-000000000001'::uuid,
  'c7620000-0000-4000-8000-000000000002'::uuid
] FROM public.pilot_releases),'C7_RELEASE_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7630000-0000-4000-8000-000000000001'::uuid,
  'c7630000-0000-4000-8000-000000000002'::uuid
] FROM public.pilot_packages),'C7_PACKAGE_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT pg_catalog.array_agg(id ORDER BY id)=ARRAY[
  'c7640000-0000-4000-8000-000000000001'::uuid,
  'c7640000-0000-4000-8000-000000000002'::uuid
] FROM public.pilot_catalog_approvals WHERE withdrawn_at IS NULL)
  AND (SELECT count(*)=2 FROM public.pilot_catalog_approvals),
  'C7_APPROVAL_SET_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=0 FROM public.pilot_approval_costs),'C7_APPROVAL_COST_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=2 FROM public.custody_locations WHERE tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_CUSTODY_LOCATION_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=3 FROM public.stock_operations WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_OPERATION_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=3 FROM public.receipts WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_RECEIPT_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=3 FROM public.receipt_lines WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_RECEIPT_LINE_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=3 FROM public.receipt_line_dispositions WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_DISPOSITION_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=3 FROM public.stock_lots WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_LOT_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=4 FROM public.stock_accounts WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_ACCOUNT_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=4 FROM public.stock_movements WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_MOVEMENT_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=8 FROM public.stock_postings WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_POSTING_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=6 FROM public.stock_balances WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_BALANCE_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=1 FROM public.receipt_money_components WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),'C7_MONEY_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=2 FROM public.stock_cellar),'C7_CELLAR_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=1 FROM public.stock_receipt_costs),'C7_RECEIPT_COST_COUNT_INVALID');
SELECT pg_temp.c7_assert((SELECT sum(package_count)=1 FROM public.stock_cellar WHERE owner_tenant_id='c7300000-0000-4000-8000-000000000001'),'C7_TENANT_A_STOCK_INVALID');
SELECT pg_temp.c7_assert((SELECT sum(package_count)=3 FROM public.stock_cellar WHERE owner_tenant_id='c7300000-0000-4000-8000-000000000002'),'C7_TENANT_B_STOCK_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=1 FROM public.receipts WHERE owner_tenant_id='c7300000-0000-4000-8000-000000000001' AND corrects_receipt_id IS NOT NULL),'C7_CORRECTION_INVALID');
SELECT pg_temp.c7_assert(NOT EXISTS(SELECT 1 FROM public.stock_postings GROUP BY movement_id,lot_id,unit_kind HAVING sum(quantity_delta::numeric)<>0),'C7_LEDGER_NOT_CONSERVED');
SELECT pg_temp.c7_assert(NOT EXISTS(SELECT 1 FROM public.stock_balances b WHERE b.quantity<>(SELECT sum(p.quantity_delta) FROM public.stock_postings p WHERE p.lot_id=b.lot_id AND p.account_id=b.account_id)),'C7_BALANCE_PROJECTION_INVALID');
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_a_user_id'::text,'role','authenticated')::text,true);
SELECT pg_temp.c7_assert((SELECT count(*)=1 AND bool_and(owner_tenant_id='c7300000-0000-4000-8000-000000000001') FROM public.stock_cellar),'C7_TENANT_A_RLS_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=1 AND bool_and(owner_tenant_id='c7300000-0000-4000-8000-000000000001') FROM public.stock_receipt_costs),'C7_TENANT_A_COST_RLS_INVALID');
COMMIT;
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_b_user_id'::text,'role','authenticated')::text,true);
SELECT pg_temp.c7_assert((SELECT count(*)=1 AND bool_and(owner_tenant_id='c7300000-0000-4000-8000-000000000002') FROM public.stock_cellar),'C7_TENANT_B_RLS_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=0 FROM public.stock_receipt_costs),'C7_TENANT_B_COST_RLS_INVALID');
COMMIT;
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'c7_actor_c_user_id'::text,'role','authenticated')::text,true);
SELECT pg_temp.c7_assert((SELECT count(*)=0 FROM public.stock_cellar),'C7_UNGRANTED_RLS_INVALID');
SELECT pg_temp.c7_assert((SELECT count(*)=0 FROM public.stock_receipt_costs),'C7_UNGRANTED_COST_RLS_INVALID');
COMMIT;

SELECT 'C7_RESULT='||jsonb_build_object(
  'schema','terroir-c7-stock-fixture-result-v1',
  'ledger_sha256',pg_temp.c7_ledger_hash(),
  'counts',jsonb_build_object(
    'actors',(SELECT count(*) FROM public.actors),
    'operating_groups',(SELECT count(*) FROM public.operating_groups),
    'tenants',(SELECT count(*) FROM public.tenants),
    'businesses',(SELECT count(*) FROM public.businesses),
    'personal_contexts',(SELECT count(*) FROM public.personal_contexts),
    'venues',(SELECT count(*) FROM public.venues),
    'active_grants',(SELECT count(*) FROM public.scope_grants WHERE revoked_at IS NULL),
    'pilot_producers',(SELECT count(*) FROM public.pilot_producers),
    'pilot_wines',(SELECT count(*) FROM public.pilot_wines),
    'pilot_releases',(SELECT count(*) FROM public.pilot_releases),
    'pilot_packages',(SELECT count(*) FROM public.pilot_packages),
    'active_approvals',(SELECT count(*) FROM public.pilot_catalog_approvals WHERE withdrawn_at IS NULL),
    'approval_costs',(SELECT count(*) FROM public.pilot_approval_costs),
    'custody_locations',(SELECT count(*) FROM public.custody_locations WHERE tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'operations',(SELECT count(*) FROM public.stock_operations WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'receipts',(SELECT count(*) FROM public.receipts WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'receipt_lines',(SELECT count(*) FROM public.receipt_lines WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'dispositions',(SELECT count(*) FROM public.receipt_line_dispositions WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'lots',(SELECT count(*) FROM public.stock_lots WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'accounts',(SELECT count(*) FROM public.stock_accounts WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'movements',(SELECT count(*) FROM public.stock_movements WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'postings',(SELECT count(*) FROM public.stock_postings WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'balances',(SELECT count(*) FROM public.stock_balances WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'money_components',(SELECT count(*) FROM public.receipt_money_components WHERE owner_tenant_id IN ('c7300000-0000-4000-8000-000000000001','c7300000-0000-4000-8000-000000000002')),
    'stock_cellar',(SELECT count(*) FROM public.stock_cellar),
    'stock_receipt_costs',(SELECT count(*) FROM public.stock_receipt_costs)
  ),
  'available_tenant_a',(SELECT sum(package_count) FROM public.stock_cellar WHERE owner_tenant_id='c7300000-0000-4000-8000-000000000001'),
  'available_tenant_b',(SELECT sum(package_count) FROM public.stock_cellar WHERE owner_tenant_id='c7300000-0000-4000-8000-000000000002')
)::text;
