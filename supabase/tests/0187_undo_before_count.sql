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
-- The assistant's count of one open bottle, proposed and confirmed; then its undo by a compensating count under key n+1.
create function pg_temp.digest(n integer) returns text language sql security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
create function pg_temp.agent_count(n integer,b integer,p_target integer) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','bottle','bottleId',pg_temp.bottle(b),'countedRemainingMl',p_target))),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
create function pg_temp.agent_count_undo(n integer) returns jsonb language sql as $$select
 public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic count undo')$$;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into undo_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic undo fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"6","cost":null}'));
insert into undo_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2),
 jsonb_build_object('version',1,'lotId',(select lot_id from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid))));
insert into undo_results select 'open-'||b,pg_temp.serve(10+b,b,'open','{"preservationMethod":"none"}') from generate_series(0,5) b;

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
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
