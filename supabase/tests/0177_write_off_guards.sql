-- 0177 guards: no undo of a sealed disposal after a later sealed count, a note with real words, and the wider integrity
-- binding. All fixtures roll back. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table loss_results(key text primary key,result jsonb);
grant all on loss_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1768000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from loss_results where key=p_key$$;
create function pg_temp.bottle(n integer) returns uuid language sql as $$select (pg_temp.r('materialize')->'bottleIds'->>n)::uuid$$;
create function pg_temp.scope(n integer) returns jsonb language sql as $$select jsonb_build_object('version',1,'operationKey',pg_temp.k(n),
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001')$$;
create function pg_temp.command(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 pg_temp.scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(b)$$;
create function pg_temp.dispose(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.serve(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.comp(n integer,p_pour text,p_ml integer,p_reason text,p_note text default null) returns jsonb language sql as $$select
 public.pilot_commit_pour_comp('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.scope(n)||
 jsonb_build_object('bottleId',pg_temp.r(p_pour)->'postState'->'bottleId','pourEventId',pg_temp.r(p_pour)->'eventId','amountMl',p_ml,'kind','comp','reason',p_reason,'note',p_note))$$;
create function pg_temp.undo_extra(p_original integer,p_ml integer,p_status text) returns jsonb language sql as $$select
 jsonb_build_object('reversalOfOperationKey',pg_temp.k(p_original),'restoreMl',p_ml,'restoreStatus',p_status,'confirmsSameBottlePresent',true)$$;
create function pg_temp.balance(p_kind text) returns bigint language sql security definer as $$select coalesce(sum(b.quantity),0)::bigint from public.stock_balances b
 join public.stock_accounts a on a.id=b.account_id where b.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and a.kind=p_kind$$;
create function pg_temp.balances() returns text language sql as $$select concat_ws(' ',pg_temp.balance('available_sealed'),pg_temp.balance('opened_packages'),
 pg_temp.balance('opened_volume'),pg_temp.balance('waste'),pg_temp.balance('consumption'))$$;

-- A whole sealed count of the received lot: begin, then commit p_target packages. n is the begin key, n+1 the commit key.
create function pg_temp.recount(n integer,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;l jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'bottleIds','[]'::jsonb,'lotIds',jsonb_build_array(pg_temp.r('lot'))));
 l:=s->'lots'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),jsonb_build_object('version',2,'kind','physical_count',
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))));
end $$;

-- An exact sealed count of the received lot at one place only. n is the begin key, n+1 the commit key.
create function pg_temp.recount_at(n integer,p_place uuid,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;l jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.r('lot'),'custodyLocationId',p_place))));
 l:=s->'lots'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),jsonb_build_object('version',2,'kind','physical_count',
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))));
end $$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.move(n integer,b integer,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',p_to,'reason','Synthetic split','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(b)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into loss_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic write-off fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"8","cost":null}'));
insert into loss_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2),
 jsonb_build_object('version',1,'lotId',(select lot_id from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid))));
insert into loss_results values('lot',(select to_jsonb(lot_id) from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid));

-- A count before the write-off says nothing about it: the undo still works.
insert into loss_results values('count-before',pg_temp.recount(10,8));
insert into loss_results values('early',pg_temp.dispose(12,pg_temp.command(12,0,'write_off','{"reason":"broken","note":null}')));
insert into loss_results values('early-undo',pg_temp.dispose(13,pg_temp.command(13,0,'undo',pg_temp.undo_extra(12,375,'sealed'))));
select is(pg_temp.balance('available_sealed'),8::bigint,'a count before the write-off still allows its undo');

-- Written off, then found by a count: the count already put a replacement in stock.
insert into loss_results values('broken',pg_temp.dispose(20,pg_temp.command(20,0,'write_off','{"reason":"broken","note":null}')));
select is(pg_temp.balance('available_sealed'),7::bigint,'the write-off takes one sealed bottle');
insert into loss_results values('count-up',pg_temp.recount(21,8));
select is(pg_temp.balance('available_sealed'),8::bigint,'the count finds eight');
select throws_ok($$select pg_temp.dispose(23,pg_temp.command(23,0,'undo',pg_temp.undo_extra(20,375,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','a write-off is not undone after a later count of the same lot and place');
select is(pg_temp.balance('available_sealed'),8::bigint,'the refused undo adds no ninth bottle');

-- The same for a whole-bottle sale, also when the count changes nothing.
insert into loss_results values('sale',pg_temp.dispose(30,pg_temp.command(30,1,'sell_bottle')));
insert into loss_results values('count-same',pg_temp.recount(31,7));
select throws_ok($$select pg_temp.dispose(33,pg_temp.command(33,1,'undo',pg_temp.undo_extra(30,375,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','a whole-bottle sale is not undone after a later count that agreed with it');
select is(pg_temp.balance('available_sealed'),7::bigint,'the counted number stands');

-- An open bottle is not part of a sealed count, so its write-off can still be undone.
insert into loss_results values('open',pg_temp.serve(40,2,'open','{"preservationMethod":"none"}'));
insert into loss_results values('corked',pg_temp.dispose(41,pg_temp.command(41,2,'write_off','{"reason":"corked","note":null}')));
insert into loss_results values('count-open',pg_temp.recount(42,6));
insert into loss_results values('corked-undo',pg_temp.dispose(44,pg_temp.command(44,2,'undo',pg_temp.undo_extra(41,375,'open'))));
select is(pg_temp.r('corked-undo')->'postState'->>'status','open','a sealed count does not block the undo of an open-bottle write-off');

-- A note needs a character that is not white space.
select throws_ok($$select pg_temp.dispose(50,pg_temp.command(50,3,'write_off',jsonb_build_object('reason','other','note',E'\t\n ')))$$,'22023','PHYSICAL_COMMAND_INVALID','tabs and line breaks are not a write-off note');
insert into loss_results values('pour',pg_temp.serve(51,2,'pour','{"amountMl":50}'));
select throws_ok($$select pg_temp.comp(52,'pour',50,'other',E'\t\r\n')$$,'22023','PHYSICAL_COMMAND_INVALID','tabs and line breaks are not a comp note');
select is(pg_temp.comp(52,'pour',50,'other',E'Synthetic\ttoast')->>'stockEffect','none','a note with words may hold a tab');
reset role;
select throws_ok($$insert into public.pilot_pour_comps(id,owner_tenant_id,venue_id,operation_id,pour_event_id,reason_code,note,recorded_at)
 select gen_random_uuid(),e.owner_tenant_id,e.venue_id,e.operation_id,e.id,'other',E'\t',e.recorded_at from public.physical_stock_events e where e.id=(pg_temp.r('open')->>'eventId')::uuid$$,
 '23514',null,'the stored comp note obeys the same rule');

-- Integrity: a stray conversion row, another time or another receipt cannot commit.
insert into loss_results values('second-receipt',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(60),
 '{"version":1,"kind":"receive","source_ref":"Synthetic second receipt","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"1","cost":null}'));
create function pg_temp.corrupt() returns trigger language plpgsql as $$declare mode text:=current_setting('loss_test.corruption',true);begin
 if tg_table_name='stock_movements' and mode='receipt' then new.receipt_id:=(pg_temp.r('second-receipt')->>'receipt_id')::uuid;
 elsif tg_table_name='stock_movements' and mode='movement-time' then new.occurred_at:=new.occurred_at-interval '1 hour';
 elsif tg_table_name='physical_stock_events' and mode='event-time' then new.occurred_at:=new.occurred_at-interval '1 hour';
 elsif tg_table_name='physical_stock_events' and mode='conversion' then
 insert into public.stock_conversions values(new.movement_id,new.bottle_id,1,375,375);
 end if;return new;end $$;
create trigger a_loss_corrupt before insert on public.stock_movements for each row execute function pg_temp.corrupt();
create trigger a_loss_corrupt before insert on public.physical_stock_events for each row execute function pg_temp.corrupt();
insert into loss_results values('spare-command',pg_temp.command(61,3,'write_off','{"reason":"broken","note":null}'));
select set_config('loss_test.corruption','receipt',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','a movement cannot name another receipt');
select set_config('loss_test.corruption','movement-time',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','a movement cannot carry another time');
select set_config('loss_test.corruption','event-time',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','an event cannot carry another time');
select set_config('loss_test.corruption','conversion',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_OPERATION_INCOMPLETE','a write-off cannot carry a conversion row');
select set_config('loss_test.corruption','',true);
insert into loss_results values('spare',pg_temp.dispose(61,pg_temp.r('spare-command')));
select is(pg_temp.r('spare')->'postState'->>'status','closed','the same command commits when nothing is changed');
drop trigger a_loss_corrupt on public.stock_movements;
drop trigger a_loss_corrupt on public.physical_stock_events;
-- One lot in two places: bottles 4 and 5 go to a new bin, bottle 6 stays and is written off.
set local role authenticated;
insert into loss_results values('home',(select to_jsonb(custody_location_id) from public.pilot_stock_bottles where bottle_id=pg_temp.bottle(6)));
insert into loss_results values('bin',pg_temp.place(70,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.r('home'),'placeKind','bin','name','Synthetic second bin')));
insert into loss_results values('move-a',pg_temp.move(71,4,pg_temp.k(900)));
insert into loss_results values('move-b',pg_temp.move(72,5,pg_temp.k(900)));
insert into loss_results values('split',pg_temp.dispose(73,pg_temp.command(73,6,'write_off','{"reason":"broken","note":null}')));
insert into loss_results values('bin-same',pg_temp.recount_at(74,pg_temp.k(900),2));
insert into loss_results values('split-undo',pg_temp.dispose(76,pg_temp.command(76,6,'undo',pg_temp.undo_extra(73,375,'sealed'))));
select is(pg_temp.r('split-undo')->'postState'->>'status','sealed','a later count elsewhere that found no more bottles still allows the undo');
insert into loss_results values('split-again',pg_temp.dispose(77,pg_temp.command(77,6,'write_off','{"reason":"broken","note":null}')));
insert into loss_results values('sealed-before',to_jsonb(pg_temp.balance('available_sealed')));
insert into loss_results values('bin-up',pg_temp.recount_at(78,pg_temp.k(900),3));
select is(pg_temp.balance('available_sealed'),(pg_temp.r('sealed-before')#>>'{}')::bigint+1,'the count at the second place finds the bottle');
select throws_ok($$select pg_temp.dispose(80,pg_temp.command(80,6,'undo',pg_temp.undo_extra(77,375,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','a write-off is not undone after a count at another place found more of the lot');
select is(pg_temp.balance('available_sealed'),(pg_temp.r('sealed-before')#>>'{}')::bigint+1,'the refused undo adds no second replacement');
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
