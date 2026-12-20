-- 0174 agent stock summary. Run as postgres against the bootstrapped candidate; rollback-only.
-- Actors (fixtures/0153 and 0154): 1 receives and serves at venue A1; 4 only views the catalog at A1. This file adds a
-- business-wide grant in business A for actor 5 (venues A1 and A2) and a sixth actor who receives at venue B1 of
-- business B. Stock is made through the real receipt, materialize and service commands.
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
create temporary table s5_ids(name text primary key,id uuid not null);
grant all on s5_ids to authenticated;

-- Actor 6 (business B) and the grants and approvals the other venues need.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values('f1531000-0000-4000-8000-000000000006','authenticated','authenticated','stock-6@example.test','{}',
 '{"restaurant_name":"Synthetic stock legacy"}',now(),now());
insert into public.actors(id,auth_user_id) values('f1532000-0000-4000-8000-000000000006','f1531000-0000-4000-8000-000000000006');
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,
 can_view_catalog,view_cost,can_receive,can_correct,enter_cost,can_service,granted_by_actor_id) values
 ('f1746000-0000-4000-8000-000000000005','f1532000-0000-4000-8000-000000000005',pg_temp.biz_a(),'business','business_all',null,'staff',
  true,false,true,false,false,true,'f1532000-0000-4000-8000-000000000001'),
 ('f1746000-0000-4000-8000-000000000006','f1532000-0000-4000-8000-000000000006',pg_temp.biz_b(),'business','venue',pg_temp.b1(),'staff',
  true,false,true,false,false,true,'f1532000-0000-4000-8000-000000000006');
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by) values
 ('f1747400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',pg_temp.biz_a(),pg_temp.a2(),'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000001'),
 ('f1747400-0000-4000-8000-000000000003','f1537300-0000-4000-8000-000000000001',pg_temp.biz_b(),pg_temp.b1(),'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000006');

-- Receives n packages as actor i and names the lot.
create function pg_temp.receive(i integer,tenant uuid,venue uuid,n integer,approval uuid,package uuid,packages integer,lot_name text)
returns void language plpgsql as $$
declare v_result jsonb;
begin
 perform pg_temp.as_actor(i);
 v_result:=public.pilot_commit_receipt(tenant,venue,pg_temp.uid('f1748000',n),jsonb_build_object('version',1,'kind','receive',
  'source_ref','Synthetic summary fixture','approval_id',approval,'package_id',package,'package_count',packages::text,'cost',null));
 insert into s5_ids select lot_name,lot_id from public.stock_cellar where receipt_id=(v_result->>'receipt_id')::uuid;
end $$;
-- Materializes the lot's bottles as actor i and names them <lot>-1, <lot>-2, ...
create function pg_temp.materialize(i integer,tenant uuid,venue uuid,n integer,lot_name text) returns void language plpgsql as $$
declare v_result jsonb;
begin
 perform pg_temp.as_actor(i);
 v_result:=public.pilot_materialize_bottles(tenant,venue,pg_temp.uid('f1748000',n),
  jsonb_build_object('version',1,'lotId',(select id from s5_ids where name=lot_name)));
 insert into s5_ids select lot_name||'-'||t.n,t.bottle::uuid from jsonb_array_elements_text(v_result->'bottleIds') with ordinality as t(bottle,n);
end $$;
-- One service command on a named bottle as actor i, built from the bottle's current state.
create function pg_temp.service(i integer,tenant uuid,venue uuid,n integer,bottle_name text,k text,extra jsonb default '{}')
returns jsonb language plpgsql as $$
declare v_command jsonb;
begin
 perform pg_temp.as_actor(i);
 select jsonb_build_object('version',1,'operationKey',pg_temp.uid('f1748000',n),'actorId',pg_temp.uid('f1532000',i),
  'tenantId',tenant,'venueId',venue,'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,
  'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,
  'expectedStatus',s.status,'kind',k)||extra into v_command
 from public.pilot_stock_bottles s where s.bottle_id=(select id from s5_ids where name=bottle_name);
 return public.pilot_commit_physical_service(tenant,venue,pg_temp.uid('f1748000',n),v_command);
end $$;
-- The whole summary as actor i (one page of 500), and the keys or one field of its rows.
create function pg_temp.summary(i integer,tenant uuid,venue uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(i); return public.pilot_stock_summary(tenant,venue,null,500); end $$;
create function pg_temp.field(s jsonb,f text) returns text language sql immutable as $$
 select coalesce(string_agg(r->>f,',' order by r->>'key'),'') from jsonb_array_elements(s->'rows') r $$;

select ok(to_regprocedure('public.pilot_stock_summary(uuid,uuid,text,integer)') is not null,'0174 summary function exists');
select ok(not (select prosecdef from pg_proc where oid='public.pilot_stock_summary(uuid,uuid,text,integer)'::regprocedure),
 'the summary runs as the caller (security invoker): row security applies');
select ok((select proconfig from pg_proc where oid='public.pilot_stock_summary(uuid,uuid,text,integer)'::regprocedure)
 @> array['plan_cache_mode=force_custom_plan'],
 'every call is planned for its own venue: no cached generic plan');
select ok(has_function_privilege('authenticated','public.pilot_stock_summary(uuid,uuid,text,integer)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_stock_summary(uuid,uuid,text,integer)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_stock_summary(uuid,uuid,text,integer)','EXECUTE'),
 'only authenticated callers may execute the summary');
select ok(to_regclass('public.physical_bottles_summary_idx') is not null and to_regclass('public.physical_bottles_open_idx') is not null,
 'the grouped and open bottle indexes exist');

set local role authenticated;
-- Venue A1: lot one (375 ml) with three bottles: one open, one opened, poured out and closed, one sealed. Lot two (750 ml) is
-- sealed packages only. Venue A2 (actor 5): one lot of two bottles. Venue B1 (actor 6): one lot of two bottles.
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),1,'f1537400-0000-4000-8000-000000000001','f1537300-0000-4000-8000-000000000001',3,'one');
select pg_temp.materialize(1,pg_temp.biz_a(),pg_temp.a1(),2,'one');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),3,'one-1','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),4,'one-2','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),90,'one-2','pour','{"amountMl":375}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),5,'one-2','close');
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),6,'f1537400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',2,'two');
select pg_temp.receive(5,pg_temp.biz_a(),pg_temp.a2(),7,'f1747400-0000-4000-8000-000000000002','f1537300-0000-4000-8000-000000000002',2,'far');
select pg_temp.materialize(5,pg_temp.biz_a(),pg_temp.a2(),8,'far');
select pg_temp.receive(6,pg_temp.biz_b(),pg_temp.b1(),9,'f1747400-0000-4000-8000-000000000003','f1537300-0000-4000-8000-000000000001',2,'other');
select pg_temp.materialize(6,pg_temp.biz_b(),pg_temp.b1(),10,'other');

-- What the summary returns for venue A1.
select is(pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'kind'),'lot,lot,open,group,group',
 'A1: two sealed balances, one open bottle, a closed group and a sealed group, in key order');
select is((pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->>'total')::integer,5,'A1: the total counts every row');
select is((select string_agg((r->>'status')||'='||(r->>'bottles'),',' order by r->>'key')
 from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r where r->>'kind'='group'),'closed=1,sealed=1',
 'A1: the closed and the sealed bottle of lot one are counted by status');
select is((select (r->>'bottle_id')::uuid from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where r->>'kind'='open'),(select id from s5_ids where name='one-1'),'A1: the open bottle is returned by its own id');
select is((select (r->>'package_count')::integer from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where (r->>'lot_id')::uuid=(select id from s5_ids where name='two') and r->>'kind'='lot'),2,'A1: lot two holds its two sealed packages');

-- The same facts the stock reader sees (bottle view and sealed balances), under the same caller.
select is((select coalesce(string_agg(lot_id||':'||custody_location_id||':'||status||':'||n,',' order by lot_id,custody_location_id,status),'')
 from (select lot_id,custody_location_id,status,count(*) n from public.pilot_stock_bottles
  where owner_tenant_id=pg_temp.biz_a() and venue_id=pg_temp.a1() group by 1,2,3) v),
 (select coalesce(string_agg(lot||':'||loc||':'||status||':'||n,',' order by lot,loc,status),'') from (
  select r->>'lot_id' lot,r->>'custody_location_id' loc,coalesce(r->>'status','open') status,sum(coalesce((r->>'bottles')::integer,1)) n
  from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r where r->>'kind' in ('open','group')
  group by 1,2,3) s),
 'A1: the bottle rows count exactly the bottles the bottle view shows, by lot, place and status');
select is((select coalesce(string_agg(sb.lot_id||':'||c.id||':'||sb.quantity,',' order by sb.lot_id,sb.account_id),'')
 from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id join public.custody_locations c on c.id=a.custody_location_id
 where sb.owner_tenant_id=pg_temp.biz_a() and a.kind='available_sealed' and c.venue_id=pg_temp.a1()),
 (select string_agg((r->>'lot_id')||':'||(r->>'custody_location_id')||':'||(r->>'package_count'),',' order by r->>'key')
  from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r where r->>'kind'='lot'),
 'A1: the balance rows are the sealed balances the caller can read at the venue');

-- Venue scope: actor 5 sees venues A1 and A2, and the A1 summary still holds A1 rows only.
select is(pg_temp.field(pg_temp.summary(5,pg_temp.biz_a(),pg_temp.a1()),'key'),pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'key'),
 'scope: a business-wide caller gets exactly the A1 rows for A1, never another venue''s');
select is(pg_temp.field(pg_temp.summary(5,pg_temp.biz_a(),pg_temp.a2()),'kind'),'lot,group','scope: the same caller gets the A2 rows for A2');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.summary(5,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where (r->>'lot_id')::uuid=(select id from s5_ids where name='far')),'scope: the A2 lot never appears in the A1 summary');
select is((pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a2())->>'total')::integer,0,'scope: an A1-only caller gets no rows for A2');
select is(pg_temp.field(pg_temp.summary(4,pg_temp.biz_a(),pg_temp.a1()),'key'),pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'key'),
 'scope: a view-only caller at A1 reads the same summary');

-- Two tenants: business B's stock is only ever returned to business B's caller.
select is(pg_temp.field(pg_temp.summary(6,pg_temp.biz_b(),pg_temp.b1()),'kind'),'lot,group','tenants: business B''s caller reads B1');
select is((pg_temp.summary(1,pg_temp.biz_b(),pg_temp.b1())->>'total')::integer,0,'tenants: business A''s caller gets nothing for B1');
select is((pg_temp.summary(5,pg_temp.biz_b(),pg_temp.b1())->>'total')::integer,0,'tenants: a business-wide A grant gets nothing for B1');
select is((pg_temp.summary(6,pg_temp.biz_a(),pg_temp.a1())->>'total')::integer,0,'tenants: business B''s caller gets nothing for A1');
select is((pg_temp.summary(1,pg_temp.biz_a(),pg_temp.b1())->>'total')::integer,0,'tenants: a venue of another business gets nothing');
select is((pg_temp.summary(2,pg_temp.biz_b(),pg_temp.b1())->>'total')::integer,0,'tenants: another A1 caller gets nothing for B1');

-- Limits: 1 to 500, otherwise refused; a malformed cursor is refused.
select pg_temp.as_actor(1);
select throws_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),null,501)$$,'22023','STOCK_SUMMARY_INPUT_INVALID','limit 501 is refused');
select throws_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),null,0)$$,'22023','STOCK_SUMMARY_INPUT_INVALID','limit 0 is refused');
select throws_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),null,null)$$,'22023','STOCK_SUMMARY_INPUT_INVALID','a missing limit is refused');
select throws_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),null,null,10)$$,'22023','STOCK_SUMMARY_INPUT_INVALID','a missing venue is refused');
select throws_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),'9:anything',10)$$,'22023','STOCK_SUMMARY_INPUT_INVALID','a malformed cursor is refused');
select lives_ok($$select public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),null,500)$$,'limit 500 is accepted');

-- Cursor pages: every page size reads the same rows once each, in order, under one fingerprint and total.
create function pg_temp.paged(i integer,size integer) returns text language plpgsql as $$
declare v_page jsonb; v_after text; v_keys text[]:='{}'; v_prints text[]:='{}'; v_totals text[]:='{}'; v_pages integer:=0;
begin
 perform pg_temp.as_actor(i);
 loop
  v_page:=public.pilot_stock_summary(pg_temp.biz_a(),pg_temp.a1(),v_after,size);
  v_pages:=v_pages+1;
  if jsonb_array_length(v_page->'rows')>size then return 'page over limit'; end if;
  v_keys:=v_keys||array(select r->>'key' from jsonb_array_elements(v_page->'rows') r);
  v_prints:=v_prints||(v_page->>'fingerprint'); v_totals:=v_totals||(v_page->>'total');
  exit when v_page->>'next' is null;
  if v_page->>'next' is distinct from (v_page->'rows'->-1->>'key') then return 'next is not the last key'; end if;
  v_after:=v_page->>'next';
  if v_pages>50 then return 'too many pages'; end if;
 end loop;
 return concat_ws('|',v_pages,array_to_string(v_keys,','),
  (select count(distinct p) from unnest(v_prints) p),(select count(distinct t) from unnest(v_totals) t));
end $$;
select is(pg_temp.paged(1,1),concat_ws('|',5,pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'key'),1,1),
 'cursor: pages of one read all five rows once, in order, under one fingerprint and total');
select is(pg_temp.paged(1,2),concat_ws('|',3,pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'key'),1,1),
 'cursor: pages of two read the same rows in three pages');
select is(pg_temp.paged(1,5),concat_ws('|',1,pg_temp.field(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1()),'key'),1,1),
 'cursor: a page exactly the size of the result has no next cursor');
select is(pg_temp.paged(1,1),pg_temp.paged(1,1),'cursor: reading again gives the same pages');

-- A change to stock changes the fingerprint.
create temporary table s5_prints(name text primary key,print text);
grant all on s5_prints to authenticated;
insert into s5_prints values('before',pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->>'fingerprint');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),11,'one-1','pour','{"amountMl":100}');
select isnt(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->>'fingerprint',(select print from s5_prints where name='before'),
 'fingerprint: a pour changes it');
select is((select (r->>'remaining_ml')::integer from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where r->>'kind'='open'),275,'the open bottle shows what is left after the pour');

-- Active places: a place switched off hides its balances and its bottles, as the stock reader does.
reset role;
insert into s5_ids select 'place',(r->>'custody_location_id')::uuid from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r limit 1;
update public.custody_locations set active=false where id=(select id from s5_ids where name='place') and venue_id=pg_temp.a1();
set local role authenticated;
select is((select count(*)::integer from public.pilot_stock_bottles where venue_id=pg_temp.a1()),0,'inactive place: the bottle view shows none of its bottles');
select is((pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->>'total')::integer,0,'inactive place: the summary returns none of its balances or bottles');
select is(pg_temp.field(pg_temp.summary(5,pg_temp.biz_a(),pg_temp.a2()),'kind'),'lot,group','inactive place: an active place at another venue still reads');
reset role;
update public.custody_locations set active=true where id=(select id from s5_ids where name='place') and venue_id=pg_temp.a1();

-- Parity. Group counts come from the balances that the 0154 projection check ties to the bottles. After each kind of
-- change, the groups must equal the bottles themselves, counted as the owner without row security: per lot, place and
-- status, how many unretired sealed or closed bottles, and the lowest id among them.
create function pg_temp.truth(tenant uuid,venue uuid) returns text language sql as $$
 select coalesce(string_agg(lot_id||':'||custody_location_id||':'||status||'='||n||':'||first_id,',' order by lot_id,custody_location_id,status),'')
 from (select b.lot_id::text collate "C" as lot_id,b.custody_location_id::text collate "C" as custody_location_id,b.status,
  count(*) as n,min(b.id::text collate "C") as first_id
  from public.physical_bottles b join public.custody_locations c on c.id=b.custody_location_id and c.active
  where b.owner_tenant_id=tenant and b.venue_id=venue and not b.retired and b.status in ('sealed','closed')
  group by 1,2,3) t $$;
create function pg_temp.groups(s jsonb) returns text language sql immutable as $$
 select coalesce(string_agg(r->>'lot_id'||':'||(r->>'custody_location_id')||':'||(r->>'status')||'='||(r->>'bottles')||':'||(r->>'bottle_id'),','
  order by (r->>'lot_id') collate "C",(r->>'custody_location_id') collate "C",r->>'status'),'')
 from jsonb_array_elements(s->'rows') r where r->>'kind'='group' $$;
-- Called as authenticated: the summary under row security, the reference as the owner, then back to authenticated.
create function pg_temp.parity() returns boolean language plpgsql as $$
declare v_summary jsonb; v_truth text;
begin
 v_summary:=pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1());
 perform set_config('role','none',true);
 v_truth:=pg_temp.truth(pg_temp.biz_a(),pg_temp.a1());
 perform set_config('role','authenticated',true);
 return pg_temp.groups(v_summary)=v_truth and v_truth<>'';
end $$;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
set local role authenticated;
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),20,'f1537400-0000-4000-8000-000000000001','f1537300-0000-4000-8000-000000000001',6,'three');
select pg_temp.materialize(1,pg_temp.biz_a(),pg_temp.a1(),21,'three');
select ok(pg_temp.parity(),'parity: a newly made lot of six sealed bottles');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),22,'three-1','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),23,'three-1','pour','{"amountMl":100}');
select ok(pg_temp.parity(),'parity: an opened, partly poured bottle');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),24,'three-2','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),25,'three-2','pour','{"amountMl":375}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),26,'three-2','close');
select ok(pg_temp.parity(),'parity: a bottle poured out and closed (consumed)');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),27,'three-3','open','{"preservationMethod":"none"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),28,'three-3','waste','{"amountMl":375,"reason":"Synthetic spill"}');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),29,'three-3','close');
select ok(pg_temp.parity(),'parity: a bottle written off and closed (waste)');
-- A sealed bottle moves to a new room: the lot now has sealed bottles at two places.
select public.pilot_commit_venue_place(pg_temp.biz_a(),pg_temp.a1(),pg_temp.uid('f1748000',30),jsonb_build_object('version',1,'kind','create',
 'placeId','f1749000-0000-4000-8000-000000000001','parentId',(select c.id from public.custody_locations c where c.venue_id=pg_temp.a1() and c.kind='venue' and c.parent_location_id is null),
 'placeKind','room','name','Synthetic room'));
select public.pilot_commit_venue_place(pg_temp.biz_a(),pg_temp.a1(),pg_temp.uid('f1748000',31),(select jsonb_build_object('version',1,'kind','move',
 'bottleId',s.bottle_id,'lotId',s.lot_id,'packageId',s.package_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,
 'sourcePlaceId',s.custody_location_id,'destinationPlaceId','f1749000-0000-4000-8000-000000000001','reason','Synthetic move',
 'confirmsSameBottlePresent',true) from public.pilot_stock_bottles s where s.bottle_id=(select id from s5_ids where name='three-4')));
select ok(pg_temp.parity(),'parity: a sealed bottle moved to another place');
select is((select string_agg(r->>'bottles',',' order by r->>'key') from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where r->>'kind'='group' and r->>'lot_id'=(select id::text from s5_ids where name='three') and r->>'status'='sealed'),
 (select string_agg(n::text,',' order by k) from (select ('3:'||b.lot_id||':'||b.custody_location_id||':sealed') collate "C" as k,count(*) as n
  from public.physical_bottles b where b.lot_id=(select id from s5_ids where name='three') and b.status='sealed' and not b.retired group by 1) t),
 'parity: the moved lot counts its sealed bottles at each place');
select is((select count(*)::integer from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=(select id from s5_ids where name='three') and a.custody_location_id='f1749000-0000-4000-8000-000000000001'
  and a.kind='opened_packages'),0,'parity: the new room has no opened-packages balance row, and no closed group');
-- A lot whose only bottle is open: its sealed balance is zero and it has no closed bottle, so it has no group.
select pg_temp.receive(1,pg_temp.biz_a(),pg_temp.a1(),32,'f1537400-0000-4000-8000-000000000001','f1537300-0000-4000-8000-000000000001',1,'four');
select pg_temp.materialize(1,pg_temp.biz_a(),pg_temp.a1(),33,'four');
select pg_temp.service(1,pg_temp.biz_a(),pg_temp.a1(),34,'four-1','open','{"preservationMethod":"none"}');
select ok(pg_temp.parity(),'parity: a lot with a zero sealed balance and no closed bottle');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1())->'rows') r
 where r->>'kind'='group' and r->>'lot_id' in (select id::text from s5_ids where name in ('four','two'))),0,
 'parity: no group for a lot with no sealed or closed bottle, nor for a lot whose bottles were never made');
-- Called as the owner. Within the writing transaction the projection check has not run yet. A balance that disagrees with the bottles is
-- refused, never returned: a count below one where a bottle exists, a group whose balance row is missing, and a count
-- with no bottle in a lot that has some.
create function pg_temp.drift(k text) returns text language plpgsql as $$
declare v_result text;
begin
 if k='missing' then
  delete from public.stock_balances sb using public.stock_accounts a
  where a.id=sb.account_id and sb.lot_id=(select id from s5_ids where name='three') and a.kind='available_sealed'
   and a.custody_location_id='f1749000-0000-4000-8000-000000000001';
 else
 update public.stock_balances sb set quantity=case k when 'low' then 0 else sb.quantity+1 end
 from public.stock_accounts a
 where a.id=sb.account_id and sb.lot_id=(select id from s5_ids where name=case k when 'low' then 'three' else 'four' end)
  and a.kind=case k when 'low' then 'available_sealed' else 'opened_packages' end
  and a.custody_location_id<>'f1749000-0000-4000-8000-000000000001';
 end if;
 perform set_config('role','authenticated',true);
 begin
  perform pg_temp.summary(1,pg_temp.biz_a(),pg_temp.a1());
  v_result:='returned';
 exception when sqlstate '23514' then v_result:=sqlerrm;
 end;
 raise exception using errcode='P0001',message='S5_DRIFT_UNWIND',detail=v_result;
exception when sqlstate 'P0001' then
 get stacked diagnostics v_result = pg_exception_detail;
 if sqlerrm <> 'S5_DRIFT_UNWIND' then raise; end if;
 return v_result;
end $$;
reset role;
select is(pg_temp.drift('low'),'STOCK_SUMMARY_PROJECTION_DRIFT','drift: a zero balance where sealed bottles exist is refused');
select is(pg_temp.drift('missing'),'STOCK_SUMMARY_PROJECTION_DRIFT','drift: sealed bottles whose balance row is missing are refused');
select is(pg_temp.drift('high'),'STOCK_SUMMARY_PROJECTION_DRIFT','drift: a closed count with no closed bottle in a lot that has bottles is refused');
set local role authenticated;
select ok(pg_temp.parity(),'drift: each check unwinds and parity holds again');
reset role;

-- The down migration removes the function and its indexes and keeps every stock table and the bottle view.
create function pg_temp.down_leaves() returns text language plpgsql as $$
declare v_result text;
begin
 drop function public.pilot_stock_summary(uuid,uuid,text,integer);
 drop index public.physical_bottles_open_idx;
 drop index public.physical_bottles_summary_idx;
 v_result := concat_ws(',',
  to_regprocedure('public.pilot_stock_summary(uuid,uuid,text,integer)') is null,
  to_regclass('public.physical_bottles_summary_idx') is null and to_regclass('public.physical_bottles_open_idx') is null,
  to_regclass('public.pilot_stock_bottles') is not null,
  (select count(*) from public.physical_bottles where lot_id=(select id from s5_ids where name='one'))=3);
 raise exception using errcode='P0001',message='S5_DOWN_UNWIND',detail=v_result;
exception when sqlstate 'P0001' then
 get stacked diagnostics v_result = pg_exception_detail;
 if sqlerrm <> 'S5_DOWN_UNWIND' then raise; end if;
 return v_result;
end $$;
select is(pg_temp.down_leaves(),'t,t,t,t','down: removes the function and both indexes; keeps the bottles and the bottle view');
select ok(to_regprocedure('public.pilot_stock_summary(uuid,uuid,text,integer)') is not null,'down: the check unwinds and 0174 is still in place');
select * from finish();
