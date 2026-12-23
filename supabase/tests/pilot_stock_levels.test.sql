-- 0183 stock levels. Run as postgres against the bootstrapped candidate; rollback-only, synthetic rows only.
-- Single-session behaviour: who reads and who writes by role, set, change and clear, stale saves, request-key replay,
-- the venue's list, history, row security, grants, and that no stock, cost or ledger row changes. Two saves at once need two
-- sessions: 0183-concurrency holds those schedules, and stock-levels-live.test.ts runs them through the API.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

-- From the fixture: business 1 with venues 1 and 2, business 2 with venue 3; packages 1 to 3 are listed at venue 1 only.
-- Person 1 works at venue 1 with costs but cannot arrange places. Added: 5 owns business 1; at venue 1, 6 is manager,
-- 7 receiver, 8 server; 9 owns business 2; 10 owned business 1 and is turned off; 11 is manager at venue 2 and server
-- at venue 1; 12 holds a grant made before roles existed that can see wines and arrange places, nothing else. 13 can
-- arrange places but not see wines. 14 has both permissions in two grants: one for the business, one for venue 1.
-- 15 and 16 own business 1; the sign-in account of 15 is deleted and that of 16 is anonymous.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'authenticated','authenticated',
 'stock-levels-'||i||'@example.test','{}','{"restaurant_name":"Synthetic levels legacy"}',now(),now() from generate_series(6,16) i;
insert into public.actors(id,auth_user_id)
select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(6,16) i;
create function pg_temp.k(i integer) returns uuid language sql immutable as $$ select ('f1841000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.person(i integer) returns uuid language sql immutable as $$ select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.business(i integer) returns uuid language sql immutable as $$ select ('f1534000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.venue(i integer) returns uuid language sql immutable as $$ select ('f1535000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.package(i integer) returns uuid language sql immutable as $$ select ('f1537300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.save(p_key integer,p_venue integer,p_package integer,p_version bigint,p_min integer) returns jsonb language sql as $$
 select public.pilot_save_stock_level(pg_temp.k(p_key),pg_temp.business(1),pg_temp.venue(p_venue),pg_temp.package(p_package),p_version,p_min) $$;
create function pg_temp.seen(p_venue integer,p_package integer default null) returns jsonb language sql as $$
 select public.pilot_read_stock_levels(pg_temp.business(1),pg_temp.venue(p_venue),pg_temp.package(p_package)) $$;
-- What a venue's whole list of levels says: package number, level, version.
create function pg_temp.levels(p_venue integer) returns text language sql as $$
 select coalesce(string_agg(right(l->>'packageId',1)||':'||(l->>'minPackages')||':v'||(l->>'levelVersion'),' ' order by l->>'packageId'),'')
 from jsonb_array_elements(pg_temp.seen(p_venue)->'levels') l $$;
create function pg_temp.only_reads(i integer,who text) returns setof text language plpgsql as $f$
begin
 perform pg_temp.as_user(i);
 return next throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','STOCK_LEVEL_DENIED',who||' cannot set a level');
 return next throws_ok($$select pg_temp.save(2,1,1,3,null)$$,'42501','STOCK_LEVEL_DENIED',who||' cannot clear one');
 return next is(pg_temp.seen(1)->>'canEdit','false',who||' is not told they can');
 return next is(pg_temp.levels(1),'1:6:v3',who||' reads the level');
end $f$;
select setup_internal.insert_grant(pg_temp.person(5),pg_temp.business(1),null,'owner',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(6),pg_temp.business(1),pg_temp.venue(1),'manager',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(7),pg_temp.business(1),pg_temp.venue(1),'receiver',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(8),pg_temp.business(1),pg_temp.venue(1),'server',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(9),pg_temp.business(2),null,'owner',pg_temp.person(9));
select setup_internal.insert_grant(pg_temp.person(10),pg_temp.business(1),null,'owner',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(11),pg_temp.business(1),pg_temp.venue(2),'manager',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(11),pg_temp.business(1),pg_temp.venue(1),'server',pg_temp.person(5));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_manage_places,granted_by_actor_id)
values(pg_temp.person(12),pg_temp.business(1),'business','venue',pg_temp.venue(1),'staff',true,true,pg_temp.person(5)),
 (pg_temp.person(13),pg_temp.business(1),'business','venue',pg_temp.venue(1),'staff',false,true,pg_temp.person(5)),
 (pg_temp.person(14),pg_temp.business(1),'business','business_all',null,'staff',true,false,pg_temp.person(5)),
 (pg_temp.person(14),pg_temp.business(1),'business','venue',pg_temp.venue(1),'staff',false,true,pg_temp.person(5));
-- Person 5 owns business 2 as well, so one request key can be tried against both.
select setup_internal.insert_grant(pg_temp.person(5),pg_temp.business(2),null,'owner',pg_temp.person(9));
select setup_internal.insert_grant(pg_temp.person(15),pg_temp.business(1),null,'owner',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(16),pg_temp.business(1),null,'owner',pg_temp.person(5));
update auth.users set deleted_at=now() where id='f1531000-0000-4000-8000-000000000015';
update auth.users set is_anonymous=true where id='f1531000-0000-4000-8000-000000000016';
update public.actors set disabled_at=now() where id=pg_temp.person(10);
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
values(pg_temp.k(901),pg_temp.package(1),pg_temp.business(1),pg_temp.venue(2),'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000001');

-- A delivery with a cost and its tracked bottles, so an unwanted write to stock would show. Only the rows of
-- the fixture's two businesses are compared: other sessions use the same stack.
create function pg_temp.ledger() returns text language plpgsql stable security definer as $f$
declare t text;one text;every text:='';
begin
 foreach t in array array['stock_operations','receipts','receipt_lines','receipt_line_dispositions','receipt_money_components','stock_lots',
  'stock_accounts','stock_movements','stock_postings','stock_balances','stock_conversions','stock_adjustments','physical_bottles','physical_stock_events'] loop
  execute format('select count(*)||'':''||md5(coalesce(string_agg(x::text,'','' order by x::text),'''')) from public.%I x where %s',t,
   case t when 'stock_adjustments' then 'true'
    when 'stock_conversions' then 'x.movement_id in(select m.id from public.stock_movements m where m.owner_tenant_id=any($1))'
    else 'x.owner_tenant_id=any($1)' end) into one using array[pg_temp.business(1),pg_temp.business(2)];
  every:=every||t||'='||one||' ';
 end loop;
 return every;
end $f$;
create temporary table before_levels(state text not null);
create temporary table delivered(receipt_id uuid not null);
grant select on before_levels to authenticated;
grant select,insert on delivered to authenticated;
set local role authenticated;
select pg_temp.as_user(1);
insert into delivered select (public.pilot_commit_receipt(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(801),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic levels delivery','approval_id','f1537400-0000-4000-8000-000000000001','package_id',pg_temp.package(1),'package_count','3',
 'cost',jsonb_build_object('cost_minor','1200','currency','USD')))->>'receipt_id')::uuid;
select ok(public.pilot_materialize_bottles(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(802),jsonb_build_object('version',1,'lotId',
 (select c.lot_id from public.stock_cellar c join delivered d on d.receipt_id=c.receipt_id))) is not null,'a delivery is in stock, bottle by bottle');
reset role;
insert into before_levels select pg_temp.ledger();
select matches((select state from before_levels),'receipt_money_components=[1-9].*stock_balances=[1-9].*physical_bottles=3:','the stock compared below has a cost, a balance and bottles');

-- No level is a real state: no number, at version 0, and reading makes no row.
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.seen(1,3),jsonb_build_object('version',1,'businessId',pg_temp.business(1),'venueId',pg_temp.venue(1),'canEdit',true,
 'levels',jsonb_build_array(jsonb_build_object('packageId',pg_temp.package(3),'producerName','Synthetic producer','wineName','Synthetic wine',
  'vintageKind','year','vintageYear',2020,'packageKind','bottle','volumeMl',1500,'minPackages',null,'levelVersion',0))),'a listed wine without a level');
select is(pg_temp.seen(1)->'levels','[]'::jsonb,'the venue''s list of levels leaves it out');
select is((select count(*)::integer from public.pilot_stock_levels),0,'reading creates no row');

-- Who may set, by role.
select is(pg_temp.save(1,1,1,0,6),jsonb_build_object('version',1,'kind','stock_level','businessId',pg_temp.business(1),'venueId',pg_temp.venue(1),
 'packageId',pg_temp.package(1),'levelVersion',1,'minPackages',6,'outcome','saved','replayed',false),'the owner sets a level');
select pg_temp.as_user(6);
select is(pg_temp.save(1,1,1,1,8)->>'levelVersion','2','the manager changes it; another person''s request key is their own');
select is(pg_temp.seen(1)->>'canEdit','true','and is told they can');
select pg_temp.as_user(12);
select is(pg_temp.save(1,1,1,2,6)->>'levelVersion','3','the permission decides, not the name of the grant');
select pg_temp.only_reads(1,'a member with costs who cannot arrange places');
select pg_temp.only_reads(4,'a member who only reads');
select pg_temp.only_reads(7,'the receiver');
select pg_temp.only_reads(8,'the server');
select pg_temp.only_reads(11,'a server here who is manager at another venue');
select pg_temp.only_reads(14,'someone whose two permissions sit in two grants');
select pg_temp.as_user(13);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','STOCK_LEVEL_DENIED','someone who arranges places but cannot see wines cannot set a level');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','nor read');
select pg_temp.as_user(15);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','SETUP_AUTH_REQUIRED','a deleted sign-in account cannot set a level');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','nor read: 0182 turned its actor off');
select pg_temp.as_user(16);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','SETUP_AUTH_REQUIRED','an anonymous one cannot either');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','nor read');
select pg_temp.as_user(6);
select throws_ok($$select pg_temp.save(2,2,1,0,9)$$,'42501','STOCK_LEVEL_DENIED','the manager of one venue cannot set a level at another');
select throws_ok($$select pg_temp.seen(2)$$,'42501','STOCK_LEVEL_DENIED','nor read there');
select pg_temp.as_user(9);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','STOCK_LEVEL_DENIED','another business cannot set a level');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','nor read');
select throws_ok($$select public.pilot_save_stock_level(pg_temp.k(2),pg_temp.business(2),pg_temp.venue(1),pg_temp.package(1),3,9)$$,
 '42501','STOCK_LEVEL_DENIED','an owner cannot name a venue of another business as its own');
select throws_ok($$select public.pilot_read_stock_levels(pg_temp.business(2),pg_temp.venue(1),null)$$,'42501','STOCK_LEVEL_DENIED','nor read it that way');
select pg_temp.as_user(10);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','SETUP_ACTOR_DISABLED','an owner who is turned off cannot set a level');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','nor read');
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select pg_temp.save(2,1,1,3,9)$$,'42501','SETUP_AUTH_REQUIRED','no session cannot set a level');
select throws_ok($$select pg_temp.seen(1)$$,'42501','STOCK_LEVEL_DENIED','no session cannot read');

-- Values.
select pg_temp.as_user(5);
select throws_ok(format('select pg_temp.save(3,1,1,3,%s)',v),'22023','SETUP_REQUEST_INVALID',v||' is refused') from unnest(array[0,-1,10000]) v;
select throws_ok($$select pg_temp.save(3,1,1,-1,5)$$,'22023','SETUP_REQUEST_INVALID','a negative version is refused');
select throws_ok($$select pg_temp.save(3,1,1,null,5)$$,'22023','SETUP_REQUEST_INVALID','a missing version is refused');
select throws_ok($$select pg_temp.save(null,1,1,3,5)$$,'22023','SETUP_REQUEST_INVALID','a missing request key is refused');
select throws_ok($$select pg_temp.save(3,1,null,3,5)$$,'22023','SETUP_REQUEST_INVALID','a missing wine is refused');

-- Stale saves, replay, unchanged, clear.
select throws_ok($$select pg_temp.save(4,1,1,2,9)$$,'PT409','STOCK_LEVEL_STALE','a save from an older version is refused');
select throws_ok($$select pg_temp.save(4,1,1,4,9)$$,'PT409','STOCK_LEVEL_STALE','a save from a version that does not exist is refused');
select throws_ok($$select pg_temp.save(4,1,1,2,6)$$,'PT409','STOCK_LEVEL_STALE','even when it would change nothing');
select is(pg_temp.levels(1),'1:6:v3','a refused save changes nothing');
select is(pg_temp.save(1,1,1,0,6),jsonb_build_object('version',1,'kind','stock_level','businessId',pg_temp.business(1),'venueId',pg_temp.venue(1),
 'packageId',pg_temp.package(1),'levelVersion',1,'minPackages',6,'outcome','saved','replayed',true),'the same request again gives the stored answer');
select is(pg_temp.levels(1),'1:6:v3','and saves nothing twice');
select throws_ok(format('select public.pilot_save_stock_level(pg_temp.k(1),pg_temp.business(1),pg_temp.venue(%s),pg_temp.package(%s),%s,%s)',v,p,n,m),
 '23505','SETUP_KEY_CONFLICT','a used key with '||w||' is refused')
from (values(1,1,0,'7','another number'),(1,1,0,'null','no number'),(1,1,3,'6','another version'),(1,2,0,'6','another wine'),(2,1,0,'6','another venue')) x(v,p,n,m,w);
select throws_ok($$select public.pilot_save_stock_level(pg_temp.k(1),pg_temp.business(2),pg_temp.venue(3),pg_temp.package(1),0,6)$$,'23505','SETUP_KEY_CONFLICT','a used key with another business is refused');
select is(pg_temp.levels(1)||'|'||pg_temp.levels(2),'1:6:v3|','and changes nothing');
select is(pg_temp.save(5,1,1,3,6)-'replayed',jsonb_build_object('version',1,'kind','stock_level','businessId',pg_temp.business(1),'venueId',pg_temp.venue(1),
 'packageId',pg_temp.package(1),'levelVersion',3,'minPackages',6,'outcome','unchanged'),'the stored number again is unchanged and keeps the version');
select is(pg_temp.save(5,1,1,3,6)-'packageId'-'businessId'-'venueId',
 '{"version":1,"kind":"stock_level","levelVersion":3,"minPackages":6,"outcome":"unchanged","replayed":true}'::jsonb,'and that answer is stored too');
select is(pg_temp.save(6,1,1,3,null)->>'levelVersion','4','no number clears the level');
select is(pg_temp.seen(1)->'levels','[]'::jsonb,'a cleared wine is not in the venue''s list');
select is((pg_temp.seen(1,1)#>'{levels,0}')-'{producerName,wineName,vintageKind,vintageYear,packageKind,volumeMl}'::text[],
 jsonb_build_object('packageId',pg_temp.package(1),'minPackages',null,'levelVersion',4),'asked for by itself it has no number, and its version is still known');
select is((select row(min_packages,version)::text from public.pilot_stock_levels where venue_id=pg_temp.venue(1) and package_id=pg_temp.package(1)),'(,4)','the row is kept without a number');
select is(pg_temp.ledger(),(select state from before_levels),'setting, changing, clearing, replaying and refusing touched no stock, cost or ledger row');
reset role;
select throws_ok($down$do $$begin
 if exists(select 1 from public.pilot_stock_levels) or exists(select 1 from public.pilot_stock_level_changes) then
 raise exception using errcode='55000',message='STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS','the way back is closed while only a cleared level is left');
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(7,1,1,0,5)$$,'PT409','STOCK_LEVEL_STALE','a form opened before the first level cannot set one after the clear');
select is(pg_temp.save(8,1,1,4,2)->>'levelVersion','5','a new level counts on');
select is(pg_temp.save(9,1,2,0,null)->>'outcome','unchanged','clearing where there is no level changes nothing');
select is((select count(*)::integer from public.pilot_stock_levels where package_id=pg_temp.package(2)),0,'and makes no row');

-- Two venues of one business: each keeps its own level for the same wine.
select is(pg_temp.save(10,2,1,0,12)->>'levelVersion','1','the other venue starts at its own version');
select is(pg_temp.levels(1)||' | '||pg_temp.levels(2),'1:2:v5 | 1:12:v1','neither venue shows the other''s level');

-- The venue's list.
select throws_ok($$select pg_temp.save(11,2,2,0,5)$$,'55000','STOCK_LEVEL_NOT_LISTED','a wine listed only at another venue is refused');
select throws_ok($$select pg_temp.save(11,1,99,0,5)$$,'55000','STOCK_LEVEL_NOT_LISTED','a wine that does not exist is refused the same way');
select is(pg_temp.seen(2,2)->'levels','[]'::jsonb,'and reads as nothing');
reset role;
update public.pilot_catalog_approvals set withdrawn_at=now(),withdrawn_by='f1531000-0000-4000-8000-000000000001' where id=pg_temp.k(901);
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.levels(2),'','a wine taken off the list is left out');
select throws_ok($$select pg_temp.save(12,2,1,1,null)$$,'55000','STOCK_LEVEL_NOT_LISTED','and cannot be cleared until it is listed again');
reset role;
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by,effective_from)
values(pg_temp.k(902),pg_temp.package(1),pg_temp.business(1),pg_temp.venue(2),'synthetic','Synthetic later approval','f1531000-0000-4000-8000-000000000001',current_date+1);
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.levels(2),'','a listing that starts tomorrow does not count today');
reset role;
update public.pilot_catalog_approvals set withdrawn_at=now(),withdrawn_by='f1531000-0000-4000-8000-000000000001' where id=pg_temp.k(902);
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by,effective_from,effective_to)
values(pg_temp.k(904),pg_temp.package(1),pg_temp.business(1),pg_temp.venue(2),'synthetic','Synthetic approval that ended','f1531000-0000-4000-8000-000000000001',current_date-9,current_date-1);
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.levels(2),'','a listing that ended yesterday does not count today');
select throws_ok($$select pg_temp.save(12,2,1,1,3)$$,'55000','STOCK_LEVEL_NOT_LISTED','and its wine cannot be given a level');
reset role;
update public.pilot_catalog_approvals set withdrawn_at=now(),withdrawn_by='f1531000-0000-4000-8000-000000000001' where id=pg_temp.k(904);
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by,effective_from,effective_to)
values(pg_temp.k(903),pg_temp.package(1),pg_temp.business(1),pg_temp.venue(2),'synthetic','Synthetic approval for today','f1531000-0000-4000-8000-000000000001',current_date,current_date);
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.levels(2),'1:12:v1','a wine listed again has its level back');

-- History: one line for each change, in order, with who made it.
reset role;
select results_eq($$select version,min_packages_before,min_packages_after,changed_by_actor_id from public.pilot_stock_level_changes
 where venue_id=pg_temp.venue(1) and package_id=pg_temp.package(1) order by version$$,
 $$values (1::bigint,null::integer,6,pg_temp.person(5)),(2,6,8,pg_temp.person(6)),(3,8,6,pg_temp.person(12)),(4,6,null,pg_temp.person(5)),(5,null,2,pg_temp.person(5))$$,
 'the history holds every change and no unchanged save');
select is((select set_by_actor_id from public.pilot_stock_levels where venue_id=pg_temp.venue(1) and package_id=pg_temp.package(1)),pg_temp.person(5),'the row names who set it');
select throws_ok($$update public.pilot_stock_level_changes set min_packages_after=1$$,'23514','STOCK_HISTORY_IMMUTABLE','history cannot be edited');
select throws_ok($$delete from public.pilot_stock_level_changes$$,'23514','STOCK_HISTORY_IMMUTABLE','nor deleted');
select throws_ok($$truncate public.pilot_stock_level_changes$$,'23514','STOCK_HISTORY_IMMUTABLE','nor emptied');
select throws_ok(format('insert into public.pilot_stock_level_changes values(pg_temp.venue(1),pg_temp.package(1),99,%s,%s,now(),pg_temp.person(5))',b,a),
 '23514',null,'history holds no number outside 1 to 9999: '||b||' to '||a) from (values('0','5'),('10000','5'),('5','0'),('5','10000')) x(b,a);

-- An archived venue is closed to both.
update public.venues set archived_at=now() where id=pg_temp.venue(2);
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(13,2,1,1,3)$$,'42501','STOCK_LEVEL_DENIED','an archived venue cannot be changed');
select throws_ok($$select pg_temp.seen(2)$$,'42501','STOCK_LEVEL_DENIED','nor read');

-- Row security and grants.
select is((select array_agg(venue_id) from public.pilot_stock_levels),array[pg_temp.venue(1)],'the owner sees rows of the open venue');
select pg_temp.as_user(8);
select is((select array_agg(venue_id) from public.pilot_stock_levels),array[pg_temp.venue(1)],'a server sees rows of their venue');
select pg_temp.as_user(9);
select is((select count(*)::integer from public.pilot_stock_levels),0,'another business sees no row');
select pg_temp.as_user(5);
select throws_ok($$update public.pilot_stock_levels set min_packages=1$$,'42501',null,'an owner cannot update the table directly');
select throws_ok($$insert into public.pilot_stock_levels(venue_id,package_id,owner_tenant_id,min_packages,version,updated_at,set_by_actor_id)
 values(pg_temp.venue(1),pg_temp.package(2),pg_temp.business(1),1,1,now(),pg_temp.person(5))$$,'42501',null,'nor insert');
select throws_ok($$delete from public.pilot_stock_levels$$,'42501',null,'nor delete');
reset role;
select ok((select relrowsecurity from pg_class where oid=t::regclass),t||' has row security on')
from unnest(array['public.pilot_stock_levels','public.pilot_stock_level_changes','public.pilot_stock_level_requests']) t;
select ok(not has_table_privilege(r,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),r||' has no access to '||t) from unnest(array['anon','service_role']) r,
 unnest(array['public.pilot_stock_levels','public.pilot_stock_level_changes','public.pilot_stock_level_requests']) t;
select ok(not has_table_privilege('authenticated','public.pilot_stock_levels','INSERT,UPDATE,DELETE,TRUNCATE'),'signed-in people have no direct write');
select ok(not has_table_privilege('authenticated',t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),'signed-in people have no access to '||t)
from unnest(array['public.pilot_stock_level_changes','public.pilot_stock_level_requests']) t;
select ok(has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE') and not has_function_privilege('service_role',f,'EXECUTE'),
 f||' is for signed-in people only') from unnest(array['public.pilot_read_stock_levels(uuid,uuid,uuid)','public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer)']) f;
select ok(not has_function_privilege(r,f,'EXECUTE'),r||' cannot call '||f) from unnest(array['anon','authenticated','service_role']) r,
 unnest(array['setup_internal.may_set_stock_level(uuid,uuid,uuid)','setup_internal.package_listed(uuid,uuid,uuid)']) f;
select ok((select p.prosecdef and p.proconfig=array['search_path=""'] from pg_proc p where p.oid=f::regprocedure),f||' runs as its owner with an empty search path')
from unnest(array['public.pilot_read_stock_levels(uuid,uuid,uuid)','public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer)',
 'setup_internal.may_set_stock_level(uuid,uuid,uuid)','setup_internal.package_listed(uuid,uuid,uuid)']) f;
select throws_ok($$insert into public.pilot_stock_levels(venue_id,package_id,owner_tenant_id,min_packages,version,updated_at,set_by_actor_id)
 values(pg_temp.venue(3),pg_temp.package(2),pg_temp.business(1),1,1,now(),pg_temp.person(5))$$,'23503',null,'a row cannot join a venue to another business');
select ok(pg_get_functiondef('public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer)'::regprocedure)
 ~ 'serialize_caller\(\);.*grant_membership_gate\(false\);.*for no key update of t;.*package_listed.*for update;.*STOCK_LEVEL_STALE','the business is locked before the list and the version are read');

-- The down file refuses while levels exist.
select throws_ok($down$do $$begin
 if exists(select 1 from public.pilot_stock_levels) or exists(select 1 from public.pilot_stock_level_changes) then
 raise exception using errcode='55000',message='STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS','the way back is closed while a wine has a level');
select lives_ok('set constraints all immediate','every deferred check passes');
select * from finish();
