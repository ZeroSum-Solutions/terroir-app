-- 0186 stock read speed. Run as postgres against the bootstrapped candidate; rollback-only.
-- Proves that pilot_stock_live_bottles shows each kind of caller exactly the sealed and open rows of
-- pilot_stock_bottles, which still runs under row security. Actors (fixtures/0153 and 0154): 1 receives and serves at
-- venue A1; 2 and 3 receive or correct there; 4 only views the catalog there. This file adds a business-wide grant in
-- business A for actor 5 (venues A1 and A2) and a sixth actor at venue B1 of business B.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.biz_a() returns uuid language sql immutable as $$ select 'f1534000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.biz_b() returns uuid language sql immutable as $$ select 'f1534000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.a1() returns uuid language sql immutable as $$ select 'f1535000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.a2() returns uuid language sql immutable as $$ select 'f1535000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.b1() returns uuid language sql immutable as $$ select 'f1535000-0000-4000-8000-000000000003'::uuid $$;

-- Ids this file makes, by name. Written as the acting user, read back by later statements.
create temporary table s6_ids(name text primary key,id uuid not null);
grant all on s6_ids to authenticated;

-- Actor 6 (business B) and the grants and approvals the other venues need.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values('f1531000-0000-4000-8000-000000000006','authenticated','authenticated','stock-6@example.test','{}',
 '{"restaurant_name":"Synthetic stock legacy"}',now(),now());
insert into public.actors(id,auth_user_id) values('f1532000-0000-4000-8000-000000000006','f1531000-0000-4000-8000-000000000006');
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,
 can_view_catalog,view_cost,can_receive,can_correct,enter_cost,can_service,granted_by_actor_id) values
 ('f1866000-0000-4000-8000-000000000005','f1532000-0000-4000-8000-000000000005',pg_temp.biz_a(),'business','business_all',null,'staff',
  true,false,true,false,false,true,'f1532000-0000-4000-8000-000000000001'),
 ('f1866000-0000-4000-8000-000000000006','f1532000-0000-4000-8000-000000000006',pg_temp.biz_b(),'business','venue',pg_temp.b1(),'staff',
  true,false,true,false,false,true,'f1532000-0000-4000-8000-000000000006');
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by) values
 ('f1867400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',pg_temp.biz_a(),pg_temp.a2(),'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000001'),
 ('f1867400-0000-4000-8000-000000000003','f1537300-0000-4000-8000-000000000001',pg_temp.biz_b(),pg_temp.b1(),'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000006');

-- Receives n packages as actor i and names the lot.
create function pg_temp.receive(i integer,tenant uuid,venue uuid,n integer,approval uuid,package uuid,packages integer,lot_name text)
returns void language plpgsql as $$
declare v_result jsonb;
begin
 perform pg_temp.as_actor(i);
 v_result:=public.pilot_commit_receipt(tenant,venue,pg_temp.uid('f1868000',n),jsonb_build_object('version',1,'kind','receive',
  'source_ref','Synthetic live bottle fixture','approval_id',approval,'package_id',package,'package_count',packages::text,'cost',null));
 insert into s6_ids select lot_name,lot_id from public.stock_cellar where receipt_id=(v_result->>'receipt_id')::uuid;
end $$;
-- Materializes the lot's bottles as actor i and names them <lot>-1, <lot>-2, ...
create function pg_temp.materialize(i integer,tenant uuid,venue uuid,n integer,lot_name text) returns void language plpgsql as $$
declare v_result jsonb;
begin
 perform pg_temp.as_actor(i);
 v_result:=public.pilot_materialize_bottles(tenant,venue,pg_temp.uid('f1868000',n),
  jsonb_build_object('version',1,'lotId',(select id from s6_ids where name=lot_name)));
 insert into s6_ids select lot_name||'-'||t.n,t.bottle::uuid from jsonb_array_elements_text(v_result->'bottleIds') with ordinality as t(bottle,n);
end $$;
-- One service command on a named bottle as actor i, built from the bottle's current state.
create function pg_temp.service(i integer,tenant uuid,venue uuid,n integer,bottle_name text,k text,extra jsonb default '{}')
returns jsonb language plpgsql as $$
declare v_command jsonb;
begin
 perform pg_temp.as_actor(i);
 select jsonb_build_object('version',1,'operationKey',pg_temp.uid('f1868000',n),'actorId',pg_temp.uid('f1532000',i),
  'tenantId',tenant,'venueId',venue,'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,
  'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
  'expectedStatus',s.status,'kind',k)||extra into v_command
 from public.pilot_stock_bottles s where s.bottle_id=(select id from s6_ids where name=bottle_name);
 return public.pilot_commit_physical_service(tenant,venue,pg_temp.uid('f1868000',n),v_command);
end $$;
-- Actor 0 is a signed-in person with no actor record; actor -1 is a call with no person in it.
create function pg_temp.live(i integer,tenant uuid,venue uuid,after uuid,lim integer,count_to integer) returns jsonb language plpgsql as $$
begin
 perform pg_temp.as_actor(i);
 if i=-1 then perform set_config('request.jwt.claims','{"role":"authenticated"}',true); end if;
 return public.pilot_stock_live_bottles(tenant,venue,after,lim,count_to);
end $$;
-- Reads every page of lim bottles as actor i and the view as the same caller, and compares all columns, the order and
-- the count. "same N" when they agree on N bottles.
create function pg_temp.same(i integer,tenant uuid,venue uuid,lim integer default 2) returns text language plpgsql as $$
declare v_page jsonb; v_rows jsonb:='[]'; v_after uuid; v_count integer; v_view jsonb;
begin
 loop
  v_page:=pg_temp.live(i,tenant,venue,v_after,lim,case when v_after is null then 1000 end);
  if v_after is null then v_count:=(v_page->>'count')::integer; end if;
  v_rows:=v_rows||(v_page->'rows');
  v_after:=(v_page->>'next')::uuid;
  exit when v_after is null;
 end loop;
 select coalesce(jsonb_agg(to_jsonb(s) order by s.bottle_id),'[]') into v_view from public.pilot_stock_bottles s
 where s.owner_tenant_id=tenant and s.venue_id=venue and s.status in ('sealed','open');
 if v_rows is distinct from v_view then return 'DIFFERENT: '||v_rows::text||' / '||v_view::text; end if;
 if v_count is distinct from jsonb_array_length(v_view) then return 'COUNT '||coalesce(v_count::text,'null'); end if;
 return 'same '||jsonb_array_length(v_view);
end $$;

select ok(to_regprocedure('public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)') is not null,'0186 live bottle function exists');
select ok((select prosecdef and provolatile='s' and proconfig @> array['search_path=""'] from pg_proc
 where oid='public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)'::regprocedure),
 'it runs as its owner with an empty search path, and cannot write');
select ok(has_function_privilege('authenticated','public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)','EXECUTE')
 and not exists(select 1 from pg_proc p,aclexplode(p.proacl) x where p.oid='public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer)'::regprocedure
  and x.grantee=0),'only authenticated callers may execute it');
select ok((select not prosecdef and proconfig @> array['search_path=""','plan_cache_mode=force_custom_plan'] from pg_proc
 where oid='public.pilot_stock_summary(uuid,uuid,text,integer)'::regprocedure),
 'the stock summary still runs as the caller, planned for each venue');

-- The policies the function repeats, word for word. If one of these fails, a policy changed: change the function with it.
select is((select string_agg(tablename||'.'||policyname||' '||permissive||' '||regexp_replace(qual,'\s+',' ','g'),E'\n' order by tablename,policyname)
 from pg_policies where schemaname='public' and cmd in ('SELECT','ALL') and tablename in
 ('physical_bottles','stock_lots','receipt_line_dispositions','receipt_lines','receipts','custody_locations')),
$policies$custody_locations.custody_locations_personal_read PERMISSIVE (active AND (venue_id IS NULL) AND (EXISTS ( SELECT 1 FROM personal_contexts pc WHERE (pc.id = custody_locations.tenant_id))) AND pilot_stock_scope_visible(tenant_id, NULL::uuid))
custody_locations.custody_locations_read PERMISSIVE (active AND (venue_id IS NOT NULL) AND scope_internal.scope_visible(tenant_id, venue_id))
physical_bottles.physical_bottles_read PERMISSIVE pilot_stock_scope_visible(owner_tenant_id, venue_id)
receipt_line_dispositions.receipt_dispositions_read PERMISSIVE (EXISTS ( SELECT 1 FROM receipt_lines l WHERE (l.id = receipt_line_dispositions.receipt_line_id)))
receipt_lines.receipt_lines_read PERMISSIVE (EXISTS ( SELECT 1 FROM receipts r WHERE (r.id = receipt_lines.receipt_id)))
receipts.receipts_personal_read PERMISSIVE ((venue_id IS NULL) AND (source_system = 'manual_personal'::text) AND pilot_stock_scope_visible(owner_tenant_id, NULL::uuid))
receipts.receipts_read PERMISSIVE scope_internal.scope_capability(owner_tenant_id, venue_id, 'catalog'::text)
stock_lots.stock_lots_read PERMISSIVE (EXISTS ( SELECT 1 FROM receipt_line_dispositions d WHERE (d.id = stock_lots.origin_disposition_id)))$policies$,
 'the row policies are the ones the function repeats');
select is((select count(*)::integer from pg_attribute where attrelid='public.scope_grants'::regclass and attname ~ 'expir|until|ends' and not attisdropped),0,
 'grants have no end date: withdrawing one is the only way it stops');

-- Venue A1: lot one, five bottles (one open, one poured out and closed, three sealed); lot two, three sealed bottles.
-- Venue A2: two bottles. Venue B1: two bottles.
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
set local role authenticated;
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),1,'f1537400-0000-4000-8000-000000000001','f1537300-0000-4000-8000-000000000001',5,'one');
select pg_temp.materialize(1,pg_temp.biz_a(),pg_temp.a1(),2,'one');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),3,'one-1','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),4,'one-1','pour','{"amountMl":100}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),5,'one-2','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),6,'one-2','pour','{"amountMl":375}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),7,'one-2','close');
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),8,'f1537400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',3,'two');
select pg_temp.materialize(1,pg_temp.biz_a(),pg_temp.a1(),9,'two');
select pg_temp.receive(5,pg_temp.biz_a(),pg_temp.a2(),10,'f1867400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',2,'far');
select pg_temp.materialize(5,pg_temp.biz_a(),pg_temp.a2(),11,'far');
select pg_temp.receive(6,pg_temp.biz_b(),pg_temp.b1(),12,'f1867400-0000-4000-8000-000000000003','f1537300-0000-4000-8000-000000000001',2,'other');
select pg_temp.materialize(6,pg_temp.biz_b(),pg_temp.b1(),13,'other');

-- Callers with access, at several page sizes.
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a1(),n),'same 7','A1, full rights, pages of '||n) from unnest(array[1,2,3,6,7,8,1000]) n;
select is(pg_temp.same(i,pg_temp.biz_a(),pg_temp.a1()),'same 7','A1, actor '||i||' with catalog rights at the venue') from unnest(array[2,3,4]) i;
select is(pg_temp.same(5,pg_temp.biz_a(),pg_temp.a1()),'same 7','A1, a business-wide grant');
select is(pg_temp.same(5,pg_temp.biz_a(),pg_temp.a2()),'same 2','A2, a business-wide grant');
select is(pg_temp.same(6,pg_temp.biz_b(),pg_temp.b1()),'same 2','B1, its own person');

-- Callers without it: an empty page, no count, never an error.
select is(pg_temp.same(6,pg_temp.biz_a(),pg_temp.a1()),'same 0','another restaurant''s person sees nothing at A1');
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a2()),'same 0','a venue grant shows nothing at the business''s other venue');
select is(pg_temp.same(1,pg_temp.biz_b(),pg_temp.b1()),'same 0','A1''s person sees nothing at another restaurant');
select is(pg_temp.same(5,pg_temp.biz_b(),pg_temp.a1()),'same 0','a venue named under the wrong business shows nothing');
select is(pg_temp.same(1,'f1544000-0000-4000-8000-000000000001',pg_temp.a1()),'same 0','a private collection named with a venue shows nothing');
select is(pg_temp.same(0,pg_temp.biz_a(),pg_temp.a1()),'same 0','a signed-in person with no rights at all');
select is(pg_temp.same(-1,pg_temp.biz_a(),pg_temp.a1()),'same 0','a call with no person in it');
select throws_ok(format('select pg_temp.live(1,%L,%L,null,%s,%s)',pg_temp.biz_a(),pg_temp.a1(),lim,cnt),'22023','STOCK_LIVE_BOTTLES_INPUT_INVALID',
 'refuses a page of '||lim||' and a count to '||cnt) from (values ('0','1'),('1001','1'),('null','1'),('1','-1'),('1','100001')) v(lim,cnt);
select throws_ok($q$select pg_temp.live(1,'f1544000-0000-4000-8000-000000000001',null,null,1,null)$q$,'22023','STOCK_LIVE_BOTTLES_INPUT_INVALID',
 'a private collection has no venue: not read here');

-- The bounded count.
select is(pg_temp.live(1,pg_temp.biz_a(),pg_temp.a1(),null,1,n)->>'count',least(n+1,7)::text,'count to '||n) from unnest(array[0,3,6,7,50]) n;
select is(pg_temp.live(1,pg_temp.biz_a(),pg_temp.a1(),null,1,null)->'count','null'::jsonb,'no count unless asked');

-- A bottle in a room that is then switched off is hidden, by itself or as whole pages, and the pages go on past it.
select public.pilot_commit_venue_place(pg_temp.biz_a(),pg_temp.a1(),pg_temp.uid('f1868000',30),jsonb_build_object('version',1,'kind','create',
 'placeId','f1869000-0000-4000-8000-000000000001','parentId',(select c.id from public.custody_locations c where c.venue_id=pg_temp.a1() and c.kind='venue' and c.parent_location_id is null),
 'placeKind','room','name','Synthetic room')) from (select pg_temp.as_actor(1)) a;
create function pg_temp.to_room(n integer,bottle uuid) returns void language plpgsql as $$
begin
 perform pg_temp.as_actor(1);
 perform public.pilot_commit_venue_place(pg_temp.biz_a(),pg_temp.a1(),pg_temp.uid('f1868000',n),(select jsonb_build_object('version',1,'kind','move',
  'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId',s.package_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
  'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,
  'sourcePlaceId',s.custody_location_id,'destinationPlaceId','f1869000-0000-4000-8000-000000000001','reason','Synthetic move',
  'confirmsSameBottlePresent',true) from public.pilot_stock_bottles s where s.bottle_id=bottle));
end $$;
-- The four lowest sealed bottles, so pages of one and two are empty before the end.
create temporary table s6_low as select bottle_id,row_number() over (order by bottle_id)::integer as n from public.pilot_stock_bottles
 where venue_id=pg_temp.a1() and status='sealed' order by bottle_id limit 4;
select pg_temp.to_room(30+n,bottle_id) from s6_low order by n;
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a1()),'same 7','bottles at two active places');
reset role;
update public.custody_locations set active=false where id='f1869000-0000-4000-8000-000000000001';
set local role authenticated;
select is(pg_temp.same(i,pg_temp.biz_a(),pg_temp.a1(),n),'same 3','a room switched off, actor '||i||', pages of '||n)
 from unnest(array[1,5]) i,unnest(array[1,2,3,100]) n;
select is(pg_temp.live(1,pg_temp.biz_a(),pg_temp.a1(),null,1,1000)->>'count','3','a room switched off: its bottles are not counted');
select ok(exists(select 1 from (select null::uuid as after union all select bottle_id from s6_low) p
 where jsonb_array_length(pg_temp.live(1,pg_temp.biz_a(),pg_temp.a1(),p.after,1,null)->'rows')=0
  and pg_temp.live(1,pg_temp.biz_a(),pg_temp.a1(),p.after,1,null)->>'next' is not null),'an empty page can have more after it');
reset role;
update public.custody_locations set active=true where id='f1869000-0000-4000-8000-000000000001';

-- Rows no command can write: a place, then a receipt, that belongs to the business's other venue. Triggers off, for the
-- fixture only. The view judges each by its own venue, so a venue grant loses the bottles and a business-wide one keeps them.
set local session_replication_role=replica;
update public.custody_locations set venue_id=pg_temp.a2() where id='f1869000-0000-4000-8000-000000000001';
set local role authenticated;
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a1()),'same 3','a place of another venue is judged by its own venue: venue grant');
select is(pg_temp.same(5,pg_temp.biz_a(),pg_temp.a1()),'same 7','a place of another venue is judged by its own venue: business-wide grant');
reset role;
update public.custody_locations set venue_id=pg_temp.a1() where id='f1869000-0000-4000-8000-000000000001';
create temporary table s6_receipt as select r.id from public.receipts r join public.receipt_lines rl on rl.receipt_id=r.id
 join public.receipt_line_dispositions d on d.receipt_line_id=rl.id join public.stock_lots l on l.origin_disposition_id=d.id
 where l.id=(select id from s6_ids where name='two');
update public.receipts set venue_id=pg_temp.a2() where id in (select id from s6_receipt);
set local role authenticated;
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a1()),'same 4','a receipt of another venue is judged by its own venue: venue grant');
select is(pg_temp.same(5,pg_temp.biz_a(),pg_temp.a1()),'same 7','a receipt of another venue is judged by its own venue: business-wide grant');
reset role;
update public.receipts set venue_id=null where id in (select id from s6_receipt);
set local role authenticated;
select is(pg_temp.same(1,pg_temp.biz_a(),pg_temp.a1()),'same 4','a receipt with no venue: venue grant');
select is(pg_temp.same(5,pg_temp.biz_a(),pg_temp.a1()),'same 7','a receipt with no venue: business-wide grant');
reset role;
update public.receipts set venue_id=pg_temp.a1() where id in (select id from s6_receipt);
set local session_replication_role=origin;

-- Rights taken away. Each change is undone before the next, so each is tested alone.
create function pg_temp.without(change text,i integer) returns text language plpgsql as $$
declare v_result text;
begin
 execute change;
 perform set_config('role','authenticated',true);
 v_result:=pg_temp.same(i,pg_temp.biz_a(),pg_temp.a1());
 raise exception using errcode='P0001',message='S6_UNWIND',detail=v_result;
exception when sqlstate 'P0001' then
 get stacked diagnostics v_result = pg_exception_detail;
 if sqlerrm <> 'S6_UNWIND' then raise; end if;
 return v_result;
end $$;
select is(pg_temp.without('select 1',i),'same 7','actor '||i||' before any change') from unnest(array[4,5]) i;
select is(pg_temp.without($q$update public.scope_grants set can_view_catalog=false where id='f1536000-0000-4000-8000-000000000004'$q$,4),'same 0','a grant without the catalog right');
select is(pg_temp.without($q$update public.scope_grants set revoked_at=now(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1536000-0000-4000-8000-000000000004'$q$,4),'same 0','a withdrawn venue grant');
select is(pg_temp.without($q$update public.scope_grants set revoked_at=now(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1866000-0000-4000-8000-000000000005'$q$,5),'same 0','a withdrawn business-wide grant');
select is(pg_temp.without($q$update public.actors set disabled_at=now() where id='f1532000-0000-4000-8000-000000000004'$q$,4),'same 0','a disabled person');
select is(pg_temp.without($q$update public.venues set archived_at=now() where id='f1535000-0000-4000-8000-000000000001'$q$,i),'same 0','an archived venue, actor '||i) from unnest(array[4,5]) i;
select is(pg_temp.without($q$update public.tenants set archived_at=now() where id='f1534000-0000-4000-8000-000000000001'$q$,i),'same 0','an archived business, actor '||i) from unnest(array[4,5]) i;
select is(pg_temp.without($q$update public.venues set archived_at=now() where id='f1535000-0000-4000-8000-000000000002'$q$,5),'same 7','the business''s other venue archived: A1 still reads');

-- Access lost between two pages: the next page is empty and ends the list, as the view's next page is.
create temporary table s6_page as select pg_temp.live(4,pg_temp.biz_a(),pg_temp.a1(),null,2,1000) as first;
select is((select jsonb_array_length(first->'rows')||' '||(first->>'count')||' '||(first->>'next' is not null)::text from s6_page),'2 7 true','page one, with access');
update public.scope_grants set revoked_at=now(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1536000-0000-4000-8000-000000000004';
grant select on s6_page to authenticated;
set local role authenticated;
select is(pg_temp.live(4,pg_temp.biz_a(),pg_temp.a1(),(select (first->>'next')::uuid from s6_page),2,null),
 '{"rows":[],"next":null,"count":null}'::jsonb,'page two, after the grant is withdrawn: nothing, and no more to come');
select is((select count(*)::integer from public.pilot_stock_bottles where venue_id=pg_temp.a1()),0,'the view agrees');
reset role;
select * from finish();
