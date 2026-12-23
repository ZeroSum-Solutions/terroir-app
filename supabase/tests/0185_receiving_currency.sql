-- 0185 receiving currency. Run as postgres against the bootstrapped candidate; rollback-only, synthetic rows only.
-- Single-session behaviour: what a venue's own currency refuses, what it leaves alone, and grants. A settings save that
-- waits for a delivery needs two open transactions and is not tested here.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0153_stock_ledger.sql

-- From the fixture: business 1 with venue 1, where person 1 receives, corrects and sees costs.
create function pg_temp.k(i integer) returns uuid language sql immutable as $$ select ('f1851000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.person(i integer) returns uuid language sql immutable as $$ select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.business(i integer) returns uuid language sql immutable as $$ select ('f1534000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.venue(i integer) returns uuid language sql immutable as $$ select ('f1535000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.receive(p_key integer,p_currency text) returns jsonb language sql as $$
 select public.pilot_commit_receipt(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(p_key),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic currency receipt','approval_id','f1537400-0000-4000-8000-000000000001','package_id','f1537300-0000-4000-8000-000000000001',
 'package_count','1','cost',case when p_currency is null then null else jsonb_build_object('cost_minor','1200','currency',p_currency) end)) $$;
-- One private delivery with a cost: record id p_id, and the key its receipt will have.
create function pg_temp.delivery(p_id integer,p_action text,p_revision integer,p_value jsonb) returns jsonb language sql as $$
 select public.pilot_write_receiving_cost_draft(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(p_id),p_revision,p_action,p_value) $$;
create function pg_temp.typing(p_key integer,p_currency text) returns jsonb language sql as $$
 select jsonb_build_object('version',2,'scope',jsonb_build_object('actorUserId',auth.uid(),'businessId',pg_temp.business(1),'venueId',pg_temp.venue(1)),
 'query','synthetic','packageCount','4','sourceRef','Synthetic currency delivery','costAmount','12.50','costCurrency',p_currency,'costConfirmed',true,
 'attempt',jsonb_build_object('operationKey',pg_temp.k(p_key),'candidate',jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003',
 'producerName','Synthetic producer','wineName','Synthetic wine','vintageKind','year','vintageYear',2020,'packageKind','bottle','volumeMl',1500,'countryCode',null,'canonicalIdentity','synthetic 2020 1500 ml'))) $$;
create function pg_temp.ready(p_key integer,p_currency text) returns jsonb language sql as $$
 select jsonb_build_object('operationKey',pg_temp.k(p_key),'approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003','packageCount',4,
 'packageVolumeMl',1500,'sourceRef','Synthetic currency delivery','expectedActorUserId',auth.uid(),'cost',jsonb_build_object('costMinor','1250','currency',p_currency,'basis','per_package')) $$;
create function pg_temp.record_ready(p_id integer,p_revision integer,p_key integer,p_currency text) returns jsonb language sql as $$
 select public.pilot_commit_prepared_receiving_cost(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(p_id),p_revision,pg_temp.ready(p_key,p_currency)) $$;
create function pg_temp.correct(p_key integer,p_receipt uuid,p_currency text) returns jsonb language sql as $$
 select public.pilot_commit_receipt(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(p_key),jsonb_build_object('version',1,'kind','replace','receipt_id',p_receipt,
 'reason','Synthetic correction','source_ref','Synthetic currency receipt','approval_id','f1537400-0000-4000-8000-000000000001','package_id','f1537300-0000-4000-8000-000000000001',
 'package_count','1','cost',case when p_currency is null then null else jsonb_build_object('cost_minor','1','currency',p_currency) end)) $$;

-- No currency chosen: nothing is refused. One delivery is recorded in USD and another is made ready in USD.
select is(setup_internal.venue_currency(pg_temp.business(1),pg_temp.venue(1)),null,'start: the venue has no currency');
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$select pg_temp.receive(101,'USD')$$,'with no currency chosen a cost in USD is recorded');
select lives_ok($$select pg_temp.receive(102,'GBP')$$,'and one in GBP');
select lives_ok($$select pg_temp.delivery(201,'save',0,pg_temp.typing(301,'USD'))$$,'a delivery is typed in USD');
select lives_ok($$select pg_temp.delivery(201,'prepare',1,pg_temp.ready(301,'USD'))$$,'and made ready to record');
reset role;
-- Written directly: a settings save would refuse a currency other than the ones already recorded (0179 tests that).
insert into public.pilot_venue_settings(venue_id,owner_tenant_id,currency,version,updated_at,updated_by_actor_id)
values(pg_temp.venue(1),pg_temp.business(1),'EUR',1,now(),pg_temp.person(1));
select is(setup_internal.venue_currency(pg_temp.business(1),pg_temp.venue(1)),'EUR','now the venue uses EUR');

-- A delivery made ready before the currency was chosen.
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.record_ready(201,2,301,'USD')$$,'22023','STOCK_CURRENCY_MISMATCH','a delivery made ready in another currency is not recorded');
select lives_ok($$select pg_temp.delivery(201,'abandon',2,null)$$,'and can be given up');
reset role;
select is((select count(*)::integer from public.stock_operations where operation_key=pg_temp.k(301)),0,'nothing is in stock under its key');

-- Recording directly.
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.receive(103,'USD')$$,'22023','STOCK_CURRENCY_MISMATCH','a cost in another currency is refused');
select lives_ok($$select pg_temp.receive(103,'EUR')$$,'and the same delivery in the venue''s currency is recorded');
select lives_ok($$select pg_temp.receive(104,null)$$,'a delivery without a cost is recorded');
select lives_ok($$select pg_temp.receive(101,'USD')$$,'a repeated older delivery in USD still gets its stored answer');
reset role;
create temp table seen_receipts as select o.operation_key,m.receipt_id from public.stock_movements m join public.stock_operations o on o.id=m.operation_id
 where o.operation_key in (pg_temp.k(101),pg_temp.k(102),pg_temp.k(103)) and m.kind='receive';
grant select on seen_receipts to authenticated;
select is((select count(*)::integer from seen_receipts),3,'three deliveries with a cost are in stock');
select is((select count(*)::integer from public.stock_operations where operation_key=pg_temp.k(101)),1,'the repeated one only once');

-- Correcting.
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.correct(105,(select receipt_id from seen_receipts where operation_key=pg_temp.k(103)),'USD')$$,
 '22023','STOCK_CURRENCY_MISMATCH','a correction to another currency is refused');
select lives_ok($$select pg_temp.correct(106,(select receipt_id from seen_receipts where operation_key=pg_temp.k(102)),null)$$,
 'an older delivery in GBP can be corrected without a cost');
select lives_ok($$select public.pilot_commit_receipt(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(107),jsonb_build_object('version',1,'kind','reverse',
 'receipt_id',(select receipt_id from seen_receipts where operation_key=pg_temp.k(101)),'reason','Synthetic reversal','source_ref','Synthetic currency receipt'))$$,
 'an older delivery in USD can still be reversed');

-- Making a delivery ready.
select lives_ok($$select pg_temp.delivery(202,'save',0,pg_temp.typing(302,'USD'))$$,'typing in another currency is kept');
select throws_ok($$select pg_temp.delivery(202,'prepare',1,pg_temp.ready(302,'USD'))$$,'22023','STOCK_CURRENCY_MISMATCH','but cannot be made ready to record');
select lives_ok($$select pg_temp.delivery(202,'save',1,pg_temp.typing(302,'EUR'))$$,'the currency is corrected');
select lives_ok($$select pg_temp.delivery(202,'prepare',2,pg_temp.ready(302,'EUR'))$$,'and it is made ready');
select lives_ok($$select pg_temp.record_ready(202,3,302,'EUR')$$,'and recorded');

reset role;
select ok(not has_function_privilege(r,'stock_internal.assert_venue_currency(uuid,uuid,text)','EXECUTE'),r||' cannot call the check') from unnest(array['anon','authenticated','service_role']) r;
select ok(has_function_privilege('authenticated','public.pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb)','EXECUTE'),'making a delivery ready is still for signed-in people only');
select ok(not has_function_privilege('authenticated','stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)','EXECUTE'),'the inner writer is still private');
select lives_ok('set constraints all immediate','every deferred check passes');
select * from finish();
