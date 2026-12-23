-- 0188: once a standing count includes a delivery, it is not taken back or replaced any more, not even for its reference.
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
create temporary table correct_results(key text primary key,result jsonb);
grant all on correct_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1888000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$select result from correct_results where key=p_key$$;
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
 insert into correct_results values(p_key,pg_temp.send(n,pg_temp.wine(1,p_count)||'{"version":1,"kind":"receive","source_ref":"Synthetic delivery","cost":null}'));
 perform pg_temp.set_up(n+1,p_key);
end $$;
-- A person's sealed count of one delivery at one place. n is the begin key, n+1 the commit key.
create function pg_temp.recount(n integer,p_key text,p_target integer,p_place uuid default null) returns jsonb language plpgsql as $$declare s jsonb;l jsonb;begin
 s:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),case when p_place is null then
 jsonb_build_object('version',1,'bottleIds','[]'::jsonb,'lotIds',jsonb_build_array(pg_temp.lot(p_key)))
 else jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',p_place))) end);
 l:=s->'lots'->0;
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),jsonb_build_object('version',2,'kind','physical_count',
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001',
 'operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',l->'lotId',
 'custodyLocationId',l->'custodyLocationId','expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null))));
end $$;
create function pg_temp.digest(n integer) returns text language sql stable security definer as $$select digest from public.agent_proposals where id=pg_temp.k(n)$$;
create function pg_temp.agent(n integer,p_kind text,p_role text,p_binding jsonb) returns jsonb language plpgsql as $$begin
 perform public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),p_kind,p_binding||jsonb_build_object('operationKey',pg_temp.k(n)),'agent',p_role);
 return public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n));
end $$;
create function pg_temp.agent_count(n integer,p_key text,p_target integer) returns jsonb language sql as $$select pg_temp.agent(n,'count.commit','count_agent',
 jsonb_build_object('items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot(p_key),'custodyLocationId',
 (select custody_location_id from public.pilot_stock_bottles where lot_id=pg_temp.lot(p_key) limit 1),'countedPackages',p_target))))$$;
create function pg_temp.wine_binding(p_count integer) returns jsonb language sql as $$select jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000001',
 'packageId','f1537300-0000-4000-8000-000000000001','packageCount',p_count::text,'sourceRef','Synthetic assistant delivery')$$;
create function pg_temp.eligible(n integer) returns text language sql as $$select public.pilot_agent_view_proposal('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n))->>'undoEligible'$$;
create function pg_temp.agent_undo(n integer) returns jsonb language sql as $$select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.digest(n),pg_temp.k(n+1),'Synthetic undo')$$;
create function pg_temp.place(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.move(n integer,p_key text,p_from uuid,p_to uuid) returns jsonb language sql as $$select pg_temp.place(n,jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId','f1537300-0000-4000-8000-000000000001','wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',p_from,
 'destinationPlaceId',p_to,'reason','Synthetic move','confirmsSameBottlePresent',true))
 from public.pilot_stock_bottles s where s.lot_id=pg_temp.lot(p_key) and s.custody_location_id=p_from order by s.bottle_id limit 1$$;
create function pg_temp.open_bottle(p_key text) returns uuid language sql stable security definer as $$select id from public.physical_bottles where lot_id=pg_temp.lot(p_key) and status='open' and not retired$$;
create function pg_temp.serve(n integer,p_key text,p_kind text,p_extra jsonb) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',1,'operationKey',pg_temp.k(n),'actorId','f1532000-0000-4000-8000-000000000001','tenantId',s.owner_tenant_id,'venueId',s.venue_id,'bottleId',s.bottle_id,'lotId',s.lot_id,
 'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',p_kind)||p_extra)
 from public.pilot_stock_bottles s where s.lot_id=pg_temp.lot(p_key) order by s.status='open' desc,s.bottle_id limit 1$$;
create function pg_temp.begin_open(n integer,p_key text,p_version integer) returns void language sql as $$insert into correct_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',p_version,'bottleIds',jsonb_build_array(pg_temp.open_bottle(p_key)))||case when p_version=1 then '{}'::jsonb else '{"lotLocations":[]}'::jsonb end))$$;
create function pg_temp.begin_at(n integer,p_key text,p_place uuid) returns void language sql as $$insert into correct_results values('session-'||n,public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),
 jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot(p_key),'custodyLocationId',p_place)))))$$;
create function pg_temp.command(n integer,p_target integer,p_ml integer,p_version integer default 2) returns jsonb language sql stable as $$select
 jsonb_build_object('version',p_version,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001',
 'venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.k(n+1),'sessionId',s->'sessionId','entries',
 (select coalesce(jsonb_agg(jsonb_build_object('bottleId',b->'bottleId','lotId',b->'lotId','wineId',b->'wineId','capturedCapacityMl',b->'capturedCapacityMl','expectedVersion',b->'stateVersion',
 'expectedRemainingMl',b->'remainingMl','expectedStatus','open','targetRemainingMl',p_ml,'note',null)),'[]'::jsonb) from jsonb_array_elements(s->'bottles') b))
 ||case when p_version=1 then '{}'::jsonb else jsonb_build_object('sealedEntries',(select coalesce(jsonb_agg(jsonb_build_object('lotId',l->'lotId','custodyLocationId',l->'custodyLocationId',
 'expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',p_target,'note',null)),'[]'::jsonb) from jsonb_array_elements(s->'lots') l)) end
 from (select pg_temp.r('session-'||n) s) x$$;
create function pg_temp.commit_count(n integer,p_target integer,p_ml integer default null) returns jsonb language sql as $$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n+1),pg_temp.command(n,p_target,p_ml))$$;
-- Where 0189 is applied too, it refuses a count that puts bottles on a reversed delivery. The answer to a repeated key must hold either way.
create function pg_temp.late_count(n integer,p_target integer) returns void language plpgsql as $$begin
 perform pg_temp.commit_count(n,p_target); exception when others then if sqlerrm<>'PHYSICAL_COUNT_DELIVERY_REVERSED' then raise; end if; end $$;
-- The check itself, for the orders another rule refuses first.
create function pg_temp.counted(p_key text) returns boolean language sql stable security definer as $$select stock_internal.receipt_counted('f1534000-0000-4000-8000-000000000001',pg_temp.receipt(p_key))$$;
-- What the stock screen reads about an empty delivery, with the reader's own rights: it once had bottles, and was not taken back out.
create function pg_temp.counts_again(p_key text) returns boolean language sql stable as $$select exists(select 1 from public.physical_bottles where lot_id=pg_temp.lot(p_key))
 and exists(select 1 from public.receipts where id=pg_temp.receipt(p_key)) and not exists(select 1 from public.stock_movements where receipt_id=pg_temp.receipt(p_key) and kind='reverse')$$;
create function pg_temp.operations(n integer) returns bigint language sql stable security definer as $$select count(*) from public.stock_operations where operation_key=pg_temp.k(n)$$;
create function pg_temp.refused(p_command text,p_name text) returns text language sql as $$select throws_ok(p_command,'22023','STOCK_REVERSAL_UNAVAILABLE',p_name)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';

-- The same person at the second venue.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_receive,can_correct,can_service,can_count,granted_by_actor_id)
select 'f1536000-0000-4000-8000-000000000021',actor_id,tenant_id,tenant_kind,scope_kind,'f1535000-0000-4000-8000-000000000002',role_label,true,true,true,true,true,granted_by_actor_id
 from public.scope_grants where id='f1536000-0000-4000-8000-000000000001';
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
select 'f1537400-0000-4000-8000-000000000021',package_id,business_id,'f1535000-0000-4000-8000-000000000002',source_system,source_ref,approved_by from public.pilot_catalog_approvals where id='f1537400-0000-4000-8000-000000000001';
create function pg_temp.second(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(n),c)$$;
select is(has_function_privilege(role_name,f,'execute'),false,role_name||' may not call '||f) from unnest(array['anon','authenticated','service_role']) role_name,
 unnest(array['stock_internal.count_stands(uuid)','stock_internal.receipt_counted(uuid,uuid)','agent_internal.receipt_counted(uuid,uuid)',
 'stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb)','stock_internal.pilot_commit_receipt_before_cost_recovery(uuid,uuid,uuid,jsonb)']) f;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- The count found what the delivery says.
select pg_temp.deliver(1,'same',8);
select pg_temp.recount(3,'same',8);
select pg_temp.refused($$select pg_temp.send(5,pg_temp.reverse('same'))$$,'a counted delivery is not taken back out');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',1,6))$$,'a counted delivery is not replaced with another number');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',2,8))$$,'a counted delivery is not replaced with another wine');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',1,8,'Right invoice'))$$,'nor for its reference alone');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',1,8,'Synthetic delivery','{"cost_minor":"1250","currency":"EUR"}'))$$,'nor for its cost alone');
select is(pg_temp.stock('same'),'8 8','stock stays as counted after each refusal');
select is(pg_temp.operations(5),0::bigint,'a refused correction keeps no operation');
-- Nobody counted these: a second delivery of the same wine, and one at the second venue.
select pg_temp.deliver(6,'second',4);
select lives_ok($$select pg_temp.send(8,pg_temp.reverse('second'))$$,'a second delivery of the same wine nobody counted is taken back out');
insert into correct_results values('there',pg_temp.second(9,pg_temp.wine(1,2)||'{"approval_id":"f1537400-0000-4000-8000-000000000021","version":1,"kind":"receive","source_ref":"Synthetic second venue","cost":null}'));
select lives_ok($$select pg_temp.second(10,pg_temp.reverse('there'))$$,'so is a delivery at a second venue');

-- The count found one more, or one fewer.
select pg_temp.deliver(11,'more',8);
select pg_temp.recount(13,'more',9);
select pg_temp.refused($$select pg_temp.send(15,pg_temp.reverse('more'))$$,'a delivery counted up is not taken back out');
select pg_temp.refused($$select pg_temp.send(15,pg_temp.replace('more',1,6))$$,'a delivery counted up is not replaced with another number');
select pg_temp.refused($$select pg_temp.send(15,pg_temp.replace('more',1,8))$$,'nor with the delivered number');
select is(pg_temp.stock('more'),'9 9','all nine counted bottles stay');
select pg_temp.deliver(21,'fewer',8);
select pg_temp.recount(23,'fewer',7);
select pg_temp.refused($$select pg_temp.send(25,pg_temp.reverse('fewer'))$$,'a delivery counted down is not taken back out');
select pg_temp.refused($$select pg_temp.send(25,pg_temp.replace('fewer',1,8))$$,'a delivery counted down is not replaced');
select is(pg_temp.stock('fewer'),'7 7','the seven counted bottles stay');

-- Counted down and back up: every bottle is there again, so only the count refuses.
select pg_temp.deliver(101,'back-up',8);
select pg_temp.recount(103,'back-up',7);
select pg_temp.recount(105,'back-up',8);
select pg_temp.refused($$select pg_temp.send(107,pg_temp.reverse('back-up'))$$,'counted eight, seven, eight: not taken back out');
select pg_temp.refused($$select pg_temp.send(107,pg_temp.replace('back-up',1,8,'Right invoice'))$$,'counted eight, seven, eight: not replaced');
select is(pg_temp.stock('back-up'),'8 8','the eight counted bottles stay');
-- Counted to zero. The bottles can be counted again afterwards, which is what the refusal asks for.
select pg_temp.deliver(111,'none',8);
select is(pg_temp.counted('none'),false,'nobody counted it yet');
select pg_temp.recount(113,'none',0);
select is(pg_temp.counted('none'),true,'a count of zero is a count');
select pg_temp.refused($$select pg_temp.send(115,pg_temp.reverse('none'))$$,'a delivery counted to zero is not taken back out');
select is(pg_temp.stock('none')||' '||pg_temp.counts_again('none'),'0 0 true','the screen can tell that it was set up and can be counted again');
select lives_ok($$select pg_temp.recount(116,'none',3)$$,'a delivery counted to zero can be counted again');
select is(pg_temp.stock('none'),'3 3','three bottles found again are in stock');
-- An open bottle's level was counted.
select pg_temp.deliver(121,'open',2);
select pg_temp.serve(123,'open','open','{"preservationMethod":"none"}');
select is(pg_temp.counted('open'),false,'opening a bottle is not a count');
select pg_temp.begin_open(124,'open',2);
select pg_temp.commit_count(124,null,300);
select is(pg_temp.counted('open'),true,'a count of an open bottle is a count of its delivery');
select pg_temp.refused($$select pg_temp.send(126,pg_temp.reverse('open'))$$,'a delivery with a counted open bottle is not taken back out');

-- Without a count nothing changes, and an answered key keeps its answer after a count.
select pg_temp.deliver(31,'plain',8);
insert into correct_results values('plain-back',pg_temp.send(33,pg_temp.reverse('plain')));
select is(pg_temp.stock('plain')||' '||pg_temp.counts_again('plain'),'0 0 false','a delivery nobody counted is taken back out, and is not offered for a count');
select pg_temp.recount(34,'plain',0);
select is(pg_temp.send(33,pg_temp.reverse('plain')),pg_temp.r('plain-back'),'the same key returns its first answer after a later count');
select pg_temp.deliver(41,'typo',8);
insert into correct_results values('fixed',pg_temp.send(43,pg_temp.replace('typo',1,6)));
select is(pg_temp.stock('typo')||' '||pg_temp.counts_again('typo'),'0 0 false','a replaced delivery is not offered for a count');
select pg_temp.recount(44,'typo',0);
insert into correct_results values('fixed-back',pg_temp.send(46,pg_temp.reverse('fixed')));
select is(pg_temp.stock('fixed'),'0 0','a count of the emptied original says nothing about a replacement with another number');

-- The assistant's count covers the delivery while it stands. A person's count after an undone one covers it again.
select pg_temp.deliver(51,'agent',8);
select pg_temp.agent_count(53,'agent',8);
select pg_temp.refused($$select pg_temp.send(55,pg_temp.reverse('agent'))$$,'a standing assistant count keeps the delivery');
select pg_temp.agent_undo(53);
select pg_temp.agent_count(56,'agent',9);
select pg_temp.agent_undo(56);
insert into correct_results values('agent-back',pg_temp.send(55,pg_temp.reverse('agent')));
select is(pg_temp.stock('agent'),'0 0','once its counts are undone the delivery can be taken back out');
select pg_temp.deliver(61,'again',8);
select pg_temp.agent_count(63,'again',9);
select pg_temp.agent_undo(63);
select pg_temp.recount(65,'again',8);
select pg_temp.refused($$select pg_temp.send(67,pg_temp.reverse('again'))$$,'a person''s count after an undone one keeps the delivery');

-- Two bottles counted in another place and brought back were still counted.
select pg_temp.deliver(71,'moved',8);
insert into correct_results values('home',(select to_jsonb(custody_location_id) from public.pilot_stock_bottles where lot_id=pg_temp.lot('moved') limit 1));
insert into correct_results values('bar',pg_temp.place(73,jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(900),'parentId',pg_temp.r('home'),'placeKind','bin','name','Synthetic bar')));
select pg_temp.move(74,'moved',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(75,'moved',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.recount(76,'moved',2,pg_temp.k(900));
select pg_temp.move(78,'moved',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.move(79,'moved',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.refused($$select pg_temp.send(80,pg_temp.reverse('moved'))$$,'a delivery partly counted in another place is not taken back out');
select is(pg_temp.stock('moved'),'8 8','all eight bottles stay');
-- Home was counted back up to eight while the bar still holds two: taking eight out at home would leave the bar's two.
select pg_temp.deliver(131,'both',8);
select pg_temp.move(133,'both',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(134,'both',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.recount(135,'both',8,(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.refused($$select pg_temp.send(137,pg_temp.reverse('both'))$$,'a delivery counted at one of its two places is not taken back out');
select is(pg_temp.stock('both'),'10 10','all ten bottles stay');
-- The empty bar was counted, home never was. One place is enough, so this is refused too.
select pg_temp.deliver(141,'bar-only',8);
select pg_temp.move(143,'bar-only',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(144,'bar-only',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.recount(145,'bar-only',0,pg_temp.k(900));
select pg_temp.refused($$select pg_temp.send(147,pg_temp.reverse('bar-only'))$$,'a count of zero at an emptied place covers the whole delivery');

-- A count begun at the emptied bar before the correction, and saved after it. The repeated key gets its first answer, and
-- the bottles that count found stay as they are, whether sealed or open.
select pg_temp.deliver(151,'late',8);
select pg_temp.move(153,'late',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(154,'late',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.begin_at(155,'late',pg_temp.k(900));
insert into correct_results values('late-back',pg_temp.send(157,pg_temp.reverse('late')));
select pg_temp.late_count(155,2);
insert into correct_results values('late-stock',to_jsonb(pg_temp.stock('late')));
select is(pg_temp.send(157,pg_temp.reverse('late')),pg_temp.r('late-back'),'a repeated reversal gets its first answer after a later count');
select is(to_jsonb(pg_temp.stock('late')),pg_temp.r('late-stock'),'and takes no bottle record away');
select pg_temp.deliver(181,'late-open',8);
select pg_temp.move(183,'late-open',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(184,'late-open',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.begin_at(185,'late-open',pg_temp.k(900));
insert into correct_results values('late-open-back',pg_temp.send(187,pg_temp.reverse('late-open')));
select pg_temp.late_count(185,2);
select pg_temp.serve(188,'late-open','open','{"preservationMethod":"none"}');
select lives_ok($$select pg_temp.send(187,pg_temp.reverse('late-open'))$$,'nor does an open bottle stop that answer');
select pg_temp.deliver(161,'swap',8);
select pg_temp.move(163,'swap',(pg_temp.r('home')#>>'{}')::uuid,pg_temp.k(900));
select pg_temp.move(164,'swap',pg_temp.k(900),(pg_temp.r('home')#>>'{}')::uuid);
select pg_temp.begin_at(165,'swap',pg_temp.k(900));
insert into correct_results values('swapped',pg_temp.send(167,pg_temp.replace('swap',1,8,'Right invoice')));
select pg_temp.commit_count(165,0);
select is(pg_temp.counted('swap')||' '||pg_temp.counted('swapped'),'true false','a late count of the emptied original does not cover its replacement');
select is(pg_temp.send(167,pg_temp.replace('swap',1,8,'Right invoice')),pg_temp.r('swapped'),'a repeated replacement gets its first answer');
select lives_ok($$select pg_temp.send(168,pg_temp.replace('swapped',1,6))$$,'the replacement nobody counted can still be corrected');

-- The assistant's own delivery: a person's count closes its undo, and the view says so.
insert into correct_results values('assistant',pg_temp.agent(81,'receive.commit','receiving_agent',pg_temp.wine_binding(8))->'result');
select pg_temp.set_up(83,'assistant');
select is(pg_temp.eligible(81),'true','the assistant''s delivery can be undone before a count');
select pg_temp.recount(84,'assistant',8);
select is(pg_temp.eligible(81),'false','a person''s count takes the undo away');
select pg_temp.refused($$select pg_temp.agent_undo(81)$$,'the assistant cannot undo a delivery a person counted');
select is(pg_temp.stock('assistant'),'8 8','the counted delivery stays');
insert into correct_results values('taken-back',pg_temp.agent(171,'receive.commit','receiving_agent',pg_temp.wine_binding(8))->'result');
select pg_temp.set_up(173,'taken-back');
insert into correct_results values('undone',pg_temp.agent_undo(171));
select pg_temp.recount(174,'taken-back',0);
select is(pg_temp.agent_undo(171)->>'undoState','undone','a repeated undo is still answered after a count of the emptied delivery');
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
