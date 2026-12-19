-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
create temporary table fact_test_result(key text primary key,result jsonb);
grant select,insert on fact_test_result to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fact_test_result values('identity',public.pilot_commit_collection('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000001',
 '{"version":1,"kind":"identity","producerName":"Synthetic sourced producer","wineName":"Synthetic sourced wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Synthetic reviewed owner label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}'));
insert into fact_test_result values('command',jsonb_build_object('version',1,'packageId',(select result->'packageId' from fact_test_result where key='identity'),
 'sourceKind','owner_label','sourceRef','Synthetic owner label: dry red Pinot Noir','observedAt','2026-10-01T00:00:00Z','rights','owner-provided','consent',true,
 'facts',jsonb_build_object('grapes',jsonb_build_array('Pinot Noir'),'style','red','sweetness','dry','body','light')));
insert into fact_test_result values('receipt',public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000002',(select result from fact_test_result where key='command')));
select is((select count(*) from public.pilot_wine_fact_assertions),1::bigint,'owner can persist sourced personal wine assertions');
select is((select facts->>'style' from public.pilot_wine_fact_assertions),'red','stored facts retain explicit source-supplied style');
select ok((public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000002',(select result from fact_test_result where key='command'))->>'replayed')::boolean,'lost acknowledgment replays exact assertion');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000002',(select result||'{"sourceRef":"Changed"}'::jsonb from fact_test_result where key='command'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','same operation cannot change evidence');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000003',(select jsonb_set(result,'{facts}','{"grapes":[],"style":null,"sweetness":null,"body":null}') from fact_test_result where key='command'))$$,'22023','WINE_FACTS_INVALID','empty facts cannot become pairing evidence');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000003',(select jsonb_set(result,'{facts,style}','"imagined"') from fact_test_result where key='command'))$$,'22023','WINE_FACTS_INVALID','unsupported invented style is rejected');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000003',(select result||'{"consent":false}'::jsonb from fact_test_result where key='command'))$$,'22023','WINE_FACTS_INVALID','source rights and consent required');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000003',(select result||'{"observedAt":"2999-01-01T00:00:00Z"}'::jsonb from fact_test_result where key='command'))$$,'22023','WINE_FACTS_INVALID','future observation cannot masquerade as current evidence');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000003',(select result||'{"packageId":"f1609000-0000-4000-8000-000000000099"}'::jsonb from fact_test_result where key='command'))$$,'42501','WINE_FACTS_PACKAGE_DENIED','unadmitted personal package rejected');
select throws_ok($$update public.pilot_wine_fact_assertions set source_ref='tamper'$$,'42501',null,'authenticated direct assertion update denied');
insert into fact_test_result values('business',public.pilot_assert_wine_facts('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1608000-0000-4000-8000-000000000004',(select result||jsonb_build_object('packageId','f1537300-0000-4000-8000-000000000001') from fact_test_result where key='command')));
select is((select count(*) from public.pilot_wine_fact_assertions where venue_id is not null),1::bigint,'service-authorized business can assert admitted package facts');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select count(*) from public.pilot_wine_fact_assertions where venue_id is null),0::bigint,'another actor cannot read private assertions');
select throws_ok($$select public.pilot_assert_wine_facts('f1544000-0000-4000-8000-000000000001',null,'f1608000-0000-4000-8000-000000000002',(select result from fact_test_result where key='command'))$$,'42501','PHYSICAL_PERMISSION_DENIED','replay rechecks current owner authority');
reset role;
-- Proves the assertions above created no stock movement in any fixture tenant this transaction inserted (other runs' movements never count).
select is((select count(*) from public.stock_movements where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002','f1544000-0000-4000-8000-000000000001')),0::bigint,'assertions do not create stock movements');
select throws_ok($$update public.pilot_wine_fact_assertions set source_ref='tamper'$$,'23514','STOCK_HISTORY_IMMUTABLE','assertion history remains immutable for database owner');
set constraints all immediate;
select * from finish();
