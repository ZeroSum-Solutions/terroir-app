-- 0184: nobody can call the batch stock commands, whatever access they have; the single commands still work; and the
-- down file's grant opens both again. All fixtures roll back.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql

-- Who may run a function. A missing function is an error here, so "closed" never means "gone".
create function pg_temp.callers(p_function text) returns text language sql as $$select coalesce(string_agg(r,' ' order by r),'nobody')
 from unnest(array['public','anon','authenticated','service_role']) r where has_function_privilege(r,p_function::regprocedure,'execute')$$;
select is(pg_temp.callers('public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)'),'nobody','no caller role may run the batch set-up');
select is(pg_temp.callers('public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)'),'nobody','no caller role may run the batch move');
select is(pg_temp.callers('public.pilot_materialize_bottles(uuid,uuid,uuid,jsonb)'),'authenticated','signed-in people keep the single set-up');
select is(pg_temp.callers('public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb)'),'authenticated','signed-in people keep the single move');
-- Every other role on the server, by name, so a grant to one nobody thought of shows up here.
create function pg_temp.other_callers(p_function text) returns text language sql as $$select coalesce(string_agg(r.rolname::text,' ' order by r.rolname),'nobody')
 from pg_catalog.pg_roles r join pg_catalog.pg_proc p on p.oid=p_function::regprocedure
 where not r.rolsuper and r.oid<>p.proowner and has_function_privilege(r.oid,p.oid,'execute')$$;
select is(pg_temp.other_callers('public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)'),'nobody','only superusers and its owner may run the batch set-up');
select is(pg_temp.other_callers('public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)'),'nobody','only superusers and its owner may run the batch move');

-- Person 4 of the fixture only reads, as the agent viewer does. Added: 5 owns the business, 6 manages venue 1.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values('f1531000-0000-4000-8000-000000000006','authenticated','authenticated','closed-batch-6@example.test','{}','{"restaurant_name":"Synthetic closed batch"}',now(),now());
insert into public.actors(id,auth_user_id) values('f1532000-0000-4000-8000-000000000006','f1531000-0000-4000-8000-000000000006');
select setup_internal.insert_grant('f1532000-0000-4000-8000-000000000005','f1534000-0000-4000-8000-000000000001',null,'owner','f1532000-0000-4000-8000-000000000005');
select setup_internal.insert_grant('f1532000-0000-4000-8000-000000000006','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','manager','f1532000-0000-4000-8000-000000000005');

create temporary table closed_results(key text primary key,result jsonb);
grant all on closed_results to authenticated,anon;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1848000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from closed_results where key=p_key$$;
create function pg_temp.person(n integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(n::text,12,'0'),'role','authenticated')::text,true)$$;
create function pg_temp.receive(n integer,p_count integer) returns uuid language plpgsql as $$declare answer jsonb;begin
 answer:=public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic closed batch '||n,'approval_id','f1537400-0000-4000-8000-000000000001','package_id','f1537300-0000-4000-8000-000000000001','package_count',p_count::text,'cost',null));
 return (select lot_id from public.stock_cellar where receipt_id=(answer->>'receipt_id')::uuid);
end $$;
create function pg_temp.set_up_one(n integer,p_lot jsonb) returns jsonb language sql as $$select public.pilot_materialize_bottles(
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),jsonb_build_object('version',1,'lotId',p_lot))$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place(
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.move_one(n integer,b uuid,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',p_to,'reason','Synthetic single move','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s where s.bottle_id=b$$;
-- The two closed commands, run with the caller's own rights. Everyone sends these same commands.
create function pg_temp.batch_setup() returns jsonb language sql as $$select public.pilot_materialize_bottles_batch(
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(50),jsonb_build_object('version',1,'lotIds',jsonb_build_array(pg_temp.r('lot-2'))))$$;
create function pg_temp.batch_move() returns jsonb language sql as $$select public.pilot_commit_batch_move(
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(51),jsonb_build_object('version',1,'kind','batch_move',
 'packageId','f1537300-0000-4000-8000-000000000001','sourcePlaceId',pg_temp.r('home'),'destinationPlaceId',pg_temp.k(900),'quantity',2,
 'expectedSourceCount',3,'reason','Put away','confirmsBottlesPresent',true))$$;
-- Every row a stock command writes, read as the owner so the check never depends on what the signed-in person may see.
create function pg_temp.ledger() returns text language sql security definer as $$select concat_ws(' ',
 (select count(*)||':'||md5(string_agg(t::text,'|' order by t::text)) from public.stock_operations t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'),
 (select count(*)||':'||md5(string_agg(t::text,'|' order by t::text)) from public.stock_movements t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'),
 (select count(*)||':'||md5(string_agg(t::text,'|' order by t::text)) from public.stock_postings t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'),
 (select count(*)||':'||md5(string_agg(t::text,'|' order by t::text)) from public.stock_balances t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'),
 (select count(*)||':'||md5(string_agg(t::text,'|' order by t::text)) from public.physical_bottles t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'),
 (select count(*)||':'||coalesce(md5(string_agg(t::text,'|' order by t::text)),'-') from public.physical_stock_events t where owner_tenant_id='f1534000-0000-4000-8000-000000000001'))$$;

-- Two deliveries of one wine. Through single commands, the owner sets up the first and the manager makes a bin
-- and moves one bottle there. Three stay at home, which is the count the batch move names.
set local role authenticated;
select pg_temp.person(6);
insert into closed_results values('lot-1',to_jsonb(pg_temp.receive(1,4))),('lot-2',to_jsonb(pg_temp.receive(2,2)));
select pg_temp.person(5);
select lives_ok($$insert into closed_results values('set-up',pg_temp.set_up_one(3,pg_temp.r('lot-1')))$$,'the owner still sets up one delivery');
insert into closed_results values('home',(select to_jsonb(custody_location_id) from public.pilot_stock_bottles where lot_id=(pg_temp.r('lot-1')#>>'{}')::uuid limit 1));
select pg_temp.person(6);
select lives_ok($$select pg_temp.place(4,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.r('home'),
 'placeKind','bin','name','Synthetic closed batch bin'))$$,'the manager still makes a place');
insert into closed_results values('single',(select to_jsonb(bottle_id) from public.pilot_stock_bottles where lot_id=(pg_temp.r('lot-1')#>>'{}')::uuid order by bottle_id limit 1));
select is(pg_temp.move_one(5,(pg_temp.r('single')#>>'{}')::uuid,pg_temp.k(900))->'after'->>'custodyLocationId',pg_temp.k(900)::text,'the manager still moves one bottle');
select is((select custody_location_id from public.pilot_stock_bottles where bottle_id=(pg_temp.r('single')#>>'{}')::uuid),pg_temp.k(900),'and that bottle is in the bin');
insert into closed_results values('ledger',to_jsonb(pg_temp.ledger()));

-- The refusal is the database's own, so neither command starts. Its text tells it from the commands' own refusals,
-- PHYSICAL_PERMISSION_DENIED and VENUE_PLACES_DENIED, which have the same code.
select pg_temp.person(5);
select throws_ok($$select pg_temp.batch_setup()$$,'42501','permission denied for function pilot_materialize_bottles_batch','an owner cannot set up a batch');
select throws_ok($$select pg_temp.batch_move()$$,'42501','permission denied for function pilot_commit_batch_move','an owner cannot move a batch');
select pg_temp.person(6);
select throws_ok($$select pg_temp.batch_setup()$$,'42501','permission denied for function pilot_materialize_bottles_batch','a manager cannot set up a batch');
select throws_ok($$select pg_temp.batch_move()$$,'42501','permission denied for function pilot_commit_batch_move','a manager cannot move a batch');
select pg_temp.person(4);
select throws_ok($$select pg_temp.batch_setup()$$,'42501','permission denied for function pilot_materialize_bottles_batch','a read-only viewer cannot set up a batch');
select throws_ok($$select pg_temp.batch_move()$$,'42501','permission denied for function pilot_commit_batch_move','a read-only viewer cannot move a batch');
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
select throws_ok($$select pg_temp.batch_setup()$$,'42501','permission denied for function pilot_materialize_bottles_batch','a signed-out caller cannot set up a batch');
select throws_ok($$select pg_temp.batch_move()$$,'42501','permission denied for function pilot_commit_batch_move','a signed-out caller cannot move a batch');
reset role;
select is(pg_temp.ledger(),pg_temp.r('ledger')#>>'{}','the refused commands wrote nothing');

-- The down file's grant, word for word (the contract test compares them). The same commands then run, so only the
-- access was missing above.
grant execute on function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb) to authenticated;
select is(pg_temp.callers('public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)'),'authenticated','the down file opens the batch set-up to signed-in people only');
select is(pg_temp.callers('public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)'),'authenticated','the down file opens the batch move to signed-in people only');
set local role authenticated;
select pg_temp.person(4);
select throws_ok($$select pg_temp.batch_move()$$,'42501','VENUE_PLACES_DENIED','an open command still refuses a read-only viewer itself');
select pg_temp.person(6);
select is(pg_temp.batch_move()->'movedCount','2'::jsonb,'the manager''s refused move was a valid one');
select pg_temp.person(5);
select is(pg_temp.batch_setup()->'createdBottles','2'::jsonb,'the owner''s refused set-up was a valid one');
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
