-- 0239: joining two pages of the same wine, and a moderator's check of a page. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Its commands are also tried with the rules of the port, by
-- src/test/contracts/pilot-merge-matrix.test.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What people or a loaded catalog left in this database is out of the way until the rollback. An entry of this suite has an id that no catalog has.
truncate public.wine_pages cascade;
truncate member_internal.xwines_entries cascade;

-- 1 ana and 2 ben add and suggest, 3 mia and 4 max moderate, 5 eve asks and adds nothing, 6 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2391000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2392000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
create function pg_temp.key() returns uuid language sql as $$ select pg_temp.key(nextval('pg_temp.s_key')::integer) $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- The answer to a question after a change that is then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin
  execute p_first;execute q into answer;raise exception using errcode='P0239',message=coalesce(answer,'null');
 exception when sqlstate 'P0239' then return sqlerrm;when others then return sqlstate||' '||sqlerrm;end;
end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,6) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0239-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,6) i;
insert into s_member select i,pg_temp.join_as(i,h),null from (values(1,'ana_0239'),(2,'ben_0239'),(3,'mia_0239'),(4,'max_0239'),(5,'eve_0239')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(3)),(pg_temp.actor(4));

-- Pages. hill was typed by ana, twin by ben from an entry of the catalog, old by ben and is part of twin already, far by ana, sea by max the moderator.
create temporary table s_page(key text primary key,id uuid default gen_random_uuid());
create function pg_temp.w(p text) returns uuid language sql as $$ select coalesce((select x.id from pg_temp.s_page x where x.key=p),pg_temp.key(999)) $$;
insert into s_page(key) select unnest(array['hill','twin','old','far','sea']);
insert into public.xwines_catalog(wine_id,winery_name,name,type,country,region_name,grapes,vintages,has_non_vintage) values(990000001,'Zz Suite Estate','Hill Red','Red','Italy','Piedmont',array['Nebbiolo'],array[2018,2019],true);
insert into public.wine_pages(wine_id,added_by,producer,name,style,country,region,grapes,xwines_id) values
 (pg_temp.w('hill'),pg_temp.member(1),'Zz Suite Estate','Red Hill','red','Italy','Toscana',array['Sangiovese','Merlot'],null),(pg_temp.w('twin'),pg_temp.member(2),'Zz Suite Estate','Hill Red','red','Italy','Piedmont',array['Nebbiolo'],990000001),
 (pg_temp.w('old'),pg_temp.member(2),'Zz Suite Estate','Hil Red',null,null,null,'{}',null),(pg_temp.w('far'),pg_temp.member(1),'Zz Far Estate','Far White','white',null,null,'{}',null),(pg_temp.w('sea'),pg_temp.member(4),'Zz Sea Estate','Sea White','white',null,null,'{}',null);
update public.wine_pages set merged_into=pg_temp.w('twin') where wine_id=pg_temp.w('old');
insert into public.wine_page_editions(wine_id,year,from_entry) values(pg_temp.w('hill'),2019,false),(pg_temp.w('hill'),2021,false),(pg_temp.w('twin'),2018,true),(pg_temp.w('twin'),2019,true),(pg_temp.w('twin'),null,true),(pg_temp.w('twin'),2016,false),
 (pg_temp.w('old'),2016,false);
create function pg_temp.ed(p text,y integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.w(p) and e.year is not distinct from y $$;
create function pg_temp.page(p text) returns jsonb language sql as $$ select public.public_wine_page(pg_temp.w(p),null) $$;

-- Commands.
create function pg_temp.suggest(who integer,k uuid,goes text,stays text) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.suggest_wine_merge(k,jsonb_build_object('kind','suggest_merge','wineId',pg_temp.w(goes),'intoId',pg_temp.w(stays)));end $$;
create function pg_temp.asks(who integer,goes text,stays text) returns text language sql as $$ select pg_temp.said(format('select pg_temp.suggest(%s,pg_temp.key(),%L,%L)',who,goes,stays)) $$;
create function pg_temp.decide(who integer,k uuid,p_merge uuid,yes boolean) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.decide_wine_merge(k,jsonb_build_object('kind','decide_merge','mergeId',p_merge,'accept',yes));end $$;
-- The suggestion that waits for two pages, or an id that nothing has.
create function pg_temp.pair(a text,b text) returns uuid language sql as $$ select coalesce((select m.merge_id from public.wine_merges m where m.ended_at is null and m.goes_id in (pg_temp.w(a),pg_temp.w(b)) and m.stays_id in (pg_temp.w(a),pg_temp.w(b))),pg_temp.key(998)) $$;
create function pg_temp.judges(who integer,a text,b text,yes boolean) returns text language sql as $$ select pg_temp.said(format('select pg_temp.decide(%s,pg_temp.key(),%L,%L)',who,pg_temp.pair(a,b),yes)) $$;
create function pg_temp.check_page(who integer,k uuid,p text,wrong text default '',seen text default null) returns jsonb language plpgsql as $$
declare version text:=coalesce(seen,public.public_wine_page(pg_temp.w(p),null)->>'factsVersion');
begin perform pg_temp.as_user(who);return public.check_wine_page(k,jsonb_build_object('kind','check_wine','wineId',pg_temp.w(p),'seen',version,'wrong',to_jsonb(string_to_array(wrong,' '))));end $$;
create function pg_temp.checks(who integer,p text,wrong text default '',seen text default repeat('0',64)) returns text language sql as $$ select pg_temp.said(format('select pg_temp.check_page(%s,pg_temp.key(),%L,%L,%L)',who,p,wrong,seen)) $$;
create function pg_temp.queue(who integer,after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_wine_merges(after);end $$;
create function pg_temp.waits(who integer) returns text language sql as $$ select coalesce(string_agg((x#>>'{goes,name}')||' to '||(x#>>'{stays,name}'),', ' order by n),'none') from jsonb_array_elements(pg_temp.queue(who)->'merges') with ordinality l(x,n) $$;
create function pg_temp.hides(p text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values('wine_page',pg_temp.w(p),1,'hide','false_wine','Made up',1,pg_temp.actor(3),pg_temp.member(3)) $$;
-- Whether this transaction holds a page or a person, and whether it held a row.
create function pg_temp.held(p uuid,what text default 'safety_item:wine_page:') returns boolean language sql as $$ select exists(select 1 from pg_locks l where l.locktype='advisory' and l.granted and l.pid=pg_backend_pid()
 and (l.classid::bigint<<32)|l.objid::bigint=pg_catalog.hashtextextended(what||p,202)) $$;
create function pg_temp.grant_held(i integer) returns boolean language sql as $$ select g.xmax<>'0' from public.moderator_grants g where g.actor_id=pg_temp.actor(i) $$;

-- Rights.
select is((select string_agg(r||' '||p||' '||t,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate','references','trigger']) p,
 unnest(array['wine_merges','wine_merge_decisions','wine_page_checks']) t where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class c where c.oid in ('public.wine_merges'::regclass,'public.wine_merge_decisions'::regclass,'public.wine_page_checks'::regclass) and c.relrowsecurity and not exists(select 1 from pg_policy p where p.polrelid=c.oid)),3,'row security is on, without a policy');
select is((select string_agg(r||' '||p.proname||' '||p.provolatile::text||' '||p.prosecdef||' '||array_to_string(p.proconfig,','),', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('suggest_wine_merge','decide_wine_merge','check_wine_page','read_wine_merges') and has_function_privilege(r,p.oid,'execute')),
 'authenticated check_wine_page v true search_path="", authenticated decide_wine_merge v true search_path="", authenticated read_wine_merges s true search_path="", authenticated suggest_wine_merge v true search_path=""','signed-in people alone have the functions');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');
select is((select hourly from public.write_allowances where action='suggest_merge'),20,'twenty suggestions in an hour');

-- The shape of a command: M, W and V stand for an id, another id and a version.
create temporary table s_shape(command text,fits boolean);
insert into s_shape values
-- shapes
 ('{"kind":"suggest_merge","wineId":"M","intoId":"W"}',true),
 ('{"kind":"suggest_merge","wineId":"M"}',false),
 ('{"kind":"suggest_merge","wineId":"M","intoId":null}',false),
 ('{"kind":"suggest_merge","wineId":"M","intoId":"hill"}',false),
 ('{"kind":"suggest_merge","wineId":"M","intoId":"W","why":"x"}',false),
 ('{"kind":"suggest_merge","wineId":["M"],"intoId":"W"}',false),
 ('{"kind":"decide_merge","mergeId":"M","accept":true}',true),
 ('{"kind":"decide_merge","mergeId":"M","accept":false}',true),
 ('{"kind":"decide_merge","mergeId":"M"}',false),
 ('{"kind":"decide_merge","mergeId":"M","accept":"true"}',false),
 ('{"kind":"decide_merge","mergeId":"M","accept":null}',false),
 ('{"kind":"decide_merge","mergeId":1,"accept":true}',false),
 ('{"kind":"decide_merge","mergeId":"M","accept":true,"wineId":"W"}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":[]}',true),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":["style","country","region","grapes"]}',true),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":["style","style"]}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":["name"]}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":[["style"]]}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":[null]}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":"style"}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V","wrong":null}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"V"}',false),
 ('{"kind":"check_wine","wineId":"M","seen":"v","wrong":[]}',false),
 ('{"kind":"check_wine","wineId":"M","seen":null,"wrong":[]}',false),
 ('{"kind":"check_wine","wineId":"M","wrong":[]}',false);
-- end of shapes
create function pg_temp.shape(p_function text,c text) returns text language plpgsql as $$ begin perform pg_temp.as_user(6);
 return pg_temp.said(format('select public.%I(%L,%L)',p_function,pg_temp.key(),replace(replace(replace(c,'"M"',to_json(pg_temp.key(997))::text),'"W"',to_json(pg_temp.key(996))::text),'"V"','"'||repeat('a',64)||'"')));end $$;
-- 6 has not joined, which is asked once the command is right.
select is(pg_temp.shape(case split_part(command,'"',4) when 'suggest_merge' then 'suggest_wine_merge' when 'decide_merge' then 'decide_wine_merge' else 'check_wine_page' end,command),
 case when fits then '42501 PEOPLE_NOT_JOINED' else '22023 WINES_REQUEST_INVALID' end,command) from s_shape;
select is((select string_agg(distinct pg_temp.shape(f,command),', ') from s_shape,unnest(array['suggest_wine_merge','decide_wine_merge','check_wine_page']) f
 where fits and f<>case split_part(command,'"',4) when 'suggest_merge' then 'suggest_wine_merge' when 'decide_merge' then 'decide_wine_merge' else 'check_wine_page' end),'22023 WINES_REQUEST_INVALID','and no command goes to another function');
select is((select string_agg(distinct pg_temp.said(format('select public.%I(%s,%L)',f,k,c)),', ') from unnest(array['suggest_wine_merge','decide_wine_merge','check_wine_page']) f,(values('null','{}'),('pg_temp.key()',null),('pg_temp.key()','1'),('pg_temp.key()','[]')) v(k,c)),'22023 WINES_REQUEST_INVALID','nor one without a key or a body');

-- Suggesting.
select is(pg_temp.asks(5,'twin','hill'),'42501 SAFETY_NOT_OPEN','nothing while wine pages are switched off');
update public.surface_switches set is_on=true where kind='wine_page';
create temporary table s_answer(what text primary key,j jsonb);
insert into s_answer values('first',pg_temp.suggest(5,pg_temp.key(1),'twin','hill'));
select is((select j from s_answer where what='first'),jsonb_build_object('version',1,'operationKey',pg_temp.key(1),'kind','suggest_merge','outcome','suggested','mergeId',pg_temp.pair('twin','hill'),'replayed',false),'anyone who joined says that two pages are one wine');
select is(pg_temp.suggest(5,pg_temp.key(1),'twin','hill'),(select j||'{"replayed":true}' from s_answer where what='first'),'the same key gives the same answer');
select is(pg_temp.said($$select pg_temp.suggest(5,pg_temp.key(1),'hill','twin')$$),'23505 WINES_KEY_CONFLICT','and no other command');
select is((select string_agg(x->>'outcome'||' '||(x->>'mergeId'=pg_temp.pair('twin','hill')::text),', ') from (select pg_temp.suggest(2,pg_temp.key(),'twin','hill') x union all select pg_temp.suggest(1,pg_temp.key(),'hill','twin')) q),'unchanged true, unchanged true','a pair waits once, whichever way round and whoever asks');
select is((select concat_ws(' ',count(*),bool_and(m.goes_id=pg_temp.w('twin')),bool_and(m.suggested_by=pg_temp.member(5))) from public.wine_merges m),'1 t t','as the first one said it');
select is(pg_temp.asks(5,g,s),wants,g||' to '||s) from (values('hill','hill','22023 WINES_SAME_PAGE'),('hill','none','42501 WINES_NOT_FOUND'),('none','hill','42501 WINES_NOT_FOUND'),('old','hill','PT409 WINES_MERGE_GONE'),('hill','old','PT409 WINES_MERGE_GONE'),
 ('old','twin','PT409 WINES_MERGE_GONE'),('old','none','42501 WINES_NOT_FOUND')) v(g,s,wants);
select is(pg_temp.after($$select pg_temp.hides('hill')$$,$$select concat_ws(', ',pg_temp.asks(5,'hill','far'),pg_temp.asks(5,'far','hill'))$$),'42501 WINES_NOT_FOUND, 42501 WINES_NOT_FOUND','a hidden page is not found');
select is(pg_temp.after($$select pg_temp.hides('twin')$$,$$select pg_temp.asks(5,'old','far')$$),'42501 WINES_NOT_FOUND','nor one that is part of a hidden one');
select is(pg_temp.asks(6,'far','hill'),'42501 PEOPLE_NOT_JOINED','not without joining');
select is(pg_temp.after($$select pg_temp.as_user(5);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,$$select pg_temp.asks(5,'far','hill')$$),'42501 PEOPLE_CONSENT_NEEDED','nor after taking the agreement back');
select is(pg_temp.after($$select count(pg_temp.suggest(1,pg_temp.key(),'twin','hill')) from generate_series(1,19)$$,$$select pg_temp.asks(1,'far','hill')$$),'54000 SAFETY_SLOW_DOWN','nor the twenty-first in an hour');

select is(pg_temp.after($$select pg_temp.suggest(5,pg_temp.key(),'sea','far')$$,$$select (pg_temp.held(pg_temp.w('sea')) and pg_temp.held(pg_temp.w('far')))::text$$),'true','both pages are held for it');

-- The moderators' list. It grows by far to hill, which ana asks, and sea to hill, which eve asks.
select is(pg_temp.said('select pg_temp.queue(5)'),'42501 SAFETY_NOT_MODERATOR','the list is for moderators');
select is(pg_temp.said('select pg_temp.queue(6)'),'42501 PEOPLE_NOT_JOINED','who joined');
select is(pg_temp.queue(3),jsonb_build_object('merges',jsonb_build_array(jsonb_build_object('mergeId',pg_temp.pair('twin','hill'),
 'goes',jsonb_build_object('from','page','wineId',pg_temp.w('twin'),'checked',false,'origin',member_internal.xwines_origin(),'producer','Zz Suite Estate','name','Hill Red','style','red','country','Italy','region','Piedmont','years','{"first":2016,"last":2019}'::jsonb),
 'stays',jsonb_build_object('from','page','wineId',pg_temp.w('hill'),'checked',false,'origin',member_internal.member_origin(),'producer','Zz Suite Estate','name','Red Hill','style','red','country','Italy','region','Toscana','years','{"first":2019,"last":2021}'::jsonb),
 'suggestedAt',(select member_internal.moment(m.suggested_at) from public.wine_merges m))),'next',null),'both pages as in a list, and nothing about who asked');
select is(pg_temp.asks(1,'far','hill')||' '||pg_temp.asks(5,'sea','hill'),'ok ok','two more');
select is(pg_temp.waits(3)||' | '||pg_temp.waits(4),'Hill Red to Red Hill, Far White to Red Hill, Sea White to Red Hill | Hill Red to Red Hill, Far White to Red Hill','longest first, without those about a page of one''s own');
select is(pg_temp.after(format('update public.wine_merges set suggested_by=%L where goes_id=%L',pg_temp.member(3),pg_temp.w('far')),'select pg_temp.waits(3)'),'Hill Red to Red Hill, Sea White to Red Hill','or that one asked');
select is(pg_temp.after($$select pg_temp.hides('far')$$,'select pg_temp.waits(3)'),'Hill Red to Red Hill, Sea White to Red Hill','and without a hidden page');
select is(pg_temp.after($$select pg_temp.hides('hill')$$,'select pg_temp.waits(3)'),'none','whichever of the two it is');
select is(pg_temp.said($$select pg_temp.queue(3,'x')$$),'22023 WINES_REQUEST_INVALID','a place that no list gave');
-- Fifty at a time: 120 made-up pages, and the first of the second and of the third part was asked at the same moment as the one before it.
create function pg_temp.crowd() returns void language sql as $$
 with p as (insert into public.wine_pages(added_by,producer,name) select pg_temp.member(1),'Zz Crowd','Wine '||i from generate_series(1,120) i returning wine_id,name),
 n as (select wine_id,substr(name,6)::integer i from p)
 insert into public.wine_merges(goes_id,stays_id,suggested_by,suggested_at) select n.wine_id,pg_temp.w('hill'),pg_temp.member(1),'2026-01-01'::timestamptz+make_interval(mins=>n.i-case when n.i in (51,101) then 1 else 0 end) from n $$;
create function pg_temp.walk(who integer) returns text language plpgsql as $$
declare place text;j jsonb;sizes text;names text[]:='{}';
begin
 loop j:=pg_temp.queue(who,place);sizes:=concat_ws(' ',sizes,jsonb_array_length(j->'merges'));
  names:=names||array(select x#>>'{goes,name}' from jsonb_array_elements(j->'merges') with ordinality l(x,n) order by n);place:=j->>'next';exit when place is null;end loop;
 return sizes||', '||(select count(distinct x) from unnest(names) x)||' wines, in order '||(names=array(select w.name from public.wine_merges m join public.wine_pages w on w.wine_id=m.goes_id where m.ended_at is null order by m.suggested_at,m.merge_id));end $$;
select is(pg_temp.after('select pg_temp.crowd()','select pg_temp.walk(3)'),'50 50 23, 123 wines, in order true','every one once');
select is(pg_temp.after('select pg_temp.crowd();delete from public.wine_merges where goes_id in (select wine_id from public.wine_pages where producer=''Zz Crowd'' and substr(name,6)::integer>47)','select pg_temp.walk(3)'),'50, 50 wines, in order true','a full page that is the last one says so');

-- Deciding.
select is(pg_temp.grant_held(4),false,'nothing held the grant of max yet');
select is(pg_temp.judges(5,'twin','hill',false),'42501 SAFETY_NOT_MODERATOR','only a moderator decides');
select is(pg_temp.judges(4,'sea','hill',yes),'42501 WINES_NOT_FOUND','not about a page of their own') from unnest(array[true,false]) yes;
select is(pg_temp.after($$select pg_temp.asks(5,'far','sea')$$,$$select pg_temp.judges(4,'far','sea',false)$$),'42501 WINES_NOT_FOUND','also when it is the one that stays');
select is(pg_temp.grant_held(4),true,'their right is held while they decide');
select is(pg_temp.after('select pg_temp.crowd()',$$select concat_ws(' ',pg_temp.held(w.wine_id),pg_temp.held(pg_temp.actor(3),'safety_person:'),pg_temp.decide(3,pg_temp.key(),m.merge_id,false)->>'outcome',pg_temp.held(w.wine_id),pg_temp.held(pg_temp.actor(3),'safety_person:')) from public.wine_merges m join public.wine_pages w on w.wine_id=m.goes_id where w.name='Wine 7'$$),'f f refused t t','and so are the pages, and what a suspension takes');
select is(pg_temp.judges(4,'none','hill',true),'42501 WINES_NOT_FOUND','as about what is not there');
select is(pg_temp.after(format('update public.wine_merges set suggested_by=%L',pg_temp.member(3)),$$select pg_temp.judges(3,'twin','hill',false)$$),'42501 WINES_NOT_FOUND','nor what they asked themselves');
select is(pg_temp.after(format('update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=%L',pg_temp.actor(3)),$$select pg_temp.judges(3,'twin','hill',false)$$),'42501 SAFETY_NOT_MODERATOR','nor once the right was taken away');
select is(pg_temp.after(format('update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=%L;update pg_temp.s_member set id=pg_temp.join_as(4,''max_again'') where i=4',pg_temp.member(4)),$$select concat_ws(' ',pg_temp.member(4)<>(select added_by from public.wine_pages where wine_id=pg_temp.w('sea')),pg_temp.judges(4,'sea','hill',false),pg_temp.judges(4,'far','hill',false))$$),
 't 42501 WINES_NOT_FOUND ok','also under a new member id');
select is(pg_temp.after($$select pg_temp.hides('far')$$,$$select concat_ws(', ',pg_temp.judges(3,'far','hill',true),pg_temp.judges(3,'far','hill',false))$$),'PT409 WINES_MERGE_GONE, ok','a pair with a hidden page can only be refused');
select is(pg_temp.after($$select pg_temp.hides('hill')$$,$$select pg_temp.judges(3,'far','hill',true)$$),'PT409 WINES_MERGE_GONE','whichever of the two it is');
create temporary table s_before as select wine_id,pg_temp.page(key) page,(select string_agg(e.edition_id::text,' ' order by e.year) from public.wine_page_editions e where e.wine_id=p.id) editions from s_page p join public.wine_pages w on w.wine_id=p.id;
insert into s_answer select 'no',pg_temp.decide(3,pg_temp.key(2),m,false)||jsonb_build_object('was',m) from pg_temp.pair('far','hill') m;
select is((select j-'was' from s_answer where what='no'),(select jsonb_build_object('version',1,'operationKey',pg_temp.key(2),'kind','decide_merge','outcome','refused','mergeId',j->'was','replayed',false) from s_answer where what='no'),'a no');
select is(pg_temp.decide(3,pg_temp.key(2),(select (j->>'was')::uuid from s_answer where what='no'),false)->'replayed','true'::jsonb,'kept with its key');
select is((select count(*)::integer from s_page p join s_before b on b.wine_id=p.id where b.page<>pg_temp.page(p.key)),0,'changes no page');
select is(pg_temp.said(format('select pg_temp.decide(4,pg_temp.key(),%L,%L)',(select j->>'was' from s_answer where what='no'),yes)),'PT409 WINES_MERGE_GONE','and is not decided twice') from unnest(array[true,false]) yes;
select is(pg_temp.asks(5,'hill','far')||' '||pg_temp.waits(3),'ok Hill Red to Red Hill, Sea White to Red Hill, Red Hill to Far White','the pair can be asked about again');

-- A yes: twin, with old in it, becomes part of hill. Before it, somebody also asks for twin and sea.
select is(pg_temp.asks(5,'sea','twin'),'ok','another suggestion about the page that goes');
insert into public.wine_reviews(member_id,wine_id,edition_id,audience,half_stars,text) values(pg_temp.member(5),pg_temp.w('twin'),pg_temp.ed('twin',2018),'everyone',8,'Of the page that goes'),(pg_temp.member(2),pg_temp.w('old'),pg_temp.ed('old',2016),'everyone',7,'Of the one in it');
-- eve watches the page that goes and ben the one that stays, and both read everything.
insert into public.wine_watches(member_id,wine_id,since,seen_until) select m,w,t,t from (values(pg_temp.member(5),pg_temp.w('twin')),(pg_temp.member(2),pg_temp.w('hill'))) v(m,w),clock_timestamp() t;
create function pg_temp.story(who integer,p text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_wine_story(pg_temp.w(p),null,null,null)->'body';end $$;
insert into s_answer select 'yes',pg_temp.decide(3,pg_temp.key(3),m,true)||jsonb_build_object('was',m) from pg_temp.pair('twin','hill') m;
select is((select j->>'outcome'||' '||((j->>'mergeId')=(j->>'was')) from s_answer where what='yes'),'merged true','a yes');
select is((select string_agg(key||' '||coalesce((select o.key from s_page o where o.id=w.merged_into),'stands'),', ' order by key) from s_page p join public.wine_pages w on w.wine_id=p.id),'far stands, hill stands, old hill, sea stands, twin hill','the page and what was in it point at the one that stays');
select is((select string_agg((v->>'vintage')||' '||(v#>>'{origin,name}'),', ' order by n) from jsonb_array_elements(pg_temp.page('hill')->'vintages') with ordinality l(v,n)),
 '2016 Added by a member, 2018 X-Wines, 2019 Added by a member, 2021 Added by a member, non_vintage X-Wines','it has every vintage now, each with where it came from');
select is((select (pg_temp.page('hill')-'vintages')=(b.page-'vintages') from s_before b where b.wine_id=pg_temp.w('hill')),true,'its names and facts are its own still');
select is(jsonb_build_array(pg_temp.page('twin'),pg_temp.page('old')),jsonb_build_array(pg_temp.page('hill'),pg_temp.page('hill')),'the other ids answer it');
select is((select count(*)::integer from public.wine_page_editions e join public.wine_pages w using(wine_id) cross join lateral member_internal.wine_now(e.wine_id,e.edition_id) n where w.merged_into is not null and n.wine_id=pg_temp.w('hill')
 and n.edition_id=pg_temp.ed('hill',e.year)),5,'and each old vintage id its vintage there');
select is((select count(*)::integer from s_before b where b.editions is distinct from (select string_agg(e.edition_id::text,' ' order by e.year) from public.wine_page_editions e where e.wine_id=b.wine_id) and b.wine_id<>pg_temp.w('hill')),0,'no vintage of another page moved');
select is((select string_agg((x#>>'{text}')||' '||(x->>'vintage'),', ' order by x->>'vintage') from jsonb_array_elements(public.public_wine_reviews(jsonb_build_object('view','reviews','wineId',pg_temp.w('hill')))#>'{body,rows}') x),'Of the one in it 2016, Of the page that goes 2018','reviews of both are read there, by the vintages that came along');
select is((select string_agg(pg_temp.story(who,p)#>>'{watch,newCount}'||' '||jsonb_array_length(pg_temp.story(who,p)->'rows'),', ' order by who) from (values(5,'twin'),(2,'hill')) v(who,p)),'0 6, 0 6','who watched either page finds nothing new in the story. The two vintages from a catalog have no entry, since 0244');
select is(pg_temp.waits(3),'Sea White to Red Hill, Red Hill to Far White','every other suggestion about the page that went is over, and those about the one that stays go on');
select is((select string_agg(m.accepted||' '||(m.decided_by=pg_temp.member(3)),', ' order by m.decided_at) from public.wine_merge_decisions m),'false true, true true','the decisions are kept, with who made them, and none for the one that just ended');
select is(pg_temp.asks(5,'twin','far'),'PT409 WINES_MERGE_GONE','nobody asks about that page any more');
select is((select string_agg(pg_temp.said(format('%s public.%I %s',what,t,more)),', ') from (values('update','wine_merge_decisions','set accepted=false'),('delete from','wine_merge_decisions','')) v(what,t,more)),'23514 MEMBER_HISTORY_IMMUTABLE, 23514 MEMBER_HISTORY_IMMUTABLE','a decision never changes');
create temporary table s_ended as select m.merge_id,m.ended_at from public.wine_merges m where m.ended_at is not null;
-- The page that goes can have been the one that stayed: everything in it moves along, and no pointer names a page that went.
select is(pg_temp.after(format('select pg_temp.decide(3,pg_temp.key(),%L,true)',pg_temp.pair('hill','far')),$$select (select count(*) from public.wine_pages w where w.merged_into=pg_temp.w('far'))||' '||(select count(*) from public.wine_pages w join public.wine_pages o on o.wine_id=w.merged_into where o.merged_into is not null)
 ||' '||jsonb_array_length(pg_temp.page('old')->'vintages')||' '||pg_temp.waits(3)||' '||(select count(*) from public.wine_merges m join s_ended e using(merge_id,ended_at))$$),'3 0 5 none 3','a second merge takes the first one along');
select is(pg_temp.after($$select pg_temp.hides('hill')$$,$$select concat_ws(', ',pg_temp.said('select pg_temp.page(''twin'')'),pg_temp.said('select pg_temp.page(''hill'')'))$$),'42501 WINES_NOT_FOUND, 42501 WINES_NOT_FOUND','hiding the page that stands hides it by every id');

-- Checking. max looks at hill, which ana added.
select is(pg_temp.checks(5,'hill'),'42501 SAFETY_NOT_MODERATOR','only a moderator checks');
select is(pg_temp.checks(4,p),wants,p) from (values('none','42501 WINES_NOT_FOUND'),('twin','PT409 WINES_MERGE_GONE'),('sea','42501 WINES_OWN_PAGE'),('hill','PT409 WINES_FACTS_CHANGED')) v(p,wants);
select is(pg_temp.after($$select pg_temp.hides('hill')$$,$$select pg_temp.checks(4,'hill')$$),'42501 WINES_NOT_FOUND','a hidden page is not found');
select is(pg_temp.after(format('update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=%L;update pg_temp.s_member set id=pg_temp.join_as(4,''max_again'') where i=4',pg_temp.member(4)),$$select pg_temp.checks(4,'sea')$$),'42501 WINES_OWN_PAGE','one''s own page also under a new member id');
create temporary table s_seen as select pg_temp.page('hill') page;
insert into s_answer values('check',pg_temp.check_page(4,pg_temp.key(4),'hill','grapes region'));
select is((select j from s_answer where what='check'),jsonb_build_object('version',1,'operationKey',pg_temp.key(4),'kind','check_wine','wineId',pg_temp.w('hill'),'replayed',false),'a check');
select is(pg_temp.page('hill')-'factsVersion',(select (page-'factsVersion')||jsonb_build_object('checked',true,'origin',sure,'facts',jsonb_build_array(jsonb_build_object('field','style','value','red','origin',sure),jsonb_build_object('field','country','value','Italy','origin',sure)))
 from s_seen,(select '{"name":"Added by a member","url":null,"licence":null,"confidence":"high"}'::jsonb sure) o),'what was wrong is gone, the rest is sure with the source it had, and the vintages are as they were');
select is((select page->>'factsVersion' from s_seen)=pg_temp.page('hill')->>'factsVersion',false,'the version is another one');
select is(pg_temp.check_page(4,pg_temp.key(4),'hill','grapes region',(select page->>'factsVersion' from s_seen)),(select j||'{"replayed":true}' from s_answer where what='check'),'the same key answers the same');
select is((select pg_temp.checks(3,'hill','style',page->>'factsVersion') from s_seen),'PT409 WINES_FACTS_CHANGED','whoever looked at it before the check looks again');
select is((select x->'stays'->>'checked'||' '||(x#>>'{stays,origin,confidence}') from jsonb_array_elements(pg_temp.queue(3)->'merges') x where x#>>'{goes,name}'='Sea White'),'true high','a list says it too');
select is(pg_temp.after($$select pg_temp.check_page(3,pg_temp.key(),'hill','style region')$$,$$select string_agg(f->>'field',' ')||' '||(select string_agg(array_to_string(c.dropped,' '),', ' order by c.check_id) from public.wine_page_checks c) from jsonb_array_elements(pg_temp.page('hill')->'facts') f$$),
 'country region grapes, style','a second check drops more, and each is kept with what it dropped of what was there');
select is((select string_agg(pg_temp.said(format('%s public.%I %s',what,t,more)),', ') from (values('update','wine_page_checks','set dropped=''{}'''),('delete from','wine_page_checks','')) v(what,t,more)),'23514 MEMBER_HISTORY_IMMUTABLE, 23514 MEMBER_HISTORY_IMMUTABLE','and never changes');
select is((select string_agg(i||' '||member_internal.is_party(pg_temp.actor(i),'wine_page',pg_temp.w('hill')),', ' order by i) from unnest(array[1,3,4,5]) i),'1 true, 3 false, 4 true, 5 false','who added it and who checked it judge no report about it');
select is(pg_temp.after(format('update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=%L;update pg_temp.s_member set id=pg_temp.join_as(4,''max_again'') where i=4',pg_temp.member(4)),$$select member_internal.is_party(pg_temp.actor(4),'wine_page',pg_temp.w('hill'))$$),'true','also under a new member id');
create function pg_temp.found(q jsonb) returns text language sql as $$ select coalesce(string_agg(x->>'name',', ' order by n),'none') from jsonb_array_elements(public.public_find_wines('{"view":"find","from":"page"}'||q)->'wines') with ordinality l(x,n) $$;
select is(pg_temp.found('{"region":"Toscana"}')||' '||pg_temp.found('{"text":"sangiovese"}')||' '||pg_temp.found('{"text":"red hill italy"}'),'none none Red Hill','a fact that went finds nothing');

-- The catalog and a check. Before one the page follows its entry, and after one it doesn't.
insert into s_page(key) values('entry');
insert into public.xwines_catalog(wine_id,winery_name,name,type,country,region_name,grapes,vintages,has_non_vintage) values(990000002,'Zz Entry Estate','Entry White','White','Spain','Rueda',array['Verdejo'],array[2020],false);
insert into public.wine_pages(wine_id,added_by,producer,name,style,country,region,grapes,xwines_id) values(pg_temp.w('entry'),pg_temp.member(1),'Zz Entry Estate','Entry White','white','Spain','Rueda',array['Verdejo'],990000002);
create function pg_temp.facts(p text) returns text language sql as $$ select string_agg(f->>'value'||' '||(f#>>'{origin,name}')||' '||(f#>>'{origin,confidence}'),', ' order by n) from jsonb_array_elements(pg_temp.page(p)->'facts') with ordinality l(f,n) $$;
select is(pg_temp.held(pg_temp.w('entry')),false,'nothing holds that page');
create temporary table s_row as select w.xmax::text was from public.wine_pages w where w.wine_id=pg_temp.w('entry');
select is(pg_temp.after('select 1',$$select pg_temp.checks(3,'entry')||' '||(select w.xmax::text<>was from public.wine_pages w,s_row where w.wine_id=pg_temp.w('entry'))$$),'PT409 WINES_FACTS_CHANGED true','a check holds its row against the catalog');
select is(pg_temp.after($$select pg_temp.check_page(3,pg_temp.key(),'entry')$$,$$select pg_temp.held(pg_temp.w('entry'))::text$$),'true','and the page');
select is(pg_temp.after(format('select set_config(''pg_temp.seen'',pg_temp.page(''entry'')->>''factsVersion'',true);update public.xwines_catalog set region_name=''Toro'' where wine_id=990000002'),$$select pg_temp.facts('entry')||', '||pg_temp.checks(3,'entry','',current_setting('pg_temp.seen'))$$),
 'white X-Wines medium, Spain X-Wines medium, Toro X-Wines medium, ["Verdejo"] X-Wines medium, PT409 WINES_FACTS_CHANGED','a newer catalog shows at once, and a check of what it said before is refused');
select is(pg_temp.after($$select pg_temp.check_page(3,pg_temp.key(),'entry','grapes');update public.xwines_catalog set region_name='Toro',grapes=array['Viura'] where wine_id=990000002$$,$$select pg_temp.facts('entry')$$),
 'white X-Wines high, Spain X-Wines high, Rueda X-Wines high','what was checked stays as it was checked');
select is(pg_temp.after($$select pg_temp.check_page(3,pg_temp.key(),'entry')$$,$$select pg_temp.facts('entry')||' '||(select dropped='{}' from public.wine_page_checks where wine_id=pg_temp.w('entry'))$$),
 'white X-Wines high, Spain X-Wines high, Rueda X-Wines high, ["Verdejo"] X-Wines high true','a check can find nothing wrong');
-- A merge carries no check over: entry was checked, and far was not.
select is(pg_temp.after(format('select pg_temp.check_page(3,pg_temp.key(),''entry'');select member_internal.merge_wine_pages(%L,%L)',pg_temp.w('entry'),pg_temp.w('far')),$$select (pg_temp.page('entry')->>'checked')||' '||(pg_temp.page('entry')->>'name')||' '||member_internal.is_party(pg_temp.actor(3),'wine_page',pg_temp.w('far'))$$),'false Far White false','a merge carries no check over');

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_merges) or exists(select 1 from public.wine_page_checks) then raise exception using errcode='55000',message='WINE_MERGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_MERGES_DOWN_REQUIRES_NO_ROWS','not while there is a suggestion or a check');
truncate public.wine_merges cascade;
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_merges) or exists(select 1 from public.wine_page_checks) then raise exception using errcode='55000',message='WINE_MERGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_MERGES_DOWN_REQUIRES_NO_ROWS','also with a check alone');
truncate public.wine_page_checks;
select lives_ok($down$do $$begin
 if exists(select 1 from public.wine_merges) or exists(select 1 from public.wine_page_checks) then raise exception using errcode='55000',message='WINE_MERGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none it may go');
select is((select string_agg(distinct r.kind,' ' order by r.kind) from member_internal.requests r where r.kind in ('suggest_merge','decide_merge','check_wine')),'check_wine decide_merge suggest_merge','each command left an answer here');
delete from member_internal.requests where kind in ('suggest_merge','decide_merge','check_wine');
select is((select count(*)::integer from member_internal.requests r where r.result->>'mergeId' is not null or r.kind='check_wine'),0,'the down file deletes them all');
select * from finish();
