-- 0221: bring a cellar in from a file. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs)
-- wraps this file in BEGIN ... ROLLBACK. One transaction can't show `savedBefore` above 0: the browser journey sends a file twice.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f2211000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text end,true) $$;
-- 1 owner, 2 manager of the venue, 3 owner of another restaurant, 4 has nothing.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','cellar-'||i||'@example.test','{}','{}',now(),now(),now() from generate_series(1,4) i;
create temporary table s_place(who integer primary key,business uuid,venue uuid);
grant all on s_place to authenticated;
create function pg_temp.line(p_row integer,p_wine text,p_bottles integer,p_cost text,p_more jsonb default '{}') returns jsonb language sql immutable as $$
 select jsonb_build_object('row',p_row,'producer','Domaine Exemple','wine',p_wine,'vintageKind','year','vintageYear',2015,'volumeMl',750,'bottles',p_bottles,'costMinor',p_cost)||p_more $$;
create function pg_temp.source(p_more jsonb default '{}') returns jsonb language sql immutable as $$
 select jsonb_build_object('sha256',repeat('a',64),'name','Cellar list.xlsx','currency','USD')||p_more $$;
create function pg_temp.bring(who integer,p_lines jsonb,p_source jsonb default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);
 return public.pilot_import_cellar((select business from pg_temp.s_place where s_place.who=1),(select venue from pg_temp.s_place where s_place.who=1),coalesce(p_source,pg_temp.source()),p_lines);end $$;
create function pg_temp.file() returns jsonb language sql immutable as $$
 select jsonb_build_array(pg_temp.line(2,'Village Rouge',6,'4250'),pg_temp.line(3,'Village Blanc',0,'3900'),pg_temp.line(5,'Village Rouge',3,null),
  pg_temp.line(6,'Brut',12,'0',jsonb_build_object('vintageKind','non_vintage','volumeMl',1500)-'vintageYear')-'vintageYear') $$;

set local role authenticated;
select pg_temp.as_user(1);
insert into s_place select 1,(j->>'businessId')::uuid,(j->>'venueId')::uuid from (select public.pilot_setup_create_restaurant(gen_random_uuid(),'Import House','Cellar room','[]') j) x;
do $$ begin perform public.pilot_team_set_access((select business from s_place where who=1),(select venue from s_place where who=1),'cellar-2@example.test','manager'); end $$;
select pg_temp.as_user(3);
insert into s_place select 3,(j->>'businessId')::uuid,(j->>'venueId')::uuid from (select public.pilot_setup_create_restaurant(gen_random_uuid(),'Other House','Other room','[]') j) x;

-- Who may.
select throws_ok('select pg_temp.bring(null,pg_temp.file())','42501','SETUP_AUTH_REQUIRED','nobody signed in');
select throws_ok(format('select pg_temp.bring(%s,pg_temp.file())',who),'42501',null,what) from (values(2,'a manager'),(3,'the owner of another restaurant'),(4,'an account without a restaurant')) t(who,what);
reset role;
select is((select count(*)::integer from public.receipts where owner_tenant_id=(select business from s_place where who=1)),0,'a refused send leaves no delivery');
select is((select count(*)::integer from public.pilot_catalog_approvals where business_id=(select business from s_place where who=1)),0,'and lists no wine');
select ok(not has_function_privilege(role,'public.pilot_import_cellar(uuid,uuid,jsonb,jsonb)','execute'),role||' can''t call it') from unnest(array['anon','service_role']) role;
select ok(not prosecdef,'it runs as the caller') from pg_proc where oid='public.pilot_import_cellar(uuid,uuid,jsonb,jsonb)'::regprocedure;

-- What a send may hold.
set local role authenticated;
select throws_ok(format('select pg_temp.bring(1,%L::jsonb,%L::jsonb)',lines,source),'22023','SETUP_REQUEST_INVALID',what) from (values
 ('[]'::jsonb,pg_temp.source(),'no rows'),
 ('{}',pg_temp.source(),'rows that are no list'),
 ('[1]',pg_temp.source(),'a row that is no object'),
 ((select jsonb_agg(pg_temp.line(i,'W'||i,1,null)) from generate_series(1,201) i),pg_temp.source(),'201 rows'),
 (jsonb_build_array(pg_temp.line(2,'A',1,null),pg_temp.line(2,'B',1,null)),pg_temp.source(),'one row twice'),
 (jsonb_build_array(pg_temp.line(0,'A',1,null)),pg_temp.source(),'row 0'),
 (jsonb_build_array(pg_temp.line(2,'A',-1,null)),pg_temp.source(),'less than no bottles'),
 (jsonb_build_array(pg_temp.line(2,'A',1000000,null)),pg_temp.source(),'a million bottles'),
 (jsonb_build_array(pg_temp.line(2,'A',1,'12.50')),pg_temp.source(),'a cost with a fraction'),
 (jsonb_build_array(pg_temp.line(2,'A',1,'-5')),pg_temp.source(),'a cost below zero'),
 (jsonb_build_array(pg_temp.line(2,'A',1,null)-'costMinor'),pg_temp.source(),'a cost that isn''t mentioned'),
 (jsonb_build_array(pg_temp.line(2,'A',1,null)-'bottles'),pg_temp.source(),'bottles that aren''t mentioned'),
 (jsonb_build_array(pg_temp.line(2,'A',1,null,'{"note":"x"}')),pg_temp.source(),'a field it doesn''t know'),
 (jsonb_build_array(pg_temp.line(2,' A',1,null)),pg_temp.source(),'a name with a space in front'),
 (pg_temp.file(),pg_temp.source('{"sha256":"abc"}'),'a fingerprint that is none'),
 (pg_temp.file(),pg_temp.source('{"currency":"usd"}'),'a currency in small letters'),
 (pg_temp.file(),pg_temp.source('{"name":""}'),'a file without a name'),
 (pg_temp.file(),pg_temp.source('{"name":"a\u0007b"}'),'a file name with a control character')
) t(lines,source,what);

-- A send: every row is a listed wine, and those with bottles are deliveries with their cost.
create temporary table s_answer(n integer,j jsonb);
insert into s_answer select 1,pg_temp.bring(1,pg_temp.file());
select is((select j-array['businessId','venueId'] from s_answer where n=1),'{"version":1,"kind":"import_cellar","lines":4,"deliveries":3,"bottles":21,"savedBefore":0}'::jsonb,'the answer counts what was saved');
set constraints all immediate;set constraints all deferred;
reset role;
create temporary view s_saved as select r.id,r.source_ref,l.received_packages bottles,l.package_volume_ml ml,w.name wine,p.name producer,rel.vintage_kind,rel.vintage_year,m.amount_minor,m.currency
 from public.receipts r join public.receipt_lines l on l.receipt_id=r.id
 join public.pilot_packages k on k.id=l.received_package_id join public.pilot_releases rel on rel.id=k.release_id
 join public.pilot_wines w on w.id=rel.wine_id join public.pilot_producers p on p.id=w.producer_id
 left join public.receipt_money_components m on m.receipt_id=r.id where r.owner_tenant_id=(select business from s_place where who=1);
select results_eq('select source_ref,bottles::integer,ml,wine,producer,vintage_kind,vintage_year::integer,amount_minor,currency from s_saved order by source_ref',
 $$values('Cellar list.xlsx, row 2',6,750,'Village Rouge','Domaine Exemple','year',2015,4250::bigint,'USD'),
  ('Cellar list.xlsx, row 5',3,750,'Village Rouge','Domaine Exemple','year',2015,null,null),
  ('Cellar list.xlsx, row 6',12,1500,'Brut','Domaine Exemple','non_vintage',null,0,'USD')$$,'each row with bottles is one delivery, with the wine, the size and the cost the file gives');
select is((select count(*)::integer from public.pilot_catalog_approvals where business_id=(select business from s_place where who=1)),3,'the wine without bottles is listed too, and one wine on two rows once');
select is((select sum(quantity)::integer from public.stock_balances where owner_tenant_id=(select business from s_place where who=1) and quantity>0),21,'the stock is the bottles of the file');

-- The same file again, and a file that says something else about a saved row.
set local role authenticated;
insert into s_answer select 2,pg_temp.bring(1,pg_temp.file());
select is((select j-'savedBefore' from s_answer where n=2),(select j-'savedBefore' from s_answer where n=1),'sent again, it gets the same answer');
select throws_ok($$select pg_temp.bring(1,jsonb_build_array(pg_temp.line(9,'Village Rouge',1,null),pg_temp.line(2,'Village Rouge',7,'4250')))$$,null,'STOCK_OPERATION_CONFLICT','a saved row with other bottles is refused');
select throws_ok($$select pg_temp.bring(1,jsonb_build_array(pg_temp.line(2,'Village Rouge',6,'4251')))$$,null,'STOCK_OPERATION_CONFLICT','and with another cost');
reset role;
select is((select count(*)::integer from s_saved),3,'neither adds a delivery, also not for the new row beside the refused one');

-- Another file is another cellar list: its rows add bottles, whatever their number.
set local role authenticated;
select is(pg_temp.bring(1,jsonb_build_array(pg_temp.line(2,'Village Rouge',2,null)),pg_temp.source(jsonb_build_object('sha256',repeat('b',64))))->>'bottles','2','another file adds to the stock');
set constraints all immediate;set constraints all deferred;
reset role;
select is((select sum(bottles)::integer from s_saved),23,'on top of what was there');
select is((select count(*)::integer from public.receipts where owner_tenant_id=(select business from s_place where who=3)),0,'the other restaurant is untouched');
select * from finish();
