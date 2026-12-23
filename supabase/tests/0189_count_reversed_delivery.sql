-- 0189: a count cannot put bottles back on a delivery that was taken back. Keeping, lowering and counting what replaced it still work.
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
create temporary table count_results(key text primary key,result jsonb);
grant all on count_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1898000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from count_results where key=p_key$$;
create function pg_temp.receipt(p_key text) returns uuid language sql stable as $$select (pg_temp.r(p_key)->>'receipt_id')::uuid$$;
create function pg_temp.lot(p_key text) returns uuid language sql stable security definer as $$select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=pg_temp.receipt(p_key)$$;
-- What stock says about one delivery: bottles by the ledger, then bottles with a live record.
create function pg_temp.stock(p_key text) returns text language sql stable security definer as $$select
 (select coalesce(sum(b.quantity),0) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind='available_sealed' and b.lot_id=pg_temp.lot(p_key))
 ||' '||(select count(*) from public.physical_bottles where lot_id=pg_temp.lot(p_key) and not retired)$$;
create function pg_temp.send(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.wine(w integer,p_count integer) returns jsonb language sql as $$select jsonb_build_object('approval_id','f1537400-0000-4000-8000-00000000000'||w,
 'package_id','f1537300-0000-4000-8000-00000000000'||w,'package_count',p_count::text)$$;
create function pg_temp.reverse(p_key text) returns jsonb language sql stable as $$select
 jsonb_build_object('version',1,'kind','reverse','receipt_id',pg_temp.receipt(p_key),'source_ref','Synthetic correction','reason','Synthetic correction')$$;
create function pg_temp.replace(p_key text,w integer,p_count integer,p_ref text default 'Synthetic correction',p_cost jsonb default null) returns jsonb language sql stable as $$select
 pg_temp.reverse(p_key)||pg_temp.wine(w,p_count)||jsonb_build_object('kind','replace','source_ref',p_ref,'cost',p_cost)$$;
create function pg_temp.set_up(n integer,p_key text) returns jsonb language sql as $$select
 public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),jsonb_build_object('version',1,'lotId',pg_temp.lot(p_key)))$$;
-- A delivery with its bottles set up. n is the receipt key, n+1 the set-up key.
create function pg_temp.deliver(n integer,p_key text,p_count integer) returns void language plpgsql as $$begin
 insert into count_results values(p_key,pg_temp.send(n,pg_temp.wine(1,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 perform pg_temp.set_up(n+1,p_key);
end $$;
-- One sealed count, begun and committed apart so a reversal can come between. n is the begin key, n+1 the commit key.
create function pg_temp.begin_count(n integer,p_key text,p_exact boolean) returns void language plpgsql as $$begin
 insert into count_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),case when not p_exact then
 jsonb_build_object('version',1,'bottleIds','[]'::jsonb,'lotIds',jsonb_build_array(pg_temp.lot(p_key)))
 else jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),
 'custodyLocationId',(pg_temp.r('home')#>>'{}')::uuid))) end));
end $$;
create function pg_temp.commit_count(n integer,p_target integer) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),
 jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001',
 'venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,
 'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId','custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion',
 'expectedPackages',l->'packageCount','targetPackages',p_target,'note',null)))) from (select pg_temp.r('session-'||n) s,pg_temp.r('session-'||n)->'lots'->0 l) x$$;
create function pg_temp.agent_count(n integer,p_key text,p_target integer) returns text language plpgsql as $$declare v jsonb;begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),'items',jsonb_build_array(
 jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',pg_temp.r('home'),'countedPackages',p_target))),'agent','count_agent');
 v:=public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
 return concat_ws(' ',v->>'status',v->>'failureCode');
end $$;
create function pg_temp.digest(n integer) returns text language sql stable security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
create function pg_temp.home() returns uuid language sql stable security definer as $$select custody_location_id from public.physical_bottles where lot_id=pg_temp.lot('first') limit 1$$;
-- What a session's commit sends: every bottle in it at p_ml, every sealed line at p_target.
create function pg_temp.command(n integer,p_target integer,p_ml integer,p_version integer default 2) returns jsonb language sql stable as $$select
 jsonb_build_object('version',p_version,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001',
 'venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries',
 (select coalesce(jsonb_agg(jsonb_build_object('bottleId',b->'bottleId','lotId',b->'lotId','wineId',b->'wineId','capturedCapacityMl',b->'capturedCapacityMl','expectedVersion',b->'stateVersion',
 'expectedRemainingMl',b->'remainingMl','expectedStatus','open','targetRemainingMl',p_ml,'note',null)),'[]'::jsonb) from jsonb_array_elements(s->'bottles') b))
 ||case when p_version=1 then '{}'::jsonb else jsonb_build_object('sealedEntries',(select coalesce(jsonb_agg(jsonb_build_object('lotId',l->'lotId','custodyLocationId',l->'custodyLocationId',
 'expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null)),'[]'::jsonb) from jsonb_array_elements(s->'lots') l)) end
 from (select pg_temp.r('session-'||n) s) x$$;
create function pg_temp.send_count(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),c)$$;
-- The count as it ran before 0189: the only way to have stock on a reversed delivery, as a database already in use may.
create function pg_temp.old_count(n integer,p_key text,p_target integer) returns jsonb language plpgsql as $$begin
 perform pg_temp.begin_count(n,p_key,true);return pg_temp.old_writer(n,p_target);end $$;
create function pg_temp.old_writer(n integer,p_target integer) returns jsonb language sql security definer as $$select
 stock_internal.pilot_commit_count_before_exact_slices('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),pg_temp.command(n,p_target,null))$$;
create function pg_temp.open_bottle(p_key text) returns uuid language sql stable security definer as $$select id from public.physical_bottles where lot_id=pg_temp.lot(p_key) and status='open' and not retired$$;
create function pg_temp.serve(n integer,p_key text,p_kind text,p_extra jsonb) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId',s.owner_tenant_id,'venueId',s.venue_id,'bottleId',s.bottle_id,'lotId',s.lot_id,
 'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',p_kind)||p_extra)
 from public.pilot_stock_bottles s where s.lot_id=pg_temp.lot(p_key) order by s.status='open' desc,s.bottle_id limit 1$$;
create function pg_temp.begin_open(n integer,p_key text,p_version integer) returns void language sql as $$insert into count_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',p_version,'bottleIds',jsonb_build_array(pg_temp.open_bottle(p_key)))||case when p_version=1 then '{}'::jsonb else '{"lotLocations":[]}'::jsonb end))$$;
create function pg_temp.propose(n integer,p_item jsonb) returns text language plpgsql as $$declare v jsonb;begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),'count.commit',jsonb_build_object('operationKey',pg_temp.k(n),'items',jsonb_build_array(p_item)),'agent','count_agent');
 v:=public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));return concat_ws(' ',v->>'status',v->>'failureCode');end $$;
create function pg_temp.undo_state(n integer) returns text language sql as $$select concat_ws(' ',v->>'undoEligible',v->>'canUndo',v->>'undoBlock') from public.pilot_agent_view_proposal('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n)) v$$;
create function pg_temp.agent_undo(n integer) returns jsonb language sql as $$select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic undo')$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.move(n integer,p_key text,p_from uuid,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,
 'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',p_from,'destinationPlaceId',p_to,'reason','Synthetic move','confirmsSameBottlePresent',true))
 from public.pilot_stock_bottles s where s.lot_id=pg_temp.lot(p_key) and s.custody_location_id=p_from order by s.bottle_id limit 1$$;
create function pg_temp.begin_at(n integer,p_key text,p_place uuid) returns void language sql as $$insert into count_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',p_place)))))$$;
create function pg_temp.operations(n integer) returns bigint language sql stable security definer as $$select count(*) from public.stock_operations where operation_key=pg_temp.k(n)$$;
-- What Count reads about the venue's deliveries, and which of the two lists one is in.
create function pg_temp.facts() returns jsonb language sql stable as $$select public.pilot_read_count_deliveries('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')$$;
create function pg_temp.listed(p_key text) returns text language sql stable as $$select concat_ws(' ',case when f->'reversed' ? pg_temp.lot(p_key)::text then 'reversed' end,
 case when f->'countedToZero' ? pg_temp.lot(p_key)::text then 'zero' end) from pg_temp.facts() f$$;
create function pg_temp.guard(p_key text) returns boolean language sql stable security definer as $$select stock_internal.lot_delivery_reversed(pg_temp.lot(p_key))$$;
create function pg_temp.rows() returns text language sql stable security definer as $$select concat_ws(' ',(select count(*) from public.stock_operations),(select count(*) from public.stock_postings),(select count(*) from public.physical_bottles))$$;
create function pg_temp.refused(p_command text,p_name text) returns text language sql as $$select throws_ok(p_command,'22023','PHYSICAL_COUNT_DELIVERY_REVERSED',p_name)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
-- The same person at the second venue.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_receive,can_correct,can_service,can_count,granted_by_actor_id)
select 'f1536000-0000-4000-8000-000000000021',actor_id,tenant_id,tenant_kind,scope_kind,'f1535000-0000-4000-8000-000000000002',role_label,true,true,true,true,true,granted_by_actor_id
 from public.scope_grants where id='f1536000-0000-4000-8000-000000000001';
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
select 'f1537400-0000-4000-8000-000000000021',package_id,business_id,'f1535000-0000-4000-8000-000000000002',source_system,source_ref,approved_by from public.pilot_catalog_approvals where id='f1537400-0000-4000-8000-000000000001';
create function pg_temp.second(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(n),c)$$;
select is((select proacl::text from pg_proc where oid='public.pilot_read_count_deliveries(uuid,uuid)'::regprocedure),'{postgres=X/postgres,authenticated=X/postgres}','only a signed-in person may call the read');
select is((select proacl::text from pg_proc where oid='public.pilot_commit_count(uuid,uuid,uuid,jsonb)'::regprocedure),'{postgres=X/postgres,authenticated=X/postgres}','the count command keeps its rights');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select pg_temp.deliver(1,'first',1);
insert into count_results values('home',to_jsonb(pg_temp.home()));

-- whole delivery
select pg_temp.deliver(100,'back100',8);
select pg_temp.begin_count(102,'back100',false);
insert into count_results values('reversed100',pg_temp.send(104,pg_temp.reverse('back100')));
select throws_ok($$select pg_temp.commit_count(102,8)$$,'PT409','PHYSICAL_COUNT_STALE_CUTOFF','whole delivery: a count begun before the reversal is out of date');
select pg_temp.begin_count(106,'back100',false);
select throws_ok($$select pg_temp.commit_count(106,8)$$,'22023','PHYSICAL_COUNT_DELIVERY_REVERSED','whole delivery: a count begun after the reversal cannot put bottles back');
select is(pg_temp.stock('back100'),'0 0','whole delivery: the reversed delivery stays empty');
insert into count_results values('zero100',pg_temp.commit_count(106,0));
select is(pg_temp.r('zero100')->'sealedEntries'->0->>'packageCount','0','whole delivery: the same count can still say zero');
select is(pg_temp.commit_count(106,0)-'replayed',pg_temp.r('zero100')-'replayed','whole delivery: its key gets the first answer again');
select pg_temp.deliver(110,'typo100',6);
insert into count_results values('fixed100',pg_temp.send(112,pg_temp.replace('typo100',1,8)));
select pg_temp.set_up(113,'fixed100');
select pg_temp.begin_count(114,'fixed100',false);
select lives_ok($$select pg_temp.commit_count(114,9)$$,'whole delivery: the delivery that replaced a corrected one can be counted up');
select is(pg_temp.stock('fixed100'),'9 9','whole delivery: and holds what was counted');
select pg_temp.begin_count(116,'typo100',false);
select throws_ok($$select pg_temp.commit_count(116,1)$$,'22023','PHYSICAL_COUNT_DELIVERY_REVERSED','whole delivery: the corrected one it replaced cannot');
select pg_temp.deliver(120,'sold100',2);
select pg_temp.begin_count(122,'sold100',false);
select lives_ok($$select pg_temp.commit_count(122,0)$$,'whole delivery: a standing delivery is counted down to zero');
select pg_temp.begin_count(124,'sold100',false);
select lives_ok($$select pg_temp.commit_count(124,1)$$,'whole delivery: and up again when a bottle is found');
select is(pg_temp.stock('sold100'),'1 1','whole delivery: that bottle is in stock');

-- exact place
select pg_temp.deliver(200,'back200',8);
select pg_temp.begin_count(202,'back200',true);
insert into count_results values('reversed200',pg_temp.send(204,pg_temp.reverse('back200')));
select throws_ok($$select pg_temp.commit_count(202,8)$$,'PT409','PHYSICAL_COUNT_STALE_CUTOFF','exact place: a count begun before the reversal is out of date');
select pg_temp.begin_count(206,'back200',true);
select throws_ok($$select pg_temp.commit_count(206,8)$$,'22023','PHYSICAL_COUNT_DELIVERY_REVERSED','exact place: a count begun after the reversal cannot put bottles back');
select is(pg_temp.stock('back200'),'0 0','exact place: the reversed delivery stays empty');
insert into count_results values('zero200',pg_temp.commit_count(206,0));
select is(pg_temp.r('zero200')->'sealedEntries'->0->>'packageCount','0','exact place: the same count can still say zero');
select is(pg_temp.commit_count(206,0)-'replayed',pg_temp.r('zero200')-'replayed','exact place: its key gets the first answer again');
select pg_temp.deliver(210,'typo200',6);
insert into count_results values('fixed200',pg_temp.send(212,pg_temp.replace('typo200',1,8)));
select pg_temp.set_up(213,'fixed200');
select pg_temp.begin_count(214,'fixed200',true);
select lives_ok($$select pg_temp.commit_count(214,9)$$,'exact place: the delivery that replaced a corrected one can be counted up');
select is(pg_temp.stock('fixed200'),'9 9','exact place: and holds what was counted');
select pg_temp.begin_count(216,'typo200',true);
select throws_ok($$select pg_temp.commit_count(216,1)$$,'22023','PHYSICAL_COUNT_DELIVERY_REVERSED','exact place: the corrected one it replaced cannot');
select pg_temp.deliver(220,'sold200',2);
select pg_temp.begin_count(222,'sold200',true);
select lives_ok($$select pg_temp.commit_count(222,0)$$,'exact place: a standing delivery is counted down to zero');
select pg_temp.begin_count(224,'sold200',true);
select lives_ok($$select pg_temp.commit_count(224,1)$$,'exact place: and up again when a bottle is found');
select is(pg_temp.stock('sold200'),'1 1','exact place: that bottle is in stock');

-- The assistant's count runs the same command.
select is(pg_temp.agent_count(301,'back100',3),'failed PHYSICAL_COUNT_DELIVERY_REVERSED','the assistant cannot put bottles back either');
select is(pg_temp.stock('back100'),'0 0','and stock does not change');
select is(pg_temp.agent_count(303,'fixed100',8),'executed','the assistant can still count a standing delivery');
select is(pg_temp.agent_count(305,'fixed100',10),'executed','and raise it from eight to ten');
select is(pg_temp.stock('fixed100'),'10 10','which puts both in stock');

-- What the command wrote decides, so every other answer comes first and stays what it was.
select pg_temp.deliver(400,'early',8);
select pg_temp.begin_count(402,'early',true);
insert into count_results values('reversed400',pg_temp.send(404,pg_temp.reverse('early')));
select throws_ok($$select pg_temp.commit_count(402,9)$$,'PT409','PHYSICAL_COUNT_STALE_CUTOFF','a count begun before the reversal is out of date also when it raises the number');
insert into count_results values('second-in',pg_temp.second(411,'{"version":1,"kind":"receive","source_ref":"Synthetic second venue","cost":null,"approval_id":"f1537400-0000-4000-8000-000000000021","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"2"}'));
select pg_temp.begin_count(410,'early',true);
select pg_temp.refused($$select pg_temp.commit_count(410,3)$$,'a key already used at another venue does not let the count through');
insert into count_results values('second-out',pg_temp.second(412,pg_temp.reverse('second-in')));
select pg_temp.begin_count(414,'sold100',false);
select throws_ok($$select pg_temp.send_count(414,jsonb_set(jsonb_set(pg_temp.command(414,1,null),'{sealedEntries,0,lotId}',to_jsonb(pg_temp.lot('second-in'))),'{sealedEntries,0,expectedPackages}','0'))$$,
 'PT409','PHYSICAL_COUNT_STALE_CUTOFF','a reversed delivery of another venue is refused as a line that is not in this count');
select throws_ok(format($$select pg_temp.send_count(414,pg_temp.command(414,1,null)||jsonb_build_object('version',1,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('early'),'expectedPackages',0,'targetPackages',%L))))$$,bad),
 '22023','PHYSICAL_COMMAND_INVALID','a version 1 command with '||bad||' packages is a bad command') from unnest(array['NaN','1e200000']) bad;

-- Stock an older count put on a reversed delivery: it can be lowered, not raised, and its own answer is still given.
select pg_temp.deliver(500,'legacy',8);
insert into count_results values('reversed500',pg_temp.send(502,pg_temp.reverse('legacy')));
insert into count_results values('old504',pg_temp.old_count(504,'legacy',4));
select is(pg_temp.commit_count(504,4),pg_temp.r('old504')||'{"replayed":true}','a raise recorded before the rule still gets its first answer');
select pg_temp.begin_count(506,'legacy',true);
select pg_temp.refused($$select pg_temp.commit_count(506,5)$$,'its four bottles cannot become five');
select is(pg_temp.stock('legacy')||' '||pg_temp.operations(507),'4 4 0','and nothing of the refused count is kept');
select lives_ok($$select pg_temp.commit_count(506,2)$$,'they can become two');
select is(pg_temp.stock('legacy'),'2 2','which is then in stock');
insert into count_results values('open510',pg_temp.serve(510,'legacy','open','{"preservationMethod":"none"}'));
insert into count_results values('pour511',pg_temp.serve(511,'legacy','pour','{"amountMl":75}'));
select pg_temp.begin_open(512,'legacy',1);
select pg_temp.refused($$select pg_temp.send_count(512,pg_temp.command(512,null,350,1))$$,'its open bottle cannot be counted up');
select pg_temp.begin_open(514,'legacy',2);
select pg_temp.refused($$select pg_temp.send_count(514,pg_temp.command(514,null,350))$$,'nor in an exact count');
select lives_ok($$select pg_temp.send_count(514,pg_temp.command(514,null,300))$$,'the same level is accepted');

-- Undoing an assistant count that lowered it would raise it again.
select is(pg_temp.propose(520,jsonb_build_object('kind','bottle','bottleId',pg_temp.open_bottle('legacy'),'countedRemainingMl',200)),'executed','the assistant lowers the open bottle');
select is(pg_temp.undo_state(520),'false false delivery_reversed','that count cannot be undone, and the view says why');
select throws_ok($$select pg_temp.agent_undo(520)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','and the undo is refused');
select is(pg_temp.agent_count(522,'legacy',0),'executed','the assistant lowers its sealed bottle to zero');
select is(pg_temp.undo_state(522),'false false delivery_reversed','the same for sealed bottles');
select is(pg_temp.stock('legacy'),'0 1','only the open bottle is left');
select pg_temp.deliver(530,'standing',4);
select is(pg_temp.agent_count(532,'standing',2),'executed','the assistant lowers a standing delivery');
select is(pg_temp.undo_state(532),'true true','that count can be undone, with nothing more in its view');
select lives_ok($$select pg_temp.agent_undo(532)$$,'and the undo puts the bottles back');
select is(pg_temp.stock('standing'),'4 4','all four');
insert into count_results values('old540',pg_temp.old_count(540,'early',1));
select is(pg_temp.agent_count(542,'early',1),'executed','an assistant count that agrees with a reversed delivery');
select is(pg_temp.undo_state(542),'true true','can be undone, for it puts nothing back');

-- A chain of corrections: only the last delivery stands.
select pg_temp.deliver(600,'one',6);
insert into count_results values('two',pg_temp.send(602,pg_temp.replace('one',1,7)));
select pg_temp.set_up(603,'two');
insert into count_results values('three',pg_temp.send(604,pg_temp.replace('two',1,8)));
select pg_temp.set_up(605,'three');
select pg_temp.begin_count(606,'one',true);
select pg_temp.refused($$select pg_temp.commit_count(606,1)$$,'a chain of corrections: the first delivery stays empty');
select pg_temp.begin_count(608,'two',true);
select pg_temp.refused($$select pg_temp.commit_count(608,1)$$,'a chain of corrections: so does the second');
select pg_temp.begin_count(610,'three',true);
select lives_ok($$select pg_temp.commit_count(610,9)$$,'a chain of corrections: the last can be counted up');

-- Moved to a second place and back, then reversed. The reversal does not touch the empty second place.
insert into count_results values('bar',pg_temp.place(700,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.r('home'),'placeKind','bin','name','Synthetic bar')));
select pg_temp.deliver(701,'moved',8);
insert into count_results values('there',pg_temp.move(703,'moved',pg_temp.home(),pg_temp.k(900)));
insert into count_results values('back',pg_temp.move(704,'moved',pg_temp.k(900),pg_temp.home()));
select pg_temp.begin_at(706,'moved',pg_temp.k(900));
insert into count_results values('reversed705',pg_temp.send(705,pg_temp.reverse('moved')));
select pg_temp.refused($$select pg_temp.commit_count(706,2)$$,'a count of the empty second place begun before the reversal puts nothing on it afterwards');
select is(pg_temp.stock('moved')||' '||pg_temp.operations(707),'0 0 0','moved and reversed: the delivery stays empty');
select lives_ok($$select pg_temp.commit_count(706,0)$$,'moved and reversed: that count can still say zero');
select pg_temp.begin_at(708,'moved',pg_temp.k(900));
select pg_temp.refused($$select pg_temp.commit_count(708,1)$$,'moved and reversed: nor does one begun after it');
-- The read Count makes. It answers for these deliveries as the rule above does.
select is(string_agg(key,', ' order by key),null,'the read and the refusal agree on every delivery') from unnest(array['first','back100','typo100','fixed100','sold100','legacy','standing','one','two','three','moved']) key
 where (pg_temp.listed(key) like 'reversed%') is distinct from pg_temp.guard(key);
select is(pg_temp.listed('back100')||', '||pg_temp.listed('typo100')||', '||pg_temp.listed('fixed100'),'reversed, reversed, ','taken back and replaced are listed as one fact, the replacement is not');
select pg_temp.deliver(800,'gone',2);
select is(pg_temp.listed('gone'),'','a delivery with bottles is in neither list');
select pg_temp.begin_count(802,'gone',true);
select pg_temp.commit_count(802,0);
select is(pg_temp.listed('gone'),'zero','counted to zero, it is listed');
select pg_temp.begin_count(804,'gone',true);
select lives_ok($$select pg_temp.commit_count(804,2)$$,'and such a delivery can be counted again');
select is(pg_temp.listed('gone'),'','which takes it off the list');
insert into count_results values('waiting',pg_temp.send(810,pg_temp.wine(1,3)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
select is(pg_temp.listed('waiting'),'','a delivery never set up is not listed');
select pg_temp.deliver(820,'drunk',1);
insert into count_results values('open822',pg_temp.serve(822,'drunk','open','{"preservationMethod":"none"}'));
insert into count_results values('pour823',pg_temp.serve(823,'drunk','pour',(select jsonb_build_object('amountMl',s.remaining_ml) from public.pilot_stock_bottles s where s.lot_id=pg_temp.lot('drunk') and s.status='open')));
select is(pg_temp.stock('drunk')||' '||pg_temp.listed('drunk'),'0 1 ','nor is one whose bottles were finished: those are still on record');
insert into count_results values('rows',to_jsonb(pg_temp.rows()));
insert into count_results values('facts',pg_temp.facts());
select is(pg_temp.facts(),pg_temp.r('facts'),'read again it gives the same answer');
select is(to_jsonb(pg_temp.rows()),pg_temp.r('rows'),'and writes nothing');
select is(public.pilot_read_count_deliveries('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002')->'reversed',jsonb_build_array(pg_temp.lot('second-in')),'another venue answers with its own deliveries only');
-- A shelf with a standing delivery and one taken back after it, counted as one line.
select pg_temp.deliver(830,'stands',6);
select pg_temp.deliver(832,'later',2);
insert into count_results values('later-back',pg_temp.send(834,pg_temp.reverse('later')));
insert into count_results values('session-836',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(836),jsonb_build_object('version',2,'bottleIds','[]'::jsonb,
 'lotLocations',(select jsonb_agg(jsonb_build_object('lotId',pg_temp.lot(key),'custodyLocationId',pg_temp.r('home'))) from unnest(array['stands','later']) key))));
create function pg_temp.shelf(p_stands integer,p_later integer) returns jsonb language sql as $$select pg_temp.send_count(836,c||jsonb_build_object('sealedEntries',(select jsonb_agg(e||jsonb_build_object('targetPackages',
 case when e->>'lotId'=pg_temp.lot('later')::text then p_later else p_stands end)) from jsonb_array_elements(c->'sealedEntries') e))) from pg_temp.command(836,0,null) c$$;
insert into count_results values('rows-before',to_jsonb(pg_temp.rows()));
select pg_temp.refused($$select pg_temp.shelf(7,1)$$,'one extra on each is refused');
select is(pg_temp.stock('stands')||' '||pg_temp.stock('later'),'6 6 0 0','as a whole');
select is(to_jsonb(pg_temp.rows()),pg_temp.r('rows-before'),'with no row left behind');
select lives_ok($$select pg_temp.shelf(8,0)$$,'both extra on the standing delivery is accepted');
select is(pg_temp.stock('stands')||' '||pg_temp.stock('later'),'8 8 0 0','and stock is as counted');
-- Who may not read it.
select throws_ok($$select public.pilot_read_count_deliveries('f1534000-0000-4000-8000-000000000001',null)$$,'42501','COUNT_DELIVERIES_DENIED','a read without a venue is refused');
select throws_ok($$select public.pilot_read_count_deliveries('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000099')$$,'42501','COUNT_DELIVERIES_DENIED','so is a venue this person has no access to');
reset role;
update public.scope_grants set can_view_catalog=false where id='f1536000-0000-4000-8000-000000000021';
set local role authenticated;
select throws_ok($$select public.pilot_read_count_deliveries('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002')$$,'42501','COUNT_DELIVERIES_DENIED','and a venue whose stock this person may not see');
reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
