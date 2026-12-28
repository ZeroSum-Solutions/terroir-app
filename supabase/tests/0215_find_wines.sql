-- 0215: finding wine pages, and the gate before a label photo is read. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The rows of s_wine and s_fit are read by
-- src/test/contracts/pilot-find-matrix.test.ts too, which holds them against `fitOf`: so the database and the version in memory can't
-- drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.wine_pages cascade;

-- 1 ana, 2 ben, 3 mia moderates, 4 has not joined, 5 old has an old age answer, 6 sue is suspended.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2151000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2152000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- "ok" or the refusal; and the same after something else, all of it undone.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin
  execute p_first;execute q into answer;raise exception using errcode='P0215',message=coalesce(answer,'null');
 exception when sqlstate 'P0215' then return sqlerrm;when others then return sqlstate||' '||sqlerrm;end;
end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,6) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0215-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,6) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'ana_0215'),(2,'ben_0215'),(3,'mia_0215'),(5,'old_0215'),(6,'sue_0215')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(3));

-- Rights.
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('public_find_wines','public_wine_choices','start_label_reading') and has_function_privilege(r,p.oid,'execute')),
 'service_role public_find_wines, service_role public_wine_choices','the server alone finds, and nobody starts a reading while there is no reader');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');
select is((select string_agg(r||' '||p||' '||t,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p,unnest(array['wine_words','wine_word_gaps','wine_page_words']) t
 where has_table_privilege(r,'member_internal.'||t,p)),null,'nobody reads or writes the words');
select is((select bool_and(relrowsecurity) from pg_class where oid in ('member_internal.wine_words'::regclass,'member_internal.wine_word_gaps'::regclass,'member_internal.wine_page_words'::regclass)),true,'row security is on');
select is((select string_agg(p.proname,' ' order by p.proname) from pg_proc p where p.pronamespace='public'::regnamespace and p.proconfig @> array['statement_timeout=4s']),'public_find_wines public_wine_choices','a search has a time limit');

-- Nothing is there yet.
select is(public.public_find_wines('{"view":"find"}'),'{"wines":[],"next":null,"catalogs":[]}','an empty list on a new machine');
select is(public.public_wine_choices(null),'{"styles":[],"countries":[],"regions":[],"grapes":[],"years":null}','and nothing to choose from');

-- The wines of the rows below. Ids follow the order.
create temporary table s_wine(n integer generated always as identity,key text primary key,wine jsonb,id uuid);
insert into s_wine(key,wine) values
 -- wines
 ('orsay','{"producer":"Château d’Orsay","name":"Cuvée L''Étoile","style":"red","country":"France","region":"Bordeaux","grapes":["Merlot","Cabernet Franc"],"vintages":[2019,2016]}'),
 ('cava','{"producer":"Celler Col·lecció","name":"Brut","style":"sparkling","country":"Spain","region":"Penedès","grapes":["Xarel·lo"],"vintages":["non_vintage"]}'),
 ('strasse','{"producer":"Weingut Straße","name":"Œuvre № 5","style":"white","country":"Germany","region":"Mosel","grapes":["Riesling"],"vintages":[2021]}'),
 ('gora','{"producer":"Винарня Гора","name":"Река","style":"red","country":"Bulgaria","region":null,"grapes":[],"vintages":[]}'),
 ('block','{"producer":"Hill Estate","name":"Block 42 Pinot Noir","style":"red","country":"france","region":"Burgundy","grapes":["Pinot Noir"],"vintages":[2016,1998]}'),
 ('hills','{"producer":"Hill Estate","name":"Hill Hill","style":null,"country":null,"region":null,"grapes":[],"vintages":[]}'),
 ('kanji','{"producer":"山田ワイナリー","name":"ガメイ 𠀀abc","style":"red","country":"Japan","region":"Yamanashi","grapes":["Gamay"],"vintages":[2020]}');
 -- end of wines
update s_wine set id=('f2153000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
create function pg_temp.wine(p text) returns uuid language sql as $$ select w.id from s_wine w where w.key=$1 $$;
insert into public.wine_pages(wine_id,added_by,added_at,producer,name,style,country,region,grapes)
 select id,pg_temp.member(1),timestamptz '2026-01-01'+n*interval '1 day',wine->>'producer',wine->>'name',wine->>'style',wine->>'country',wine->>'region',array(select jsonb_array_elements_text(wine->'grapes')) from s_wine;
insert into public.wine_page_editions(wine_id,year) select w.id,case when v<>'"non_vintage"' then v::text::integer end from s_wine w,jsonb_array_elements(w.wine->'vintages') v;

create temporary table s_fit(words text,key text,fit text,missing integer,others integer,primary key(words,key));
insert into s_fit values
 -- fits
 ('chateau dorsay','orsay','exact',0,2),
 ('Orsay','orsay','exact',0,3),
 ('d''Orsay letoile','orsay','exact',0,2),
 ('etoile','orsay','exact',0,3),
 ('CUVÉE bordeaux merlot','orsay','exact',0,3),
 ('orsay 2019','orsay','exact',0,3),
 ('orsay 2018','orsay','part',1,3),
 ('orsay nv','orsay','part',1,3),
 ('chateu orsay','orsay','close',0,2),
 ('chataeu orsay','orsay','close',0,2),
 ('chatteau','orsay','close',0,3),
 ('chatxxu','orsay',null,null,null),
 ('cha','orsay','close',0,3),
 ('c','orsay',null,null,null),
 ('orsya','orsay','close',0,3),
 ('orsay hill','orsay','part',1,3),
 ('orsay hill estate','orsay',null,null,null),
 ('orsay orsay hill','orsay','part',1,3),
 ('orsay hill hill','orsay',null,null,null),
 ('colleccio','cava','exact',0,2),
 ('coŀlecció','cava','exact',0,2),
 ('col leccio','cava','exact',0,2),
 ('col·leccio brut nv','cava','exact',0,1),
 ('xarello','cava','exact',0,3),
 ('brot','cava',null,null,null),
 ('strasse oeuvre no 5','strasse','exact',0,1),
 ('STRAẞE','strasse','exact',0,4),
 ('œuvre 6','strasse','part',1,4),
 ('гора','gora','exact',0,2),
 ('ГОРА река','gora','exact',0,1),
 ('винарна','gora','close',0,2),
 ('рекка','gora',null,null,null),
 ('block 42','block','exact',0,4),
 ('block 43','block','part',1,5),
 ('block 4','block','part',1,5),
 ('pinto noir','block','close',0,4),
 ('hill 1998 burgundy','block','exact',0,5),
 ('hill','hills','exact',0,1),
 ('hill estate','hills','exact',0,0),
 ('山田','kanji','close',0,2),
 ('ガメイ','kanji','exact',0,2),
 ('𠀀abc','kanji','exact',0,2),
 ('𠀀abd','kanji',null,null,null),
 ('.*','block',null,null,null),
 ('% _','block',null,null,null);
 -- end of fits
select is((select concat_ws(' ',f.fit,f.missing,f.others) from member_internal.fit_wines(r.words) f where f.wine_id=pg_temp.wine(r.key)),nullif(concat_ws(' ',r.fit,r.missing,r.others),''),
 r.words||' for '||r.key) from s_fit r;
-- What bounds the work of a search: each word is there once, however many pages have it.
select is((select string_agg(w.word,' ') from member_internal.wine_page_words w where not exists(select 1 from member_internal.wine_words v where v.word=w.word)),null,'every word of a page is one that typed words are compared with');
select is((select string_agg(v.word,' ') from member_internal.wine_words v left join (select g.word,count(*) n from member_internal.wine_word_gaps g group by g.word) g on g.word=v.word
 where char_length(v.word)>=5 and v.word collate "default" ~ '^[[:alpha:]]+$' and coalesce(g.n,0)<>(select count(*) from member_internal.word_gaps(v.word))),null,'and has each form with a letter left out');
select is((select string_agg(x.typed,' ') from unnest(array['chateu','chateaux','chatexu','chaetau','hcateau','chatea','xchateau','hateau']) x(typed)
 where not exists(select 1 from member_internal.word_gaps(x.typed) a(gap) join member_internal.word_gaps('chateau') b(gap) using(gap))),null,'a letter less, more, other or swapped has a form in common');
select is((select concat_ws(' ',f.fit,f.missing,f.others) from member_internal.fit_wines((select string_agg('chatea'||chr(96+i),' ') from generate_series(1,25) i)) f where f.wine_id=pg_temp.wine('orsay')),'close 0 3','twenty-five words near the same one');
select is((select concat_ws(' ',f.fit,f.missing,f.others) from member_internal.fit_wines(rtrim(repeat('orsay ',30)||repeat('hill ',29))) f where f.wine_id=pg_temp.wine('orsay')),'part 29 3','each time a word is typed counts');
select is((select count(*)::integer from (select f.wine_id from s_fit r cross join lateral member_internal.fit_wines(r.words) f group by r.words,f.wine_id having count(*)>1) x),0,'a page is in a list once');

-- The words follow the page.
select is(pg_temp.after(format('update public.wine_pages set name=%L where wine_id=%L','Rosso Vecchio',pg_temp.wine('block')),
 format('select string_agg(w||%L||(select count(*) from member_internal.fit_wines(w) f where f.wine_id=%L),%L order by w) from unnest(array[%L,%L]) w','=',pg_temp.wine('block'),' ','block','vecchio')),'block=0 vecchio=1','a page is found by its words of now');

-- What a list says.
create function pg_temp.find(p_more jsonb) returns jsonb language sql as $$ select public.public_find_wines('{"view":"find"}'::jsonb||p_more) $$;
create function pg_temp.keys(p_more jsonb) returns text language sql as $$
 select string_agg(s.key,' ' order by o) from jsonb_array_elements(pg_temp.find(p_more)->'wines') with ordinality x(w,o) join s_wine s on s.id=(w->>'wineId')::uuid $$;
select is(pg_temp.find('{"text":"xarello"}'),jsonb_build_object('next',null,'catalogs','[]'::jsonb,'wines',jsonb_build_array(jsonb_build_object('from','page','wineId',pg_temp.wine('cava'),'checked',false,
 'origin',member_internal.member_origin(),'producer','Celler Col·lecció','name','Brut','style','sparkling','country','Spain','region','Penedès','years',null,'fit','exact'))),'the whole answer');
select ok(pg_temp.find('{}')::text not like '%'||pg_temp.member(1)||'%' and pg_temp.find('{}')::text not like '%ana_0215%','and nothing about who added it');
select is(pg_temp.keys(q),k,what) from (values
 ('{}'::jsonb,'cava orsay block hills strasse gora kanji','by producer, then name'),
 ('{"text":"hill"}','hills block','fewer other words first'),
 ('{"text":"hill estate 2016"}','block hills','exact before part'),
 ('{"text":"nothing like it"}',null,'no wine'),
 ('{"text":"!!!"}',null,'signs alone find nothing'),
 ('{"from":"page"}','cava orsay block hills strasse gora kanji','pages alone'),
 ('{"from":"catalog","text":"hill"}',null,'no catalog is searched yet'),
 ('{"style":"red"}','orsay block gora kanji','a style'),
 ('{"country":"FRANCE"}','orsay block','a country in any letters'),
 ('{"country":"Fran"}',null,'but whole'),
 ('{"region":"penedes"}','cava','a region without its accent'),
 ('{"country":"---"}',null,'signs alone are no country, so not that of a page without one'),
 ('{"region":"---"}',null,'nor a region'),
 ('{"grape":"---"}',null,'nor a grape'),
 ('{"grape":"pinot-noir"}','block','a grape without its sign'),
 ('{"grape":"pinot"}',null,'a grape is whole too'),
 ('{"country":"France","grape":"Merlot","text":"orsay"}','orsay','words and facts'),
 ('{"fromYear":2016}','orsay block strasse kanji','from a year on'),
 ('{"toYear":2016}','orsay block','up to a year'),
 ('{"fromYear":2017,"toYear":2018}',null,'a year between the vintages is none of them'),
 ('{"order":"oldest"}','block orsay kanji strasse cava hills gora','the oldest first, those without a year last'),
 ('{"order":"newest"}','strasse kanji orsay block cava hills gora','the newest first, those without a year last'),
 ('{"order":"newest","toYear":2016}','orsay block','by the vintages between the years'),
 ('{"order":"oldest","text":"hill orsay"}','block orsay hills','a year goes before the fit')) v(q,k,what);

-- What the server never passes on.
select is(pg_temp.said(format('select public.public_find_wines(%L)',q)),'22023 WINES_REQUEST_INVALID','refused: '||coalesce(left(q,70),'none')) from unnest(array[null,'1','[]','{}','{"view":"wine"}','{"view":"find","more":1}',
 '{"view":"find","text":""}','{"view":"find","text":7}','{"view":"find","text":null}',format('{"view":"find","text":"%s"}',repeat('a',201)),'{"view":"find","from":"catalog"}','{"view":"find","from":"lwin"}','{"view":"find","style":"orange"}',
 '{"view":"find","country":""}','{"view":"find","grape":["a"]}','{"view":"find","order":"fit"}','{"view":"find","fromYear":"2016"}','{"view":"find","fromYear":2016.5}','{"view":"find","fromYear":1799}','{"view":"find","toYear":2201}','{"view":"find","toYear":1e400}',
 '{"view":"find","fromYear":2017,"toYear":2016}','{"view":"find","cursor":"x"}','{"view":"find","cursor":"%%%"}','{"view":"find","cursor":"/w=="}',format('{"view":"find","cursor":"%s"}',encode('[1]','base64')),
 format('{"view":"find","cursor":"%s"}',encode('null','base64')),'{"view":"find","from":"catalog","text":"a","cursor":"x"}']) q;
select is(pg_temp.said(format('select public.public_wine_choices(%L)',c)),'22023 WINES_REQUEST_INVALID','no such country') from unnest(array['',repeat('a',201)]) c;

-- Choices.
create function pg_temp.choices(p_list text,p_country text default null) returns text language sql as $$
 select string_agg((c->>'value')||' '||(c->>'wines'),', ' order by o) from jsonb_array_elements(public.public_wine_choices(p_country)->p_list) with ordinality x(c,o) $$;
select is(pg_temp.choices('styles'),'red 4, white 1, sparkling 1','styles in the order of a list');
select is(pg_temp.choices('countries'),'France 2, Bulgaria 1, Germany 1, Japan 1, Spain 1','the most common first, and one word for one country: that of the page that was first');
select is(pg_temp.choices('regions'),'Bordeaux 1, Burgundy 1, Mosel 1, Penedès 1, Yamanashi 1','regions');
select is(pg_temp.choices('regions','FRANCE'),'Bordeaux 1, Burgundy 1','of one country');
select is(pg_temp.choices('regions','---'),null,'signs alone are no country to choose from');
select is(pg_temp.choices('countries','Spain'),pg_temp.choices('countries'),'which narrows nothing else');
select is(pg_temp.choices('grapes'),'Cabernet Franc 1, Gamay 1, Merlot 1, Pinot Noir 1, Riesling 1, Xarel·lo 1','grapes');
select is(public.public_wine_choices(null)->'years','{"first":1998,"last":2021}','and the years');

-- Values that differ only after a hundred letters are two. Undone, for the counts below.
insert into public.wine_pages(added_by,producer,name,style,country,region,grapes) select pg_temp.member(1),'Long '||x,'Walk','fortified','Chile',repeat('a',100)||x,array[repeat('ß',50)||x] from unnest(array['x','y']) x;
select is((select count(*)::integer from jsonb_array_elements(pg_temp.find(jsonb_build_object(f,repeat(l,100)||'X'))->'wines')),1,'a whole long '||f) from (values('region','a'),('grape','s')) v(f,l);
select is(pg_temp.choices('regions','Chile'),repeat('a',100)||'x 1, '||repeat('a',100)||'y 1','and two choices');
select is(pg_temp.keys(jsonb_build_object('text',repeat('a',100)||'zz')),null,'nor is a long word another one that begins the same');
delete from public.wine_pages where style='fortified';

-- A page that was merged or hidden is in no list and in no count. Whoever reads: the functions don't ask who, and no block works on a page.
create function pg_temp.act(p_key text,p_action text,p_number integer) returns text language sql as $$
 select format('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(%L,%L,%s,%L,%L,%L,1,%L,%L);','wine_page',pg_temp.wine(p_key),p_number,p_action,
  case when p_action='hide' then 'false_wine' end,'x',pg_temp.actor(3),pg_temp.member(3)) $$;
create temporary table s_state(state text,first text,listed boolean);
insert into s_state values('plain','select 1',true),('hidden',pg_temp.act('cava','hide',1),false),('restored',pg_temp.act('cava','hide',1)||pg_temp.act('cava','restore',2),true),
 ('reported and kept',pg_temp.act('cava','dismiss',1),true),('merged',format('update public.wine_pages set merged_into=%L where wine_id=%L',pg_temp.wine('hills'),pg_temp.wine('cava')),false),
 ('its member left',format('select pg_temp.as_user(1);select public.close_membership(%L)',pg_temp.key(90)),true);
select is(pg_temp.after(s.first,$$select concat_ws(' ',pg_temp.keys('{}') like '%cava%',coalesce(pg_temp.keys('{"text":"xarello"}'),'none'),coalesce(pg_temp.choices('countries') like '%Spain%',false))$$),
 case when s.listed then 't cava t' else 'f none f' end,'listed: '||s.state) from s_state s;

-- Pages of twenty. Fifty wines, some with equal names, and every way through them.
insert into public.wine_pages(added_by,producer,name,style) select pg_temp.member(2),'Zz '||(i%7),'Walk '||repeat('w',194*(i%2)+1),'dessert' from generate_series(1,50) i;
insert into public.wine_page_editions(wine_id,year) select p.wine_id,1990+(row_number() over(order by p.wine_id)%3)::integer from public.wine_pages p where p.style='dessert' and p.producer in ('Zz 1','Zz 2','Zz 3');
create function pg_temp.walk(p_query jsonb,out pages text,out all_ids uuid[]) language plpgsql as $$
declare j jsonb;place text;
begin
 pages:='';all_ids:='{}';
 loop
  j:=public.public_find_wines(p_query||case when place is null then '{}' else jsonb_build_object('cursor',place) end);
  pages:=pages||' '||jsonb_array_length(j->'wines');all_ids:=all_ids||array(select (w->>'wineId')::uuid from jsonb_array_elements(j->'wines') with ordinality x(w,o) order by o);
  place:=j->>'next';exit when place is null;
  if place !~ '^[A-Za-z0-9+/=]+$' or length(place)>1600 then raise exception 'a place of % letters',length(place);end if;
 end loop;
end $$;
select is((select w.pages||' '||(select count(distinct x) from unnest(w.all_ids) x) from pg_temp.walk('{"view":"find","style":"dessert"}'::jsonb||q) w),' 20 20 10 50','each wine once: '||q::text)
 from unnest(array['{}','{"text":"zz walk"}','{"text":"wal"}','{"order":"oldest"}','{"order":"newest","text":"zz 1"}']::jsonb[]) q;
create temporary table s_next as select public.public_find_wines('{"view":"find","style":"dessert"}')->>'next' place;
select is(pg_temp.said(format('select public.public_find_wines(%L)',jsonb_build_object('view','find','style','dessert','cursor',place)||q)),a,'a place belongs to its question: '||q::text) from s_next,(values
 ('{}'::jsonb,'ok'),('{"text":"zz"}','22023 WINES_REQUEST_INVALID'),('{"order":"oldest"}','22023 WINES_REQUEST_INVALID'),('{"style":"red"}','22023 WINES_REQUEST_INVALID')) v(q,a);
select is(pg_temp.said(format('select public.public_find_wines(%L)',jsonb_build_object('view','find','style','dessert','cursor',translate(encode(convert_to(jsonb_set(j,array[k],v)::text,'UTF8'),'base64'),E'\n','')))),
 '22023 WINES_REQUEST_INVALID',format('a place with %s at %s',v,k)) from (select convert_from(decode(place,'base64'),'UTF8')::jsonb j from s_next) n,
 (select k::text,'null'::jsonb v from generate_series(0,7) k union all values('0','"1"'::jsonb),('4','1'),('6','"x"'),('3','1.5e99')) x;

-- Before a label photo is read. Nothing is kept but the use.
create function pg_temp.start(who integer) returns text language sql as $$ select pg_temp.said(format('select pg_temp.as_user(%s);select public.start_label_reading()',coalesce(who::text,'null'))) $$;
create function pg_temp.used(who integer) returns integer language sql as $$ select count(*)::integer from member_internal.allowance_uses u where u.actor_id=pg_temp.actor(who) and u.action='read_label' $$;
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(6),1,'suspend','spam','x',1,pg_temp.actor(3),pg_temp.member(3),pg_temp.actor(6));
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(5),'age-0','US','local-synthetic');
select is(pg_temp.start(who),a,'a reading for '||what) from (values(1,'ok','a member'),(3,'ok','a moderator'),(4,'42501 PEOPLE_NOT_JOINED','one who has not joined'),
 (5,'42501 PEOPLE_AGE_NEEDED','an old age answer'),(6,'42501 SAFETY_SUSPENDED','a suspended member')) v(who,a,what);
select ok(pg_temp.start(null) ~ '^(28000|42501) ','nobody signed in: '||pg_temp.start(null));
select is(pg_temp.used(1)||' '||pg_temp.used(6),'1 0','each reading is counted, a refused one is not');
select is((select count(*)::integer from generate_series(1,59) i where pg_temp.start(1)='ok'),59,'sixty in an hour');
select is(pg_temp.start(1),'54000 SAFETY_SLOW_DOWN','and no more');
select is(pg_temp.start(2),'ok','which is each person''s own number');
select throws_ok($down$do $$begin
 if exists(select 1 from member_internal.allowance_uses u where u.action='read_label' and u.used_at>now()-interval '1 hour') then
  raise exception using errcode='55000',message='FIND_WINES_DOWN_REQUIRES_NO_READING';end if;
end $$;$down$,'55000','FIND_WINES_DOWN_REQUIRES_NO_READING','the down file refuses');
select * from finish();
