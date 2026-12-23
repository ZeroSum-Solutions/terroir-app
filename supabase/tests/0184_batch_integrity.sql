-- 0184 batch integrity: who may set up and move, what a second venue cannot reach, and which batch records are refused.
-- All fixtures roll back. Belongs in supabase/tests/. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table batch_results(key text primary key,result jsonb);
grant all on batch_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1788000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from batch_results where key=p_key$$;
create function pg_temp.actor() returns uuid language sql as $$select ('f1532000-0000-4000-8000-'||lpad(current_setting('batch_test.person'),12,'0'))::uuid$$;
create function pg_temp.person(n integer) returns void language plpgsql as $$begin
 perform set_config('batch_test.person',n::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(n::text,12,'0'),'role','authenticated')::text,true);
end $$;
create function pg_temp.scope(n integer) returns jsonb language sql as $$select jsonb_build_object('version',1,'operationKey',pg_temp.k(n),
 'actorId',pg_temp.actor(),'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001')$$;
create function pg_temp.receive(n integer,p_package integer,p_count integer) returns uuid language plpgsql as $$declare answer jsonb;begin
 answer:=public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic batch fixture '||n,'approval_id','f1537400-0000-4000-8000-00000000000'||p_package,'package_id','f1537300-0000-4000-8000-00000000000'||p_package,
 'package_count',p_count::text,'cost',null));
 return (select lot_id from public.stock_cellar where receipt_id=(answer->>'receipt_id')::uuid);
end $$;
create function pg_temp.lots(variadic p_keys text[]) returns jsonb language sql as $$select jsonb_build_object('version',1,'lotIds',
 jsonb_agg(pg_temp.r(k) order by (pg_temp.r(k)#>>'{}') collate "C")) from unnest(p_keys) k$$;
create function pg_temp.setup(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_materialize_bottles_batch('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.batch(p_from uuid,p_to uuid,p_count integer,p_expected integer,p_package integer default 1) returns jsonb language sql as $$select jsonb_build_object(
 'version',1,'kind','batch_move','packageId','f1537300-0000-4000-8000-00000000000'||p_package,'sourcePlaceId',p_from,'destinationPlaceId',p_to,'quantity',p_count,
 'expectedSourceCount',p_expected,'reason','Put away','confirmsBottlesPresent',true)$$;
create function pg_temp.move_many(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_batch_move('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.recount_at(n integer,p_lot jsonb,p_place uuid,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;l jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',p_lot,'custodyLocationId',p_place))));
 l:=s->'lots'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),pg_temp.scope(n+1)||jsonb_build_object('version',2,'kind','physical_count',
 'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))));
end $$;
-- Everything below that reads or doctors stored rows runs as the owner.
create function pg_temp.operation(n integer) returns public.stock_operations language sql security definer as $$select o from public.stock_operations o
 where o.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and o.operation_key=pg_temp.k(n)$$;
-- The checks on a stored receipt with some fields changed. The row itself never changes.
create function pg_temp.check_setup(n integer,p_change jsonb default '{}') returns void language plpgsql as $$declare o public.stock_operations%rowtype;begin
 o:=pg_temp.operation(n);o.result:=o.result||p_change;perform stock_internal.check_setup_batch(o);end $$;
create function pg_temp.check_move(n integer,p_change jsonb default '{}') returns void language plpgsql as $$declare o public.stock_operations%rowtype;begin
 o:=pg_temp.operation(n);o.result:=o.result||p_change;perform stock_internal.check_batch_move(o);end $$;
-- One changed lot entry of a set-up receipt with one lot, and the matching total.
create function pg_temp.lot_entry(n integer,p_change jsonb,p_total jsonb) returns jsonb language sql as $$select jsonb_build_object('lots',
 jsonb_build_array((pg_temp.operation(n)).result->'lots'->0||p_change),'createdBottles',p_total)$$;
create function pg_temp.bottles_of(p_key text) returns bigint language sql security definer as $$select count(*) from public.physical_bottles where to_jsonb(lot_id)=pg_temp.r(p_key)$$;
create function pg_temp.lots_there(variadic p_keys text[]) returns bigint language sql as $$select sum(pg_temp.bottles_of(k))::bigint from unnest(p_keys) k$$;
create function pg_temp.moved_as(p_key text) returns text language sql security definer as $$select string_agg(named.key||':'||b.lot_ordinal,' ' order by item.position)
 from jsonb_array_elements(pg_temp.r(p_key)->'moved') with ordinality item(value,position) join public.physical_bottles b on b.id=(item.value->>'bottleId')::uuid
 join batch_results named on named.key like 'lot-%' and named.result=to_jsonb(b.lot_id)$$;
create function pg_temp.kinds() returns text language sql security definer as $$select coalesce(string_agg(distinct kind,' ' order by kind),'none') from public.stock_operations
 where owner_tenant_id='f1534000-0000-4000-8000-000000000001' and kind in ('physical_materialize_batch','venue_sealed_batch_move')$$;
-- All stock of the business, to show that a refused command wrote nothing.
create function pg_temp.stock_now() returns text language sql security definer as $$select md5(concat_ws('|',
 (select count(*) from public.stock_operations where owner_tenant_id=t),(select count(*) from public.stock_movements where owner_tenant_id=t),
 (select count(*) from public.physical_stock_events where owner_tenant_id=t),
 (select string_agg(b::text,',' order by b.id) from public.physical_bottles b where b.owner_tenant_id=t),
 (select string_agg(s::text,',' order by s.lot_id,s.account_id) from public.stock_balances s where s.owner_tenant_id=t)))
 from (select 'f1534000-0000-4000-8000-000000000001'::uuid as t) business$$;
create function pg_temp.keep_stock() returns void language sql as $$insert into batch_results values('stock',to_jsonb(pg_temp.stock_now()))
 on conflict(key) do update set result=excluded.result$$;
create function pg_temp.same_stock() returns boolean language sql as $$select to_jsonb(pg_temp.stock_now())=pg_temp.r('stock')$$;
-- Fixture person 4 may read the catalog, and has only the named stock permissions.
create function pg_temp.only(variadic p_allowed text[]) returns void language sql security definer as $$update public.scope_grants set can_service='service'=any(p_allowed),
 can_count='count'=any(p_allowed),can_place_sealed='place'=any(p_allowed),can_manage_places='manage'=any(p_allowed) where id='f1536000-0000-4000-8000-000000000004'$$;
create function pg_temp.single_setup(n integer,p_key text) returns jsonb language sql as $$select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001',
 'f1535000-0000-4000-8000-000000000001',pg_temp.k(n),jsonb_build_object('version',1,'lotId',pg_temp.r(p_key)))$$;
-- Later work on one bottle.
create function pg_temp.command(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 pg_temp.scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=b$$;
create function pg_temp.dispose(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.serve(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.move_one(n integer,b uuid,p_package integer,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-00000000000'||p_package,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',p_to,'reason','Synthetic single move','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s where s.bottle_id=b$$;
create function pg_temp.sealed_bottle(p_key text) returns uuid language sql security definer as $$select b.id from public.physical_bottles b
 where to_jsonb(b.lot_id)=pg_temp.r(p_key) and b.status='sealed' and not b.retired order by b.lot_ordinal limit 1$$;
create function pg_temp.reverse_lot(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'kind','reverse','source_ref','Synthetic batch correction','reason','Synthetic correction','receipt_id',
 (select receipt_id from public.stock_cellar where to_jsonb(lot_id)=pg_temp.r(p_key))))$$;
-- The guard of the 0178 down file, for this business only, so rows of a local demo cannot answer for it.
create function pg_temp.down_guard() returns void language plpgsql as $$begin
 if exists(select 1 from public.stock_operations where kind in ('physical_materialize_batch','venue_sealed_batch_move')
 and owner_tenant_id='f1534000-0000-4000-8000-000000000001') then
 raise exception using errcode='55000',message='BATCH_MOVES_DOWN_REQUIRES_NO_ROWS';end if;end $$;

update public.scope_grants set can_service=true,can_count=true,can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
-- Person 5 works at the second venue of the same business, with every permission there and none at the first.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_service,can_count,can_place_sealed,can_manage_places,granted_by_actor_id)
values('f1536000-0000-4000-8000-000000000185','f1532000-0000-4000-8000-000000000005','f1534000-0000-4000-8000-000000000001','business','venue','f1535000-0000-4000-8000-000000000002',
 'staff',true,true,true,true,true,'f1532000-0000-4000-8000-000000000001');
insert into public.custody_locations(id,tenant_id,venue_id,kind,name) values(pg_temp.k(902),'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002','venue','Synthetic second venue');

select pg_temp.person(2);
-- Oldest first. lot-old is received first and never set up. lot-a and lot-b follow with the same package.
insert into batch_results values('lot-old',to_jsonb(pg_temp.receive(1,1,3)));
insert into batch_results values('lot-a',to_jsonb(pg_temp.receive(2,1,2)));
insert into batch_results values('lot-b',to_jsonb(pg_temp.receive(3,1,2)));
insert into batch_results values('lot-service',to_jsonb(pg_temp.receive(4,2,1)));
insert into batch_results values('lot-count',to_jsonb(pg_temp.receive(5,2,1)));
insert into batch_results values('lot-place',to_jsonb(pg_temp.receive(6,2,1)));
insert into batch_results values('lot-later',to_jsonb(pg_temp.receive(7,2,4)));
insert into batch_results values('lot-600',to_jsonb(pg_temp.receive(8,3,600)));
insert into batch_results values('lot-601',to_jsonb(pg_temp.receive(9,3,600)));
insert into batch_results values('lot-400',to_jsonb(pg_temp.receive(10,3,400)));
insert into batch_results select 'home',to_jsonb(id) from public.custody_locations where venue_id='f1535000-0000-4000-8000-000000000001' and kind='venue';
create function pg_temp.home() returns uuid language sql as $$select (pg_temp.r('home')#>>'{}')::uuid$$;

-- The 0178 down guard refuses for each kind by itself.
select pg_temp.person(1);
select is(pg_temp.kinds(),'none','no batch row exists yet');
select lives_ok('select pg_temp.down_guard()','without batch rows the down guard lets the file run');
create function pg_temp.guard_after_setup() returns void language plpgsql as $$begin
 perform pg_temp.setup(20,pg_temp.lots('lot-a'));
 if pg_temp.kinds()<>'physical_materialize_batch' then raise exception 'FIXTURE_NOT_ONLY_SETUP';end if;
 perform pg_temp.down_guard();end $$;
select throws_ok('select pg_temp.guard_after_setup()','55000','BATCH_MOVES_DOWN_REQUIRES_NO_ROWS','one batch set-up alone stops the down migration');
select is(pg_temp.kinds(),'none','that set-up was rolled back');
insert into batch_results values('single-a',pg_temp.single_setup(21,'lot-a')),('single-b',pg_temp.single_setup(22,'lot-b'));
insert into batch_results values('bin',pg_temp.place(23,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.home(),'placeKind','bin','name','Synthetic integrity bin')));

-- The oldest set-up delivery goes first. The expected bottles are written out, not computed with the rule under test.
insert into batch_results values('move',pg_temp.move_many(24,pg_temp.batch(pg_temp.home(),pg_temp.k(900),3,4)));
select is(pg_temp.moved_as('move'),'lot-a:1 lot-a:2 lot-b:1','both bottles of the older set-up delivery go, then the first of the next');
select is(pg_temp.bottles_of('lot-old'),0::bigint,'the oldest delivery is not set up, so none of it is taken');
select is((select sum(b.quantity)::bigint from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
 where to_jsonb(b.lot_id)=pg_temp.r('lot-old') and a.custody_location_id=pg_temp.home() and a.kind='available_sealed'),3::bigint,'and its three bottles are still counted at the old place');
select is(pg_temp.kinds(),'venue_sealed_batch_move','a batch move is the only batch row');
select throws_ok('select pg_temp.down_guard()','55000','BATCH_MOVES_DOWN_REQUIRES_NO_ROWS','one batch move alone stops the down migration');

-- Permissions. Each of the three set-up permissions is enough by itself. Only 'place' moves bottles.
set local role authenticated;
select pg_temp.person(4);
select pg_temp.only('service');
insert into batch_results values('service-setup',pg_temp.setup(30,pg_temp.lots('lot-service')));
select is(pg_temp.r('service-setup')->'createdBottles','1'::jsonb,'service access alone sets up a delivery');
select pg_temp.only('count');
insert into batch_results values('count-setup',pg_temp.setup(31,pg_temp.lots('lot-count')));
select is(pg_temp.r('count-setup')->'createdBottles','1'::jsonb,'count access alone sets up a delivery');
select pg_temp.only('place');
insert into batch_results values('place-setup',pg_temp.setup(32,pg_temp.lots('lot-place')));
select is(pg_temp.r('place-setup')->'createdBottles','1'::jsonb,'place access alone sets up a delivery');
select pg_temp.keep_stock();
select pg_temp.only('manage');
select throws_ok($$select pg_temp.setup(33,pg_temp.lots('lot-later'))$$,'42501','PHYSICAL_PERMISSION_DENIED','managing places does not set up a delivery');
select throws_ok($$select pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','VENUE_PLACES_DENIED','managing places does not move bottles');
select pg_temp.only('service');
select throws_ok($$select pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','VENUE_PLACES_DENIED','service access alone does not move bottles');
select pg_temp.only('count');
select throws_ok($$select pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','VENUE_PLACES_DENIED','count access alone does not move bottles');
select pg_temp.only('service','count','manage');
select throws_ok($$select pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','VENUE_PLACES_DENIED','the three together do not move bottles either');
select ok(pg_temp.same_stock(),'no refused command wrote anything');
select pg_temp.only('place');
insert into batch_results values('place-move',pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1)));
select is(pg_temp.moved_as('place-move'),'lot-b:2','place access alone moves the same request');

-- Another venue of the same business. Its worker has every permission there and names lots and places of the first venue.
select pg_temp.person(5);
select pg_temp.keep_stock();
create function pg_temp.setup_there(c jsonb) returns jsonb language sql as $$select public.pilot_materialize_bottles_batch('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(40),c)$$;
create function pg_temp.move_there(c jsonb) returns jsonb language sql as $$select public.pilot_commit_batch_move('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(41),c)$$;
select throws_ok($$select pg_temp.setup_there(pg_temp.lots('lot-later'))$$,'22023','PHYSICAL_LOT_UNAVAILABLE','a delivery of the first venue cannot be set up from the second');
select throws_ok($$select pg_temp.setup_there(pg_temp.lots('lot-a'))$$,'22023','PHYSICAL_LOT_UNAVAILABLE','a delivery that is set up at the first venue is not reported to the second');
select throws_ok($$select pg_temp.move_there(pg_temp.batch(pg_temp.k(900),pg_temp.home(),1,4))$$,'23514','VENUE_PLACE_HIERARCHY_INVALID','two places of the first venue are refused');
select throws_ok($$select pg_temp.move_there(pg_temp.batch(pg_temp.k(900),pg_temp.k(902),1,4))$$,'23514','VENUE_PLACE_HIERARCHY_INVALID','bottles cannot be taken from the first venue');
select throws_ok($$select pg_temp.move_there(pg_temp.batch(pg_temp.k(902),pg_temp.k(900),1,4))$$,'23514','VENUE_PLACE_HIERARCHY_INVALID','bottles cannot be put in the first venue');
select throws_ok($$select pg_temp.setup(42,pg_temp.lots('lot-later'))$$,'42501','PHYSICAL_PERMISSION_DENIED','the worker of the second venue has no set-up access at the first');
select throws_ok($$select pg_temp.move_many(43,pg_temp.batch(pg_temp.k(900),pg_temp.home(),1,4))$$,'42501','VENUE_PLACES_DENIED','and cannot move bottles there');
select pg_temp.person(1);
select throws_ok($$select pg_temp.move_many(43,pg_temp.batch(pg_temp.k(900),pg_temp.k(902),1,4))$$,'23514','VENUE_PLACE_HIERARCHY_INVALID','bottles of the first venue cannot be sent to the second');
select ok(pg_temp.same_stock(),'nothing changed at the first venue');

-- The 1,000 bottle limit of the whole batch: both deliveries fit alone, and together neither is set up.
select throws_ok($$select pg_temp.setup(50,pg_temp.lots('lot-600','lot-601'))$$,'22023','PHYSICAL_BATCH_TOO_LARGE','1,200 bottles in one batch are refused');
select is(pg_temp.lots_there('lot-600','lot-601'),0::bigint,'and no bottle of the first delivery stays');

-- A set-up receipt stays true after later work on its lot.
insert into batch_results values('later',pg_temp.setup(51,pg_temp.lots('lot-later')));
insert into batch_results values('later-again',pg_temp.setup(52,pg_temp.lots('lot-later'))),('a-again',pg_temp.setup(53,pg_temp.lots('lot-a')));
insert into batch_results values('later-single',pg_temp.single_setup(54,'lot-later'));
reset role;
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.r('later-again')->'lots'->0->'created','false'::jsonb,'the second batch says that the bottles were there');
select lives_ok('select pg_temp.check_setup(51)','a later single set-up leaves the receipt valid');
insert into batch_results values('found',pg_temp.recount_at(60,pg_temp.r('lot-later'),pg_temp.home(),6));
select is(pg_temp.bottles_of('lot-later'),6::bigint,'a count finds two more bottles');
select lives_ok('select pg_temp.check_setup(51)','a count that finds more leaves the receipt valid');
insert into batch_results values('missing',pg_temp.recount_at(62,pg_temp.r('lot-later'),pg_temp.home(),3));
insert into batch_results values('found-again',pg_temp.recount_at(64,pg_temp.r('lot-later'),pg_temp.home(),5));
select is(pg_temp.bottles_of('lot-later'),8::bigint,'retired bottles stay on record');
select lives_ok('select pg_temp.check_setup(51)','so do a count that finds fewer and one that finds more again');

-- Pouring, wasting, closing, moving, writing off, selling and undoing change bottles, never how many the set-up made.
insert into batch_results values('open-bottle',to_jsonb(pg_temp.sealed_bottle('lot-later')));
create function pg_temp.open_bottle() returns uuid language sql as $$select (pg_temp.r('open-bottle')#>>'{}')::uuid$$;
insert into batch_results values('s-open',pg_temp.serve(100,pg_temp.open_bottle(),'open','{"preservationMethod":"none"}'));
insert into batch_results values('s-pour',pg_temp.serve(101,pg_temp.open_bottle(),'pour','{"amountMl":150}'));
insert into batch_results values('s-undo',pg_temp.serve(102,pg_temp.open_bottle(),'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(101),'restoreMl',150,'confirmsSameBottlePresent',true)));
select lives_ok('select pg_temp.check_setup(51)','an open bottle, a pour and its undo leave the receipt valid');
insert into batch_results values('s-waste',pg_temp.serve(103,pg_temp.open_bottle(),'waste','{"amountMl":750,"reason":"Synthetic waste"}'));
insert into batch_results values('s-close',pg_temp.serve(104,pg_temp.open_bottle(),'close'));
select lives_ok('select pg_temp.check_setup(51)','so do a waste and an empty bottle');
insert into batch_results values('lost-bottle',to_jsonb(pg_temp.sealed_bottle('lot-later')));
insert into batch_results values('s-lost',pg_temp.dispose(105,(pg_temp.r('lost-bottle')#>>'{}')::uuid,'write_off','{"reason":"broken","note":null}'));
select lives_ok('select pg_temp.check_setup(51)','so does a write-off');
insert into batch_results values('s-back',pg_temp.dispose(106,(pg_temp.r('lost-bottle')#>>'{}')::uuid,'undo',
 jsonb_build_object('reversalOfOperationKey',pg_temp.k(105),'restoreMl',750,'restoreStatus','sealed','confirmsSameBottlePresent',true)));
insert into batch_results values('s-sale',pg_temp.dispose(107,pg_temp.sealed_bottle('lot-later'),'sell_bottle'));
select lives_ok('select pg_temp.check_setup(51)','so do its undo and the sale of a whole bottle');
insert into batch_results values('s-move',pg_temp.move_one(108,pg_temp.sealed_bottle('lot-later'),2,pg_temp.k(900)));
insert into batch_results values('s-moves',pg_temp.move_many(109,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,(select count(*)::integer from public.physical_bottles b
 join public.stock_lots l on l.id=b.lot_id where b.custody_location_id=pg_temp.home() and b.status='sealed' and not b.retired and l.package_id='f1537300-0000-4000-8000-000000000002'),2)));
select lives_ok('select pg_temp.check_setup(51)','so do a single move and a batch move');
-- A reversed delivery keeps its retired bottles and its first posting.
insert into batch_results values('lot-reversed',to_jsonb(pg_temp.receive(11,2,2)));
insert into batch_results values('reversed-setup',pg_temp.setup(55,pg_temp.lots('lot-reversed')));
select lives_ok('select pg_temp.check_setup(55)','a set-up of two bottles is valid');
insert into batch_results values('reversal',pg_temp.reverse_lot(56,'lot-reversed'));
select is((select count(*) from public.physical_bottles where to_jsonb(lot_id)=pg_temp.r('lot-reversed') and retired),2::bigint,'the reversed delivery retires both bottles');
select lives_ok('select pg_temp.check_setup(55)','a reversed delivery leaves the receipt valid');

-- A single set-up at the very same time counts as later. One microsecond earlier does not.
create function pg_temp.check_setup_beside(n integer,p_single integer,p_after interval) returns void language plpgsql as $$declare o public.stock_operations%rowtype;begin
 o:=pg_temp.operation(n);o.committed_at:=(pg_temp.operation(p_single)).committed_at+p_after;perform stock_internal.check_setup_batch(o);end $$;
select lives_ok($$select pg_temp.check_setup_beside(51,54,'0')$$,'a single set-up at the same time as the batch is allowed');
select throws_ok($$select pg_temp.check_setup_beside(51,54,'1 microsecond')$$,'23514','PHYSICAL_SETUP_ORIGIN','a single set-up before the batch is refused');

-- A set-up receipt that is not true. Key 51 created four bottles, 52 found them there, and 53 found a single set-up.
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":null}','0'))$$,'23514','PHYSICAL_RESULT_BINDING','a missing count is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":"4"}','4'))$$,'23514','PHYSICAL_RESULT_BINDING','a count in text is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"created":null}','0'))$$,'23514','PHYSICAL_RESULT_BINDING','a missing created mark is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"created":"true"}','4'))$$,'23514','PHYSICAL_RESULT_BINDING','a created mark in text is refused');
select throws_ok($$select pg_temp.check_setup(51,'{"createdBottles":null}')$$,'23514','PHYSICAL_RESULT_BINDING','a missing total is refused');
select throws_ok($$select pg_temp.check_setup(51,'{"createdBottles":"4"}')$$,'23514','PHYSICAL_RESULT_BINDING','a total in text is refused');
select throws_ok($$select pg_temp.check_setup(51,'{"createdBottles":3}')$$,'23514','PHYSICAL_RESULT_BINDING','a total that is not the sum is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":3}','3'))$$,'23514','PHYSICAL_SETUP_ORIGIN','too few created bottles are refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":6}','6'))$$,'23514','PHYSICAL_SETUP_ORIGIN','bottles that a count found are not claimed by the set-up');
select throws_ok($$select pg_temp.check_setup(52,pg_temp.lot_entry(52,'{"created":true}','4'))$$,'23514','PHYSICAL_SETUP_ORIGIN','a second batch cannot say that it created the same lot');
select throws_ok($$select pg_temp.check_setup(53,pg_temp.lot_entry(53,'{"created":true}','2'))$$,'23514','PHYSICAL_SETUP_ORIGIN','a batch cannot claim a lot that a single set-up created');

select throws_ok($$select pg_temp.check_setup(51,'{"lots":{"lotId":"x"}}')$$,'23514','PHYSICAL_RESULT_BINDING','lots that are no list are refused');
select throws_ok($$select pg_temp.check_setup(51,'{"lots":null}')$$,'23514','PHYSICAL_RESULT_BINDING','so are missing lots');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":0}','0'))$$,'23514','PHYSICAL_RESULT_BINDING','a lot without bottles is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"extra":1}','4'))$$,'23514','PHYSICAL_RESULT_BINDING','an unknown field of a lot is refused');
select throws_ok($$select pg_temp.check_setup(51,'{"createdBottles":4.0}')$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','a total written as 4.0 is refused');
select throws_ok($$select pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":4.0}','4'))$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','a count written as 4.0 is refused');
-- The same receipt, carried to another venue or business where these bottles are not.
create function pg_temp.check_setup_in(p_tenant uuid,p_venue uuid) returns void language plpgsql as $$declare o public.stock_operations%rowtype;begin
 o:=pg_temp.operation(51);o.owner_tenant_id:=p_tenant;o.venue_id:=p_venue;
 o.canonical_payload:=stock_internal.command_payload(p_tenant,p_venue,o.actor_id,o.canonical_payload->4);
 o.result:=o.result||jsonb_build_object('tenantId',p_tenant,'venueId',p_venue);perform stock_internal.check_setup_batch(o);end $$;
select lives_ok($$select pg_temp.check_setup_in('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')$$,'the receipt is valid at its own venue');
select throws_ok($$select pg_temp.check_setup_in('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002')$$,'23514','PHYSICAL_RESULT_BINDING','a lot of another venue is refused');
select throws_ok($$select pg_temp.check_setup_in('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003')$$,'23514','PHYSICAL_RESULT_BINDING','a lot of another business is refused');
-- One extra bottle that is already retired, and a receipt that claims it. Only the received quantity shows that it is wrong.
create function pg_temp.check_extra_bottle() returns void language plpgsql as $$begin
 insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status,retired)
 select b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,b.custody_location_id,b.lot_ordinal+1,b.captured_capacity_ml,b.captured_capacity_ml,'sealed',true
 from public.physical_bottles b where to_jsonb(b.lot_id)=pg_temp.r('lot-later') order by b.lot_ordinal desc limit 1;
 perform pg_temp.check_setup(51,pg_temp.lot_entry(51,'{"bottleCount":5}','5'));end $$;
select throws_ok('select pg_temp.check_extra_bottle()','23514','PHYSICAL_SETUP_ORIGIN','more created bottles than were received are refused');

-- A set-up with an effect on stock. The added row is rolled back with the refusal.
create function pg_temp.stray(n integer,p_what text) returns void language plpgsql as $$declare o public.stock_operations%rowtype;m public.stock_movements%rowtype;e public.physical_stock_events%rowtype;begin
 o:=pg_temp.operation(n);
 select sample.* into e from public.physical_stock_events sample where sample.operation_id=(pg_temp.operation(24)).id and sample.entry_ordinal=0;
 select sample.* into m from public.stock_movements sample where sample.id=e.movement_id;
 if p_what='conversion' then
 insert into public.stock_conversions(movement_id,bottle_id,packages_opened,volume_per_package_ml,opened_volume_ml) values(e.movement_id,e.bottle_id,1,375,375);
 perform stock_internal.check_batch_move(o);return;end if;
 m.id:=gen_random_uuid();m.operation_id:=o.id;m.actor_id:=o.actor_id;m.grant_id:=o.grant_id;m.grant_scope_kind:=o.grant_scope_kind;
 e.id:=gen_random_uuid();e.operation_id:=o.id;e.actor_ref:=o.actor_id;e.movement_id:=null;
 if p_what='movement' then insert into public.stock_movements select m.*;
 elsif p_what='receipt' then insert into public.receipts(owner_tenant_id,venue_id,destination_location_id,operation_id,source_system,source_ref,received_by_actor_id,received_at)
 values(o.owner_tenant_id,o.venue_id,pg_temp.home(),o.id,'manual_pilot','Synthetic stray receipt',o.actor_id,o.committed_at);
 elsif p_what='observation' then insert into public.pilot_pos_observations values(gen_random_uuid(),o.owner_tenant_id,o.venue_id,o.id,'manual_pos','synthetic-stray','1',
 'f1537300-0000-4000-8000-000000000001',150,'sale',o.committed_at,o.committed_at,'Synthetic stray sale','manual',o.payload_sha256);
 else insert into public.physical_stock_events select e.*;end if;
 perform stock_internal.check_setup_batch(o);end $$;
select throws_ok($$select pg_temp.stray(51,'movement')$$,'23514','PHYSICAL_UNEXPECTED_EFFECT','a set-up with a stock movement is refused');
select throws_ok($$select pg_temp.stray(51,'event')$$,'23514','PHYSICAL_MOVEMENT_BINDING','a bottle event needs a movement of its own operation (0161), and a set-up may have none');
select throws_ok($$select pg_temp.stray(51,'receipt')$$,'23514','PHYSICAL_UNEXPECTED_EFFECT','a set-up with a receipt is refused');
select throws_ok($$select pg_temp.stray(51,'observation')$$,'23514','PHYSICAL_UNEXPECTED_EFFECT','a set-up with a sale record is refused');

-- The limit in the check itself. The command never gets this far, so the bottles are made by hand, as the owner. The function always
-- ends in an error, so those bottles are rolled back; LARGE_BATCH_ACCEPTED means that the check let them pass.
create function pg_temp.check_large(variadic p_keys text[]) returns void language plpgsql as $$declare o public.stock_operations%rowtype;c jsonb:=pg_temp.lots(variadic p_keys);begin
 insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status)
 select lot.owner_tenant_id,'f1535000-0000-4000-8000-000000000001',lot.id,'f1537100-0000-4000-8000-000000000001',pg_temp.home(),n,1500,1500,'sealed'
 from public.stock_lots lot cross join lateral generate_series(1,(select sum(balance.quantity)::integer from public.stock_balances balance join public.stock_accounts account
 on account.id=balance.account_id where balance.lot_id=lot.id and account.kind='available_sealed')) n where c->'lotIds' ? lot.id::text;
 o:=pg_temp.operation(51);o.canonical_payload:=stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c);
 o.result:=o.result||jsonb_build_object('command',c,'createdBottles',pg_temp.lots_there(variadic p_keys),'lots',(select jsonb_agg(jsonb_build_object('lotId',item,'bottleCount',
 (select count(*) from public.physical_bottles where to_jsonb(lot_id)=item),'created',true) order by position) from jsonb_array_elements(c->'lotIds') with ordinality listed(item,position)));
 perform stock_internal.check_setup_batch(o);raise exception using errcode='P0001',message='LARGE_BATCH_ACCEPTED';end $$;
select throws_ok($$select pg_temp.check_large('lot-600','lot-400')$$,'P0001','LARGE_BATCH_ACCEPTED','exactly 1,000 created bottles pass the check');
select throws_ok($$select pg_temp.check_large('lot-600','lot-601')$$,'23514','PHYSICAL_RESULT_BINDING','1,200 created bottles do not');

-- A batch move whose record or effects are not what it says. Each one is refused by the check of batch moves itself.
select lives_ok('select pg_temp.check_move(24)','the stored move is valid');
select throws_ok($$select pg_temp.check_move(24,'{"movedCount":2}')$$,'23514','VENUE_BATCH_MOVE_RECEIPT','another number of moved bottles is refused');
select throws_ok($$select pg_temp.check_move(24,jsonb_build_object('moved',((pg_temp.operation(24)).result->'moved')-0))$$,'23514','VENUE_BATCH_MOVE_RECEIPT','a bottle left off the receipt is refused');
select throws_ok($$select pg_temp.stray(24,'conversion')$$,'23514','VENUE_BATCH_MOVE_EFFECT','a move that also opens a bottle is refused');
create function pg_temp.corrupt() returns trigger language plpgsql as $$declare mode text:=current_setting('batch_test.corruption',true);begin
 if tg_table_name='stock_movements' then
 if mode='kind' then new.kind:='count';
 elsif mode='reason' then new.source_ref:='Another reason';
 elsif mode='receipt' then select r.id into strict new.receipt_id from public.receipts r where r.owner_tenant_id=new.owner_tenant_id and r.venue_id=new.venue_id and r.id<>new.receipt_id order by r.id limit 1;end if;
 elsif tg_table_name='stock_postings' then
 if mode='postings' then new.posting_ordinal:=3-new.posting_ordinal;end if;
 -- Two bottles of one lot share one movement, and the receipt says so too. The second movement belongs to no bottle.
 elsif tg_table_name='stock_operations' then
 if mode='shared' and new.kind='venue_sealed_batch_move' then new.result:=jsonb_set(new.result,'{moved,1,movementId}',new.result#>'{moved,0,movementId}');end if;
 elsif tg_table_name='physical_stock_events' then
 if mode='shared' and new.entry_ordinal=1 then select (o.result#>>'{moved,0,movementId}')::uuid into strict new.movement_id from public.stock_operations o where o.id=new.operation_id;end if;
 end if;return new;end $$;
set constraints all immediate;
set constraints all deferred;
create trigger a_batch_corrupt before insert on public.stock_operations for each row execute function pg_temp.corrupt();
create trigger a_batch_corrupt before insert on public.stock_movements for each row execute function pg_temp.corrupt();
create trigger a_batch_corrupt before insert on public.stock_postings for each row execute function pg_temp.corrupt();
create trigger a_batch_corrupt before insert on public.physical_stock_events for each row execute function pg_temp.corrupt();
insert into batch_results values('spare',pg_temp.batch(pg_temp.k(900),pg_temp.home(),2,4));
select pg_temp.keep_stock();
select set_config('batch_test.corruption','kind',true);
select throws_ok($$select pg_temp.move_many(70,pg_temp.r('spare'))$$,'23514','PHYSICAL_MOVEMENT_BINDING','a movement of another kind is refused as soon as its event is written (0161)');
select set_config('batch_test.corruption','reason',true);
select throws_ok($$select pg_temp.move_many(70,pg_temp.r('spare'))$$,'23514','VENUE_BATCH_MOVE_BINDING','a movement with another reason is refused');
select set_config('batch_test.corruption','receipt',true);
select throws_ok($$select pg_temp.move_many(70,pg_temp.r('spare'))$$,'23514','VENUE_BATCH_MOVE_BINDING','a movement on another delivery is refused');
select set_config('batch_test.corruption','postings',true);
select throws_ok($$select pg_temp.move_many(70,pg_temp.r('spare'))$$,'23514','VENUE_BATCH_MOVE_BINDING','postings in the wrong order are refused');
select set_config('batch_test.corruption','shared',true);
select throws_ok($$select pg_temp.move_many(70,pg_temp.r('spare'))$$,'23514','VENUE_BATCH_MOVE_BINDING','two bottles cannot share a movement');
select set_config('batch_test.corruption','',true);
select ok(pg_temp.same_stock(),'no refused move wrote anything');
insert into batch_results values('spare-move',pg_temp.move_many(70,pg_temp.r('spare')));
select is(pg_temp.moved_as('spare-move'),'lot-a:1 lot-a:2','the same request commits when nothing is changed, with two bottles of one delivery');
set constraints all immediate;
set constraints all deferred;
drop trigger a_batch_corrupt on public.stock_operations;
drop trigger a_batch_corrupt on public.stock_movements;
drop trigger a_batch_corrupt on public.stock_postings;
drop trigger a_batch_corrupt on public.physical_stock_events;

-- A stored event without a usable version. The triggers of 0154 and 0161 stop such a row, so they are off while it is made. The refusal rolls it all back.
create function pg_temp.check_versions(p_before jsonb,p_after jsonb) returns void language plpgsql as $$begin
 execute 'alter table public.physical_stock_events disable trigger user';
 update public.physical_stock_events e set before_state=e.before_state||jsonb_build_object('stateVersion',p_before),after_state=e.after_state||jsonb_build_object('stateVersion',p_after)
 where e.operation_id=(pg_temp.operation(24)).id and e.entry_ordinal=0;
 if not found then raise exception 'FIXTURE_EVENT_MISSING';end if;
 perform pg_temp.check_move(24);end $$;
select throws_ok($$select pg_temp.check_versions('null','null')$$,'23514','VENUE_BATCH_MOVE_BINDING','a missing version is refused');
select throws_ok($$select pg_temp.check_versions('-1','0')$$,'23514','VENUE_BATCH_MOVE_BINDING','a negative version is refused');
select throws_ok($$select pg_temp.check_versions('"0"','"1"')$$,'23514','VENUE_BATCH_MOVE_BINDING','a version in text is refused');
select lives_ok('select pg_temp.check_move(24)','the stored event itself is unchanged');

-- The planner can answer both lookups of the set-up check from the new indexes.
create function pg_temp.plan_of(p_query text) returns text language plpgsql as $$declare line text;plan text:='';begin
 perform set_config('enable_seqscan','off',true);
 for line in execute 'explain '||p_query loop plan:=plan||line||chr(10);end loop;
 perform set_config('enable_seqscan','on',true);return plan;end $$;
select matches(pg_temp.plan_of($$select 1 from public.stock_operations o where o.kind='physical_materialize_batch' and o.result->'lots' @> jsonb_build_array(jsonb_build_object('lotId','x','created',true))$$),
 'stock_operations_batch_setup_lots_idx','an earlier batch is found through its index');
select matches(pg_temp.plan_of($$select 1 from public.stock_operations o where o.kind='physical_materialize' and o.result->>'lotId'='x' and o.committed_at<now()$$),
 'stock_operations_single_setup_lot_idx','an earlier single set-up is found through its index');

-- Settling a batch that never got its answer. Package 1 has two bottles in the bin and two at home.
create function pg_temp.settle(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_settle_batch('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.given_up() returns bigint language sql security definer as $$select count(*) from public.pilot_given_up_keys where owner_tenant_id='f1534000-0000-4000-8000-000000000001'$$;
-- Made here, as the owner: a signed-in person cannot change a grant, an actor or a venue.
create function pg_temp.revoke_four() returns boolean language sql security definer as $$update public.scope_grants set revoked_at=greatest(clock_timestamp(),granted_at),
 revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1536000-0000-4000-8000-000000000004' returning revoked_at is not null$$;
create function pg_temp.turn_off(n integer,p_off boolean) returns void language sql security definer as $$update public.actors set disabled_at=case when p_off then clock_timestamp() end
 where id=('f1532000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.archive(p_business boolean,p_venue boolean) returns void language sql security definer as $$
 update public.tenants set archived_at=case when p_business then clock_timestamp() end where id='f1534000-0000-4000-8000-000000000001';
 update public.venues set archived_at=case when p_venue then clock_timestamp() end where id='f1535000-0000-4000-8000-000000000001'$$;
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,granted_by_actor_id)
values('f1536000-0000-4000-8000-000000000186','f1532000-0000-4000-8000-000000000005','f1534000-0000-4000-8000-000000000002','business','business_all','staff',true,'f1532000-0000-4000-8000-000000000001');
insert into batch_results values('late',pg_temp.batch(pg_temp.k(900),pg_temp.home(),1,2));
set local role authenticated;
select pg_temp.person(1);
select pg_temp.keep_stock();
-- The batch did not happen: its key is given up, and the late request is refused for good.
insert into batch_results values('given-up',pg_temp.settle(80,pg_temp.r('late')));
select is(pg_temp.r('given-up'),jsonb_build_object('version',1,'kind','stock_key_given_up','operationKey',pg_temp.k(80),'actorId',pg_temp.actor(),'tenantId','f1534000-0000-4000-8000-000000000001',
 'venueId','f1535000-0000-4000-8000-000000000001','command',pg_temp.r('late'),'replayed',false),'a move that never happened is given up');
select is(pg_temp.settle(80,pg_temp.r('late')),pg_temp.r('given-up')||'{"replayed":true}','settling again gives the same answer');
select is(pg_temp.given_up(),1::bigint,'and keeps one row');
select throws_ok($$select pg_temp.settle(80,pg_temp.batch(pg_temp.k(900),pg_temp.home(),2,2))$$,'23505','PHYSICAL_OPERATION_CONFLICT','the key cannot be settled for another move');
select throws_ok($$select pg_temp.move_many(80,pg_temp.r('late'))$$,'23514','STOCK_OPERATION_GIVEN_UP','the late move is refused');
select throws_ok($$select pg_temp.move_many(80,pg_temp.batch(pg_temp.k(900),pg_temp.home(),2,2))$$,'23514','STOCK_OPERATION_GIVEN_UP','so is any other move with that key');
select throws_ok($$select pg_temp.setup(80,pg_temp.lots('lot-old'))$$,'23514','STOCK_OPERATION_GIVEN_UP','and a set-up with that key');
insert into batch_results values('given-up-setup',pg_temp.settle(81,pg_temp.lots('lot-old')));
select is(pg_temp.r('given-up-setup')->>'kind','stock_key_given_up','a set-up that never happened is given up too');
select throws_ok($$select pg_temp.setup(81,pg_temp.lots('lot-old'))$$,'23514','STOCK_OPERATION_GIVEN_UP','and never runs late');
select ok(pg_temp.same_stock(),'none of this changed stock');
-- The batch did happen: its receipt comes back and nothing is given up.
select is(pg_temp.settle(70,pg_temp.r('spare')),pg_temp.r('spare-move')||'{"replayed":true}','a move that happened returns its receipt');
select is(pg_temp.settle(51,pg_temp.lots('lot-later')),pg_temp.r('later')||'{"replayed":true}','so does a set-up');
select throws_ok($$select pg_temp.settle(70,pg_temp.batch(pg_temp.k(900),pg_temp.home(),1,4))$$,'23505','PHYSICAL_OPERATION_CONFLICT','a move that happened is not settled as another move');
select throws_ok($$select pg_temp.settle(51,pg_temp.lots('lot-old'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','nor a set-up as another set-up');
select throws_ok($$select pg_temp.settle(23,pg_temp.r('late'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','a key that another stock command used is a conflict');
select is(pg_temp.given_up(),2::bigint,'and none of these keys is given up');
-- An archived business or venue runs no batch, but its open requests can still be settled.
select pg_temp.archive(true,false);
select is(pg_temp.settle(70,pg_temp.r('spare')),pg_temp.r('spare-move')||'{"replayed":true}','an archived business still settles');
select pg_temp.archive(false,true);
select is(pg_temp.settle(80,pg_temp.r('late')),pg_temp.r('given-up')||'{"replayed":true}','so does an archived venue');
select pg_temp.archive(false,false);
select pg_temp.turn_off(1,true);
select throws_ok($$select pg_temp.settle(70,pg_temp.r('spare'))$$,'42501','PHYSICAL_PERMISSION_DENIED','a disabled person settles nothing');
select pg_temp.turn_off(1,false);
select throws_ok($$select public.pilot_settle_batch('f1544000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(85),pg_temp.r('late'))$$,'42501','PHYSICAL_PERMISSION_DENIED','a private collection has no batches to settle');
-- Someone else: no receipt, and no way to stop the batch of another person.
select pg_temp.person(4);
select throws_ok($$select pg_temp.settle(70,pg_temp.r('spare'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','the receipt of another person stays private');
select is(pg_temp.settle(82,pg_temp.r('late'))->>'kind','stock_key_given_up','person 4 gives up a key of their own');
select pg_temp.person(5);
select throws_ok($$select pg_temp.settle(83,pg_temp.r('late'))$$,'42501','PHYSICAL_PERMISSION_DENIED','a worker of only the second venue settles nothing at the first');
select throws_ok($$select public.pilot_settle_batch('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000003',pg_temp.k(83),pg_temp.r('late'))$$,'42501','PHYSICAL_PERMISSION_DENIED','nor at a venue without a grant');
select is(public.pilot_settle_batch('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003',pg_temp.k(83),pg_temp.r('late'))->>'kind','stock_key_given_up','a grant for the whole business covers each of its venues');
select pg_temp.person(4);
select throws_ok($$select pg_temp.settle(83,'{"version":1,"kind":"batch_move"}')$$,'22023','VENUE_BATCH_COMMAND_INVALID','an incomplete move is refused');
select throws_ok($$select pg_temp.settle(83,'{"version":1}')$$,'22023','PHYSICAL_COMMAND_INVALID','a command that is no batch is refused');
select throws_ok($$select pg_temp.settle(83,null)$$,'22023','PHYSICAL_COMMAND_INVALID','so is no command');
select throws_ok($$select public.pilot_settle_batch('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',null,pg_temp.r('late'))$$,'22023','PHYSICAL_COMMAND_INVALID','and no key');
-- The sender lost the right to move, and then every right. Key 34 was moved by person 4.
select pg_temp.only('none');
select throws_ok($$select pg_temp.move_many(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','VENUE_PLACES_DENIED','without the right to move, a repeat is refused');
select is(pg_temp.settle(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1)),pg_temp.r('place-move')||'{"replayed":true}','but the sender can settle it');
select ok(pg_temp.same_stock(),'settling changed no stock');
-- Person 1 can use a key that person 4 gave up: it only counts for its own sender. The answer of person 4 stays the same.
select pg_temp.person(1);
select is(pg_temp.move_many(82,pg_temp.r('late'))->'movedCount','1'::jsonb,'the key of another person still works for this one');
select pg_temp.person(4);
select is((pg_temp.settle(82,pg_temp.r('late'))-'actorId')||'{"replayed":true}',(pg_temp.r('given-up')-'actorId')||jsonb_build_object('operationKey',pg_temp.k(82),'replayed',true),'person 4 still gets the first answer');
select throws_ok($$select pg_temp.settle(82,pg_temp.batch(pg_temp.k(900),pg_temp.home(),2,2))$$,'23505','PHYSICAL_OPERATION_CONFLICT','and still not for another move');
-- Without an active grant there is no answer, for a batch that happened, a key given up or a new key.
insert into batch_results values('rows',to_jsonb(pg_temp.given_up()));
select ok(pg_temp.revoke_four(),'the access of person 4 is revoked');
select throws_ok($$select pg_temp.settle(34,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,1))$$,'42501','PHYSICAL_PERMISSION_DENIED','after that the sender learns nothing about a move');
select throws_ok($$select pg_temp.settle(82,pg_temp.r('late'))$$,'42501','PHYSICAL_PERMISSION_DENIED','nor about a key given up');
select throws_ok($$select pg_temp.settle(84,pg_temp.r('late'))$$,'42501','PHYSICAL_PERMISSION_DENIED','and gives up no other key');
select is(to_jsonb(pg_temp.given_up()),pg_temp.r('rows'),'no row was added');
reset role;
-- The row guard of the down file, word for word. A contract test compares the two.
select throws_ok($down$do $$begin
 if exists(select 1 from public.pilot_given_up_keys) then
 raise exception using errcode='55000',message='GIVEN_UP_KEYS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','GIVEN_UP_KEYS_DOWN_REQUIRES_NO_ROWS','a given-up key stops the down migration');
select throws_ok($$update public.pilot_given_up_keys set given_up_at=now()$$,'23514','STOCK_HISTORY_IMMUTABLE','a given-up key cannot be changed');
select throws_ok($$delete from public.pilot_given_up_keys$$,'23514','STOCK_HISTORY_IMMUTABLE','or taken back');
select is((select string_agg(caller||' '||privilege,', ') from unnest(array['anon','authenticated','service_role']) caller cross join unnest(array['select','insert','update','delete','truncate']) privilege
 where has_table_privilege(caller,'public.pilot_given_up_keys',privilege)),null,'no caller role reaches the table');
select ok((select relrowsecurity from pg_class where oid='public.pilot_given_up_keys'::regclass),'row security is on');
select ok(has_function_privilege('authenticated','public.pilot_settle_batch(uuid,uuid,uuid,jsonb)','execute'),'a signed-in person can settle');

-- Who can reach the functions.
select is((select count(*) from pg_proc where oid in ('stock_internal.check_setup_batch(public.stock_operations)'::regprocedure,
 'stock_internal.check_batch_move(public.stock_operations)'::regprocedure,'stock_internal.guard_given_up_key()'::regprocedure,
 'public.pilot_settle_batch(uuid,uuid,uuid,jsonb)'::regprocedure) and prosecdef and proconfig=array['search_path=""']),4::bigint,'the checks, the guard and the settling run as their owner with an empty search path');
select is((select string_agg(caller||' '||inner_function,', ') from unnest(array['anon','authenticated','service_role']) caller cross join unnest(array[
 'stock_internal.lock_setup_scope(uuid,uuid)','stock_internal.setup_batch_command(jsonb)','stock_internal.batch_move_command(jsonb)',
 'stock_internal.check_setup_batch(public.stock_operations)','stock_internal.check_batch_move(public.stock_operations)',
 'stock_internal.check_operation_before_batches(uuid)','stock_internal.check_operation(uuid)','stock_internal.guard_given_up_key()']) inner_function
 where has_function_privilege(caller,inner_function,'execute')),null,'no caller role reaches an internal function');
select is((select string_agg(caller||' '||command_name,', ') from unnest(array['anon','service_role']) caller cross join unnest(array[
 'public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)','public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)',
 'public.pilot_settle_batch(uuid,uuid,uuid,jsonb)']) command_name
 where has_function_privilege(caller,command_name,'execute')),null,'neither visitors nor the service role reach the public functions');
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
