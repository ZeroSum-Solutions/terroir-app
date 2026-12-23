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

-- Other wine, a reversed delivery and a replay.
select pg_temp.deliver(201,'plain',3,5);
select pg_temp.begin_count(210,'plain');
select pg_temp.deliver(220,'other',1,4);
insert into moved_results values('plain-count',pg_temp.commit_count(210,4));
select is(pg_temp.stock('plain'),'4 4','other wine: a delivery of another wine does not stop the count');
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

reset role;
select lives_ok('set constraints all immediate','deferred integrity');
select * from finish();
