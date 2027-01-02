-- 0208: wine pages and their vintages. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana adds, 2 ben adds, 3 mia moderates, 4 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2081000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2082000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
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
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0208-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,4) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'ana_0208'),(2,'ben_0208'),(3,'mia_0208')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(3));

-- Off until somebody turns it on.
select is((select is_on from public.surface_switches where kind='wine_page'),false,'wine pages land switched off');
select is(pg_temp.said($$select pg_temp.add(1,10,pg_temp.typed('Hill Red'))$$),'42501 SAFETY_NOT_OPEN','so nobody adds one');
update public.surface_switches set is_on=true where kind='wine_page';

-- Rights.
select is((select string_agg(r||':'||has_table_privilege(r,t,p),' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['public.wine_pages','public.wine_page_editions']) t,
 unnest(array['select','insert','update','delete']) p where has_table_privilege(r,t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where oid in ('public.wine_pages'::regclass,'public.wine_page_editions'::regclass) and relrowsecurity),2,'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('add_wine_page','add_wine_vintage','public_wine_page') and has_function_privilege(r,p.oid,'execute')),'authenticated add_wine_page, authenticated add_wine_vintage, service_role public_wine_page','one role for each function');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');

-- A page.
create temporary table s_answer(what text primary key,j jsonb);
insert into s_answer values('hill',pg_temp.add(1,20,pg_temp.typed('Hill Red','{"style":"red","country":"Italy","region":"Piedmont","grapes":["Nebbiolo","Barbera"]}'),'2019'));
create function pg_temp.wine(p_what text) returns uuid language sql as $$ select (j#>>'{result,wine,wineId}')::uuid from s_answer where what=p_what $$;
create function pg_temp.edition(p_what text) returns uuid language sql as $$ select (j#>>'{result,wine,editionId}')::uuid from s_answer where what=p_what $$;
select is((select j#-'{result,wine,wineId}'#-'{result,wine,editionId}' from s_answer),jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'replayed',false,'kind','add_wine','result',
 jsonb_build_object('outcome','added','wine','{"producer":"Zz Suite Estate","name":"Hill Red","vintage":2019,"style":"red"}'::jsonb)),'the whole answer');
select ok(pg_temp.wine('hill') is not null and pg_temp.edition('hill') is not null,'with both ids');
select is(public.public_wine_page(pg_temp.wine('hill'),pg_temp.edition('hill')),(select jsonb_build_object('wineId',pg_temp.wine('hill'),'editionId',pg_temp.edition('hill'),'producer','Zz Suite Estate','name','Hill Red',
 'origin',o,'checked',false,'factsVersion',public.public_wine_page(pg_temp.wine('hill'),null)->'factsVersion','facts',jsonb_build_array(jsonb_build_object('field','style','value','red','origin',o),
 jsonb_build_object('field','country','value','Italy','origin',o),jsonb_build_object('field','region','value','Piedmont','origin',o),jsonb_build_object('field','grapes','value','["Nebbiolo","Barbera"]'::jsonb,'origin',o)),
 'vintages',jsonb_build_array(jsonb_build_object('editionId',pg_temp.edition('hill'),'vintage',2019,'origin',o))) from (select '{"name":"Added by a member","url":null,"licence":null,"confidence":"low"}'::jsonb o) x),'the whole page, and nothing about who added it');
select is(pg_temp.add(1,20,pg_temp.typed('Hill Red','{"style":"red","country":"Italy","region":"Piedmont","grapes":["Nebbiolo","Barbera"]}'),'2019'),(select j||'{"replayed":true}' from s_answer where what='hill'),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.add(1,20,pg_temp.typed('Hill Red'))$$),'23505 WINES_KEY_CONFLICT','another command under it is refused');
select is((select count(*)::integer from member_internal.requests r where r.actor_id=pg_temp.actor(1) and r.kind='add_wine' and to_jsonb(r)->>'result' like '%Hill%'),0,'the stored answer has no name in it');

-- Equal names ask first.
insert into s_answer values('ask',pg_temp.add(2,30,pg_temp.typed('Red HÍLL')));
select is((select j->'result' from s_answer where what='ask'),jsonb_build_object('outcome','choose','pages',jsonb_build_array(jsonb_build_object('from','page','wineId',pg_temp.wine('hill'),'checked',false,
 'origin',member_internal.member_origin(),'producer','Zz Suite Estate','name','Hill Red','style','red','country','Italy','region','Piedmont','years','{"first":2019,"last":2019}'::jsonb))),'case, accents and word order do not make another wine: the person is asked');
select is((select count(*)::integer from member_internal.requests r where r.actor_id=pg_temp.actor(2) and r.kind='add_wine'),0,'a question is not kept');
insert into s_answer values('other',pg_temp.add(2,30,pg_temp.typed('Red HÍLL'),'null',jsonb_build_array(pg_temp.wine('hill'))));
select is((select concat_ws(' ',j#>>'{result,outcome}',j#>>'{result,wine,name}',coalesce(j#>>'{result,wine,editionId}','none'),coalesce(j#>>'{result,wine,vintage}','unknown')) from s_answer where what='other'),'added Red HÍLL none unknown','the same key adds it once the person said theirs is another wine; an unknown vintage has no id');
select is((select string_agg(w->>'name',',' order by o) from jsonb_array_elements(pg_temp.add(1,31,pg_temp.typed('Hill Red'))#>'{result,pages}') with ordinality x(w,o)),'Hill Red,Red HÍLL','both are asked about, oldest first');
select is((select w->'years' from jsonb_array_elements(pg_temp.add(1,31,pg_temp.typed('Hill Red'))#>'{result,pages}') with ordinality x(w,o) where o=2),'null'::jsonb,'no year known');
select is(pg_temp.add(1,32,pg_temp.typed('Гора'))#>>'{result,outcome}'||' '||(pg_temp.add(1,33,pg_temp.typed('гора'))#>>'{result,outcome}')||' '||(pg_temp.add(1,34,pg_temp.typed('Река'))#>>'{result,outcome}'),'added choose added','names in another alphabet are told apart');

-- Vintages.
insert into s_answer values('v16',pg_temp.vintage(2,40,pg_temp.wine('hill'),'2016')),('nv',pg_temp.vintage(2,41,pg_temp.wine('hill'),'"non_vintage"')),('same',pg_temp.vintage(1,42,pg_temp.wine('hill'),'2016'));
select is((select string_agg(what||' '||(j->>'outcome')||' '||(j#>>'{wine,vintage}'),', ' order by what) from s_answer where what in ('v16','nv','same')),'nv added non_vintage, same already_there 2016, v16 added 2016','a vintage once');
select is((select a.j#>'{wine,editionId}' from s_answer a where what='same'),(select a.j#>'{wine,editionId}' from s_answer a where what='v16'),'the same id for everyone');
select is(pg_temp.years(public.public_wine_page(pg_temp.wine('hill'),null)),'2016 2019 non_vintage','old to new, then the non-vintage');
select is(pg_temp.vintage(2,40,pg_temp.wine('hill'),'2016'),(select j||'{"replayed":true}' from s_answer where what='v16'),'the same key answers the same');
select is(public.public_wine_page(pg_temp.wine('other'),pg_temp.edition('hill'))->'editionId','null'::jsonb,'a vintage of another wine is none of this page');
select is(member_internal.name_wine(pg_temp.wine('other'),pg_temp.edition('hill')),null,'and no lane can name the two together');
select is(pg_temp.said(format('select pg_temp.vintage(1,43,%L,to_jsonb(extract(year from now())::integer+2))',pg_temp.wine('hill'))),'PT422 WINES_YEAR_AHEAD','a year that has not come');
select is(pg_temp.said($$select pg_temp.add(1,44,pg_temp.typed('Later'),to_jsonb(extract(year from now())::integer+2))$$),'PT422 WINES_YEAR_AHEAD','nor with a new page');
select is(pg_temp.said(format('select pg_temp.vintage(1,45,%L,%L)',pg_temp.key(999),'2016')),'42501 WINES_NOT_FOUND','no such page');
-- Who may not act is told so before the page is looked up: here the lookup itself fails, and what is undone puts it back.
create function pg_temp.unseen(q text) returns text language plpgsql as $f$
begin
 create or replace function member_internal.wine_now(p_wine_id uuid,p_edition_id uuid,out wine_id uuid,out edition_id uuid) returns setof record
 language plpgsql stable security definer set search_path='' as $$ begin raise exception 'LOOKED';end $$;
 execute q;return 'ok';
exception when others then return sqlerrm;end $f$;
select is(pg_temp.unseen(format('select pg_temp.vintage(1,46,%L,%L)',pg_temp.wine('hill'),'2015')),'LOOKED','a member in good standing has the page looked up');
select is(pg_temp.unseen(format('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(%L,%L,%L,%L);select pg_temp.vintage(2,47,%L,%L)',
 pg_temp.member(2),'age-0','US','local-synthetic',pg_temp.wine('hill'),'2015')),'PEOPLE_AGE_NEEDED','one whose age answer is old does not');
-- With the switch off, a vintage is refused by the command itself. What the first statement did is undone with the refusal.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$ begin execute p_first;execute q;return 'ok';exception when others then return sqlerrm;end $$;
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind='wine_page'$$,format('select pg_temp.vintage(1,48,%L,%L)',pg_temp.wine('hill'),'2015')),'SAFETY_NOT_OPEN','and the switch holds for vintages');

-- What is refused before anything else.
select is(pg_temp.said(format('select pg_temp.add(1,50,pg_temp.typed(%L,%L),%L,%L)',n,m,v,x)),'22023 WINES_REQUEST_INVALID',what) from (values
 ('','{}','null','[]','no name'),(' Hill','{}','null','[]','a space before'),('Hill  Red','{}','null','[]','two spaces'),('...','{}','null','[]','no letter'),(repeat('a',201),'{}','null','[]','too long'),
 ('Hill'||chr(8238)||'Red','{}','null','[]','turned text'),('Hill'||chr(8203),'{}','null','[]','a hidden character'),('Hill'||chr(160)||'Red','{}','null','[]','an odd space'),('Hill'||chr(10)||'Red','{}','null','[]','a new line'),
 ('Hill','{"style":"orange"}','null','[]','an unknown style'),('Hill','{"country":""}','null','[]','an empty country'),('Hill','{"grapes":["Merlot","merlot"]}','null','[]','a grape twice'),('Hill','{"grapes":[1]}','null','[]','a grape that is a number'),
 ('Hill','{"grapes":null}','null','[]','no list of grapes'),('Hill','{"more":1}','null','[]','a field too many'),('Hill','{"name":7}','null','[]','a name that is a number'),('Hill','{}','1799','[]','too old'),('Hill','{}','"2016"','[]','a year in words'),
 ('Hill','{}','2016.5','[]','half a year'),('Hill','{}','null','["x"]','not an id'),('Hill','{}','null','{}','not a list')) t(n,m,v,x,what);
select is(pg_temp.said(format('select public.add_wine_page(%L,%L)',pg_temp.key(51),c)),'22023 WINES_REQUEST_INVALID','the shape of a command: '||coalesce(c,'none')) from unnest(array[null,'1','[]','{}','{"kind":"add_wine"}','{"kind":"add_wine","wine":1,"vintage":null,"notThese":[]}',
 '{"kind":"add_wine","wine":{"catalog":"other","entryId":"1"},"vintage":null,"notThese":[]}','{"kind":"add_wine","wine":{"producer":"A","name":"B"},"vintage":null,"notThese":[]}']) c;
select is(pg_temp.said(format('select public.add_wine_vintage(%L,%L)',pg_temp.key(52),c)),'22023 WINES_REQUEST_INVALID','and of the other one') from unnest(array[null,'1','{}','{"kind":"add_vintage","wineId":"x","vintage":2016}',
 format('{"kind":"add_vintage","wineId":"%s","vintage":null}',pg_temp.key(1)),format('{"kind":"add_vintage","wineId":"%s"}',pg_temp.key(1))]) c;
select is(pg_temp.said(format('select pg_temp.add(1,53,%L)','{"catalog":"lwin","entryId":"1012345"}')),'42501 WINES_NOT_FOUND','no page comes from LWIN yet');
select is(pg_temp.said($$select pg_temp.add(4,54,pg_temp.typed('Hill'))$$),'42501 PEOPLE_NOT_JOINED','not without joining');
select is((select count(*)::integer from public.wine_pages where producer='Zz Suite Estate'),4,'none of these added a page');

-- Merged: the ids of before go on working, for lanes that kept them. Nothing merges yet, so the suite sets it.
update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('other');
insert into public.wine_page_editions(wine_id,year) values(pg_temp.wine('other'),2016),(pg_temp.wine('other'),1999);
create function pg_temp.edition_of(p_what text,p_year integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.wine(p_what) and e.year=p_year $$;
select is(public.public_wine_page(pg_temp.wine('other'),pg_temp.edition_of('other',2016)),public.public_wine_page(pg_temp.wine('hill'),pg_temp.edition_of('hill',2016)),'an old id answers the page that stands, and its vintage');
select is(member_internal.name_wine(pg_temp.wine('other'),pg_temp.edition_of('other',2016)),member_internal.name_wine(pg_temp.wine('hill'),pg_temp.edition_of('hill',2016)),'and one name');
select is(member_internal.wine_ids(pg_temp.wine('hill')),(select array_agg(x order by x) from unnest(array[pg_temp.wine('hill'),pg_temp.wine('other')]) x),'every id of a page');
select is(member_internal.wine_ids(pg_temp.wine('other')),member_internal.wine_ids(pg_temp.wine('hill')),'from either side');
select is(member_internal.wine_edition_ids(pg_temp.edition_of('hill',2016)),(select array_agg(x order by x) from unnest(array[pg_temp.edition_of('hill',2016),pg_temp.edition_of('other',2016)]) x),'and of a vintage');
select is(member_internal.wine_ids(pg_temp.key(999))||member_internal.wine_edition_ids(pg_temp.key(999)),'{}'::uuid[],'an unknown id has none');
select is(pg_temp.vintage(1,60,pg_temp.wine('other'),'2001')#>'{wine,wineId}',to_jsonb(pg_temp.wine('hill')),'a vintage goes to the page that stands');
select is((select string_agg(w->>'name',',') from jsonb_array_elements(pg_temp.add(1,61,pg_temp.typed('Hill Red'))#>'{result,pages}') w),'Hill Red','only that one is asked about');
select is(pg_temp.add(1,62,pg_temp.typed('Hill Red'),'null',jsonb_build_array(pg_temp.wine('other')))#>>'{result,outcome}','added','and a no to the old id is a no to it');
select ok(member_internal.can_see(pg_temp.actor(1),'wine_page',pg_temp.wine('hill')) and not member_internal.can_see(pg_temp.actor(1),'wine_page',pg_temp.wine('other')),'only the page that stands is there to see');

-- A report reaches the desk, and what a moderator hides is gone everywhere.
create function pg_temp.report(who integer,k integer,p_wine uuid) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'wine_page',p_wine,'false_wine',null)->>'outcome';end $$;
select is(pg_temp.report(2,70,pg_temp.wine('hill')),'done','anyone reports a page');
select is(pg_temp.said(format('select pg_temp.report(2,71,%L)',pg_temp.wine('other'))),'42501 SAFETY_NOT_FOUND','not one that was merged');
select is(pg_temp.report(1,72,pg_temp.wine('hill')),'done','also who added it: a page is nobody''s');
select is((select item_text from public.content_reports where kind='wine_page' and item_id=pg_temp.wine('hill') and number=1),E'Zz Suite Estate\nHill Red\nStyle: red\nCountry: Italy\nRegion: Piedmont\nGrapes: Nebbiolo, Barbera','the report keeps its words');
select pg_temp.as_user(3);
create temporary table s_case as select public.read_case('wine_page',pg_temp.wine('hill'),null)->'body' j;
select ok((select j::text like '%Hill Red%' from s_case),'a moderator reads the case');
select ok((select j::text not like '%'||pg_temp.member(1)||'%' and j::text not like '%ana_0208%' from s_case),'which does not say who added the page');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(1));
select is(member_internal.is_party(pg_temp.actor(1),'wine_page',pg_temp.wine('hill')),true,'who added it does not judge it');
select is(member_internal.is_party(pg_temp.actor(3),'wine_page',pg_temp.wine('hill')),false,'another moderator does');
select is(pg_temp.said($$select member_internal.is_party(pg_temp.actor(3),'no_such_kind',pg_temp.key(1))$$),'42501 SAFETY_NOT_OPEN','a kind without tables is still refused');
select is(public.decide_case(pg_temp.key(73),'wine_page',pg_temp.wine('hill'),'hide','false_wine',null,'Made up',2,0,0)->>'action','hide','a moderator hides it');
select is(pg_temp.said(format('select public.public_wine_page(%L,null)',pg_temp.wine(w))),'42501 WINES_NOT_FOUND','hidden: '||w) from unnest(array['hill','other']) w;
select is(pg_temp.said('select public.public_wine_page(null,null)'),'22023 WINES_REQUEST_INVALID','no page is asked for');
select is(member_internal.vintage_ok(x),false,'no vintage: '||x::text) from unnest(array['"abc"','2016.5','999999999999','1e3','null','[2016]']::jsonb[]) x;
select is(pg_temp.said(format('select public.public_wine_page(%L,null)',x)),'42501 WINES_NOT_FOUND','one answer for all that is not there') from unnest(array[pg_temp.key(999)]) x;
select is(member_internal.name_wine(pg_temp.wine('hill'),null),null,'no lane names it');
select is(pg_temp.said(format('select pg_temp.vintage(1,74,%L,%L)',pg_temp.wine('hill'),'2002')),'42501 WINES_NOT_FOUND','nobody adds to it');
select is(pg_temp.said($$select pg_temp.vintage(2,40,pg_temp.wine('hill'),'2016')$$),'42501 WINES_NOT_FOUND','a repeat does not name it either');
select is(pg_temp.said($$select pg_temp.add(1,20,pg_temp.typed('Hill Red','{"style":"red","country":"Italy","region":"Piedmont","grapes":["Nebbiolo","Barbera"]}'),'2019')$$),'42501 WINES_NOT_FOUND','nor that of the page');
select is(cardinality(member_internal.wine_ids(pg_temp.wine('hill'))),2,'its ids still belong together');

-- The page outlives the membership of who added it.
select public.close_membership(pg_temp.key(80)) from pg_temp.as_user(2);
select is((select count(*)::integer from public.wine_pages where added_by=pg_temp.member(2)),1,'it stays when they leave');

-- Going down stops while a page is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_pages) or exists(select 1 from public.content_reports where kind='wine_page') then
  raise exception using errcode='55000',message='WINE_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_PAGES_DOWN_REQUIRES_NO_ROWS','the down file refuses');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('add_wine','add_vintage')),2,'an answer of each kind is there');
delete from member_internal.requests where kind in ('add_wine','add_vintage');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('add_wine','add_vintage')),0,'and none after the down file');
select * from finish();
