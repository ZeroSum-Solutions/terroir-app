-- 0195: an assistant's count is not undone after a later count found the same delivery at another place.
-- The undo would put the bottles back at the first place, and the later count found them at the second. All fixtures roll back.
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
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1950000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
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
create function pg_temp.replace_with(n integer,p_key text,w integer,p_count integer) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 pg_temp.wine(w,p_count)||jsonb_build_object('version',1,'kind','replace','receipt_id',pg_temp.r(p_key)->'receipt_id','source_ref','Synthetic correction','reason','Synthetic wrong delivery','cost',null))$$;
create function pg_temp.sessions() returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_sessions$$;
create function pg_temp.reconciled() returns bigint language sql stable security definer as $$select count(*) from public.pilot_count_reconciliations$$;
create function pg_temp.closed_count() returns boolean language sql stable security definer as $$select
 not has_function_privilege('anon','agent_internal.count_undo_eligible_before_other_places(public.agent_proposals)','execute')
 and not has_function_privilege('authenticated','agent_internal.count_undo_eligible_before_other_places(public.agent_proposals)','execute')
 and not has_function_privilege('service_role','agent_internal.count_undo_eligible_before_other_places(public.agent_proposals)','execute')
 and not has_function_privilege('anon','agent_internal.count_undo_eligible(public.agent_proposals)','execute')
 and not has_function_privilege('authenticated','agent_internal.count_undo_eligible(public.agent_proposals)','execute')
 and not has_function_privilege('service_role','agent_internal.count_undo_eligible(public.agent_proposals)','execute')
 and not has_function_privilege('anon','agent_internal.count_other_place(public.agent_proposals)','execute')
 and not has_function_privilege('authenticated','agent_internal.count_other_place(public.agent_proposals)','execute')
 and not has_function_privilege('service_role','agent_internal.count_other_place(public.agent_proposals)','execute')
 and not has_function_privilege('authenticated','agent_internal.count_basis_places(public.agent_proposals)','execute')
 and not has_function_privilege('anon','agent_internal.count_basis_places(public.agent_proposals)','execute')
 and not has_function_privilege('authenticated','agent_internal.count_reversed_delivery(public.agent_proposals)','execute')
 and not has_function_privilege('anon','agent_internal.count_reversed_delivery(public.agent_proposals)','execute')
 and has_function_privilege('authenticated','public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text)','execute')
 and not has_function_privilege('anon','public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text)','execute')$$;
create function pg_temp.definer_and_path(p_fn text) returns text language sql stable security definer as $$select p.prosecdef::text||' '||coalesce(array_to_string(p.proconfig,','),'none') from pg_proc p where p.oid=p_fn::regprocedure$$;
create function pg_temp.eligible(n integer) returns boolean language sql stable security definer as $$select agent_internal.count_undo_eligible(p) from public.agent_proposals p where p.id=pg_temp.k(n)$$;
create function pg_temp.undone(n integer) returns text language sql stable security definer as $$select undo_state from public.agent_proposals where id=pg_temp.k(n)$$;
create function pg_temp.sealed_at(p_key text,p_place uuid) returns bigint language sql stable security definer as $$select coalesce(sum(b.quantity),0)::bigint from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
 where b.lot_id=pg_temp.lot(p_key) and a.custody_location_id=p_place and a.kind='available_sealed'$$;
-- One sealed bottle of a delivery, at the named place, opened for service.
create function pg_temp.open_at(n integer,p_key text,p_place uuid) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
 'expectedStatus',s.status,'kind','open','preservationMethod','none'))
 from (select * from public.pilot_stock_bottles where lot_id=pg_temp.lot(p_key) and status='sealed' and custody_location_id=p_place order by bottle_id limit 1) s$$;
-- How many sealed places and open bottles a proposal's basis holds.
create function pg_temp.basis_shape(n integer) returns text language sql stable security definer as $$select jsonb_array_length(basis->'lots')||' '||jsonb_array_length(basis->'bottles') from public.agent_proposals where id=pg_temp.k(n)$$;
-- An assistant count that names one open bottle (and, when p_sealed is set, the first place of the delivery as well), confirmed under key n; its undo is sent under key n+1.
create function pg_temp.open_bottle(p_key text) returns uuid language sql stable security definer as $$select id from public.physical_bottles where lot_id=pg_temp.lot(p_key) and status='open' and not retired order by id limit 1$$;
create function pg_temp.agent_bottle_count(n integer,p_key text,p_sealed integer default null) returns jsonb language plpgsql as $$declare b uuid:=pg_temp.open_bottle(p_key);ml integer;begin
 select remaining_ml-50 into ml from public.pilot_stock_bottles where bottle_id=b;
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','bottle','bottleId',b,'countedRemainingMl',ml))||case when p_sealed is null then '[]'::jsonb
 else jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.a(p_key),'countedPackages',p_sealed)) end),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
grant select on public.physical_bottles to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);


-- A person's count of a delivery at one place, begun the way the count screen does. n is the begin key, the sealed count is sent under n+1.
create function pg_temp.begin_count_at(n integer,p_key text,p_place uuid) returns void language plpgsql as $$begin
 insert into corr_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',p_place)))));end $$;
-- The assistant's count of a delivery at a named place, proposed and confirmed under key n; its undo is sent under key n+1.
create function pg_temp.agent_count_at(n integer,p_key text,p_place uuid,p_target integer) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),
 'items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',p_place,'countedPackages',p_target))),'agent','count_agent');
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
-- A delivery of six, one bottle moved to a second place, so the delivery holds five at its place and one at the second.
create function pg_temp.a(p_key text) returns uuid language sql stable as $$select (pg_temp.r('home-'||p_key)#>>'{}')::uuid$$;
create function pg_temp.two_places(n integer,p_key text,w integer,p_name text) returns uuid language plpgsql as $$declare dest uuid;begin
 perform pg_temp.deliver(n,p_key,w,6);
 insert into corr_results values('home-'||p_key,to_jsonb(pg_temp.home(p_key)));
 perform pg_temp.make_place(n+10,p_name,pg_temp.home(p_key));
 dest:=pg_temp.k(n+11);
 perform pg_temp.move_one(n+20,pg_temp.bottle_in(p_key,pg_temp.home(p_key)),dest);
 return dest;end $$;

-- The assistant lowers the first place; a person then finds the missing bottle at the second place: the undo is refused.
select pg_temp.two_places(1,'w1',1,'Synthetic bin w1');
select is(pg_temp.sealed_at('w1',pg_temp.a('w1')),5::bigint,'setup: five at the first place');
select lives_ok($$select pg_temp.agent_count_at(100,'w1',pg_temp.a('w1'),4)$$,'other place: the assistant counts the first place at four');
select is(pg_temp.eligible(100),true,'other place: the undo is open before anyone counts the second place');
select pg_temp.begin_count_at(110,'w1',pg_temp.k(12));
select lives_ok($$select pg_temp.commit_count(110,2)$$,'other place: a person finds two at the second place');
select is(pg_temp.eligible(100),false,'other place: the undo is not offered after that');
select throws_ok($$select pg_temp.agent_undo(100)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','other place: a direct undo is refused');
select is(pg_temp.undone(100),'not_undone','other place: the count is still not undone');
select is(pg_temp.sealed_at('w1',pg_temp.a('w1')),4::bigint,'other place: the first place stays at four');

-- Without the count of the second place the same undo works, and its replay answers again.
select pg_temp.two_places(201,'w2',1,'Synthetic bin w2');
select lives_ok($$select pg_temp.agent_count_at(300,'w2',pg_temp.a('w2'),4)$$,'no later count: the assistant counts the first place at four');
select lives_ok($$select pg_temp.agent_undo(300)$$,'no later count: the undo works');
select is(pg_temp.undone(300),'undone','no later count: the count is undone');
select is(pg_temp.sealed_at('w2',pg_temp.a('w2')),5::bigint,'no later count: the first place is back at five');
select lives_ok($$select pg_temp.agent_undo(300)$$,'replay: the same undo sent again is answered, not refused');

-- A count of the second place made before the assistant's count does not block the undo.
select pg_temp.two_places(401,'w3',1,'Synthetic bin w3');
select pg_temp.begin_count_at(500,'w3',pg_temp.k(412));
select lives_ok($$select pg_temp.commit_count(500,1)$$,'earlier count: a person counts the second place first, no difference');
select lives_ok($$select pg_temp.agent_count_at(510,'w3',pg_temp.a('w3'),4)$$,'earlier count: then the assistant counts the first place at four');
select is(pg_temp.eligible(510),true,'earlier count: the earlier count does not close the undo');
select lives_ok($$select pg_temp.agent_undo(510)$$,'earlier count: the undo works');

-- An assistant's count of the second place that was undone does not block the undo of the first, one that stands does.
select pg_temp.two_places(601,'w4',1,'Synthetic bin w4');
select lives_ok($$select pg_temp.agent_count_at(700,'w4',pg_temp.a('w4'),4)$$,'assistant at both: the assistant counts the first place at four');
select lives_ok($$select pg_temp.agent_count_at(710,'w4',pg_temp.k(612),2)$$,'assistant at both: the assistant then counts the second place at two');
select is(pg_temp.eligible(700),false,'assistant at both: while the second count stands the first undo is closed');
select lives_ok($$select pg_temp.agent_undo(710)$$,'assistant at both: the second count is undone');
select is(pg_temp.eligible(700),true,'assistant at both: once it is undone the first undo is open again');
select lives_ok($$select pg_temp.agent_undo(700)$$,'assistant at both: and it works');
select is(pg_temp.sealed_at('w4',pg_temp.a('w4')),5::bigint,'assistant at both: the first place is back at five');

-- A later count of the same place is not another place: it is the old rule (a touch) and still closes the undo.
select pg_temp.deliver(801,'w5',1,6);
select lives_ok($$select pg_temp.agent_count_at(900,'w5',pg_temp.home('w5'),4)$$,'same place: the assistant counts the delivery at four');
select pg_temp.begin_count_at(910,'w5',pg_temp.home('w5'));
select lives_ok($$select pg_temp.commit_count(910,4)$$,'same place: a person counts the same place at four');
select is(pg_temp.eligible(900),false,'same place: the undo is closed by the old rule');

-- An assistant count of an open bottle only, or of an open bottle and a sealed place, is closed by a later count at another place too.
select pg_temp.two_places(1001,'w6',1,'Synthetic bin w6');
select lives_ok($$select pg_temp.open_at(1030,'w6',pg_temp.a('w6'))$$,'bottle only: a bottle of the delivery is opened at the first place');
select lives_ok($$select pg_temp.agent_bottle_count(1100,'w6')$$,'bottle only: the assistant counts the open bottle alone');
select is(pg_temp.basis_shape(1100),'0 1','bottle only: its basis holds a bottle and no sealed place');
select is(pg_temp.eligible(1100),true,'bottle only: the undo is open before anyone counts the second place');
select pg_temp.begin_count_at(1110,'w6',pg_temp.k(1012));
select lives_ok($$select pg_temp.commit_count(1110,2)$$,'bottle only: a person finds two at the second place');
select is(pg_temp.eligible(1100),false,'bottle only: the undo is not offered after that');
select throws_ok($$select pg_temp.agent_undo(1100)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','bottle only: a direct undo is refused');

select pg_temp.two_places(1201,'w7',1,'Synthetic bin w7');
select lives_ok($$select pg_temp.open_at(1230,'w7',pg_temp.a('w7'))$$,'mixed: a bottle of the delivery is opened at the first place');
select lives_ok($$select pg_temp.agent_bottle_count(1300,'w7',4)$$,'mixed: the assistant counts the open bottle and the first place');
select is(pg_temp.basis_shape(1300),'1 1','mixed: its basis holds both');
select is(pg_temp.eligible(1300),true,'mixed: the undo is open before anyone counts the second place');
select pg_temp.begin_count_at(1310,'w7',pg_temp.k(1212));
select lives_ok($$select pg_temp.commit_count(1310,2)$$,'mixed: a person finds two at the second place');
select is(pg_temp.eligible(1300),false,'mixed: the undo is not offered after that');

-- Mixed over two places: a sealed place and an open bottle that stands at the second place. A sealed count of that second place
-- may have found the bottle the assistant took away at the first, and no other check watches that place's sealed bottles.
select pg_temp.two_places(1801,'w10',1,'Synthetic bin w10');
select lives_ok($$select pg_temp.open_at(1830,'w10',pg_temp.k(1812))$$,'mixed over two places: the bottle at the second place is opened');
select lives_ok($$select pg_temp.agent_bottle_count(1900,'w10',4)$$,'mixed over two places: the assistant counts that open bottle, and the first place at four');
select is(pg_temp.eligible(1900),true,'mixed over two places: the undo is open before anyone counts the second place');
select pg_temp.begin_count_at(1910,'w10',pg_temp.k(1812));
select lives_ok($$select pg_temp.commit_count(1910,1)$$,'mixed over two places: a person finds one sealed bottle at the second place');
select is(pg_temp.eligible(1900),false,'mixed over two places: the undo is not offered after that');
select throws_ok($$select pg_temp.agent_undo(1900)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','mixed over two places: a direct undo is refused');
select is(pg_temp.sealed_at('w10',pg_temp.a('w10')),4::bigint,'mixed over two places: the first place stays at four');

-- The same count of the same place stays open: the bottle's own place is not another place.
select pg_temp.two_places(1401,'w8',1,'Synthetic bin w8');
select lives_ok($$select pg_temp.open_at(1430,'w8',pg_temp.a('w8'))$$,'bottle same place: a bottle is opened at the first place');
select lives_ok($$select pg_temp.agent_bottle_count(1500,'w8')$$,'bottle same place: the assistant counts the open bottle');
select is(pg_temp.eligible(1500),true,'bottle same place: the undo stays open with no later count');

-- A delivery that was taken back closes the undo of a count that names it, so the undo never tries to raise it again.
select pg_temp.deliver(1601,'w9',1,6);
select lives_ok($$select pg_temp.reverse(1603,'w9')$$,'reversed: the delivery is taken back');
select lives_ok($$select pg_temp.agent_count(1700,'w9',0)$$,'reversed: the assistant counts the taken-back delivery at zero');
select is(pg_temp.eligible(1700),false,'reversed: the undo is closed for a taken-back delivery');
select throws_ok($$select pg_temp.agent_undo(1700)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','reversed: a direct undo is refused with the undo code');

-- The wrapped function, rights and settings.
select ok(pg_temp.closed_count(),'rights: the inner function and the check are closed to every API role');
select is(pg_temp.definer_and_path('agent_internal.count_undo_eligible(public.agent_proposals)'),'true search_path=""','settings: the new function is security definer with an empty search path');
select is(pg_temp.definer_and_path('agent_internal.count_undo_eligible_before_other_places(public.agent_proposals)'),'true search_path=""','settings: the inner function is security definer with an empty search path');
select is(pg_temp.definer_and_path('agent_internal.count_other_place(public.agent_proposals)'),'true search_path=""','settings: the check is security definer with an empty search path');
select is(pg_temp.definer_and_path('agent_internal.count_basis_places(public.agent_proposals)'),'true search_path=""','settings: the places helper is security definer with an empty search path');
select is(pg_temp.definer_and_path('agent_internal.count_reversed_delivery(public.agent_proposals)'),'true search_path=""','settings: the taken-back check is security definer with an empty search path');

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
