-- 0224: reading one entry of X-Wines. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What people or a loaded catalog left in this database is out of the way until the rollback. The catalog itself stays: only the tidied
-- copy of it goes, and an entry of this suite has an id that no catalog has.
truncate public.wine_pages cascade;
truncate member_internal.xwines_entries cascade;

-- 1 ana, 2 ben, 3 mia moderates, 4 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2241000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2242000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.typed(p_name text,p_more jsonb default '{}') returns jsonb language sql as $$
 select '{"style":null,"country":null,"region":null,"grapes":[]}'::jsonb||jsonb_build_object('producer','Zz Suite Estate','name',p_name)||p_more $$;
create function pg_temp.command(p_wine jsonb,p_vintage jsonb default 'null',p_not jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('kind','add_wine','wine',p_wine,'vintage',p_vintage,'notThese',p_not) $$;
create function pg_temp.add(who integer,k integer,p_wine jsonb,p_vintage jsonb default 'null',p_not jsonb default '[]') returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.add_wine_page(pg_temp.key(k),pg_temp.command(p_wine,p_vintage,p_not));end $$;
create function pg_temp.vintage(who integer,k integer,p_wine uuid,p_vintage jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.add_wine_vintage(pg_temp.key(k),jsonb_build_object('kind','add_vintage','wineId',p_wine,'vintage',p_vintage));end $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.years(p jsonb) returns text language sql as $$ select string_agg(v->>'vintage',' ' order by o) from jsonb_array_elements(p->'vintages') with ordinality x(v,o) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,4) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0224-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,4) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'ana_0224'),(2,'ben_0224'),(3,'mia_0224')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(3));

update public.surface_switches set is_on=true where kind='wine_page';
create function pg_temp.entry(p_id integer) returns jsonb language sql as $$ select jsonb_build_object('catalog','xwines','entryId',p_id::text) $$;
create function pg_temp.read(p_id text) returns jsonb language sql as $$ select public.public_wine_entry('xwines',p_id) $$;
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.proname in ('public_wine_entry','xwines_rating')
 and has_function_privilege(r,p.oid,'execute')),'service_role public_wine_entry','the server alone reads an entry');

insert into public.xwines_catalog(wine_id,winery_name,name,type,country,region_name,grapes,vintages,has_non_vintage,abv,body,acidity,harmonize,rating_avg,rating_count) values
 (990000001,' Clos  Exemple','Cuvée Modèle','Red','France','Loire',array['Gamay','Malbec'],array[2019,2015,1700],true,13.5,'Medium-bodied','High',array['Beef','Rich  Fish',' ','Beef'],3.857,1200),
 (990000002,'Clos Exemple','Rien',null,null,null,'{}','{}',false,0,' ',null,'{}',null,0),(990000003,'Clos Exemple',' ','Red',null,null,'{}','{}',false,null,null,null,'{}',null,0);
insert into public.xwines_vintage_ratings(wine_id,vintage,rating_avg,rating_count) values(990000001,2019,4.1,7),(990000001,1700,5,1);
select is(pg_temp.read('990000001'),(select jsonb_build_object('entry',pg_temp.entry(990000001),'wineId',null,'producer','Clos Exemple','name','Cuvée Modèle','origin',o,
 'facts',jsonb_build_array(jsonb_build_object('field','style','value','red','origin',o),jsonb_build_object('field','country','value','France','origin',o),jsonb_build_object('field','region','value','Loire','origin',o),
  jsonb_build_object('field','grapes','value','["Gamay","Malbec"]'::jsonb,'origin',o)),
 'vintages','[{"vintage":2015,"rating":null},{"vintage":2019,"rating":{"average":4.1,"count":7}},{"vintage":"non_vintage","rating":null}]'::jsonb,
 'catalog','{"abv":13.5,"body":"Medium-bodied","acidity":"High","dishes":["Beef","Rich Fish"],"rating":{"average":3.857,"count":1200}}'::jsonb)
 from (select '{"name":"X-Wines","url":"https://github.com/rogerioxavier/X-Wines","licence":"CC0 1.0","confidence":"medium"}'::jsonb o) x),'the whole answer');
select is(pg_temp.read('990000002')-'{entry,origin,producer,name}'::text[],'{"wineId":null,"facts":[],"vintages":[],"catalog":{"abv":null,"body":null,"acidity":null,"dishes":[],"rating":null}}','what the catalog does not know is said to be unknown, never zero');
select is(pg_temp.said(format('select public.public_wine_entry(%L,%L)',c,i)),a,format('%s %s',c,i)) from (values('xwines','990000003','42501 WINES_NOT_FOUND'),('xwines','990000099','42501 WINES_NOT_FOUND'),
 ('xwines','0990000001','42501 WINES_NOT_FOUND'),('xwines','999999999999999999','42501 WINES_NOT_FOUND'),('lwin','990000001','42501 WINES_NOT_FOUND'),('other','990000001','22023 WINES_REQUEST_INVALID'),
 ('xwines','1 or 1','22023 WINES_REQUEST_INVALID'),('xwines','','22023 WINES_REQUEST_INVALID'),(null,'990000001','22023 WINES_REQUEST_INVALID'),('xwines',null,'22023 WINES_REQUEST_INVALID')) v(c,i,a);
select is((select count(*)::integer from public.wine_pages),0,'reading makes no page');

-- Once it has a page.
create temporary table s_answer as select (pg_temp.add(1,20,pg_temp.entry(990000001))#>>'{result,wine,wineId}')::uuid page,(pg_temp.add(1,21,'{"producer":"Clos Exemple","name":"Autre","style":null,"country":null,"region":null,"grapes":[]}')#>>'{result,wine,wineId}')::uuid other;
select is(pg_temp.read('990000001')->>'wineId',(select page::text from s_answer),'it names the page');
select is(pg_temp.read('990000001')->'facts',public.public_wine_page((select page from s_answer),null)->'facts','which says the same facts');
select is((select string_agg(v->>'vintage',' ' order by o) from jsonb_array_elements(pg_temp.read('990000001')->'vintages') with ordinality x(v,o)),pg_temp.years(public.public_wine_page((select page from s_answer),null)),'and has the same vintages');
update public.wine_pages set merged_into=(select other from s_answer) where wine_id=(select page from s_answer);
select is(pg_temp.read('990000001')->>'wineId',(select other::text from s_answer),'the page it was merged into');
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) select 'wine_page',other,1,'hide','false_wine','x',1,pg_temp.actor(3),pg_temp.member(3) from s_answer;
select is(pg_temp.said($$select pg_temp.read('990000001')$$),'42501 WINES_NOT_FOUND','and nothing once that page is hidden');
select * from finish();
