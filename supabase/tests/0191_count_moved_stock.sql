-- 0191: a sealed count is refused when stock of the same wine at the same place moved outside it since its snapshot,
-- or when a newer count of the same delivery at that place stands. A person can then count again.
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
create temporary table moved_results(key text primary key,result jsonb);
grant all on moved_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1918000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from moved_results where key=p_key$$;
create function pg_temp.lot(p_key text) returns uuid language sql stable security definer as $$select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid$$;
-- Bottles by the ledger, then bottles with a live record, for one delivery.
create function pg_temp.stock(p_key text) returns text language sql stable security definer as $$select
 (select coalesce(sum(b.quantity),0) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind='available_sealed' and b.lot_id=pg_temp.lot(p_key))
 ||' '||(select count(*) from public.physical_bottles where lot_id=pg_temp.lot(p_key) and not retired)$$;
-- Counts that stand: reconciliations of any session that holds this delivery.
create function pg_temp.standing(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_reconciliations r
 join public.pilot_count_lot_snapshots s on s.session_id=r.session_id where s.lot_id=pg_temp.lot(p_key)$$;
create function pg_temp.kept(n integer) returns bigint language sql stable security definer as $$select count(*) from public.stock_operations where operation_key=pg_temp.k(n)$$;
create function pg_temp.wine(w integer,p_count integer) returns jsonb language sql as $$select jsonb_build_object('approval_id','f1537400-0000-4000-8000-00000000000'||w,
 'package_id','f1537300-0000-4000-8000-00000000000'||w,'package_count',p_count::text)$$;
-- A delivery of package w with its bottles set up. n is the receipt key, n+1 the set-up key.
create function pg_temp.deliver(n integer,p_key text,w integer,p_count integer) returns void language plpgsql as $$begin
 insert into moved_results values(p_key,public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 perform public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)));
end $$;
-- A count session over one delivery at its place, begun the way the count screen does. n is the begin key.
create function pg_temp.begin_count(n integer,p_key text) returns void language plpgsql as $$begin
 insert into moved_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',
 (select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot(p_key) limit 1))))));end $$;
-- The sealed count that session n sends under key n+1.
create function pg_temp.commit_count(n integer,p_target integer) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))))
 from (select pg_temp.r('session-'||n) s,pg_temp.r('session-'||n)->'lots'->0 l) x$$;
-- One session over two deliveries of a wine at their place, and the count that sets them to t1 and t2 under key n+1.
create function pg_temp.begin_two(n integer,k1 text,k2 text) returns void language plpgsql as $$begin
 insert into moved_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',(select jsonb_agg(jsonb_build_object('lotId',pg_temp.lot(k),'custodyLocationId',
 (select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot(k) limit 1))) from unnest(array[k1,k2]) k))));end $$;
create function pg_temp.commit_two(n integer,k1 text,t1 integer,k2 text,t2 integer) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',pg_temp.r('session-'||n)->'sessionId','entries','[]'::jsonb,'sealedEntries',(select jsonb_agg(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount',
 'targetPackages',case when (l->>'lotId')::uuid=pg_temp.lot(k1) then t1 else t2 end,'note',null)) from jsonb_array_elements(pg_temp.r('session-'||n)->'lots') l)))$$;
-- One sealed bottle of a delivery opened for service, as the service screen sends it.
create function pg_temp.open_one(n integer,p_key text) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
 'expectedStatus',s.status,'kind','open','preservationMethod','none'))
 from (select * from public.pilot_stock_bottles where lot_id=pg_temp.lot(p_key) and status='sealed' order by bottle_id limit 1) s$$;
-- The same sealed count with its key and extra fields chosen by the caller.
create function pg_temp.commit_as(n integer,p_key uuid,p_target integer,p_extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',p_key,
 jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',p_key,'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null)))||p_extra)
 from (select pg_temp.r('session-'||n) s,pg_temp.r('session-'||n)->'lots'->0 l) x$$;
-- A writer that took its time from the clock before it waited for the venue is stamped before the count began: backdate one delivery's stamp to just before the snapshot.
create function pg_temp.backdate(p_key text,n integer) returns void language sql security definer as $$update public.stock_balances set updated_at=
 (select cutoff from public.pilot_count_sessions where id=(pg_temp.r('session-'||n)->>'sessionId')::uuid)-interval '1 second' where lot_id=pg_temp.lot(p_key)$$;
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
-- The actor's account is replaced by another one: the actor is the same, the signed-in account is not the one that began the count.
create function pg_temp.rebind_actor() returns void language plpgsql security definer as $$begin
 insert into auth.users(id,aud,role,email,created_at,updated_at) values('f1531000-0000-4000-8000-0000000000aa','authenticated','authenticated','rebound-0191@example.test',now(),now());
 update public.actors set auth_user_id='f1531000-0000-4000-8000-0000000000aa' where id='f1532000-0000-4000-8000-000000000001';
 perform set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-0000000000aa","role":"authenticated"}',true);
end $$;
-- A session begun the way 0168 did, before this check existed: it has no baseline row.
create function pg_temp.begin_count_before(n integer,p_key text) returns void language plpgsql security definer as $$begin
 insert into moved_results values('session-'||n,stock_internal.pilot_begin_count_before_moved_stock('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key))))));end $$;
-- A session over one delivery begun with the version 1 command, which names the delivery and no place.
create function pg_temp.begin_count_v1(n integer,p_key text) returns jsonb language sql as $$select public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'bottleIds','[]'::jsonb,'lotIds',jsonb_build_array(pg_temp.lot(p_key))))$$;
create function pg_temp.baselines(n integer) returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_baselines where session_id=(pg_temp.r('session-'||n)->>'sessionId')::uuid$$;
create function pg_temp.closed() returns boolean language sql stable security definer as $$select not has_table_privilege('authenticated','public.pilot_count_baselines','select,insert,update,delete')
 and not has_function_privilege('authenticated','stock_internal.count_outside(uuid)','execute') and not has_function_privilege('authenticated','stock_internal.count_standing(uuid)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)','execute')$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- A newer count that found no difference leaves no posting, so stock alone cannot show it.
select pg_temp.deliver(1,'older',1,6);
select pg_temp.begin_count(10,'older');
select pg_temp.begin_count(20,'older');
insert into moved_results values('newer',pg_temp.commit_count(20,6));
select is(pg_temp.stock('older'),'6 6','newer count: six bottles are counted as six');
select throws_ok($$select pg_temp.commit_count(10,5)$$,'PT409','PHYSICAL_COUNT_SUPERSEDED','newer count: an older count of the same delivery at the same place is refused');
select is(pg_temp.stock('older'),'6 6','newer count: the refused count changed no stock');
select is(pg_temp.kept(11),0::bigint,'newer count: the refused count kept nothing under its key');
select is(pg_temp.standing('older'),1::bigint,'newer count: only the newer count stands');
select pg_temp.begin_count(30,'older');
select is(pg_temp.commit_count(30,5)->'sealedEntries'->0->>'packageCount','5','newer count: a count begun after it, with a corrected number, is recorded');
select is(pg_temp.stock('older'),'5 5','newer count: stock is the corrected number');

-- A delivery recorded after the snapshot is outside the count, so a count that adds to its own lot would add it twice.
select pg_temp.deliver(101,'first',2,6);
select pg_temp.begin_count(110,'first');
select pg_temp.deliver(120,'late',2,2);
select throws_ok($$select pg_temp.commit_count(110,8)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','moved stock: a count is refused when another delivery of the same wine was recorded at the place after its snapshot');
select is(pg_temp.stock('first'),'6 6','moved stock: the first delivery stays at six');
select is(pg_temp.stock('late'),'2 2','moved stock: the late delivery stays at two');
select is(pg_temp.kept(111),0::bigint,'moved stock: the refused count kept nothing under its key');
select pg_temp.begin_count(130,'first');
select is(pg_temp.commit_count(130,6)->'sealedEntries'->0->>'packageCount','6','moved stock: a count begun after the delivery, with the corrected number, is recorded');
select is(pg_temp.stock('first'),'6 6','moved stock: the corrected count leaves the late delivery out');

-- Another package of the wine (a different vintage or size) is another line of the shelf, and a replay.
select pg_temp.deliver(201,'plain',3,5);
select pg_temp.begin_count(210,'plain');
select pg_temp.deliver(220,'other',1,4);
insert into moved_results values('plain-count',pg_temp.commit_count(210,4));
select is(pg_temp.stock('plain'),'4 4','other package: a delivery of another package of the wine does not stop the count');
select pg_temp.deliver(230,'plain2',3,2);
select is(pg_temp.commit_count(210,4)-'replayed',pg_temp.r('plain-count')-'replayed','replay: the acknowledged count is answered again after stock of its wine moved');
select is(pg_temp.stock('plain'),'4 4','replay: nothing was recorded twice');
-- A bottle opened outside the count is stock of the wine that moved too; a count of two deliveries together is not outside itself.
select pg_temp.deliver(301,'open1',2,3);
select pg_temp.deliver(311,'open2',2,3);
select pg_temp.begin_count(320,'open1');
insert into moved_results values('opened',pg_temp.open_one(330,'open2'));
select throws_ok($$select pg_temp.commit_count(320,3)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','opened bottle: a count is refused when a bottle of another delivery of the wine was opened after its snapshot');
select is(pg_temp.stock('open1'),'3 3','opened bottle: the counted delivery is unchanged');
select pg_temp.deliver(401,'two1',3,2);
select pg_temp.deliver(411,'two2',3,2);
select pg_temp.begin_two(420,'two1','two2');
select is(jsonb_array_length(pg_temp.commit_two(420,'two1',3,'two2',1)->'sealedEntries'),2,'two deliveries: a count of both, changing both, is recorded');
select is(pg_temp.stock('two1')||' '||pg_temp.stock('two2'),'3 3 1 1','two deliveries: each is set to its own number');

-- Stock that moved outside the count is found by its postings, not by a clock: a delivery stamped before the snapshot still counts.
select pg_temp.deliver(501,'st1',1,6);
select pg_temp.begin_count(510,'st1');
select pg_temp.deliver(520,'st-late',1,2);
select pg_temp.backdate('st-late',510);
select throws_ok($$select pg_temp.commit_count(510,8)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','stale stamp: a delivery stamped before the snapshot still refuses the count');
select is(pg_temp.stock('st1'),'6 6','stale stamp: the counted delivery stays at six');

-- A delivery reversed after the snapshot is stock that moved.
select pg_temp.deliver(601,'rv1',1,6);
select pg_temp.deliver(611,'rv2',1,3);
select pg_temp.begin_count(620,'rv1');
select lives_ok($$select pg_temp.reverse(630,'rv2')$$,'reversal: another delivery of the package is reversed after the snapshot');
select throws_ok($$select pg_temp.commit_count(620,5)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','reversal: the count is refused');
select is(pg_temp.stock('rv1'),'6 6','reversal: the counted delivery stays at six');

-- A sealed bottle moved out of a place, or out and back, is stock that moved; moves between other places are not.
select pg_temp.deliver(701,'mv1',1,5);
select pg_temp.deliver(711,'mv2',1,3);
select pg_temp.make_place(720,'Synthetic bin one',pg_temp.home('mv1'));
select pg_temp.make_place(722,'Synthetic bin two',pg_temp.home('mv1'));
select pg_temp.begin_count(730,'mv1');
select lives_ok($$select pg_temp.move_one(740,pg_temp.bottle_in('mv2',pg_temp.home('mv1')),pg_temp.k(721))$$,'sealed move: a sealed bottle of another delivery is moved out of the place after the snapshot');
select throws_ok($$select pg_temp.commit_count(730,4)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','sealed move: the count is refused');
select is(pg_temp.stock('mv1'),'5 5','sealed move: the counted delivery stays at five');
select pg_temp.begin_count(750,'mv1');
select lives_ok($$select pg_temp.move_one(760,pg_temp.bottle_in('mv2',pg_temp.k(721)),pg_temp.k(723))$$,'other place: a bottle moves between two other places after the snapshot');
select is(pg_temp.commit_count(750,4)->'sealedEntries'->0->>'packageCount','4','other place: the count is recorded');
select is(pg_temp.stock('mv1'),'4 4','other place: and sets the delivery to four');
select pg_temp.begin_count(770,'mv1');
insert into moved_results values('traveller',to_jsonb(pg_temp.bottle_in('mv2',pg_temp.home('mv1'))::text));
select pg_temp.move_one(780,(pg_temp.r('traveller')#>>'{}')::uuid,pg_temp.k(721));
select pg_temp.move_one(790,(pg_temp.r('traveller')#>>'{}')::uuid,pg_temp.home('mv1'));
select throws_ok($$select pg_temp.commit_count(770,3)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','out and back: a bottle moved away and back after the snapshot refuses the count, though the number is the same');
select is(pg_temp.stock('mv1'),'4 4','out and back: the counted delivery stays at four');

-- A write-off of a sealed bottle of another delivery.
select pg_temp.deliver(801,'wo1',1,4);
select pg_temp.deliver(811,'wo2',1,2);
select pg_temp.begin_count(820,'wo1');
select lives_ok($$select pg_temp.write_off_one(830,pg_temp.bottle_in('wo2',pg_temp.home('wo1')))$$,'write-off: a sealed bottle of another delivery is written off after the snapshot');
select throws_ok($$select pg_temp.commit_count(820,3)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','write-off: the count is refused');

-- A count acknowledged before a newer count stands is still answered as before.
select pg_temp.deliver(901,'rp',1,5);
select pg_temp.begin_count(910,'rp');
insert into moved_results values('rp-first',pg_temp.commit_count(910,5));
select pg_temp.begin_count(920,'rp');
insert into moved_results values('rp-newer',pg_temp.commit_count(920,5));
select is(pg_temp.commit_count(910,5),pg_temp.r('rp-first')||'{"replayed":true}','replay: a count answered before a newer count stands is answered again, and says it is a replay');

-- An assistant count that found no difference and was undone leaves no count standing; one that stands does.
select pg_temp.deliver(1001,'ag',1,6);
select pg_temp.begin_count(1010,'ag');
select pg_temp.agent_count(1020,'ag',6);
select pg_temp.agent_undo(1020);
select is(pg_temp.commit_count(1010,5)->'sealedEntries'->0->>'packageCount','5','undone assistant count: a person''s count of the delivery is recorded');
select pg_temp.deliver(1101,'ag2',1,6);
select pg_temp.begin_count(1110,'ag2');
select pg_temp.agent_count(1120,'ag2',6);
select throws_ok($$select pg_temp.commit_count(1110,5)$$,'PT409','PHYSICAL_COUNT_SUPERSEDED','standing assistant count: a person''s older count of the delivery is refused');

-- A count that stood when the session began and was undone since does not hide a newer one that stands now.
select pg_temp.deliver(1401,'un',1,6);
select pg_temp.agent_count(1420,'un',6);
select pg_temp.begin_count(1410,'un');
select pg_temp.agent_undo(1420);
select pg_temp.begin_count(1430,'un');
insert into moved_results values('un-newer',pg_temp.commit_count(1430,6));
select throws_ok($$select pg_temp.commit_count(1410,5)$$,'PT409','PHYSICAL_COUNT_SUPERSEDED','undone since: a newer count refuses the older one, also when a count that stood at its start was undone');
select is(pg_temp.stock('un'),'6 6','undone since: the refused count changed no stock');
select is(pg_temp.kept(1411),0::bigint,'undone since: the refused count kept nothing under its key');
select pg_temp.deliver(1501,'un2',1,6);
select pg_temp.agent_count(1520,'un2',6);
select pg_temp.begin_count(1510,'un2');
select pg_temp.agent_undo(1520);
select is(pg_temp.commit_count(1510,5)->'sealedEntries'->0->>'packageCount','5','undone since: with no newer count, the count is recorded');

-- A session begun with the version 1 command is checked like any other.
select pg_temp.deliver(1601,'v1',1,6);
insert into moved_results values('session-1610',pg_temp.begin_count_v1(1610,'v1'));
select is(pg_temp.r('session-1610')->>'version'||' '||pg_temp.baselines(1610),'1 1','version 1 begin: the session has a baseline');
select is(pg_temp.begin_count_v1(1610,'v1'),pg_temp.r('session-1610')||'{"replayed":true}','version 1 begin: a replay is answered again');
select is(pg_temp.baselines(1610),1::bigint,'version 1 begin: a replay adds no second baseline');
select pg_temp.deliver(1620,'v1-late',1,2);
select throws_ok($$select pg_temp.commit_count(1610,8)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','version 1 begin: the count is refused when another delivery was recorded after it');
select is(pg_temp.stock('v1'),'6 6','version 1 begin: the refused count changed no stock');
insert into moved_results values('session-1630',pg_temp.begin_count_v1(1630,'v1'));
select pg_temp.begin_count(1640,'v1');
insert into moved_results values('v1-newer',pg_temp.commit_count(1640,6));
select throws_ok($$select pg_temp.commit_count(1630,5)$$,'PT409','PHYSICAL_COUNT_SUPERSEDED','version 1 begin: the count is refused when a newer count stands');
insert into moved_results values('session-1650',pg_temp.begin_count_v1(1650,'v1'));
select is(pg_temp.commit_count(1650,5)->'sealedEntries'->0->>'packageCount','5','version 1 begin: a count that is still true is recorded');

-- A session begun before 0191 has no baseline and is passed on untouched; one begun after it has one, which no signed-in person can read.
select pg_temp.deliver(1301,'old',1,6);
select pg_temp.begin_count_before(1310,'old');
select pg_temp.begin_count(1330,'old');
select is(pg_temp.baselines(1310)||' '||pg_temp.baselines(1330),'0 1','baseline: a session begun before the check has none, a new one has one');
select pg_temp.deliver(1320,'old-late',1,2);
select is(pg_temp.commit_count(1310,6)->'sealedEntries'->0->>'packageCount','6','baseline: a session without one is recorded as before');
select throws_ok($$select pg_temp.commit_count(1330,5)$$,'PT409','PHYSICAL_COUNT_SUPERSEDED','baseline: a session with one is checked');
select ok(pg_temp.closed(),'rights: the baseline and the inner commands are closed to signed-in people');

-- The database's own answers to a bad request come first, also for a session whose stock moved.
select pg_temp.deliver(1201,'fx',1,6);
select pg_temp.begin_count(1210,'fx');
select pg_temp.deliver(1220,'fx-late',1,2);
select throws_ok($$select pg_temp.commit_as(1210,pg_temp.k(1211),5,'{"actorId":"f1532000-0000-4000-8000-000000000009"}')$$,'22023','PHYSICAL_COMMAND_INVALID','bad command: an invalid command is refused as invalid');
select throws_ok($$select pg_temp.commit_as(1210,pg_temp.k(21),5)$$,'23505','PHYSICAL_OPERATION_CONFLICT','used key: a key already used for another count is refused as a conflict');
select throws_ok($$select pg_temp.commit_count(1210,5)$$,'PT409','PHYSICAL_COUNT_STOCK_MOVED','the same session with a fresh key and a valid command is refused for the moved stock');
select pg_temp.rebind_actor();
select throws_ok($$select pg_temp.commit_count(1210,5)$$,'42501','PHYSICAL_PERMISSION_DENIED','reassigned account: the count of an account that no longer holds the session is refused as not permitted');

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
