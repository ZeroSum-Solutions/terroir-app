-- 0223: finding the entries of X-Wines, and adding a page from one. Run as postgres; rollback-only, synthetic rows only. The runner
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
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2231000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2232000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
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
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0223-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,4) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'ana_0223'),(2,'ben_0223'),(3,'mia_0223')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(3));

update public.surface_switches set is_on=true where kind='wine_page';
create function pg_temp.entry(p_id integer) returns jsonb language sql as $$ select jsonb_build_object('catalog','xwines','entryId',p_id::text) $$;
create function pg_temp.find(p_more jsonb) returns jsonb language sql as $$ select public.public_find_wines('{"view":"find"}'::jsonb||p_more) $$;

-- Rights.
select is((select string_agg(r||' '||p||' '||t,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p,
 unnest(array['xwines_entries','xwines_words','xwines_word_gaps','xwines_entry_words']) t where has_table_privilege(r,'member_internal.'||t,p)),null,'nobody reads or writes the entries and their words');
select is((select bool_and(relrowsecurity) from pg_class where relnamespace='member_internal'::regnamespace and relname like 'xwines%' and relkind='r'),true,'row security is on');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'no role has the inner functions');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('public_find_wines','add_wine_page','public_wine_page') and has_function_privilege(r,p.oid,'execute')),'authenticated add_wine_page, service_role public_find_wines, service_role public_wine_page','and the public ones are as they were');
select is(pg_temp.find('{"text":"orsay"}'),'{"wines":[],"next":null,"catalogs":[]}','an empty catalog is not named as searched');

-- The wines that 0215 finds as pages, here as entries. Whatever is typed, both fit alike.
create temporary table s_wine(n integer generated always as identity,key text primary key,wine jsonb);
insert into s_wine(key,wine) values
 ('orsay','{"producer":"Château d’Orsay","name":"Cuvée L''Étoile","style":"red","country":"France","region":"Bordeaux","grapes":["Merlot","Cabernet Franc"],"vintages":[2019,2016]}'),
 ('cava','{"producer":"Celler Col·lecció","name":"Brut","style":"sparkling","country":"Spain","region":"Penedès","grapes":["Xarel·lo"],"vintages":["non_vintage"]}'),
 ('strasse','{"producer":"Weingut Straße","name":"Œuvre № 5","style":"white","country":"Germany","region":"Mosel","grapes":["Riesling"],"vintages":[2021]}'),
 ('gora','{"producer":"Винарня Гора","name":"Река","style":"red","country":"Bulgaria","region":null,"grapes":[],"vintages":[]}'),
 ('block','{"producer":"Hill Estate","name":"Block 42 Pinot Noir","style":"red","country":"france","region":"Burgundy","grapes":["Pinot Noir"],"vintages":[2016,1998]}'),
 ('hills','{"producer":"Hill Estate","name":"Hill Hill","style":null,"country":null,"region":null,"grapes":[],"vintages":[]}'),
 ('kanji','{"producer":"山田ワイナリー","name":"ガメイ 𠀀abc","style":"red","country":"Japan","region":"Yamanashi","grapes":["Gamay"],"vintages":[2020]}');
insert into public.xwines_catalog(wine_id,winery_name,name,type,country,region_name,grapes,vintages,has_non_vintage)
 select 990000000+n,wine->>'producer',wine->>'name',case wine->>'style' when 'rose' then 'Rosé' else initcap(wine->>'style') end,wine->>'country',wine->>'region',array(select jsonb_array_elements_text(wine->'grapes')),
  array(select v::text::integer from jsonb_array_elements(wine->'vintages') v where v<>'"non_vintage"'),wine->'vintages' @> '["non_vintage"]' from s_wine;
create temporary table s_page(key text primary key,id uuid default gen_random_uuid());
insert into s_page(key) select key from s_wine;
create function pg_temp.pages() returns void language sql as $$
 insert into public.wine_pages(wine_id,added_by,producer,name,style,country,region,grapes)
  select p.id,pg_temp.member(1),wine->>'producer',wine->>'name',wine->>'style',wine->>'country',wine->>'region',array(select jsonb_array_elements_text(wine->'grapes')) from s_wine join s_page p using(key);
 insert into public.wine_page_editions(wine_id,year) select p.id,case when v<>'"non_vintage"' then v::text::integer end from s_wine w join s_page p using(key),jsonb_array_elements(w.wine->'vintages') v $$;
create temporary table s_typed(words text primary key);
insert into s_typed values('chateau dorsay'),('Orsay'),('d''Orsay letoile'),('etoile'),('CUVÉE bordeaux merlot'),('orsay 2019'),('orsay 2018'),('orsay nv'),('chateu orsay'),('chataeu orsay'),('chatteau'),('chatxxu'),('cha'),('c'),('orsya'),('orsay hill'),('orsay hill estate'),('orsay orsay hill'),('orsay hill hill'),('colleccio'),('coŀlecció'),('col leccio'),('col·leccio brut nv'),('xarello'),('brot'),('strasse oeuvre no 5'),('STRAẞE'),('œuvre 6'),('гора'),('ГОРА река'),('винарна'),('рекка'),('block 42'),('block 43'),('block 4'),('pinto noir'),('hill 1998 burgundy'),('hill'),('hill estate'),('山田'),('ガメイ'),('𠀀abc'),('𠀀abd'),('.*'),('% _'),('2019'),('nv'),('2016 1998'),('99999');
create temporary table s_same as select t.words,array(select concat_ws(' ',s.key,f.fit,f.missing,f.others) from member_internal.fit_xwines(t.words) f join s_wine s on s.n=f.entry_id-990000000 order by 1) entries,'{}'::text[] pages from s_typed t;
select ok((select count(*) from s_same where entries<>'{}')>30,'most of these words find an entry');
select pg_temp.pages();
update s_same t set pages=array(select concat_ws(' ',p.key,f.fit,f.missing,f.others) from member_internal.fit_wines(t.words) f join s_page p on p.id=f.wine_id order by 1);
select is(entries,pages,'an entry fits as a page does: '||words) from s_same;
delete from public.wine_page_editions;delete from public.wine_pages;

-- What a list says.
create function pg_temp.keys(p_more jsonb) returns text language sql as $$
 select string_agg(coalesce(s.key,'page '||(w->>'name')),' ' order by o) from jsonb_array_elements(pg_temp.find(p_more)->'wines') with ordinality x(w,o) left join s_wine s on 990000000+s.n=(w#>>'{entry,entryId}')::integer $$;
select is(pg_temp.find('{"text":"xarello"}'),jsonb_build_object('next',null,'catalogs','["xwines"]'::jsonb,'wines',jsonb_build_array(jsonb_build_object('from','catalog','entry',pg_temp.entry(990000002),
 'producer','Celler Col·lecció','name','Brut','style','sparkling','country','Spain','region','Penedès','years',null,'fit','exact'))),'the whole answer');
select is(pg_temp.find('{"text":"orsay","from":"catalog"}')#>'{wines,0,years}','{"first":2016,"last":2019}','and its years, from first to last');
select is(pg_temp.keys(q),k,what) from (values
 ('{}'::jsonb,null,'nothing without words: only pages are browsed'),
 ('{"text":"orsay","from":"page"}',null,'pages alone'),
 ('{"text":"hill"}','hills block','fewer other words first'),
 ('{"text":"hill estate 2016"}','block hills','exact before part'),
 ('{"text":"hill orsay","style":"red"}','orsay block','a style'),
 ('{"text":"hill orsay","country":"FRANCE"}','orsay block','a country in any letters'),
 ('{"text":"hill orsay","country":"---"}',null,'signs alone are no country'),
 ('{"text":"brut","region":"penedes"}','cava','a region without its accent'),
 ('{"text":"hill","grape":"pinot-noir"}','block','a grape without its sign'),
 ('{"text":"hill orsay","fromYear":1990,"toYear":2000}','block','a vintage between two years'),
 ('{"text":"hill orsay","fromYear":2017,"toYear":2018}',null,'a year between the vintages is none of them'),
 ('{"text":"hill orsay","order":"oldest"}','block orsay hills','the oldest first, without a year last'),
 ('{"text":"hill orsay","order":"newest"}','orsay block hills','the newest first, without a year last')) v(q,k,what);

-- What a catalog can hold that a page can't.
insert into public.xwines_catalog(wine_id,winery_name,name,type,country,region_name,grapes,vintages) values
 (990000020,'  Tidy '||chr(9)||' Estate ','Odd  One','Dessert/Port',' ',repeat('r',201),array['Merlot','merlot',' ','Gamay'||chr(8203),'Syrah/Shiraz'],array[2019,1799,2201,2019,1800]),
 (990000021,'Tidy Estate',' ','Red',null,null,'{}','{}'),(990000022,null,'Odd Two','Red',null,null,'{}','{}'),(990000023,'Tidy Estate','Odd'||chr(8238)||' Three','Red',null,null,'{}','{}'),
 (990000024,'Tidy Estate',repeat('n',201),'Red',null,null,'{}','{}'),(990000025,'Tidy Estate','Odd Six','Orange',null,null,array(select 'Grape '||i from generate_series(1,30) i),'{}');
select is((select string_agg(e.entry_id-990000000||' '||e.name,', ' order by e.entry_id) from member_internal.xwines_entries e where e.entry_id>=990000020),'20 Odd One, 25 Odd Six','an entry without a name that can be shown is left out');
select is((select concat_ws('|',e.producer,e.style,coalesce(e.country,'none'),coalesce(e.region,'none'),e.grapes,e.years) from member_internal.xwines_entries e where e.entry_id=990000020),
 'Tidy Estate|fortified|none|none|{Merlot,Syrah/Shiraz}|{1800,2019}','what it says is tidied, and what a page could not hold is unknown');
select is((select concat_ws(' ',coalesce(e.style,'none'),cardinality(e.grapes)) from member_internal.xwines_entries e where e.entry_id=990000025),'none 20','an unknown type is no style, and twenty grapes at most');

-- A page from an entry.
create temporary table s_answer(what text primary key,j jsonb);
create function pg_temp.wine(p_what text) returns uuid language sql as $$ select (j#>>'{result,wine,wineId}')::uuid from s_answer where what=p_what $$;
insert into s_answer values('block',pg_temp.add(1,20,pg_temp.entry(990000005)));
select is((select j#-'{result,wine,wineId}' from s_answer where what='block'),jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'replayed',false,'kind','add_wine','result',
 jsonb_build_object('outcome','added','wine','{"producer":"Hill Estate","name":"Block 42 Pinot Noir","vintage":null,"style":"red","editionId":null}'::jsonb)),'the whole answer');
select is(public.public_wine_page(pg_temp.wine('block'),null)-'{wineId,factsVersion}'::text[],(select jsonb_build_object('editionId',null,'producer','Hill Estate','name','Block 42 Pinot Noir','origin',o,'checked',false,
 'facts',jsonb_build_array(jsonb_build_object('field','style','value','red','origin',o),jsonb_build_object('field','country','value','france','origin',o),jsonb_build_object('field','region','value','Burgundy','origin',o),
  jsonb_build_object('field','grapes','value','["Pinot Noir"]'::jsonb,'origin',o)),
 'vintages',(select jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',e.year,'origin',o) order by e.year) from public.wine_page_editions e where e.wine_id=pg_temp.wine('block')))
 from (select '{"name":"X-Wines","url":"https://github.com/rogerioxavier/X-Wines","licence":"CC0 1.0","confidence":"medium"}'::jsonb o) x),'the page, with its source');
select is(pg_temp.years(public.public_wine_page(pg_temp.wine('block'),null)),'1998 2016','and every vintage of the entry');
select is(pg_temp.keys('{"text":"hill"}'),'page Block 42 Pinot Noir hills','the page is found first, and the entry it came from no more');
select is(pg_temp.find('{"text":"block"}')#>'{wines,0,origin,name}','"X-Wines"','a list names its source too');
select is(pg_temp.find('{"text":"block"}')#>'{wines,0,years}','{"first":1998,"last":2016}','and its years');
select is(pg_temp.add(1,20,pg_temp.entry(990000005)),(select j||'{"replayed":true}' from s_answer where what='block'),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.add(1,20,pg_temp.entry(990000006))$$),'23505 WINES_KEY_CONFLICT','another entry under it is refused');
insert into s_answer values('again',pg_temp.add(2,21,pg_temp.entry(990000005),'2016')),('later',pg_temp.add(2,22,pg_temp.entry(990000005),'2020')),('nv',pg_temp.add(1,23,pg_temp.entry(990000002)));
select is((select string_agg(what||' '||(j#>>'{result,outcome}')||' '||coalesce(j#>>'{result,wine,vintage}','unknown')||' '||(pg_temp.wine(what)=pg_temp.wine('block')),', ' order by what) from s_answer where what in ('again','later')),
 'again already_there 2016 true, later already_there 2020 true','an entry has one page, and a vintage it lacks is added');
select is((select string_agg((v->>'vintage')||' '||(v#>>'{origin,name}'),', ' order by o) from jsonb_array_elements(public.public_wine_page(pg_temp.wine('block'),null)->'vintages') with ordinality x(v,o)),
 '1998 X-Wines, 2016 X-Wines, 2020 Added by a member','which a member added');
select is(pg_temp.years(public.public_wine_page(pg_temp.wine('nv'),null)),'non_vintage','an entry that is a non-vintage');
select is(pg_temp.add(2,21,pg_temp.entry(990000005),'2016')->>'replayed','true','a repeat of an answer that found the page');

-- Equal names ask first, unless the entry has its page already.
insert into s_answer values('typed',pg_temp.add(1,30,'{"producer":"Château d''Orsay","name":"Cuvée L''Étoile","style":null,"country":null,"region":null,"grapes":[]}'));
select is(pg_temp.add(2,31,pg_temp.entry(990000001))#>>'{result,outcome}','choose','a page with the same names is asked about');
insert into s_answer values('orsay',pg_temp.add(2,31,pg_temp.entry(990000001),'null',jsonb_build_array(pg_temp.wine('typed'))));
select is((select j#>>'{result,outcome}' from s_answer where what='orsay')||' '||(pg_temp.wine('orsay')<>pg_temp.wine('typed')),'added true','and the entry gets its own once the person said so');
select is(pg_temp.add(1,32,pg_temp.entry(990000001))#>>'{result,wine,wineId}',pg_temp.wine('orsay')::text,'which the next one gets without a question');

-- A load keeps its plans, and one made while the tables were empty would read all of them for each row.
select is((select string_agg(p.proname,' ' order by p.proname) from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proconfig @> array['enable_seqscan=off']),'index_xwines xwines_changed','a load never reads a whole table for one row');

-- Who and what is refused.
select is(pg_temp.said(format('select pg_temp.add(%s,%s,%L,%L)',who,k,w,v)),a,what) from (values
 (1,40,'{"catalog":"lwin","entryId":"990000001"}','null','42501 WINES_NOT_FOUND','LWIN is not here yet'),(1,41,'{"catalog":"xwines","entryId":"990000099"}','null','42501 WINES_NOT_FOUND','no such entry'),
 (1,42,'{"catalog":"xwines","entryId":"0990000003"}','null','42501 WINES_NOT_FOUND','an id that starts with a zero'),(1,43,'{"catalog":"xwines","entryId":"999999999999999999"}','null','42501 WINES_NOT_FOUND','one that is too big'),
 (1,44,'{"catalog":"xwines","entryId":"990000021"}','null','42501 WINES_NOT_FOUND','an entry without a name'),(1,45,'{"catalog":"xwines","entryId":"990000003","name":"x"}','null','22023 WINES_REQUEST_INVALID','facts from the caller'),
 (1,46,'{"catalog":"xwines","entryId":"990000003"}','2199','PT422 WINES_YEAR_AHEAD','a year that has not come'),(4,47,'{"catalog":"xwines","entryId":"990000003"}','null','42501 PEOPLE_NOT_JOINED','not without joining')) v(who,k,w,v,a,what);
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin
  execute p_first;execute q into answer;raise exception using errcode='P0223',message=coalesce(answer,'null');
 exception when sqlstate 'P0223' then return sqlerrm;when others then return sqlstate||' '||sqlerrm;end;
end $$;
create function pg_temp.hide() returns text language sql as $$
 select format('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(%L,%L,1,%L,%L,%L,1,%L,%L)','wine_page',pg_temp.wine('block'),'hide','false_wine','x',pg_temp.actor(3),pg_temp.member(3)) $$;
select is(pg_temp.after(pg_temp.hide(),$$select pg_temp.add(1,50,pg_temp.entry(990000005))::text$$),'42501 WINES_NOT_FOUND','an entry whose page is hidden can''t be added');
select is(pg_temp.after(pg_temp.hide(),$$select pg_temp.keys('{"text":"hill"}')$$),'hills','nor found');
select is(pg_temp.after(format('update public.wine_pages set merged_into=%L where wine_id=%L',pg_temp.wine('typed'),pg_temp.wine('block')),$$select pg_temp.add(1,51,pg_temp.entry(990000005))#>>'{result,wine,wineId}'$$),pg_temp.wine('typed')::text,'one whose page was merged answers the page that stands');
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind='wine_page'$$,$$select pg_temp.add(1,52,pg_temp.entry(990000003))::text$$),'42501 SAFETY_NOT_OPEN','and the switch holds');

-- A newer catalog.
update public.xwines_catalog set region_name='Côte Fictive',grapes=array['Gamay'],name='Block 43',vintages=array[2011] where wine_id=990000005;
select is((select concat_ws('|',w.name,w.region,w.grapes,w.country) from public.wine_pages w where w.wine_id=pg_temp.wine('block')),'Block 42 Pinot Noir|Côte Fictive|{Gamay}|france','a page keeps its names, and its facts follow the entry');
select is(pg_temp.years(public.public_wine_page(pg_temp.wine('block'),null)),'1998 2016 2020','it keeps its vintages');
select is(pg_temp.keys('{"text":"fictive"}'),'page Block 42 Pinot Noir','and is found by the new facts');
update public.xwines_catalog set name='Vecchio' where wine_id=990000006;
select is(coalesce(pg_temp.keys('{"text":"hills"}'),'none')||' '||pg_temp.keys('{"text":"vecchio"}'),'none hills','an entry is found by its words of now');
create temporary table s_before as select e.ctid at,e.entry_id from member_internal.xwines_entries e;
update public.xwines_catalog set name=name,rating_count=7 where wine_id>990000000;
select is((select count(*)::integer from s_before b join member_internal.xwines_entries e on e.entry_id=b.entry_id and e.ctid=b.at),(select count(*)::integer from s_before),'a load that says the same writes nothing');
delete from public.xwines_catalog where wine_id in (990000005,990000006);
select is(coalesce(pg_temp.keys('{"text":"vecchio"}'),'none')||' '||pg_temp.keys('{"text":"fictive"}'),'none page Block 42 Pinot Noir','an entry that goes takes no page with it');

-- Pages of twenty: thirty pages and then fifty entries, every one once.
insert into public.wine_pages(added_by,producer,name) select pg_temp.member(2),'Zz '||(i%7),'Walk' from generate_series(1,30) i;
insert into public.xwines_catalog(wine_id,winery_name,name,vintages) select 990000100+i,'Zz '||(i%7),'Walk',case when i%2=0 then array[1990+i%3] else '{}' end from generate_series(1,50) i;
create function pg_temp.walk(p_query jsonb) returns text language plpgsql as $$
declare j jsonb;place text;pages text:='';ids text[]:='{}';kinds text:='';
begin
 loop
  j:=pg_temp.find(p_query||case when place is null then '{}' else jsonb_build_object('cursor',place) end);
  pages:=pages||jsonb_array_length(j->'wines')||' ';ids:=ids||array(select coalesce(w->>'wineId',w#>>'{entry,entryId}') from jsonb_array_elements(j->'wines') w);
  kinds:=kinds||(select string_agg(case w->>'from' when 'page' then 'p' else 'c' end,'' order by o) from jsonb_array_elements(j->'wines') with ordinality x(w,o));
  place:=j->>'next';exit when place is null;
 end loop;
 return pages||(select count(distinct x) from unnest(ids) x)||' '||(kinds ~ '^p*c*$');
end $$;
select is(pg_temp.walk(q),a,'each wine once, pages first: '||q::text) from (values('{"text":"zz walk"}'::jsonb,'20 20 20 20 80 true'),('{"text":"wal","order":"oldest"}','20 20 20 20 80 true'),
 ('{"text":"walk","order":"newest"}','20 20 20 20 80 true'),('{"text":"walk","from":"catalog"}','20 20 10 50 true'),('{"text":"walk","from":"page"}','20 10 30 true')) v(q,a);
create temporary table s_next as select pg_temp.find('{"text":"walk","from":"catalog"}')->>'next' place;
select is(pg_temp.said(format('select pg_temp.find(%L)',jsonb_build_object('text','walk','from','catalog','cursor',translate(encode(convert_to(case when k=8 and v='null' then j-8 else jsonb_set(j,array[k::text],v) end::text,'UTF8'),'base64'),E'\n','')))),
 '22023 WINES_REQUEST_INVALID',format('a place with %s at %s',v,k)) from (select convert_from(decode(place,'base64'),'UTF8')::jsonb j from s_next) n,(values(8,'null'::jsonb),(8,'2'),(8,'0'),(8,'"1"'),(6,'"x"'),(6,'"99999999999"')) x(k,v);

select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_pages where xwines_id is not null) then
  raise exception using errcode='55000',message='XWINES_SEARCH_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','XWINES_SEARCH_DOWN_REQUIRES_NO_ROWS','the down file refuses while a page came from an entry');
select * from finish();
