-- 0188: a delivery is not taken back or changed once a standing count includes it, unless the counted stock stays as it is.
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
create function pg_temp.refused(p_command text,p_name text) returns text language sql as $$select throws_ok(p_command,'22023','STOCK_REVERSAL_UNAVAILABLE',p_name)$$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';

select is((select string_agg(p.oid::regprocedure::text||' '||coalesce(p.proacl::text,'default'),', ' order by p.proname) from pg_proc p where p.pronamespace='stock_internal'::regnamespace
 and p.proname in ('count_stands','receipt_counted')),
 'stock_internal.count_stands(uuid) {postgres=X/postgres}, stock_internal.receipt_counted(uuid,uuid) {postgres=X/postgres}','only the owner may call the two shared checks');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- The count found what the delivery says.
select pg_temp.deliver(1,'same',8);
select pg_temp.recount(3,'same',8);
select pg_temp.refused($$select pg_temp.send(5,pg_temp.reverse('same'))$$,'a counted delivery is not taken back out');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',1,6))$$,'a counted delivery is not replaced with another number');
select pg_temp.refused($$select pg_temp.send(5,pg_temp.replace('same',2,8))$$,'a counted delivery is not replaced with another wine');
select is(pg_temp.stock('same'),'8 8','stock stays as counted after each refusal');
-- Only the reference and the cost change: the same number of the same wine stays in stock.
insert into correct_results values('renamed',pg_temp.send(6,pg_temp.replace('same',1,8,'Right invoice','{"cost_minor":"1250","currency":"EUR"}')));
select is(pg_temp.stock('same')||' / '||pg_temp.stock('renamed'),'0 0 / 8 0','a new reference and cost leave eight bottles of the same wine');
select is((select source_ref from public.receipts where id=pg_temp.receipt('renamed')),'Right invoice','the new reference is saved');
select pg_temp.refused($$select pg_temp.send(7,pg_temp.reverse('renamed'))$$,'the replacement stays covered by the count before it');
select pg_temp.refused($$select pg_temp.send(7,pg_temp.replace('renamed',1,6))$$,'nor can its number change');
insert into correct_results values('renamed-again',pg_temp.send(8,pg_temp.replace('renamed',1,8,'Right invoice, page 2')));
select is(pg_temp.stock('renamed-again'),'8 0','the reference can be put right again');
select is(pg_temp.send(6,pg_temp.replace('same',1,8,'Right invoice','{"cost_minor":"1250","currency":"EUR"}')),pg_temp.r('renamed'),'a repeated key still gets its first answer');

-- The count found one more, or one fewer.
select pg_temp.deliver(11,'more',8);
select pg_temp.recount(13,'more',9);
select pg_temp.refused($$select pg_temp.send(15,pg_temp.reverse('more'))$$,'a delivery counted up is not taken back out');
select pg_temp.refused($$select pg_temp.send(15,pg_temp.replace('more',1,6))$$,'a delivery counted up is not replaced with another number');
select pg_temp.refused($$select pg_temp.send(15,pg_temp.replace('more',1,8))$$,'nor with the delivered number, which would drop the record of the ninth bottle');
select is(pg_temp.stock('more'),'9 9','all nine counted bottles stay');
select pg_temp.deliver(21,'fewer',8);
select pg_temp.recount(23,'fewer',7);
select pg_temp.refused($$select pg_temp.send(25,pg_temp.reverse('fewer'))$$,'a delivery counted down is not taken back out');
select pg_temp.refused($$select pg_temp.send(25,pg_temp.replace('fewer',1,8))$$,'a delivery counted down is not replaced');
select is(pg_temp.stock('fewer'),'7 7','the seven counted bottles stay');

-- Without a count nothing changes, and an answered key keeps its answer after a count.
select pg_temp.deliver(31,'plain',8);
insert into correct_results values('plain-back',pg_temp.send(33,pg_temp.reverse('plain')));
select is(pg_temp.stock('plain'),'0 0','a delivery nobody counted is taken back out');
select pg_temp.recount(34,'plain',0);
select is(pg_temp.send(33,pg_temp.reverse('plain')),pg_temp.r('plain-back'),'the same key returns its first answer after a later count');
select pg_temp.deliver(41,'typo',8);
insert into correct_results values('fixed',pg_temp.send(43,pg_temp.replace('typo',1,6)));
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

-- The assistant's own delivery: a person's count closes its undo, and the view says so.
insert into correct_results values('assistant',pg_temp.agent(81,'receive.commit','receiving_agent',pg_temp.wine_binding(8))->'result');
select pg_temp.set_up(83,'assistant');
select is(pg_temp.eligible(81),'true','the assistant''s delivery can be undone before a count');
select pg_temp.recount(84,'assistant',8);
select is(pg_temp.eligible(81),'false','a person''s count takes the undo away');
select pg_temp.refused($$select pg_temp.agent_undo(81)$$,'the assistant cannot undo a delivery a person counted');
select is(pg_temp.stock('assistant'),'8 8','the counted delivery stays');
reset role;
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
