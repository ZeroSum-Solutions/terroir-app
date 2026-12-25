-- 0196: an assistant's count is refused as out of date when stock of the same wine moved at the place, or a newer count stood,
-- between proposing and confirming it. Synthetic rows only; run by scripts/db/sql-suites.mjs inside BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table ask_results(key text primary key,result jsonb);
grant all on ask_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1968000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from ask_results where key=p_key$$;
create function pg_temp.lot(p_key text) returns uuid language sql stable security definer as $$select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid$$;
-- Bottles by the ledger, then bottles with a live record, for one delivery.
create function pg_temp.stock(p_key text) returns text language sql stable security definer as $$select
 (select coalesce(sum(b.quantity),0) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind='available_sealed' and b.lot_id=pg_temp.lot(p_key))
 ||' '||(select count(*) from public.physical_bottles where lot_id=pg_temp.lot(p_key) and not retired)$$;
-- Counts that stand: reconciliations of any session that holds this delivery.
create function pg_temp.standing(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_reconciliations r
 join public.pilot_count_lot_snapshots s on s.session_id=r.session_id where s.lot_id=pg_temp.lot(p_key)$$;
create function pg_temp.wine(w integer,p_count integer) returns jsonb language sql as $$select jsonb_build_object('approval_id','f1537400-0000-4000-8000-00000000000'||w,
 'package_id','f1537300-0000-4000-8000-00000000000'||w,'package_count',p_count::text)$$;
-- A delivery of package w with its bottles set up. n is the receipt key, n+1 the set-up key.
create function pg_temp.deliver(n integer,p_key text,w integer,p_count integer) returns void language plpgsql as $$begin
 insert into ask_results values(p_key,public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 perform public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)));
end $$;
-- A count session over one delivery at its place, begun the way the count screen does. n is the begin key.
create function pg_temp.begin_count(n integer,p_key text) returns void language plpgsql as $$begin
 insert into ask_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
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
create function pg_temp.digest(n integer) returns text language sql security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
-- The assistant's count of one delivery's bottles at its place, proposed and confirmed under key n, and its undo under key n+1.
create function pg_temp.agent_count(n integer,p_key text,p_target integer) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key),'countedPackages',p_target))),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
create function pg_temp.agent_undo(n integer) returns jsonb language sql as $$select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic count undo')$$;
-- The two halves of agent_count, so that something can happen between them.
create function pg_temp.agent_propose(n integer,p_key text,p_target integer) returns jsonb language sql as $$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',
 jsonb_build_object('operationKey',pg_temp.k(n),'items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key),'countedPackages',p_target))),'agent','count_agent')$$;
create function pg_temp.agent_confirm(n integer) returns jsonb language sql as $$select public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n))$$;
-- Status, last event code, stale events and stock operations under the proposal's key.
create function pg_temp.outcome(n integer) returns text language sql stable security definer as $$select p.status||' '||coalesce((select e.detail->>'code' from public.agent_proposal_events e where e.proposal_id=p.id and e.event_kind='stale'),'-')
 ||' '||(select count(*) from public.agent_proposal_events e where e.proposal_id=p.id and e.event_kind='stale')||' '||(select count(*) from public.stock_operations o where o.operation_key=p.operation_key) from public.agent_proposals p where p.id=pg_temp.k(n)$$;
-- A proposal as the 0172 command made it, before 0196 was there.
create function pg_temp.propose_before(n integer,p_key text,p_target integer) returns jsonb language sql security definer as $$select agent_internal.count_propose_before_baseline('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('operationKey',pg_temp.k(n),'items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key),'countedPackages',p_target))),'agent','count_agent')$$;
create function pg_temp.baselines(n integer) returns bigint language sql stable security definer as $$select count(*) from public.agent_count_baselines where proposal_id=pg_temp.k(n)$$;
create function pg_temp.closed() returns boolean language sql stable security definer as $$select bool_and(not has_table_privilege(r,'public.agent_count_baselines','select,insert,update,delete')
 and not has_function_privilege(r,'agent_internal.count_facts(public.agent_proposals)','execute')
 and not has_function_privilege(r,'agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)','execute') and not has_function_privilege(r,'agent_internal.count_confirm(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege(r,'agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)','execute')
 and not has_function_privilege(r,'agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)','execute')) from unnest(array['anon','authenticated','service_role']) r$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);


-- Another delivery of the wine is recorded at the place after the number was counted and before a person confirms it.
select pg_temp.deliver(1,'dl',1,6);
select pg_temp.agent_propose(10,'dl',8);
select pg_temp.deliver(20,'dl-late',1,2);
select is(pg_temp.agent_confirm(10)->>'status','stale','delivery between: confirming is refused as out of date');
select is(pg_temp.stock('dl')||', '||pg_temp.stock('dl-late'),'6 6, 2 2','delivery between: no bottle is added a second time');
select is(pg_temp.outcome(10),'stale PHYSICAL_COUNT_STOCK_MOVED 1 0','delivery between: one stale event names the reason and the key stays unused');
select is(pg_temp.standing('dl'),0::bigint,'delivery between: no count stands');
select is(pg_temp.agent_confirm(10)->>'status','stale','delivery between: confirming again gives the same answer');
select is(pg_temp.outcome(10),'stale PHYSICAL_COUNT_STOCK_MOVED 1 0','delivery between: and adds no event');

-- A newer count that found no difference leaves no posting, so stock alone cannot show it.
select pg_temp.deliver(101,'nz',2,6);
select pg_temp.agent_propose(110,'nz',5);
select pg_temp.begin_count(120,'nz');
select pg_temp.commit_count(120,6);
select is(pg_temp.agent_confirm(110)->>'status','stale','newer count between: confirming is refused as out of date');
select is(pg_temp.stock('nz'),'6 6','newer count between: stock stays as the newer count found it');
select is(pg_temp.outcome(110),'stale PHYSICAL_COUNT_SUPERSEDED 1 0','newer count between: one stale event names the reason and the key stays unused');
select is(pg_temp.standing('nz'),1::bigint,'newer count between: only the newer count stands');
select pg_temp.agent_propose(130,'nz',5);
select is(pg_temp.agent_confirm(130)->>'status','executed','newer count between: a count proposed after it is recorded');
select is(pg_temp.stock('nz'),'5 5','newer count between: and sets the delivery to five');

-- Nothing happened in between: recorded once, answered the same again, and undone.
select pg_temp.deliver(201,'ok',1,6);
select pg_temp.agent_propose(210,'ok',5);
insert into ask_results values('ok-confirm',pg_temp.agent_confirm(210));
select is(pg_temp.r('ok-confirm')->>'status','executed','unchanged stock: the count is recorded');
select is(pg_temp.stock('ok'),'5 5','unchanged stock: and sets the delivery to five');
select pg_temp.deliver(220,'ok-late',1,2);
select is(pg_temp.agent_confirm(210)->>'status','executed','replay: confirming again after a later delivery is answered as recorded');
select is(pg_temp.stock('ok')||' '||pg_temp.outcome(210),'5 5 executed - 0 1','replay: and records nothing more');
select is(pg_temp.agent_undo(210)->>'undoState','undone','undo: the count can be undone, also after a later delivery');
select is(pg_temp.stock('ok'),'6 6','undo: and stock is back at six');

-- A neighbour's bottle opened, a bottle moved out and back, and a delivery reversed are all stock that moved.
select pg_temp.deliver(301,'nb',1,4);
select pg_temp.agent_propose(310,'nb',3);
select pg_temp.open_one(320,'ok-late');
select is(pg_temp.agent_confirm(310)->>'status','stale','opened bottle between: confirming is refused');
select pg_temp.make_place(330,'Synthetic bin three',pg_temp.home('nb'));
select pg_temp.agent_propose(340,'nb',3);
insert into ask_results values('traveller',to_jsonb(pg_temp.bottle_in('dl-late',pg_temp.home('nb'))::text));
select pg_temp.move_one(350,(pg_temp.r('traveller')#>>'{}')::uuid,pg_temp.k(331));
select pg_temp.move_one(360,(pg_temp.r('traveller')#>>'{}')::uuid,pg_temp.home('nb'));
select is(pg_temp.agent_confirm(340)->>'status','stale','bottle moved out and back between: confirming is refused');
select pg_temp.deliver(370,'gone',1,2);
select pg_temp.agent_propose(380,'nb',3);
select pg_temp.reverse(390,'gone');
select is(pg_temp.agent_confirm(380)->>'status','stale','reversed delivery between: confirming is refused');
select is(pg_temp.stock('nb'),'4 4','the counted delivery stays at four after all three');
-- Stock of another wine is not.
select pg_temp.agent_propose(400,'nb',3);
select pg_temp.deliver(410,'other-wine',2,2);
select is(pg_temp.agent_confirm(400)->>'status','executed','another wine delivered between: the count is recorded');

-- An assistant count that was undone before confirming does not stand.
select pg_temp.deliver(501,'un',2,6);
select pg_temp.agent_propose(510,'un',5);
select pg_temp.agent_count(520,'un',6);
select pg_temp.agent_undo(520);
select is(pg_temp.agent_confirm(510)->>'status','executed','undone count between: the count is recorded');

-- Sending the same proposal again keeps the facts of the first time.
select pg_temp.deliver(601,'rp',1,6);
select pg_temp.agent_propose(610,'rp',5);
select pg_temp.deliver(620,'rp-late',1,2);
select pg_temp.agent_propose(610,'rp',5);
select is(pg_temp.agent_confirm(610)->>'status','stale','proposal sent twice: the second sending does not hide the delivery');

-- Who may decide, and on which proposal, is answered before anything about stock.
select pg_temp.agent_propose(710,'rp',5);
select pg_temp.deliver(720,'rp-later',1,2);
select throws_ok($$select public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(710),repeat('0',64))$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','wrong digest: refused as before');
select is(pg_temp.outcome(710),'pending - 0 0','wrong digest: the proposal stays open');
select lives_ok($$select public.pilot_agent_reject('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(710),pg_temp.digest(710),'Synthetic rejection')$$,'a proposal whose stock moved can still be rejected');
select throws_ok($$select pg_temp.agent_confirm(710)$$,'23505','AGENT_PROPOSAL_CLOSED','rejected proposal: confirming is refused as closed, not as out of date');

-- A proposal made before 0196 has no row, gets none when it is sent again, and is confirmed as before.
select pg_temp.deliver(801,'old',1,6);
select pg_temp.propose_before(810,'old',5);
select pg_temp.agent_propose(810,'old',5);
select pg_temp.agent_propose(820,'old',5);
select is(pg_temp.baselines(810)||' '||pg_temp.baselines(820),'0 1','baseline: an older proposal has none, also after it is sent again; a new one has one');
select pg_temp.deliver(830,'old-late',1,2);
select is(pg_temp.agent_confirm(810)->>'status','executed','baseline: a proposal without one is confirmed as before');
select ok(pg_temp.closed(),'rights: the baseline and the inner commands are closed to every caller');

reset role;
select throws_ok($$update public.agent_count_baselines set outside='{}'::jsonb$$,'55000','AGENT_EVENT_IMMUTABLE','baseline: a row cannot be changed');
select throws_ok($$delete from public.agent_count_baselines$$,'55000','AGENT_EVENT_IMMUTABLE','baseline: a row cannot be removed');
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
