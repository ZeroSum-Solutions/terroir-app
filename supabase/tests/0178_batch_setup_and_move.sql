-- 0178 batch set-up and batch move: all or nothing, one lot order, exact replay, unchanged totals, valid bottle history,
-- and set-up access that never includes pouring. All fixtures roll back.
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
create temporary table batch_results(key text primary key,result jsonb);
grant all on batch_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1788000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from batch_results where key=p_key$$;
create function pg_temp.actor() returns uuid language sql as $$select ('f1532000-0000-4000-8000-'||lpad(current_setting('batch_test.person'),12,'0'))::uuid$$;
-- Sign in as fixture person n: 1 full access, 2 receiver, 4 read-only.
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
create function pg_temp.command(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 pg_temp.scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=b$$;
create function pg_temp.dispose(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.serve(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.move_one(n integer,b uuid,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',p_to,'reason','Synthetic single move','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s where s.bottle_id=b$$;
create function pg_temp.undo_extra(p_original integer) returns jsonb language sql as $$select
 jsonb_build_object('reversalOfOperationKey',pg_temp.k(p_original),'restoreMl',375,'restoreStatus','sealed','confirmsSameBottlePresent',true)$$;
-- An exact sealed count of one lot at one place. n is the begin key, n+1 the commit key.
create function pg_temp.recount_at(n integer,p_lot jsonb,p_place uuid,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;l jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',p_lot,'custodyLocationId',p_place))));
 l:=s->'lots'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),pg_temp.scope(n+1)||jsonb_build_object('version',2,'kind','physical_count',
 'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))));
end $$;
-- Read as the owner, so a check never depends on what the signed-in person may see.
create function pg_temp.bottles_at(p_place uuid,p_package integer default 1) returns bigint language sql security definer as $$select count(*) from public.physical_bottles b
 join public.stock_lots l on l.id=b.lot_id where b.custody_location_id=p_place and b.status='sealed' and not b.retired and l.package_id=('f1537300-0000-4000-8000-00000000000'||p_package)::uuid$$;
create function pg_temp.balance_at(p_place uuid) returns bigint language sql security definer as $$select coalesce(sum(b.quantity),0)::bigint from public.stock_balances b
 join public.stock_accounts a on a.id=b.account_id join public.stock_lots l on l.id=b.lot_id where a.custody_location_id=p_place and a.kind='available_sealed'
 and l.package_id='f1537300-0000-4000-8000-000000000001'$$;
create function pg_temp.sealed_total() returns bigint language sql security definer as $$select coalesce(sum(b.quantity),0)::bigint from public.stock_balances b
 join public.stock_accounts a on a.id=b.account_id where b.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and a.kind='available_sealed'$$;
create function pg_temp.kept(p_kind text) returns text language sql security definer as $$with mine as (select id from public.stock_operations
 where kind=p_kind and owner_tenant_id='f1534000-0000-4000-8000-000000000001') select concat_ws(' ',(select count(*) from mine),
 (select count(*) from public.stock_movements m join mine on mine.id=m.operation_id),
 (select count(*) from public.physical_stock_events e join mine on mine.id=e.operation_id))$$;
create function pg_temp.set_up_bottles() returns bigint language sql security definer as $$select count(*) from public.physical_bottles where owner_tenant_id='f1534000-0000-4000-8000-000000000001'$$;
-- The bottles a batch of p_count must take from a place: oldest delivery first, then the bottles of a lot in order.
create function pg_temp.next_bottles(p_place uuid,p_count integer) returns jsonb language sql security definer as $$select jsonb_agg(id order by position) from
 (select b.id,row_number() over(order by l.created_at,l.id,b.lot_ordinal) as position from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 where b.custody_location_id=p_place and b.status='sealed' and not b.retired and l.package_id='f1537300-0000-4000-8000-000000000001') ordered where position<=p_count$$;
create function pg_temp.moved_bottles(p_key text) returns jsonb language sql as $$select jsonb_agg(item.value->'bottleId' order by item.position)
 from jsonb_array_elements(pg_temp.r(p_key)->'moved') with ordinality item(value,position)$$;
create function pg_temp.history(b uuid) returns text language sql as $$select string_agg(event_kind,' ' order by recorded_at,id) from public.pilot_read_bottle_history(
 pg_temp.actor(),'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',b)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
update public.scope_grants set can_service=false,can_count=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000002';

-- 0184 closed both commands until the batch screens ship. This suite opens them for its own rolled-back transaction, so
-- 0178's behaviour stays tested; supabase/tests/0184_close_batch_stock_commands.sql tests that they are closed.
grant execute on function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb) to authenticated;

set local role authenticated;
select pg_temp.person(2);
insert into batch_results select 'lot-'||n,to_jsonb(pg_temp.receive(n,1,8)) from generate_series(1,2) n;
insert into batch_results values('lot-3',to_jsonb(pg_temp.receive(3,2,3))),('lot-4',to_jsonb(pg_temp.receive(4,1,2)));
insert into batch_results values('total',to_jsonb(pg_temp.sealed_total()));

-- Set-up: exact commands only, and one bad lot sets up none.
select throws_ok($$select pg_temp.setup(10,'{"version":1,"lotIds":[]}')$$,'22023','PHYSICAL_COMMAND_INVALID','an empty batch is refused');
select throws_ok($$select pg_temp.setup(10,jsonb_build_object('version',1,'lotIds',(select jsonb_agg(pg_temp.k(n) order by n) from generate_series(1,51) n)))$$,'22023','PHYSICAL_COMMAND_INVALID','51 lots are refused');
select throws_ok($$select pg_temp.setup(10,jsonb_build_object('version',1,'lotIds',jsonb_build_array(pg_temp.k(2),pg_temp.k(1))))$$,'22023','PHYSICAL_COMMAND_INVALID','lots out of order are refused');
select throws_ok($$select pg_temp.setup(10,jsonb_build_object('version',1,'lotIds',jsonb_build_array(pg_temp.k(1),pg_temp.k(1))))$$,'22023','PHYSICAL_COMMAND_INVALID','a lot named twice is refused');
insert into batch_results values('nobody',to_jsonb(pg_temp.k(999)));
select throws_ok($$select pg_temp.setup(10,pg_temp.lots('lot-1','lot-2','nobody'))$$,'22023','PHYSICAL_LOT_UNAVAILABLE','a lot that is not here refuses the batch');
select is(pg_temp.set_up_bottles(),0::bigint,'a refused batch sets up no bottle of its good lots');
select pg_temp.person(4);
select throws_ok($$select pg_temp.setup(10,pg_temp.lots('lot-1','lot-2'))$$,'42501','PHYSICAL_PERMISSION_DENIED','read-only access cannot set up bottles');

-- A receiver without service access sets up deliveries and counts them, and still cannot pour.
select pg_temp.person(2);
insert into batch_results values('setup',pg_temp.setup(10,pg_temp.lots('lot-1','lot-2','lot-3')));
select is(pg_temp.r('setup')->'createdBottles','19'::jsonb,'three deliveries make nineteen bottles');
select is(pg_temp.set_up_bottles(),19::bigint,'the bottles exist');
select is(jsonb_path_query_array(pg_temp.r('setup'),'$.lots[*].lotId'),pg_temp.lots('lot-1','lot-2','lot-3')->'lotIds','the receipt names the lots in command order');
select is(pg_temp.setup(10,pg_temp.lots('lot-1','lot-2','lot-3')),pg_temp.r('setup')||'{"replayed":true}','the same set-up again returns the same receipt');
select is(pg_temp.set_up_bottles(),19::bigint,'a replayed set-up makes no bottle');
select throws_ok($$select pg_temp.setup(10,pg_temp.lots('lot-1','lot-2'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','a used key cannot carry other lots');
insert into batch_results values('setup-again',pg_temp.setup(11,pg_temp.lots('lot-1','lot-4')));
select is(pg_temp.r('setup-again')->'createdBottles','2'::jsonb,'a lot that is already set up adds nothing');
select ok(pg_temp.r('setup-again')->'lots' @> jsonb_build_array(jsonb_build_object('lotId',pg_temp.r('lot-1'),'bottleCount',8,'created',false)),'it is reported as already set up');
select is(pg_temp.sealed_total(),(pg_temp.r('total')#>>'{}')::bigint,'set-up leaves stock as it was');
select is(pg_temp.kept('physical_materialize_batch'),'2 0 0','set-up writes no movement and no event');
insert into batch_results values('home',(select to_jsonb(custody_location_id) from public.pilot_stock_bottles where lot_id=(pg_temp.r('lot-1')#>>'{}')::uuid limit 1));
create function pg_temp.home() returns uuid language sql as $$select (pg_temp.r('home')#>>'{}')::uuid$$;
create function pg_temp.some_bottle(p_lot text,p_place uuid) returns uuid language sql as $$select bottle_id from public.pilot_stock_bottles where lot_id=(pg_temp.r(p_lot)#>>'{}')::uuid
 and custody_location_id=p_place and status='sealed' order by bottle_id limit 1$$;
insert into batch_results values('receiver-count',pg_temp.recount_at(12,pg_temp.r('lot-3'),pg_temp.home(),3));
select is(pg_temp.r('receiver-count')->>'kind','physical_count','the receiver counts what was set up');
select throws_ok($$select pg_temp.serve(14,pg_temp.some_bottle('lot-1',pg_temp.home()),'open','{"preservationMethod":"none"}')$$,'42501','PHYSICAL_PERMISSION_DENIED','the receiver still cannot open a bottle');

-- Batch move. Eighteen bottles of package 1 are at home: 8, 8 and 2.
select pg_temp.person(1);
insert into batch_results values('bin',pg_temp.place(20,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.home(),'placeKind','bin','name','Synthetic batch bin')));
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),0,18))$$,'22023','VENUE_BATCH_COMMAND_INVALID','moving none is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),101,200))$$,'22023','VENUE_BATCH_COMMAND_INVALID','moving 101 is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),19,18))$$,'22023','VENUE_BATCH_COMMAND_INVALID','moving more than were seen is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.home(),1,18))$$,'22023','VENUE_BATCH_COMMAND_INVALID','a move to the same place is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,18)||'{"confirmsBottlesPresent":false}')$$,'22023','VENUE_BATCH_COMMAND_INVALID','an unconfirmed move is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,18)||'{"extra":1}')$$,'22023','VENUE_BATCH_COMMAND_INVALID','an unknown field is refused');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),19,19))$$,'PT409','VENUE_BATCH_REVIEW_REQUIRED','more than there are moves none');
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,17))$$,'PT409','VENUE_BATCH_REVIEW_REQUIRED','a stale count moves none');
select is(pg_temp.bottles_at(pg_temp.k(900)),0::bigint,'no refused move left a bottle in the bin');
select throws_ok($$select public.pilot_commit_batch_move('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(21),pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,18))$$,
 '42501',null,'another venue of the business is refused');
select throws_ok($$select public.pilot_commit_batch_move('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003',pg_temp.k(21),pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,18))$$,
 '42501',null,'another business is refused');
select throws_ok($$select public.pilot_materialize_bottles_batch('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003',pg_temp.k(21),pg_temp.lots('lot-1'))$$,
 '42501','PHYSICAL_PERMISSION_DENIED','another business cannot set up these lots');
select pg_temp.person(4);
select throws_ok($$select pg_temp.move_many(21,pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,18))$$,'42501',null,'read-only access cannot move bottles');
select is(pg_temp.kept('venue_sealed_batch_move'),'0 0 0','no refused move left a record');

select pg_temp.person(1);
insert into batch_results values('expected',pg_temp.next_bottles(pg_temp.home(),12));
insert into batch_results values('move',pg_temp.move_many(22,pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,18)));
select is(pg_temp.r('move')->'movedCount','12'::jsonb,'twelve bottles move');
select is(pg_temp.moved_bottles('move'),pg_temp.r('expected'),'they are taken in lot order');
select cmp_ok((select count(distinct item->>'lotId') from jsonb_array_elements(pg_temp.r('move')->'moved') item),'>=',2::bigint,'they come from more than one delivery');
select is(pg_temp.kept('venue_sealed_batch_move'),'1 12 12','one record with one movement and one event per bottle');
select is(concat_ws(' ',pg_temp.bottles_at(pg_temp.home()),pg_temp.bottles_at(pg_temp.k(900))),'6 12','six stay and twelve arrive');
select is(concat_ws(' ',pg_temp.balance_at(pg_temp.home()),pg_temp.balance_at(pg_temp.k(900))),'6 12','the balances of both places agree');
select is(pg_temp.sealed_total(),(pg_temp.r('total')#>>'{}')::bigint,'total stock is unchanged');
select is(pg_temp.bottles_at(pg_temp.home(),2),3::bigint,'the other wine stays');
select is((select count(*) from jsonb_array_elements(pg_temp.r('move')->'moved') item where pg_temp.history((item->>'bottleId')::uuid)='move'),12::bigint,'every moved bottle has a readable history');

-- The same request again answers from the record, although the source count is different now.
select is(pg_temp.move_many(22,pg_temp.batch(pg_temp.home(),pg_temp.k(900),12,18)),pg_temp.r('move')||'{"replayed":true}','the same move again returns the same receipt');
select is(pg_temp.kept('venue_sealed_batch_move'),'1 12 12','a replay writes nothing');
select is(pg_temp.bottles_at(pg_temp.k(900)),12::bigint,'a replay moves nothing');
select throws_ok($$select pg_temp.move_many(22,pg_temp.batch(pg_temp.home(),pg_temp.k(900),1,6))$$,'23505','PHYSICAL_OPERATION_CONFLICT','a used key cannot carry another move');

-- Moved bottles keep working: a single move, a pour, a write-off with its undo, and a batch back.
create function pg_temp.moved(n integer) returns uuid language sql as $$select (pg_temp.r('move')->'moved'->n->>'bottleId')::uuid$$;
insert into batch_results values('single',pg_temp.move_one(30,pg_temp.moved(0),pg_temp.home()));
select is(pg_temp.history(pg_temp.moved(0)),'move move','a single move follows a batch move');
insert into batch_results values('open',pg_temp.serve(31,pg_temp.moved(1),'open','{"preservationMethod":"none"}'));
insert into batch_results values('pour',pg_temp.serve(32,pg_temp.moved(1),'pour','{"amountMl":50}'));
select is(pg_temp.history(pg_temp.moved(1)),'move open pour','a moved bottle can be opened and poured');
insert into batch_results values('broken',pg_temp.dispose(33,pg_temp.command(33,pg_temp.moved(2),'write_off','{"reason":"broken","note":null}')));
insert into batch_results values('unbroken',pg_temp.dispose(34,pg_temp.command(34,pg_temp.moved(2),'undo',pg_temp.undo_extra(33))));
select is(pg_temp.history(pg_temp.moved(2)),'move write_off undo','a write-off of a moved bottle can be undone');
select is((select custody_location_id from public.pilot_stock_bottles where bottle_id=pg_temp.moved(2)),pg_temp.k(900),'the undo puts it back where the batch left it');
select is(pg_temp.bottles_at(pg_temp.k(900)),10::bigint,'ten sealed bottles are left in the bin');
insert into batch_results values('back',pg_temp.move_many(35,pg_temp.batch(pg_temp.k(900),pg_temp.home(),4,10)));
select is(concat_ws(' ',pg_temp.bottles_at(pg_temp.home()),pg_temp.bottles_at(pg_temp.k(900))),'11 6','a batch can go back');

-- 0177 still holds after a batch move: a count that found more of the lot closes the undo.
insert into batch_results values('left',(select to_jsonb(bottle_id) from public.pilot_stock_bottles where custody_location_id=pg_temp.k(900) and status='sealed' order by bottle_id limit 1));
create function pg_temp.left_bottle() returns uuid language sql as $$select (pg_temp.r('left')#>>'{}')::uuid$$;
insert into batch_results values('left-lot',(select to_jsonb(lot_id) from public.pilot_stock_bottles where bottle_id=pg_temp.left_bottle()));
insert into batch_results values('left-count',(select to_jsonb(count(*)) from public.pilot_stock_bottles where custody_location_id=pg_temp.k(900) and status='sealed' and to_jsonb(lot_id)=pg_temp.r('left-lot')));
insert into batch_results values('lost',pg_temp.dispose(40,pg_temp.command(40,pg_temp.left_bottle(),'write_off','{"reason":"broken","note":null}')));
insert into batch_results values('found',pg_temp.recount_at(41,pg_temp.r('left-lot'),pg_temp.k(900),(pg_temp.r('left-count')#>>'{}')::integer));
select throws_ok($$select pg_temp.dispose(43,pg_temp.command(43,pg_temp.left_bottle(),'undo',pg_temp.undo_extra(40)))$$,'22023','PHYSICAL_REVERSAL_INVALID','a write-off is not undone after a count found the bottle again');
insert into batch_results values('after-count',pg_temp.move_many(44,pg_temp.batch(pg_temp.k(900),pg_temp.home(),6,6)));
select is(concat_ws(' ',pg_temp.bottles_at(pg_temp.k(900)),pg_temp.balance_at(pg_temp.k(900))),'0 0','counted bottles move too, and the bin is empty');

-- Integrity: a changed effect cannot commit, and nothing of it stays.
reset role;
create function pg_temp.corrupt() returns trigger language plpgsql as $$declare mode text:=current_setting('batch_test.corruption',true);begin
 if tg_table_name='stock_movements' and mode='movement-time' then new.occurred_at:=new.occurred_at-interval '1 hour';
 elsif tg_table_name='stock_movements' and mode='movement-reason' then new.source_ref:='Another reason';
 elsif tg_table_name='physical_stock_events' and mode='event-time' then new.occurred_at:=new.occurred_at-interval '1 hour';
 elsif tg_table_name='physical_stock_events' and mode='event-state' then new.after_state:=new.after_state||'{"remainingMl":1}';
 elsif tg_table_name='physical_stock_events' and mode='event-missing' then if new.entry_ordinal=1 then return null;end if;
 end if;return new;end $$;
create trigger a_batch_corrupt before insert on public.stock_movements for each row execute function pg_temp.corrupt();
create trigger a_batch_corrupt before insert on public.physical_stock_events for each row execute function pg_temp.corrupt();
insert into batch_results values('spare',pg_temp.batch(pg_temp.home(),pg_temp.k(900),2,pg_temp.bottles_at(pg_temp.home())::integer));
insert into batch_results values('before-corruption',to_jsonb(pg_temp.kept('venue_sealed_batch_move')));
select set_config('batch_test.corruption','movement-time',true);
select throws_ok($$select pg_temp.move_many(50,pg_temp.r('spare'))$$,'23514',null,'a movement cannot carry another time');
select set_config('batch_test.corruption','movement-reason',true);
select throws_ok($$select pg_temp.move_many(50,pg_temp.r('spare'))$$,'23514',null,'a movement cannot carry another reason');
select set_config('batch_test.corruption','event-time',true);
select throws_ok($$select pg_temp.move_many(50,pg_temp.r('spare'))$$,'23514',null,'an event cannot carry another time');
select set_config('batch_test.corruption','event-state',true);
select throws_ok($$select pg_temp.move_many(50,pg_temp.r('spare'))$$,'23514',null,'an event cannot change what is in the bottle');
select set_config('batch_test.corruption','event-missing',true);
select throws_ok($$select pg_temp.move_many(50,pg_temp.r('spare'))$$,'23514',null,'a bottle cannot move without its event');
select set_config('batch_test.corruption','',true);
select is(pg_temp.kept('venue_sealed_batch_move'),pg_temp.r('before-corruption')#>>'{}','no changed move left a record');
insert into batch_results values('spare-move',pg_temp.move_many(50,pg_temp.r('spare')));
select is(pg_temp.r('spare-move')->'movedCount','2'::jsonb,'the same command commits when nothing is changed');
drop trigger a_batch_corrupt on public.stock_movements;
drop trigger a_batch_corrupt on public.physical_stock_events;

-- Every balance is the sum of its postings, and every movement of a batch adds up to nothing.
select is((select count(*) from public.stock_balances b where b.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and b.quantity<>
 (select coalesce(sum(p.quantity_delta),0) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id and p.unit_kind=b.unit_kind)),0::bigint,'balances equal their postings');
select is((select count(*) from (select m.id from public.stock_movements m join public.stock_operations s on s.id=m.operation_id join public.stock_postings p on p.movement_id=m.id
 where s.kind='venue_sealed_batch_move' group by m.id having sum(p.quantity_delta)<>0 or count(*)<>2) wrong),0::bigint,'each batch movement has two postings that cancel out');
select ok(not has_function_privilege('anon','public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('anon','public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)','execute')
 -- For authenticated, the next two lines see this suite's own grant above, made inside this transaction, not the migrated state.
 and has_function_privilege('authenticated','public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)','execute')
 and has_function_privilege('authenticated','public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','stock_internal.check_batch_move(public.stock_operations)','execute'),'only signed-in people reach the two commands');

-- The down file's own guard.
select throws_ok($down$do $$begin
 if exists(select 1 from public.stock_operations where kind in ('physical_materialize_batch','venue_sealed_batch_move')) then
 raise exception using errcode='55000',message='BATCH_MOVES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','BATCH_MOVES_DOWN_REQUIRES_NO_ROWS','the down migration refuses while batch rows exist');
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
