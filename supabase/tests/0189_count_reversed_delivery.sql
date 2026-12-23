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
reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
