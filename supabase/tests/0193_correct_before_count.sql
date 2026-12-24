-- 0193: a delivery that a standing count includes is not taken back or replaced; the person counts the difference instead.
-- An assistant count that was undone, and the count that undid it, do not stand (the same rule as 0187).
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
-- Counts that stand: reconciliations of any session that holds this delivery.
create function pg_temp.standing(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_reconciliations r
 join public.pilot_count_lot_snapshots s on s.session_id=r.session_id where s.lot_id=pg_temp.lot(p_key)$$;
create function pg_temp.kept(n integer) returns bigint language sql stable security definer as $$select count(*) from public.stock_operations where operation_key=pg_temp.k(n)$$;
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
-- One session over two deliveries of a wine at their place, and the count that sets them to t1 and t2 under key n+1.
create function pg_temp.begin_two(n integer,k1 text,k2 text) returns void language plpgsql as $$begin
 insert into corr_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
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
 insert into corr_results values('session-'||n,stock_internal.pilot_begin_count_before_moved_stock('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.home(p_key))))));end $$;
-- A session over one delivery begun with the version 1 command, which names the delivery and no place.
create function pg_temp.begin_count_v1(n integer,p_key text) returns jsonb language sql as $$select public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'bottleIds','[]'::jsonb,'lotIds',jsonb_build_array(pg_temp.lot(p_key))))$$;
create function pg_temp.baselines(n integer) returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_baselines where session_id=(pg_temp.r('session-'||n)->>'sessionId')::uuid$$;
create function pg_temp.closed() returns boolean language sql stable security definer as $$select not has_table_privilege('authenticated','public.pilot_count_baselines','select,insert,update,delete')
 and not has_function_privilege('authenticated','stock_internal.count_outside(uuid)','execute') and not has_function_privilege('authenticated','stock_internal.count_standing(uuid)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)','execute')$$;
create function pg_temp.deliver_again(n integer,p_key text,w integer,p_count integer) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}')$$;

create function pg_temp.replace_with(n integer,p_key text,w integer,p_count integer) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||jsonb_build_object('version',1,'kind','replace','receipt_id',pg_temp.r(p_key)->'receipt_id','source_ref','Synthetic correction','reason','Synthetic wrong delivery','cost',null))$$;
create function pg_temp.reversed(p_key text) returns bigint language sql stable security definer as $$select count(*) from public.stock_movements where reverses_movement_id in
 (select id from public.stock_movements where receipt_id=(pg_temp.r(p_key)->>'receipt_id')::uuid)$$;
create function pg_temp.closed_receipt() returns boolean language sql stable security definer as $$select
 not has_function_privilege('anon','stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('anon','stock_internal.receipt_counted(uuid,uuid)','execute') and not has_function_privilege('authenticated','stock_internal.receipt_counted(uuid,uuid)','execute')
 and not has_function_privilege('service_role','stock_internal.receipt_counted(uuid,uuid)','execute')
 and not has_function_privilege('anon','stock_internal.count_stands(uuid)','execute') and not has_function_privilege('authenticated','stock_internal.count_stands(uuid)','execute')
 and not has_function_privilege('service_role','stock_internal.count_stands(uuid)','execute')
 and has_function_privilege('authenticated','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('anon','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('service_role','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','execute')
 and not has_function_privilege('anon','agent_internal.receipt_counted_before_person_count(uuid,uuid)','execute') and not has_function_privilege('authenticated','agent_internal.receipt_counted_before_person_count(uuid,uuid)','execute')
 and not has_function_privilege('service_role','agent_internal.receipt_counted_before_person_count(uuid,uuid)','execute')
 and not has_function_privilege('anon','agent_internal.receipt_counted(uuid,uuid)','execute') and not has_function_privilege('authenticated','agent_internal.receipt_counted(uuid,uuid)','execute')
 and not has_function_privilege('service_role','agent_internal.receipt_counted(uuid,uuid)','execute')$$;
create function pg_temp.definer_and_path(p_fn text) returns text language sql stable security definer as $$select p.prosecdef::text||' '||coalesce(array_to_string(p.proconfig,','),'none') from pg_proc p where p.oid=p_fn::regprocedure$$;
create function pg_temp.agent_counted(p_key text) returns boolean language sql stable security definer as $$select agent_internal.receipt_counted('f1534000-0000-4000-8000-000000000001',(pg_temp.r(p_key)->>'receipt_id')::uuid)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- A delivery that was counted is not taken back: the count would stand on bottles that are no longer there.
select pg_temp.deliver(1,'cnt',1,8);
select pg_temp.begin_count(10,'cnt');
insert into corr_results values('cnt-count',pg_temp.commit_count(10,9));
select is(pg_temp.stock('cnt'),'9 9','counted: eight bottles counted as nine stand at nine');
select throws_ok($$select pg_temp.reverse(20,'cnt')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','counted: taking the delivery back is refused');
select is(pg_temp.stock('cnt'),'9 9','counted: the refused correction changed no stock');
select is(pg_temp.reversed('cnt'),0::bigint,'counted: and recorded no reversal');
select is(pg_temp.kept(20),0::bigint,'counted: and kept nothing under its key');
select throws_ok($$select pg_temp.replace_with(21,'cnt',1,8)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','counted: replacing the delivery is refused');
select is(pg_temp.stock('cnt'),'9 9','counted: the refused replacement changed no stock');
select is(pg_temp.kept(21),0::bigint,'counted: and kept nothing under its key');
select throws_ok($$select pg_temp.reverse(20,'cnt')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','counted: the same key sent again is refused again');

-- A count that found no difference includes the delivery as well.
select pg_temp.deliver(101,'same',1,6);
select pg_temp.begin_count(110,'same');
insert into corr_results values('same-count',pg_temp.commit_count(110,6));
select throws_ok($$select pg_temp.reverse(120,'same')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','counted without a difference: taking the delivery back is refused');
select is(pg_temp.stock('same'),'6 6','counted without a difference: stock is unchanged');

-- A delivery nobody counted is corrected as before, and so is a delivery of the same wine beside a counted one.
select pg_temp.deliver(201,'plain',1,4);
select lives_ok($$select pg_temp.reverse(220,'plain')$$,'uncounted: a delivery is taken back');
select is(pg_temp.reversed('plain'),1::bigint,'uncounted: and the reversal is recorded');
select pg_temp.deliver(231,'plain2',1,4);
select lives_ok($$select pg_temp.replace_with(240,'plain2',1,5)$$,'uncounted: a delivery is replaced');
select is(pg_temp.reversed('plain2'),1::bigint,'uncounted: and the old one is reversed');
select pg_temp.deliver(251,'beside',1,3);
select lives_ok($$select pg_temp.reverse(260,'beside')$$,'beside a counted delivery: another delivery of the wine is taken back');

-- A count of another delivery of the package, and a count at another place, do not close this one.
select pg_temp.deliver(301,'two1',2,3);
select pg_temp.deliver(311,'two2',2,3);
select pg_temp.begin_count(320,'two1');
insert into corr_results values('two-count',pg_temp.commit_count(320,2));
select lives_ok($$select pg_temp.reverse(330,'two2')$$,'other delivery: the neighbour of a counted delivery is taken back');
select throws_ok($$select pg_temp.reverse(340,'two1')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','other delivery: the counted one is refused');

-- An assistant count that stands closes the delivery; one that was undone, and its undo, do not.
select pg_temp.deliver(401,'ag',1,6);
select pg_temp.agent_count(410,'ag',6);
select throws_ok($$select pg_temp.reverse(430,'ag')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','assistant count: a standing count closes the delivery');
select ok(pg_temp.agent_counted('ag'),'assistant count: the assistant''s own undo of the delivery sees it as counted');
select lives_ok($$select pg_temp.agent_undo(410)$$,'assistant count: its undo is sent');
select lives_ok($$select pg_temp.reverse(440,'ag')$$,'assistant count: once it is undone the delivery is taken back');
select pg_temp.deliver(501,'ag2',1,6);
select pg_temp.agent_count(510,'ag2',6);
select lives_ok($$select pg_temp.agent_undo(510)$$,'assistant count: its undo is sent');
select pg_temp.begin_count(530,'ag2');
insert into corr_results values('ag2-count',pg_temp.commit_count(530,5));
select throws_ok($$select pg_temp.reverse(540,'ag2')$$,'22023','STOCK_REVERSAL_UNAVAILABLE','assistant count undone: a person''s count of the delivery still closes it');

-- The assistant's receipt undo and its flag treat a person's count as closing the delivery too.
select pg_temp.deliver(601,'pc',1,6);
select ok(not pg_temp.agent_counted('pc'),'person count: a delivery nobody counted is not counted');
select pg_temp.begin_count(610,'pc');
insert into corr_results values('pc-count',pg_temp.commit_count(610,6));
select ok(pg_temp.agent_counted('pc'),'person count: a delivery a person counted is counted for the assistant too');

-- A key answered before is answered again: the check is for new corrections only.
select pg_temp.deliver(701,'rp',1,5);
insert into corr_results values('rp-rev',pg_temp.reverse(710,'rp'));
select is(pg_temp.reverse(710,'rp'),pg_temp.r('rp-rev'),'replay: an acknowledged correction is answered again');
select is(pg_temp.reversed('rp'),1::bigint,'replay: and recorded once');
select is(pg_temp.deliver_again(701,'rp-again',1,5),pg_temp.r('rp'),'replay: a delivery key is answered again');

-- A refusal from the 0164 and 0155 commands comes first, whatever was counted.
select throws_ok($$select pg_temp.reverse(710,'cnt')$$,'23505','STOCK_OPERATION_CONFLICT','used key: a key used for another command is refused as a conflict');
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(900),'{"version":1,"kind":"reverse","receipt_id":"f1930000-0000-4000-8000-0000000000aa","source_ref":"Synthetic correction","reason":"Synthetic wrong delivery"}'::jsonb)$$,
 null,null,'unknown receipt: a delivery that does not exist is refused by the command, not by the count check');

-- Rights and settings.
select ok(pg_temp.closed_receipt(),'rights: the inner command and both helpers are closed to every API role, the public command is open to signed-in people only');
select is(pg_temp.definer_and_path('stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb)'),'true search_path=""','settings: the inner command is security definer with an empty search path');
select is(pg_temp.definer_and_path('public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)'),'true search_path=""','settings: the public command is security definer with an empty search path');
select is(pg_temp.definer_and_path('agent_internal.receipt_counted(uuid,uuid)'),'true search_path=""','settings: the assistant''s check is security definer with an empty search path');

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
