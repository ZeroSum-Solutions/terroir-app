-- 0197: a counted delivery is corrected, and the log keeps the count, the correction and what happened to the count.
-- Same package: the counted number stays. Another package: the new delivery is not counted yet. Taken back: the delivery ends at zero.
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
create temporary table corr_results(key text primary key,result jsonb);
grant all on corr_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1930000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from corr_results where key=p_key$$;
create function pg_temp.lot(p_key text) returns uuid language sql stable security definer as $$select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid$$;
-- Bottles by the ledger, then bottles with a live record, for one delivery.
create function pg_temp.stock(p_key text) returns text language sql stable security definer as $$select
 (select coalesce(sum(b.quantity),0) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind='available_sealed' and b.lot_id=pg_temp.lot(p_key))
 ||' '||(select count(*) from public.physical_bottles where lot_id=pg_temp.lot(p_key) and not retired)$$;
create function pg_temp.wine(w integer,p_count integer) returns jsonb language sql as $$select jsonb_build_object('approval_id','f1537400-0000-4000-8000-00000000000'||w,
 'package_id','f1537300-0000-4000-8000-00000000000'||w,'package_count',p_count::text)$$;
-- A delivery of package w with its bottles set up. n is the receipt key, n+1 the set-up key.
create function pg_temp.deliver(n integer,p_key text,w integer,p_count integer) returns void language plpgsql as $$begin
 insert into corr_results values(p_key,public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 perform public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)));
end $$;
-- A count session over one delivery at its place, begun the way the count screen does. n is the begin key.
create function pg_temp.begin_count(n integer,p_key text) returns void language plpgsql as $$begin
 insert into corr_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',
 (select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot(p_key) limit 1))))));end $$;
-- The sealed count that session n sends under key n+1.
create function pg_temp.commit_count(n integer,p_target integer) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))))
 from (select pg_temp.r('session-'||n) s,pg_temp.r('session-'||n)->'lots'->0 l) x$$;
-- One sealed bottle of a delivery opened for service, as the service screen sends it.
create function pg_temp.open_one(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
 'expectedStatus',s.status,'kind','open','preservationMethod','none'))
 from (select * from public.pilot_stock_bottles where lot_id=pg_temp.lot(p_key) and status='sealed' order by bottle_id limit 1) s$$;
create function pg_temp.reverse(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'kind','reverse','receipt_id',pg_temp.r(p_key)->'receipt_id','source_ref','Synthetic correction','reason','Synthetic wrong delivery'))$$;
create function pg_temp.home(p_key text) returns uuid language sql stable security definer as $$select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot(p_key) order by id limit 1$$;
create function pg_temp.bottle_in(p_key text,p_place uuid) returns uuid language sql stable security definer as $$select id from public.physical_bottles where lot_id=pg_temp.lot(p_key) and custody_location_id=p_place and status='sealed' and not retired order by id limit 1$$;
create function pg_temp.make_place(n integer,p_name text,p_parent uuid) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(n+1),'parentId',p_parent,'placeKind','bin','name',p_name))$$;
create function pg_temp.move_one(n integer,b uuid,p_to uuid) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'kind','move','bottleId',s.bottle_id,'lotId',s.lot_id,'packageId',l.package_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',p_to,'reason','Synthetic move','confirmsSameBottlePresent',true)) from public.pilot_stock_bottles s join public.stock_lots l on l.id=s.lot_id where s.bottle_id=b$$;
create function pg_temp.write_off_one(n integer,b uuid) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
 'expectedStatus',s.status,'kind','write_off','reason','broken','note',null)) from public.pilot_stock_bottles s where s.bottle_id=b$$;
create function pg_temp.digest(n integer) returns text language sql security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
-- The assistant's count of one delivery's bottles at its place, proposed and confirmed under key n, and its undo under key n+1.
create function pg_temp.agent_count(n integer,p_key text,p_target integer) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key),'countedPackages',p_target))),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
create function pg_temp.agent_undo(n integer) returns jsonb language sql as $$select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic count undo')$$;

create function pg_temp.replace_with(n integer,p_key text,w integer,p_count integer) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||jsonb_build_object('version',1,'kind','replace','receipt_id',pg_temp.r(p_key)->'receipt_id','source_ref','Synthetic correction','reason','Synthetic wrong delivery','cost',null))$$;
create function pg_temp.reversed(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.stock_movements where reverses_movement_id in
 (select id from public.stock_movements where receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid)$$;
create function pg_temp.definer_and_path(p_fn text) returns text language sql stable security definer as $$select p.prosecdef::text||' '||coalesce(array_to_string(p.proconfig,','),'none') from pg_proc p where p.oid=p_fn::regprocedure$$;
create function pg_temp.agent_counted(p_key text) returns boolean language sql stable security definer as $$select agent_internal.receipt_counted('f1534000-0000-4000-8000-000000000001',(pg_temp.r(p_key)->>'receipt_id')::uuid)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
-- The replacement of a correction, by its result key, so the other helpers can follow it like a delivery.
create function pg_temp.set_up(n integer,p_key text) returns jsonb language sql as $$select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)))$$;
create function pg_temp.kinds(p_key text) returns text language sql stable security definer as $$select string_agg(o.kind,' ' order by o.committed_at,o.kind) from public.stock_operations o
 where exists(select 1 from public.stock_movements m where m.operation_id=o.id and m.receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid)$$;
create function pg_temp.sealed_log(p_key text) returns text language sql stable security definer as $$select string_agg((before_state->>'packageCount')||'>'||(after_state->>'packageCount'),' ' order by recorded_at,entry_ordinal)
 from public.physical_stock_events where lot_id=pg_temp.lot(p_key) and event_kind='sealed_count'$$;
create function pg_temp.read_corrections(variadic p_keys text[]) returns jsonb language sql as $$select public.pilot_receipt_corrections('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
 (select array_agg((pg_temp.r(k)->>'receipt_id')::uuid) from unnest(p_keys) k))$$;
create function pg_temp.closed_0197() returns boolean language sql stable security definer as $$select bool_and(not has_function_privilege(r,f,'execute')) from unnest(array['anon','authenticated','service_role']) r,
 unnest(array['stock_internal.count_correction_key(uuid,text)','stock_internal.count_carried(uuid,uuid)','stock_internal.restate_count(uuid,uuid,public.scope_grants,text,uuid,uuid,uuid,bigint,jsonb)',
 'stock_internal.check_count_restated(public.stock_operations)','stock_internal.check_operation_before_count_correction(uuid)','stock_internal.check_operation(uuid)']) f$$;
create function pg_temp.allow(p_right text,p_on boolean) returns void language plpgsql security definer as $$begin execute format('update public.scope_grants set %I=$1 where id=''f1536000-0000-4000-8000-000000000001''',p_right) using p_on;end $$;
create function pg_temp.make_owner() returns void language sql security definer as $$
 insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,can_receive,can_correct,enter_cost,can_service,can_count,
 can_manage_collection,can_reconcile_pos,can_manage_places,can_place_sealed,granted_by_actor_id) select pg_temp.k(999),actor_id,tenant_id,tenant_kind,'business_all',null,'owner',true,true,true,true,true,true,true,
 false,true,true,true,granted_by_actor_id from public.scope_grants where id='f1536000-0000-4000-8000-000000000001'$$;
create function pg_temp.tamper(p_sql text) returns void language plpgsql security definer as $$begin execute p_sql;end $$;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- Same package, count without a difference: six received, six counted, corrected to eight. Six bottles are there.
select pg_temp.deliver(1,'a',1,6);
select pg_temp.begin_count(10,'a');
insert into corr_results values('a-count',pg_temp.commit_count(10,6));
insert into corr_results values('a2',pg_temp.replace_with(20,'a',1,8));
select lives_ok('set constraints all immediate','same package: the whole correction passes the ledger checks');
set constraints all deferred;
select is(pg_temp.stock('a'),'0 0','same package: the old delivery holds nothing');
select is(pg_temp.stock('a2'),'6 6','same package: the counted number stands on the new delivery');
select is(pg_temp.kinds('a'),'receive physical_count count_set_aside replace','same package: the log keeps the delivery, the count, the set-aside and the correction');
select is(pg_temp.kinds('a2'),'replace count_carry','same package: and the count carried over');
select is(pg_temp.sealed_log('a'),'6>6 6>6','same package: the set-aside of a count without a difference is recorded too');
select is(pg_temp.sealed_log('a2'),'8>6','same package: the carried count says what it changed');
select is((select array_agg(k order by k) from jsonb_object_keys(pg_temp.r('a2')) k),array['committed_at','event_ids','kind','operation_id','operation_key','receipt_id','reversed_receipt_id','version'],'answer: the shape the app reads is unchanged');
select is(jsonb_array_length(pg_temp.r('a2')->'event_ids'),2,'answer: and it names two events');
select is(pg_temp.replace_with(20,'a',1,8),pg_temp.r('a2'),'replay: the same key is answered with the first answer');
select is(pg_temp.kinds('a2'),'replace count_carry','replay: and records nothing more');
select throws_ok($$select pg_temp.replace_with(20,'a',1,7)$$,'23505','STOCK_OPERATION_CONFLICT','replay: the key with another command is a conflict');
select throws_ok($$select pg_temp.replace_with(21,'a',1,8)$$,'23505','STOCK_ALREADY_REVERSED','a delivery is corrected once');

-- The bottles of the new delivery are set up with the carried number, and it can be counted, and corrected again.
select lives_ok($$select pg_temp.set_up(30,'a2')$$,'after: setting the bottles up again is harmless');
select is(pg_temp.stock('a2'),'6 6','after: as many as were counted');
select pg_temp.begin_count(40,'a2');
insert into corr_results values('a2-count',pg_temp.commit_count(40,5));
select is(pg_temp.stock('a2'),'5 5','after: the new delivery is counted like any other');
insert into corr_results values('a3',pg_temp.replace_with(50,'a2',1,7));
select is(pg_temp.stock('a2')||' '||pg_temp.stock('a3'),'0 0 5 5','again: a second correction keeps the last count');

-- A carried count nobody counted again is set aside by the next correction, below and above the corrected number.
select pg_temp.deliver(101,'b',1,6);
select pg_temp.begin_count(110,'b');
insert into corr_results values('b-count',pg_temp.commit_count(110,4));
insert into corr_results values('b2',pg_temp.replace_with(120,'b',1,5));
select is(pg_temp.stock('b2'),'4 4','fewer counted: four stay four');
select is(pg_temp.sealed_log('b'),'6>4 4>6','fewer counted: the set-aside brings the old delivery back to what was received');
insert into corr_results values('b3',pg_temp.replace_with(130,'b2',1,9));
select is(pg_temp.stock('b2')||' '||pg_temp.stock('b3'),'0 0 4 4','carried twice: a replacement nobody counted again still carries four');
insert into corr_results values('b4',pg_temp.replace_with(140,'b3',2,3));
select is(pg_temp.stock('b3')||' '||pg_temp.stock('b4'),'0 0 3 0','carried, then another wine: the new wine has the corrected number');
select lives_ok('set constraints all immediate','chain: every step passes the ledger checks');
set constraints all deferred;

-- More counted than received.
select pg_temp.deliver(201,'c',1,6);
select pg_temp.begin_count(210,'c');
insert into corr_results values('c-count',pg_temp.commit_count(210,8));
insert into corr_results values('c2',pg_temp.replace_with(220,'c',1,7));
select is(pg_temp.stock('c')||' '||pg_temp.stock('c2'),'0 0 8 8','more counted: eight stay eight');

-- Counted at zero.
select pg_temp.deliver(231,'z',1,2);
select pg_temp.begin_count(240,'z');
insert into corr_results values('z-count',pg_temp.commit_count(240,0));
insert into corr_results values('z2',pg_temp.replace_with(250,'z',1,3));
select is(pg_temp.stock('z')||' '||pg_temp.stock('z2'),'0 0 0 0','counted at zero: zero stays zero');
select pg_temp.begin_count(260,'z2');
insert into corr_results values('z2-count',pg_temp.commit_count(260,1));
select is(pg_temp.stock('z2'),'1 1','counted at zero: a bottle that turns up later can be counted in');
select lives_ok('set constraints all immediate','counted at zero: passes the ledger checks');
set constraints all deferred;

-- Another package: the count is set aside and the new wine is not counted yet.
select pg_temp.deliver(301,'d',1,6);
select pg_temp.begin_count(310,'d');
insert into corr_results values('d-count',pg_temp.commit_count(310,4));
insert into corr_results values('d2',pg_temp.replace_with(320,'d',2,5));
select is(pg_temp.stock('d')||' '||pg_temp.stock('d2'),'0 0 5 0','another wine: it has the corrected number');
select is(pg_temp.kinds('d2'),'replace','another wine: and no count of its own');

-- Taken back.
select pg_temp.deliver(401,'e',1,6);
select pg_temp.begin_count(410,'e');
insert into corr_results values('e-count',pg_temp.commit_count(410,9));
insert into corr_results values('e-back',pg_temp.reverse(420,'e'));
select is(pg_temp.stock('e'),'0 0','taken back: the delivery ends at zero');
select is(pg_temp.sealed_log('e'),'6>9 9>6','taken back: the count and its set-aside are both in the log');
select is(jsonb_array_length(pg_temp.r('e-back')->'event_ids'),1,'taken back: the answer names one event');
select lives_ok('set constraints all immediate','taken back: passes the ledger checks');
set constraints all deferred;

-- An assistant's count that stands is handled like a person's; its own undo is closed afterwards, and so is the assistant's undo of the delivery.
select pg_temp.deliver(501,'f',1,6);
select pg_temp.agent_count(510,'f',5);
select ok(pg_temp.agent_counted('f'),'assistant count: the assistant may not take a counted delivery back by itself');
insert into corr_results values('f2',pg_temp.replace_with(520,'f',1,8));
select is(pg_temp.stock('f')||' '||pg_temp.stock('f2'),'0 0 5 5','assistant count: five stay five');
select throws_ok($$select pg_temp.agent_undo(510)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','assistant count: its undo is closed once the delivery was corrected');
select is(pg_temp.stock('f')||' '||pg_temp.stock('f2'),'0 0 5 5','assistant count: and changed nothing');

-- A count begun before the correction can't be recorded after it.
select pg_temp.deliver(551,'open',1,4);
select pg_temp.begin_count(560,'open');
insert into corr_results values('open-count',pg_temp.commit_count(560,3));
select pg_temp.begin_count(570,'open');
select pg_temp.reverse(580,'open');
select throws_ok($$select pg_temp.commit_count(570,3)$$,'PT409','PHYSICAL_COUNT_STALE_CUTOFF','open count: a count begun before the correction is refused');
select is(pg_temp.stock('open'),'0 0','open count: the delivery stays at zero');

-- Still refused: a bottle opened, moved or written off. Nothing is kept of the attempt, the set-aside included.
select pg_temp.deliver(601,'g',2,6);
select pg_temp.begin_count(610,'g');
insert into corr_results values('g-count',pg_temp.commit_count(610,8));
select pg_temp.open_one(620,'g');
select throws_ok($$select pg_temp.reverse(630,'g')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','opened: a counted delivery with an opened bottle is not taken back');
select throws_ok($$select pg_temp.replace_with(631,'g',2,8)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','opened: nor replaced');
select pg_temp.deliver(701,'h',1,6);
select pg_temp.begin_count(710,'h');
insert into corr_results values('h-count',pg_temp.commit_count(710,8));
select pg_temp.write_off_one(720,pg_temp.bottle_in('h',pg_temp.home('h')));
select throws_ok($$select pg_temp.reverse(730,'h')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','written off: more counted than received does not hide the bottle that is gone');
select pg_temp.deliver(801,'i',1,6);
select pg_temp.make_place(810,'Synthetic bin',pg_temp.home('i'));
select pg_temp.begin_count(820,'i');
insert into corr_results values('i-count',pg_temp.commit_count(820,8));
select pg_temp.move_one(830,pg_temp.bottle_in('i',pg_temp.home('i')),pg_temp.k(811));
select throws_ok($$select pg_temp.replace_with(840,'i',1,8)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','moved: a counted delivery with a bottle elsewhere is not replaced');
-- One moved to the bin, the bin counted at two, one moved back: a bottle still stands in the bin though the sums agree.
select pg_temp.deliver(851,'n',1,6);
select pg_temp.move_one(853,pg_temp.bottle_in('n',pg_temp.home('n')),pg_temp.k(811));
insert into corr_results values('session-860',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(860),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('n'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('n-count',pg_temp.commit_count(860,2));
select pg_temp.move_one(870,pg_temp.bottle_in('n',pg_temp.k(811)),(select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot('n') and custody_location_id<>pg_temp.k(811) limit 1));
select is(pg_temp.stock('n'),'7 7','moved, counted, moved back: seven bottles, one of them in the bin');
select throws_ok($$select pg_temp.replace_with(880,'n',1,8)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','moved, counted, moved back: not replaced while a bottle stands elsewhere');
-- One moved to the bin and back, then only the empty bin counted: nobody counted the delivery where it stands.
select pg_temp.deliver(881,'q',1,6);
select pg_temp.set_up(886,'q');
insert into corr_results values('q-home',to_jsonb(pg_temp.home('q')));
select pg_temp.move_one(890,pg_temp.bottle_in('q',(pg_temp.r('q-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(891,pg_temp.bottle_in('q',pg_temp.k(811)),(pg_temp.r('q-home')#>>'{}')::uuid);
insert into corr_results values('session-892',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(892),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('q'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('q-count',pg_temp.commit_count(892,0));
insert into corr_results values('q2',pg_temp.replace_with(895,'q',1,8));
select is(split_part(pg_temp.stock('q'),' ',1)||' '||split_part(pg_temp.stock('q2'),' ',1),'0 8','only another place counted: the replacement starts at the corrected number');
select is(pg_temp.kinds('q2'),'replace','only another place counted: no count is carried over');
-- All six counted in the bin, then moved back: the whole delivery was found, so that count stands. One of six found there is no count of the delivery.
select pg_temp.deliver(2000,'v',1,6);
select pg_temp.set_up(2003,'v');
insert into corr_results values('v-home',to_jsonb(pg_temp.home('v')));
select pg_temp.move_one(2010,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2011,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2012,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2013,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2014,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2015,pg_temp.bottle_in('v',(pg_temp.r('v-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2020',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2020),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('v'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('v-count',pg_temp.commit_count(2020,6));
select pg_temp.move_one(2030,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
select pg_temp.move_one(2031,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
select pg_temp.move_one(2032,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
select pg_temp.move_one(2033,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
select pg_temp.move_one(2034,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
select pg_temp.move_one(2035,pg_temp.bottle_in('v',pg_temp.k(811)),(pg_temp.r('v-home')#>>'{}')::uuid);
insert into corr_results values('v2',pg_temp.replace_with(2040,'v',1,8));
select is(split_part(pg_temp.stock('v'),' ',1)||' '||split_part(pg_temp.stock('v2'),' ',1),'0 6','counted whole in another place and moved back: the counted number stays');
select is(pg_temp.kinds('v2'),'replace count_carry','counted whole in another place: its count is carried to the replacement');
select pg_temp.deliver(2100,'w',1,6);
select pg_temp.set_up(2103,'w');
insert into corr_results values('w-home',to_jsonb(pg_temp.home('w')));
select pg_temp.move_one(2110,pg_temp.bottle_in('w',(pg_temp.r('w-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2120',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2120),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('w'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('w-count',pg_temp.commit_count(2120,1));
select pg_temp.move_one(2130,pg_temp.bottle_in('w',pg_temp.k(811)),(pg_temp.r('w-home')#>>'{}')::uuid);
insert into corr_results values('w2',pg_temp.replace_with(2140,'w',1,8));
select is(split_part(pg_temp.stock('w'),' ',1)||' '||split_part(pg_temp.stock('w2'),' ',1),'0 8','one of six counted in another place: the replacement starts at the corrected number');
-- One of two in the bin, miscounted as two and recounted as one: the bottle at home was never counted.
select pg_temp.deliver(2200,'x',1,2);
select pg_temp.set_up(2203,'x');
insert into corr_results values('x-home',to_jsonb(pg_temp.home('x')));
select pg_temp.move_one(2210,pg_temp.bottle_in('x',(pg_temp.r('x-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2220',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2220),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('x'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('x-count-2',pg_temp.commit_count(2220,2));
insert into corr_results values('session-2225',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2225),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('x'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('x-count-1',pg_temp.commit_count(2225,1));
select pg_temp.move_one(2230,pg_temp.bottle_in('x',pg_temp.k(811)),(pg_temp.r('x-home')#>>'{}')::uuid);
insert into corr_results values('x2',pg_temp.replace_with(2240,'x',1,8));
select is(split_part(pg_temp.stock('x'),' ',1)||' '||split_part(pg_temp.stock('x2'),' ',1),'0 8','a miscount and its recount in another place: the replacement starts at the corrected number');
-- All three in the bin, miscounted as two and recounted as three: the whole delivery was found.
select pg_temp.deliver(2300,'y',1,3);
select pg_temp.set_up(2303,'y');
insert into corr_results values('y-home',to_jsonb(pg_temp.home('y')));
select pg_temp.move_one(2310,pg_temp.bottle_in('y',(pg_temp.r('y-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2311,pg_temp.bottle_in('y',(pg_temp.r('y-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2312,pg_temp.bottle_in('y',(pg_temp.r('y-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2320',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2320),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('y'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('y-count-1',pg_temp.commit_count(2320,2));
insert into corr_results values('session-2325',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2325),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('y'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('y-count-2',pg_temp.commit_count(2325,3));
select pg_temp.move_one(2360,pg_temp.bottle_in('y',pg_temp.k(811)),(pg_temp.r('y-home')#>>'{}')::uuid);
select pg_temp.move_one(2361,pg_temp.bottle_in('y',pg_temp.k(811)),(pg_temp.r('y-home')#>>'{}')::uuid);
select pg_temp.move_one(2362,pg_temp.bottle_in('y',pg_temp.k(811)),(pg_temp.r('y-home')#>>'{}')::uuid);
insert into corr_results values('y2',pg_temp.replace_with(2380,'y',1,8));
select is(split_part(pg_temp.stock('y'),' ',1)||' '||split_part(pg_temp.stock('y2'),' ',1),'0 3','all in another place, counted one short and recounted whole');
select is(pg_temp.kinds('y2'),'replace count_carry','all in another place, counted one short and recounted whole: what is recorded');
-- All three in the bin, missed altogether and then found.
select pg_temp.deliver(2400,'ac',1,3);
select pg_temp.set_up(2403,'ac');
insert into corr_results values('ac-home',to_jsonb(pg_temp.home('ac')));
select pg_temp.move_one(2410,pg_temp.bottle_in('ac',(pg_temp.r('ac-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2411,pg_temp.bottle_in('ac',(pg_temp.r('ac-home')#>>'{}')::uuid),pg_temp.k(811));
select pg_temp.move_one(2412,pg_temp.bottle_in('ac',(pg_temp.r('ac-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2420',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2420),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('ac'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('ac-count-1',pg_temp.commit_count(2420,0));
insert into corr_results values('session-2425',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2425),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('ac'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('ac-count-2',pg_temp.commit_count(2425,3));
select pg_temp.move_one(2460,pg_temp.bottle_in('ac',pg_temp.k(811)),(pg_temp.r('ac-home')#>>'{}')::uuid);
select pg_temp.move_one(2461,pg_temp.bottle_in('ac',pg_temp.k(811)),(pg_temp.r('ac-home')#>>'{}')::uuid);
select pg_temp.move_one(2462,pg_temp.bottle_in('ac',pg_temp.k(811)),(pg_temp.r('ac-home')#>>'{}')::uuid);
insert into corr_results values('ac2',pg_temp.replace_with(2480,'ac',1,8));
select is(split_part(pg_temp.stock('ac'),' ',1)||' '||split_part(pg_temp.stock('ac2'),' ',1),'0 3','all in another place, counted at zero and recounted whole');
select is(pg_temp.kinds('ac2'),'replace count_carry','all in another place, counted at zero and recounted whole: what is recorded');
-- One of two in the bin, counted as two, confirmed as two, then as one: the bottle at home was never counted.
select pg_temp.deliver(2500,'aa',1,2);
select pg_temp.set_up(2503,'aa');
insert into corr_results values('aa-home',to_jsonb(pg_temp.home('aa')));
select pg_temp.move_one(2510,pg_temp.bottle_in('aa',(pg_temp.r('aa-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2520',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2520),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('aa'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('aa-count-1',pg_temp.commit_count(2520,2));
insert into corr_results values('session-2525',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2525),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('aa'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('aa-count-2',pg_temp.commit_count(2525,2));
insert into corr_results values('session-2530',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2530),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('aa'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('aa-count-3',pg_temp.commit_count(2530,1));
select pg_temp.move_one(2560,pg_temp.bottle_in('aa',pg_temp.k(811)),(pg_temp.r('aa-home')#>>'{}')::uuid);
insert into corr_results values('aa2',pg_temp.replace_with(2580,'aa',1,8));
select is(split_part(pg_temp.stock('aa'),' ',1)||' '||split_part(pg_temp.stock('aa2'),' ',1),'0 8','one of two in another place, miscounted twice');
select is(pg_temp.kinds('aa2'),'replace','one of two in another place, miscounted twice: what is recorded');
-- One of two in the bin, counted as three, two, then one: the bottle at home was never counted.
select pg_temp.deliver(2600,'ab',1,2);
select pg_temp.set_up(2603,'ab');
insert into corr_results values('ab-home',to_jsonb(pg_temp.home('ab')));
select pg_temp.move_one(2610,pg_temp.bottle_in('ab',(pg_temp.r('ab-home')#>>'{}')::uuid),pg_temp.k(811));
insert into corr_results values('session-2620',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2620),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('ab'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('ab-count-1',pg_temp.commit_count(2620,3));
insert into corr_results values('session-2625',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2625),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('ab'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('ab-count-2',pg_temp.commit_count(2625,2));
insert into corr_results values('session-2630',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2630),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('ab'),'custodyLocationId',pg_temp.k(811))))));
insert into corr_results values('ab-count-3',pg_temp.commit_count(2630,1));
select pg_temp.move_one(2660,pg_temp.bottle_in('ab',pg_temp.k(811)),(pg_temp.r('ab-home')#>>'{}')::uuid);
insert into corr_results values('ab2',pg_temp.replace_with(2680,'ab',1,8));
select is(split_part(pg_temp.stock('ab'),' ',1)||' '||split_part(pg_temp.stock('ab2'),' ',1),'0 8','one of two in another place, miscounted and stepped down');
select is(pg_temp.kinds('ab2'),'replace','one of two in another place, miscounted and stepped down: what is recorded');
select is(pg_temp.stock('g')||' '||pg_temp.stock('i'),'7 8 8 8','refused: stock is as it was, the opened bottle included');
select ok(pg_temp.kinds('g')||pg_temp.kinds('h')||pg_temp.kinds('i') not like '%aside%','refused: no set-aside was kept');

-- The command's own refusals come first and leave nothing behind.
select pg_temp.deliver(901,'j',1,6);
select pg_temp.begin_count(910,'j');
insert into corr_results values('j-count',pg_temp.commit_count(910,4));
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(920),
 jsonb_build_object('version',1,'kind','reverse','receipt_id',pg_temp.r('j')->'receipt_id','source_ref','Synthetic correction','reason',''))$$,'22023','STOCK_COMMAND_INVALID','no note: a correction without a reason is refused');
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',null,
 jsonb_build_object('version',1,'kind','reverse','receipt_id',pg_temp.r('j')->'receipt_id','source_ref','Synthetic correction','reason','Synthetic'))$$,'22023','STOCK_COMMAND_INVALID','no key: refused as before');
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(921),
 '{"version":1,"kind":"reverse","receipt_id":"nonsense","source_ref":"Synthetic correction","reason":"Synthetic"}'::jsonb)$$,'22023','STOCK_COMMAND_INVALID','no delivery id: refused as before');
select pg_temp.allow('can_receive',false);
select throws_ok($$select pg_temp.replace_with(922,'j',1,5)$$,'42501','STOCK_PERMISSION_DENIED','no right to receive: a replacement is refused');
select pg_temp.allow('can_receive',true);
select pg_temp.allow('can_correct',false);
select throws_ok($$select pg_temp.reverse(923,'j')$$,'42501','STOCK_PERMISSION_DENIED','no right to correct: refused');
select pg_temp.allow('can_correct',true);
select is(pg_temp.stock('j')||' '||pg_temp.kinds('j'),'4 4 receive physical_count','refused by the command: the count still stands and nothing was added');

-- What everyone who can see the delivery reads: who, when, why, and what had been counted.
select is((select c-'correctedAt' from jsonb_array_elements(pg_temp.read_corrections('b')->'corrections') c),
 jsonb_build_object('receiptId',pg_temp.r('b')->'receipt_id','reason','Synthetic wrong delivery','self',true,'role','manager',
 'email',null,'replacedBy',pg_temp.r('b2')->'receipt_id','countedPackages',4,'countKept',true),'read: the note, the person, the count and the replacement');
select ok((select c->>'role' in ('owner','manager','receiver','server','custom') and c->>'correctedAt' is not null from jsonb_array_elements(pg_temp.read_corrections('b')->'corrections') c),'read: a role and a time');
select is((select jsonb_agg(c->'countKept') from jsonb_array_elements(pg_temp.read_corrections('d','e')->'corrections') c),'[false, false]'::jsonb,'read: a count that was set aside is not called kept');
select is(pg_temp.read_corrections('b2')->'carried',jsonb_build_array(jsonb_build_object('receiptId',pg_temp.r('b2')->'receipt_id','countedPackages',4)),'read: the replacement says which count it carries');
select is(pg_temp.read_corrections('j')->'corrections','[]'::jsonb,'read: a delivery nobody corrected has no entry');
select pg_temp.allow('can_correct',false);
select is(jsonb_array_length(pg_temp.read_corrections('b','d','e')->'corrections'),3,'read: a person who may not correct still sees every correction');
select pg_temp.allow('can_correct',true);
select pg_temp.allow('can_view_catalog',false);
select throws_ok($$select pg_temp.read_corrections('b')$$,'42501','STOCK_PERMISSION_DENIED','read: a person who can''t see deliveries here sees none');
select pg_temp.allow('can_view_catalog',true);
select throws_ok($$select public.pilot_receipt_corrections('f1930000-0000-4000-8000-0000000000aa','f1535000-0000-4000-8000-000000000001','{}')$$,'42501','STOCK_PERMISSION_DENIED','read: another business is refused');

-- The log can't be changed, and a count operation without its correction is refused.
select throws_ok($$select pg_temp.tamper('update public.stock_operations set committed_at=now() where kind=''count_set_aside''')$$,'23514','STOCK_HISTORY_IMMUTABLE','log: a set-aside can''t be changed');
select throws_ok($$select pg_temp.tamper('delete from public.stock_operations where kind=''count_carry''')$$,'23514','STOCK_HISTORY_IMMUTABLE','log: a carried count can''t be deleted');
select throws_ok($$select pg_temp.tamper('delete from public.stock_movements where kind=''reverse''')$$,'23514','STOCK_HISTORY_IMMUTABLE','log: a correction can''t be deleted');
select throws_ok($$select pg_temp.tamper('update public.physical_stock_events set after_state=before_state where event_kind=''sealed_count''')$$,'23514','STOCK_HISTORY_IMMUTABLE','log: a count event can''t be changed');
select throws_ok($x$select pg_temp.tamper($t$do $d$ declare g public.scope_grants;begin
 select * into g from public.scope_grants where id='f1536000-0000-4000-8000-000000000001';
 perform stock_internal.restate_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',g,'count_set_aside',gen_random_uuid(),(pg_temp.r('j')->>'receipt_id')::uuid,pg_temp.lot('j'),4,
 (select jsonb_agg(jsonb_build_object('accountId',b.account_id,'custodyLocationId',a.custody_location_id,'fromPackages',4,'toPackages',4)) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where b.lot_id=pg_temp.lot('j') and a.kind='available_sealed'));
 set constraints all immediate;end $d$ $t$)$x$,'23514','COUNT_CORRECTION_BINDING','log: a set-aside with no correction behind it is refused');
set constraints all deferred;

select ok(pg_temp.closed_0197(),'rights: the helpers are closed to every API role');
select ok(has_function_privilege('authenticated','public.pilot_receipt_corrections(uuid,uuid,uuid[])','execute') and not has_function_privilege('anon','public.pilot_receipt_corrections(uuid,uuid,uuid[])','execute')
 and not has_function_privilege('service_role','public.pilot_receipt_corrections(uuid,uuid,uuid[])','execute'),'rights: signed-in people only read corrections');
select is(pg_temp.definer_and_path('public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)')||pg_temp.definer_and_path('public.pilot_receipt_corrections(uuid,uuid,uuid[])'),'true search_path=""true search_path=""','settings: security definer with an empty search path');

-- An owner reads the e-mail address, and another venue of the same business answers for its own deliveries only.
select pg_temp.make_owner();
select is((select jsonb_build_array(c->'role',c->'email' is distinct from 'null'::jsonb and c->>'email' like '%@%') from jsonb_array_elements(pg_temp.read_corrections('b')->'corrections') c),'["manager",true]'::jsonb,'read: an owner sees the e-mail address');
select is((select jsonb_build_array(x->'corrections',x->'carried') from (select public.pilot_receipt_corrections('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',
 array[(pg_temp.r('b')->>'receipt_id')::uuid,(pg_temp.r('b2')->>'receipt_id')::uuid]) x) q),'[[],[]]'::jsonb,'read: another venue does not answer for these deliveries');

select pg_temp.tamper('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where id='''||pg_temp.k(999)||'''');
select is((select c->'email' from jsonb_array_elements(pg_temp.read_corrections('b')->'corrections') c),'null'::jsonb,'read: an owner whose right was withdrawn does not');

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
