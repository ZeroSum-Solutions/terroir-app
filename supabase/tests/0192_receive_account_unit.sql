-- 0192: a delivery is received against the business's package account for the outside, also after a bottle was opened
-- (which makes a second outside account, counted in millilitres). All fixtures roll back.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table unit_results(key text primary key,result jsonb);
grant all on unit_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1920000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from unit_results where key=p_key$$;
create function pg_temp.lot(p_key text) returns uuid language sql stable security definer as $$select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid$$;
create function pg_temp.wine(w integer,p_count integer) returns jsonb language sql as $$select jsonb_build_object('approval_id','f1537400-0000-4000-8000-00000000000'||w,
 'package_id','f1537300-0000-4000-8000-00000000000'||w,'package_count',p_count::text)$$;
create function pg_temp.receive(n integer,p_key text,w integer,p_count integer) returns jsonb language plpgsql as $$begin
 insert into unit_results values(p_key,public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 return pg_temp.r(p_key);
end $$;
-- Sets up the bottles of a delivery; a delivery that was refused has none to set up.
create function pg_temp.materialize(n integer,p_key text) returns void language plpgsql as $$begin
 if pg_temp.lot(p_key) is null then return; end if;
 perform public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)));
end $$;
create function pg_temp.open_one(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
 'expectedStatus',s.status,'kind','open','preservationMethod','none'))
 from (select * from public.pilot_stock_bottles where lot_id=pg_temp.lot(p_key) and status='sealed' order by bottle_id limit 1) s$$;
create function pg_temp.reverse(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'kind','reverse','receipt_id',pg_temp.r(p_key)->'receipt_id','source_ref','Synthetic correction','reason','Synthetic wrong delivery'))$$;
-- The outside accounts of the business, by unit.
create function pg_temp.outside() returns text language sql stable security definer as $$select coalesce(string_agg(unit_kind,' ' order by unit_kind),'none') from public.stock_accounts
 where owner_tenant_id='f1534000-0000-4000-8000-000000000001' and kind='external_receipt' and active$$;
-- The unit of the outside account an unscoped lookup finds first, as the receiving command used to look it up.
-- A plain scan, whatever the planner would choose: an index would always give the package account first.
create function pg_temp.first_outside() returns text language sql stable security definer set enable_indexscan=off set enable_indexonlyscan=off set enable_bitmapscan=off as $$select unit_kind from public.stock_accounts
 where owner_tenant_id='f1534000-0000-4000-8000-000000000001' and kind='external_receipt' and active limit 1$$;
-- Make the millilitre account the one an unscoped lookup returns first: write the package account again so its row is the later one.
create function pg_temp.put_package_account_last() returns void language plpgsql security definer as $$begin
 -- Writing a row again moves it behind the other one in a plain scan, but where the new version lands depends on the page, so write
 -- the two in turn until the scan returns the millilitre account first, and stop as soon as it does.
 for i in 1..8 loop
  exit when pg_temp.first_outside()='volume_ml';
  update public.stock_accounts set active=active where owner_tenant_id='f1534000-0000-4000-8000-000000000001' and kind='external_receipt'
   and unit_kind=case when i%2=1 then 'package' else 'volume_ml' end;
 end loop;
end $$;
-- The units of the accounts a delivery's postings touch, as 'account unit/lot unit' pairs that differ.
create function pg_temp.mismatched(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.stock_postings p join public.stock_accounts a on a.id=p.account_id
 join public.stock_movements m on m.id=p.movement_id where p.lot_id=pg_temp.lot(p_key) and a.unit_kind<>'package'$$;
create function pg_temp.balance(p_key text) returns text language sql stable security definer as $$select coalesce(sum(b.quantity),0)::text from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
 where a.kind='available_sealed' and b.lot_id=pg_temp.lot(p_key)$$;
create function pg_temp.closed() returns boolean language sql stable security definer as $$select
 not has_function_privilege('anon','stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)','execute')
 and has_function_privilege('authenticated','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('anon','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')$$;
create function pg_temp.definer_and_path(p_fn text) returns text language sql stable security definer as $$select p.prosecdef::text||' '||coalesce(array_to_string(p.proconfig,','),'none') from pg_proc p where p.oid=p_fn::regprocedure$$;
update public.scope_grants set can_service=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
-- The receiving command itself also reads its accounts in the order they are stored: no index hides a lookup without a unit.
set local enable_indexscan=off;set local enable_indexonlyscan=off;set local enable_bitmapscan=off;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- A first delivery makes the package account for the outside; opening one of its bottles makes the millilitre one.
select pg_temp.receive(1,'a',1,6);
select pg_temp.materialize(2,'a');
select is(pg_temp.outside(),'package','setup: the first delivery made one outside account, in packages');
select lives_ok($$select pg_temp.open_one(10,'a')$$,'setup: a bottle of the delivery is opened');
select is(pg_temp.outside(),'package volume_ml','setup: the opened bottle made a second outside account, in millilitres');
select pg_temp.put_package_account_last();
select is(pg_temp.first_outside(),'volume_ml','setup: an unscoped lookup of the outside account now finds the millilitre one first');

-- Receiving and correcting a delivery do not depend on which outside account is found first.
select lives_ok($$select pg_temp.receive(20,'b',1,3)$$,'receive: a delivery is accepted after a bottle was opened');
select is(pg_temp.balance('b'),'3','receive: its three packages are in stock');
select is(pg_temp.mismatched('b'),0::bigint,'receive: every posting of the delivery is in a package account');
select pg_temp.materialize(21,'b');
select lives_ok($$select pg_temp.reverse(30,'b')$$,'reverse: the same delivery is taken back');
select is(pg_temp.balance('b'),'0','reverse: its stock is gone');
select lives_ok($$select pg_temp.receive(40,'c',2,2)$$,'receive: a delivery of another wine is accepted too');
select is(pg_temp.mismatched('c'),0::bigint,'receive: its postings are in package accounts as well');
select is(pg_temp.outside(),'package volume_ml','accounts: no third outside account was made');

-- A replayed key returns its first answer.
select lives_ok($$select pg_temp.receive(20,'b-again',1,3)$$,'replay: the key of the delivery is sent again');
select is(pg_temp.r('b-again')-'replayed',pg_temp.r('b')-'replayed','replay: it returns its first answer');
select is(pg_temp.balance('b'),'0','replay: nothing was recorded twice');

-- Rights and settings are the ones the command had.
select ok(pg_temp.closed(),'rights: the inner command is closed to every API role, the public one is open to signed-in people only');
select is(pg_temp.definer_and_path('stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)'),'true search_path=""','settings: the inner command is security definer with an empty search path');
select is(pg_temp.definer_and_path('public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)'),'true search_path=""','settings: the public command is security definer with an empty search path');

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
