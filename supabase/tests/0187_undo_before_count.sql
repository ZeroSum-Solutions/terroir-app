-- 0187: an older pour or waste is not undone once a later standing count of the same bottle set its level.
-- All fixtures roll back. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table undo_results(key text primary key,result jsonb);
grant all on undo_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1878000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from undo_results where key=p_key$$;
create function pg_temp.bottle(n integer) returns uuid language sql as $$select (pg_temp.r('materialize')->'bottleIds'->>n)::uuid$$;
create function pg_temp.left_ml(b integer) returns integer language sql as $$select remaining_ml from public.pilot_stock_bottles where bottle_id=pg_temp.bottle(b)$$;
create function pg_temp.scope(n integer) returns jsonb language sql as $$select jsonb_build_object('version',1,'operationKey',pg_temp.k(n),
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001')$$;
create function pg_temp.command(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 pg_temp.scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(b)$$;
create function pg_temp.send(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.serve(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select pg_temp.send(n,pg_temp.command(n,b,k,extra))$$;
create function pg_temp.undo_command(n integer,b integer,p_original integer,p_ml integer) returns jsonb language sql as $$select
 pg_temp.command(n,b,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(p_original),'restoreMl',p_ml,'confirmsSameBottlePresent',true))$$;
-- A person's count of one open bottle, begun and saved the way the count screen does. n is the begin key, n+1 the commit key.
create function pg_temp.recount(n integer,b integer,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;o jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds',jsonb_build_array(pg_temp.bottle(b)),'lotLocations','[]'::jsonb));
 o:=s->'bottles'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),(pg_temp.scope(n+1)||jsonb_build_object('version',2,'kind','physical_count','sessionId',s->'sessionId',
 'entries',jsonb_build_array(jsonb_build_object('bottleId',o->'bottleId','lotId',o->'lotId','wineId',o->'wineId','capturedCapacityMl',o->'capturedCapacityMl',
 'expectedVersion',o->'stateVersion','expectedRemainingMl',o->'remainingMl','expectedStatus','open','targetRemainingMl',p_target,'note',null)),'sealedEntries','[]'::jsonb)));
end $$;
-- Another person's one count of two open bottles. Entries are saved in bottle order.
create function pg_temp.recount_pair(n integer,b1 integer,b2 integer,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds',jsonb_build_array(pg_temp.bottle(b1),pg_temp.bottle(b2)),'lotLocations','[]'::jsonb));
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),pg_temp.scope(n+1)||jsonb_build_object('version',2,'kind','physical_count','sessionId',s->'sessionId',
 'actorId','f1532000-0000-4000-8000-000000000002','entries',(select jsonb_agg(jsonb_build_object('bottleId',o->'bottleId','lotId',o->'lotId','wineId',o->'wineId','capturedCapacityMl',o->'capturedCapacityMl',
 'expectedVersion',o->'stateVersion','expectedRemainingMl',o->'remainingMl','expectedStatus','open','targetRemainingMl',p_target,'note',null)) from jsonb_array_elements(s->'bottles') o),'sealedEntries','[]'::jsonb));
end $$;
-- The assistant's count of one open bottle, proposed and confirmed; then its undo by a compensating count under key n+1.
create function pg_temp.digest(n integer) returns text language sql security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
create function pg_temp.agent_count(n integer,b integer,p_target integer) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','bottle','bottleId',pg_temp.bottle(b),'countedRemainingMl',p_target))),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
create function pg_temp.agent_count_undo(n integer) returns jsonb language sql as $$select
 public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic count undo')$$;
-- One write-off or its undo, and one place command, both at the venue.
create function pg_temp.dispose(n integer,b integer,k text,extra jsonb) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
-- The same person's own collection, which has no venue: one bottle, served and counted with a null venue.
create function pg_temp.own(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_collection('f1544000-0000-4000-8000-000000000001',null,pg_temp.k(n),c)$$;
create function pg_temp.own_bottle() returns uuid language sql as $$select (pg_temp.r('own-add')->'bottleIds'->>0)::uuid$$;
create function pg_temp.own_left() returns integer language sql as $$select remaining_ml from public.pilot_stock_bottles where bottle_id=pg_temp.own_bottle()$$;
create function pg_temp.own_scope(n integer) returns jsonb language sql as $$select pg_temp.scope(n)||jsonb_build_object('tenantId','f1544000-0000-4000-8000-000000000001','venueId',null)$$;
create function pg_temp.own_serve(n integer,k text,extra jsonb) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1544000-0000-4000-8000-000000000001',null,pg_temp.k(n),
 pg_temp.own_scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra)
 from public.pilot_stock_bottles s where s.bottle_id=pg_temp.own_bottle()$$;
create function pg_temp.own_recount(n integer,p_target integer) returns jsonb language plpgsql as $$declare s jsonb;o jsonb;begin
 s:=public.pilot_begin_count('f1544000-0000-4000-8000-000000000001',null,pg_temp.k(n),jsonb_build_object('version',2,'bottleIds',jsonb_build_array(pg_temp.own_bottle()),'lotLocations','[]'::jsonb));
 o:=s->'bottles'->0;
 return public.pilot_commit_count('f1544000-0000-4000-8000-000000000001',null,pg_temp.k(n+1),pg_temp.own_scope(n+1)||jsonb_build_object('version',2,'kind','physical_count','sessionId',s->'sessionId',
 'entries',jsonb_build_array(jsonb_build_object('bottleId',o->'bottleId','lotId',o->'lotId','wineId',o->'wineId','capturedCapacityMl',o->'capturedCapacityMl',
 'expectedVersion',o->'stateVersion','expectedRemainingMl',o->'remainingMl','expectedStatus','open','targetRemainingMl',p_target,'note',null)),'sealedEntries','[]'::jsonb));
end $$;
update public.scope_grants set can_count=true where id='f1536000-0000-4000-8000-000000000002';
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
update public.scope_grants set can_service=true,can_count=true where id='f1546000-0000-4000-8000-000000000001';

-- Only a signed-in person may call the service command, and nobody the function behind it.
select is(has_function_privilege(who,'public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb)','execute'),who='authenticated',who||' on the service command')
 from unnest(array['anon','authenticated','service_role']) who;
select is(has_function_privilege(who,'stock_internal.pilot_commit_physical_service_0155_transport(uuid,uuid,uuid,jsonb)','execute'),false,who||' cannot call the function behind it')
 from unnest(array['anon','authenticated','service_role']) who;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into undo_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic undo fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"12","cost":null}'));
insert into undo_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2),
 jsonb_build_object('version',1,'lotId',(select lot_id from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid))));
insert into undo_results select 'open-'||b,pg_temp.serve(10+b,b,'open','{"preservationMethod":"none"}') from generate_series(0,6) b;
insert into undo_results select 'open-'||b,pg_temp.serve(200+b,b,'open','{"preservationMethod":"none"}') from generate_series(8,11) b;

-- Pour, count, undo the pour: the count already says what is there.
insert into undo_results values('pour',pg_temp.serve(20,0,'pour','{"amountMl":150}'));
insert into undo_results values('count',pg_temp.recount(21,0,200));
insert into undo_results values('refused',pg_temp.undo_command(23,0,20,150));
select throws_ok($$select pg_temp.send(23,pg_temp.r('refused'))$$,'22023','PHYSICAL_REVERSAL_INVALID','a pour is not undone after a later count of its bottle');
select is(pg_temp.left_ml(0),200,'the bottle keeps the counted level');

-- A pour recorded after the count is still undone, and its key keeps its first answer after the next count.
insert into undo_results values('later-pour',pg_temp.serve(24,0,'pour','{"amountMl":50}'));
insert into undo_results values('later-undo-command',pg_temp.undo_command(25,0,24,50));
insert into undo_results values('later-undo',pg_temp.send(25,pg_temp.r('later-undo-command')));
select is(pg_temp.left_ml(0),200,'a pour recorded after the count is undone back to the counted level');
insert into undo_results values('next-count',pg_temp.recount(26,0,190));
insert into undo_results values('later-undo-replay',pg_temp.send(25,pg_temp.r('later-undo-command')));
select is(pg_temp.r('later-undo-replay')-'replayed',pg_temp.r('later-undo')-'replayed','the same undo key returns its first answer after a later count');
select is(pg_temp.r('later-undo-replay')->'replayed','true'::jsonb,'and says it is a replay');
select is(pg_temp.left_ml(0),190,'the replay changes nothing');
select throws_ok($$select pg_temp.send(28,pg_temp.undo_command(28,0,20,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','the first pour stays closed to undo');

-- Waste, and a count that found exactly what the records said.
insert into undo_results values('waste',pg_temp.serve(30,1,'waste','{"amountMl":150,"reason":"Synthetic spill"}'));
insert into undo_results values('same-count',pg_temp.recount(31,1,225));
select throws_ok($$select pg_temp.send(33,pg_temp.undo_command(33,1,30,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','waste is not undone after a later count that changed nothing');
select is(pg_temp.left_ml(1),225,'the counted level stays after the refused waste undo');

-- The assistant's count covers the pour while it stands. Once undone, neither it nor its compensating count does.
insert into undo_results values('agent-pour',pg_temp.serve(40,2,'pour','{"amountMl":150}'));
insert into undo_results values('agent-count',pg_temp.agent_count(41,2,200));
select throws_ok($$select pg_temp.send(43,pg_temp.undo_command(43,2,40,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','a standing assistant count closes the undo');
insert into undo_results values('agent-count-undo',pg_temp.agent_count_undo(41));
select is(pg_temp.left_ml(2),225,'undoing the count puts the level before it back');
insert into undo_results values('agent-pour-undo',pg_temp.send(44,pg_temp.undo_command(44,2,40,150)));
select is(pg_temp.left_ml(2),375,'a count that was itself undone no longer closes the undo');

-- A person's count after an undone one covers the pour again.
insert into undo_results values('again-pour',pg_temp.serve(50,3,'pour','{"amountMl":150}'));
insert into undo_results values('again-count',pg_temp.agent_count(51,3,200));
insert into undo_results values('again-count-undo',pg_temp.agent_count_undo(51));
insert into undo_results values('again-recount',pg_temp.recount(53,3,210));
select throws_ok($$select pg_temp.send(55,pg_temp.undo_command(55,3,50,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','a new count after an undone one closes the undo');
select is(pg_temp.left_ml(3),210,'the new counted level stays');

-- An undone assistant count does not take the person's count before it away.
insert into undo_results values('kept-pour',pg_temp.serve(70,5,'pour','{"amountMl":150}'));
insert into undo_results values('kept-count',pg_temp.recount(71,5,200));
insert into undo_results values('kept-agent-count',pg_temp.agent_count(73,5,180));
insert into undo_results values('kept-agent-undo',pg_temp.agent_count_undo(73));
select is(pg_temp.left_ml(5),200,'undoing the assistant count puts the person''s count back');
select throws_ok($$select pg_temp.send(75,pg_temp.undo_command(75,5,70,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','the person''s count still closes the undo after the assistant count is undone');
select is(pg_temp.left_ml(5),200,'the refused undo leaves the person''s count');

-- A count before the pour, and a later count of another bottle of the same delivery, say nothing about it.
insert into undo_results values('before-count',pg_temp.recount(60,4,300));
insert into undo_results values('other-pour',pg_temp.serve(62,4,'pour','{"amountMl":100}'));
insert into undo_results values('other-count',pg_temp.recount(63,1,220));
insert into undo_results values('other-undo',pg_temp.send(65,pg_temp.undo_command(65,4,62,100)));
select is(pg_temp.left_ml(4),300,'an earlier count and a count of another bottle leave the undo open');

-- A count that found the bottle empty covers the pour too.
insert into undo_results values('empty-pour',pg_temp.serve(66,4,'pour','{"amountMl":150}'));
insert into undo_results values('empty-count',pg_temp.recount(67,4,0));
select throws_ok($$select pg_temp.send(69,pg_temp.undo_command(69,4,66,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','a pour is not undone after a count that found the bottle empty');
select is(pg_temp.left_ml(4),0,'the bottle counted empty stays empty');

-- A count that went up still set the level: 375, two pours of 100, counted up from 175 to 200.
insert into undo_results values('up-pour',pg_temp.serve(110,8,'pour','{"amountMl":100}'));
insert into undo_results values('up-pour-2',pg_temp.serve(111,8,'pour','{"amountMl":100}'));
insert into undo_results values('up-count',pg_temp.recount(112,8,200));
select throws_ok($$select pg_temp.send(114,pg_temp.undo_command(114,8,110,100))$$,'22023','PHYSICAL_REVERSAL_INVALID','a count that went up closes the undo of an earlier pour');
select is(pg_temp.left_ml(8),200,'the level counted up to stays');

-- Another person counts two bottles, and the poured one is the second of that count.
insert into undo_results values('second',(select to_jsonb(case when pg_temp.bottle(9)>pg_temp.bottle(10) then 9 else 10 end)));
insert into undo_results values('pair-pour',pg_temp.serve(120,(pg_temp.r('second')#>>'{}')::integer,'pour','{"amountMl":150}'));
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
insert into undo_results values('pair-count',pg_temp.recount_pair(121,9,10,200));
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
reset role;
select is((select array[entry_ordinal::text,actor_ref::text] from public.physical_stock_events where event_kind='count' and bottle_id=pg_temp.bottle((pg_temp.r('second')#>>'{}')::integer)),
 array['1','f1532000-0000-4000-8000-000000000002'],'the other person counted the poured bottle second');
set local role authenticated;
select throws_ok($$select pg_temp.send(123,pg_temp.undo_command(123,(pg_temp.r('second')#>>'{}')::integer,120,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','another person''s count of two bottles closes the undo for the second one');
select is(pg_temp.left_ml((pg_temp.r('second')#>>'{}')::integer),200,'the second bottle keeps the counted level');

-- Three undone proposals carry the key of a standing count: a delivery here, a count at another venue and one at another business. None is this count's.
insert into undo_results values('key-pour',pg_temp.serve(130,11,'pour','{"amountMl":150}'));
insert into undo_results values('key-count',pg_temp.recount(131,11,200));
reset role;
insert into public.agent_proposals(id,scope_kind,owner_tenant_id,tenant_kind,venue_id,kind,proposer,agent_role,created_by_actor_id,created_by_auth_user_id,operation_key,
 binding,basis,digest,status,result,decided_at,undo_state,undo_operation_key,undo_result,undone_at,created_at)
select pg_temp.k(p.id),'venue',p.tenant,'business',p.venue,p.kind,'agent','synthetic_agent','f1532000-0000-4000-8000-000000000001','f1531000-0000-4000-8000-000000000001',pg_temp.k(132),
 '{}','{}',repeat('0',64),'executed','{}',now(),'undone',pg_temp.k(p.id+1),'{}',now(),now()
from (values(140,'f1534000-0000-4000-8000-000000000001'::uuid,'f1535000-0000-4000-8000-000000000001'::uuid,'receive.commit'),
 (142,'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002','count.commit'),
 (144,'f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003','count.commit')) p(id,tenant,venue,kind);
set local role authenticated;
select throws_ok($$select pg_temp.send(133,pg_temp.undo_command(133,11,130,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','an undone delivery, or an undone count of another venue or business, does not take this count away');
select is(pg_temp.left_ml(11),200,'the count with the shared key keeps its level');

-- A write-off of the open bottle after the count, then its undo, brings the counted level back and not the pour.
insert into undo_results values('off-pour',pg_temp.serve(80,6,'pour','{"amountMl":150}'));
insert into undo_results values('off-count',pg_temp.recount(81,6,200));
insert into undo_results values('off',pg_temp.dispose(83,6,'write_off','{"reason":"corked","note":null}'));
insert into undo_results values('off-undo',pg_temp.dispose(84,6,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(83),'restoreMl',200,'restoreStatus','open','confirmsSameBottlePresent',true)));
select is(pg_temp.left_ml(6),200,'undoing the write-off brings the counted level back');
select throws_ok($$select pg_temp.send(85,pg_temp.undo_command(85,6,80,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','the count still closes the pour undo after a write-off and its undo');
select is(pg_temp.left_ml(6),200,'the refused undo leaves the level the write-off undo brought back');

-- A bottle moved while sealed, then opened, poured and counted in its new place.
insert into undo_results values('home',(select to_jsonb(custody_location_id) from public.pilot_stock_bottles where bottle_id=pg_temp.bottle(7)));
insert into undo_results values('bin',pg_temp.place(90,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.r('home'),'placeKind','bin','name','Synthetic undo bin')));
insert into undo_results select 'moved',pg_temp.place(91,jsonb_build_object('version',1,'kind','move','bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,
 'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',pg_temp.k(900),'reason','Synthetic move','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(7);
select is((select custody_location_id from public.pilot_stock_bottles where bottle_id=pg_temp.bottle(7)),pg_temp.k(900),'the sealed bottle stands in its new place');
insert into undo_results values('moved-open',pg_temp.serve(92,7,'open','{"preservationMethod":"none"}'));
insert into undo_results values('moved-pour',pg_temp.serve(93,7,'pour','{"amountMl":150}'));
insert into undo_results values('moved-count',pg_temp.recount(94,7,200));
select throws_ok($$select pg_temp.send(96,pg_temp.undo_command(96,7,93,150))$$,'22023','PHYSICAL_REVERSAL_INVALID','a pour is not undone after a count of a bottle that was moved first');
select is(pg_temp.left_ml(7),200,'the moved bottle keeps the counted level');

-- A personal collection has no venue. The count closes the undo there too, and a pour after it is still undone.
insert into undo_results values('own-identity',pg_temp.own(100,'{"version":1,"kind":"identity","producerName":"Synthetic collector producer","wineName":"Synthetic private wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Owner reviewed synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}'));
insert into undo_results values('own-location',pg_temp.own(101,'{"version":1,"kind":"location","name":"Synthetic cellar","parentLocationId":null,"locationKind":"personal_cellar"}'));
insert into undo_results values('own-add',pg_temp.own(102,jsonb_build_object('version',1,'kind','add','packageId',pg_temp.r('own-identity')->'packageId','packageCount',1,'locationId',pg_temp.r('own-location')->'locationId',
 'sourceRef','Synthetic personal acquisition','consent',true,'consentVersion','collection-v1')));
insert into undo_results values('own-open',pg_temp.own_serve(103,'open','{"preservationMethod":"none"}'));
insert into undo_results values('own-pour',pg_temp.own_serve(104,'pour','{"amountMl":150}'));
insert into undo_results values('own-count',pg_temp.own_recount(105,500));
select throws_ok($$select pg_temp.own_serve(107,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(104),'restoreMl',150,'confirmsSameBottlePresent',true))$$,'22023','PHYSICAL_REVERSAL_INVALID','a pour without a venue is not undone after a later count');
select is(pg_temp.own_left(),500,'the bottle without a venue keeps the counted level');
insert into undo_results values('own-later-pour',pg_temp.own_serve(108,'pour','{"amountMl":100}'));
insert into undo_results values('own-later-undo',pg_temp.own_serve(109,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(108),'restoreMl',100,'confirmsSameBottlePresent',true)));
select is(pg_temp.own_left(),500,'a pour without a venue recorded after the count is still undone');
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
