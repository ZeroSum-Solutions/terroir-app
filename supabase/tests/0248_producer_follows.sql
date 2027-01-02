-- 0248: following a producer's page, and its posts for those who follow it. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs)
-- wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
set local session_replication_role=replica;delete from public.post_items;delete from public.producer_history where item_id is not null;delete from public.posts where page_id is not null;update public.posts set audience='only_me' where audience<>'only_me';set local session_replication_role=origin;

-- mia manages the page and wes, tom and kay write for it; sue manages it and is suspended. fay, kay, olaf and sid follow it, and ada, whose age answer is old. gil and olaf were on its
-- team once. sid is suspended. pia and kay follow wes, and wat and kay follow the wine. lou manages another page, ned moderates, eve is anybody and nox has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2481000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
create function pg_temp.key() returns uuid language sql as $$ select ('f2482000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create temporary table s_who(name text primary key,i integer);
insert into s_who select n,i from unnest(array['mia','wes','tom','sue','fay','eve','pia','ada','ned','gil','olaf','lou','wat','kay','sid','leo','nox']) with ordinality v(n,i);
create temporary table s_id(name text primary key,id uuid default gen_random_uuid());
create function pg_temp.id(n text) returns uuid language sql as $$ select s.id from pg_temp.s_id s where s.name=n $$;
create function pg_temp.actor(n text) returns uuid language sql as $$ select p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(n) $$;
create function pg_temp.as_user(n text) returns void language sql as $$
 select set_config('request.jwt.claims',case when n is null then '{}' else jsonb_build_object('sub',pg_temp.account((select w.i from pg_temp.s_who w where w.name=n)),'role','authenticated')::text end,true) $$;
create function pg_temp.join_as(n text,handle text) returns uuid language plpgsql as $$ begin perform pg_temp.as_user(n);return (public.join_terroir(pg_temp.key(),handle||'_0248',initcap(n),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.contact(who text,p_kind text,whom text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(),p_kind,pg_temp.id(whom));end $$;
create function pg_temp.withdraw(who text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_consent(pg_temp.key(),false,'membership-test-1');end $$;
create function pg_temp.leave(who text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.close_membership(pg_temp.key());end $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ declare answer text;begin execute q into answer;return coalesce(nullif(answer,''),'ok');exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,n text,p_action text default 'hide') returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,pg_temp.id(n),1+(select count(*) from public.moderation_actions m where m.kind=p_kind and m.item_id=pg_temp.id(n)),p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor('ned'),pg_temp.id('ned'),
   case when p_kind='member_profile' then pg_temp.actor(n) end $$;
create function pg_temp.old_age(n text) returns void language sql as $$ insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.id(n),'age-0','US','local-synthetic') $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from s_who where name<>'nox';
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0248-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from s_who;
insert into s_id select name,pg_temp.join_as(name,name) from s_who where name<>'nox' order by i;
insert into public.moderator_grants(actor_id) values(pg_temp.actor('ned'));
update public.surface_switches set is_on=true where kind in ('post','comment','producer_page');
update public.write_allowances set hourly=10000 where action in ('post','comment','report','follow');
insert into public.member_follows(follower_id,followed_id,state) select pg_temp.id(x),pg_temp.id('wes'),'yes' from unnest(array['pia','kay']) x;

-- The pages and their teams, the wines, and what is written.
insert into s_id select unnest(array['estate','rival','team','rivals','hill','slope']);
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.id(n),initcap(n)||' 0248','FR',pg_temp.id('eve') from unnest(array['estate','rival']) n;
insert into public.producer_saves(page_id,part,value,saved_by) select page_id,'name',name,added_by from public.producer_pages where name like '% 0248';
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.id('team'),pg_temp.id('estate'),pg_temp.id('mia'),'x','accepted'),(pg_temp.id('rivals'),pg_temp.id('rival'),pg_temp.id('lou'),'x','accepted');
insert into public.producer_places(team_id,member_id,role) select pg_temp.id('team'),pg_temp.id(n),case when n in ('mia','sue') then 'manager' else 'writer' end from unnest(array['mia','sue','wes','tom','kay','gil','olaf']) n union all select pg_temp.id('rivals'),pg_temp.id('lou'),'manager';
insert into public.wine_pages(wine_id,added_by,producer,name,style) select pg_temp.id(n),pg_temp.id('eve'),initcap(n)||' 0248',initcap(n),'red' from unnest(array['hill','slope']) n;
insert into public.wine_watches(member_id,wine_id,since,seen_until) select pg_temp.id(n),pg_temp.id('hill'),now()-interval '1 day',now()-interval '1 day' from unnest(array['wat','kay']) n;
-- Whoever is taken off the team, as the page's own command does it, a team that ends, and the next team, of one person.
create function pg_temp.off(n text) returns void language sql as $$ select member_internal.end_page_place(pg_temp.id('estate'),pg_temp.id(n),'removed',pg_temp.id('mia')) $$;
create function pg_temp.over(p_state text) returns void language sql as $$ select member_internal.end_page_team(pg_temp.id('team'),p_state) $$;
create function pg_temp.next_team(n text) returns void language sql as $$ with c as (insert into public.producer_claims(page_id,member_id,statement,state) values(pg_temp.id('estate'),pg_temp.id(n),'x','accepted') returning claim_id)
 insert into public.producer_places(team_id,member_id,role) select claim_id,pg_temp.id(n),'manager' from c $$;
create function pg_temp.writes(who text,p_page text,p_audience text,p_wine text default null,p_text text default 'x') returns uuid language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (public.create_post(pg_temp.key(),jsonb_build_object('kind','create_post','asPage',pg_temp.id(p_page),'audience',p_audience,'text',p_text,'photos',null,'wines',case when p_wine is null then '[]' else jsonb_build_array(jsonb_build_object('wineId',pg_temp.id(p_wine),'editionId',null)) end))->>'postId')::uuid;end $$;
create function pg_temp.narrows(who text,n text,p_audience text,p_version integer default 1,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);
 return public.change_audience(k,jsonb_build_object('kind','change_audience','postId',pg_temp.id(n),'expectedVersion',p_version,'audience',p_audience));end $$;
create function pg_temp.del(who text,n text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.delete_post(pg_temp.key(),jsonb_build_object('kind','delete_post','postId',pg_temp.id(n)));end $$;
create function pg_temp.say(who text,n text,p_text text) returns uuid language plpgsql as $$ begin perform pg_temp.as_user(who);return (public.add_comment(pg_temp.key(),jsonb_build_object('kind','add_comment','postId',pg_temp.id(n),'replyTo',null,'text',p_text))->>'commentId')::uuid;end $$;
-- `follow` and `unfollow`, and what somebody reads of them.
create function pg_temp.does(who text,p_kind text,n text,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$ declare c jsonb:=jsonb_build_object('kind',p_kind,'target',jsonb_build_object('kind','producer_page','id',coalesce(pg_temp.id(n),'f2480000-0000-4000-8000-000000000000')));
 begin perform pg_temp.as_user(who);return case p_kind when 'follow' then public.follow_page(k,c) else public.unfollow_page(k,c) end;end $$;
create function pg_temp.follows(who text,n text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_followed_pages(jsonb_build_object('view','follow','kind','producer_page','id',coalesce(pg_temp.id(n),'f2480000-0000-4000-8000-000000000000')))#>>'{body,iFollow}';end $$;
create function pg_temp.list(who text,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_followed_pages(jsonb_strip_nulls(jsonb_build_object('view','follows','after',p_after)));end $$;

-- Who may call what.
select is((select string_agg(p.proname||':'||coalesce((select string_agg(r,'+') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,p.oid,'execute')),'nobody')||':'||p.provolatile::text||(p.prosecdef and p.proconfig=array['search_path=""']),' ' order by p.proname) from pg_proc p
 where p.pronamespace in ('public'::regnamespace,'member_internal'::regnamespace) and p.proname in ('follow_page','unfollow_page','read_followed_pages','change_page_follow','reads_page','pages_read','end_page_follows','post_opens','feed_query_ok','feed_rows','feed_view','create_post','change_audience','post_view','story_entries','read_feed_records','producers_view')),
 'change_audience:authenticated:vtrue change_page_follow:nobody:vtrue create_post:authenticated:vtrue end_page_follows:nobody:vtrue feed_query_ok:nobody:ifalse feed_rows:nobody:strue feed_view:nobody:strue follow_page:authenticated:vtrue pages_read:nobody:strue post_opens:nobody:strue post_view:nobody:strue producers_view:nobody:strue read_feed_records:authenticated:strue read_followed_pages:authenticated:strue reads_page:nobody:strue story_entries:nobody:strue unfollow_page:authenticated:vtrue',
 'the commands and reads are for members, and nothing else can be called');
select is((select c.relrowsecurity::text||(select count(*) from pg_policies p where p.tablename=c.relname)||coalesce((select string_agg(r||x,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate']) x where has_table_privilege(r,c.oid,x)),'-') from pg_class c where c.oid='public.producer_follows'::regclass),'true0-','nobody reads or writes the table itself');

-- To follow, and to stop.
create temporary table s_receipt as select pg_temp.does('fay','follow','estate','f2482000-0000-4000-8000-000000000001') j;
select is((select j from s_receipt),jsonb_build_object('version',1,'operationKey','f2482000-0000-4000-8000-000000000001','replayed',false,'kind','follow','target',jsonb_build_object('kind','producer_page','id',pg_temp.id('estate'))),'the whole receipt');
create temporary table s_since as select since from public.producer_follows where member_id=pg_temp.id('fay');
select is((select pg_temp.does('fay','follow','estate','f2482000-0000-4000-8000-000000000001')=j||'{"replayed":true}' from s_receipt)||E'\n'||pg_temp.said('select pg_temp.does(''fay'',''follow'',''rival'',''f2482000-0000-4000-8000-000000000001'')'),E'true\n23505 FEED_KEY_CONFLICT','the same key answers the same, and serves no other page');
select is((pg_temp.does('fay','follow','estate')-'operationKey'=(select j-'operationKey' from s_receipt))::text||(select count(*)||(min(f.since)=(select since from s_since))::text from public.producer_follows f where f.member_id=pg_temp.id('fay')),'true1true','a second time changes nothing, and the day stays');
select is(pg_temp.does('fay','unfollow','estate','f2482000-0000-4000-8000-000000000002'),jsonb_build_object('version',1,'operationKey','f2482000-0000-4000-8000-000000000002','replayed',false,'kind','unfollow','target',jsonb_build_object('kind','producer_page','id',pg_temp.id('estate'))),'and to stop answers in the same form');
select is(pg_temp.follows('fay','estate')||' '||(pg_temp.does('fay','unfollow','estate')->>'kind')||' '||(pg_temp.does('fay','unfollow','nowhere')->>'kind'),'false unfollow unfollow','nobody is told whether there was anything to stop, or such a page');
select pg_temp.does(n,'follow','estate') from unnest(array['fay','kay','olaf','sid','ada','leo']) n;
select is(pg_temp.said(format('select pg_temp.does(%L,%L,%L)->>''kind''',who,k,n)),want,w) from (values('nox','follow','estate','42501 PEOPLE_NOT_JOINED','somebody who has not joined'),(null,'follow','estate','42501 SETUP_AUTH_REQUIRED','a visitor'),('eve','follow','nowhere','42501 FEED_NOT_FOUND','a page that isn''t there'),
 ('eve','follow','hill','42501 FEED_NOT_FOUND','a wine'),('mia','follow','estate','follow','its own manager'),('nox','unfollow','estate','42501 PEOPLE_NOT_JOINED','and somebody who has not joined has nothing to stop')) v(who,k,n,want,w);
select pg_temp.does('mia','unfollow','estate');
select pg_temp.old_age('ada'),pg_temp.moderate('member_profile','sid','suspend'),pg_temp.moderate('member_profile','sue','suspend');
select is(pg_temp.said(format('select public.%s(%s,%L)',f,k,c)),'22023 FEED_REQUEST_INVALID',w) from (values('follow_page','null','{"kind":"follow","target":{"kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000"}}','no key'),('follow_page','gen_random_uuid()',null,'nothing'),
 ('follow_page','gen_random_uuid()','{"kind":"unfollow","target":{"kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000"}}','the other command'),('unfollow_page','gen_random_uuid()','{"kind":"follow","target":{"kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000"}}','and the other way round'),
 ('follow_page','gen_random_uuid()','{"kind":"follow"}','no target'),('follow_page','gen_random_uuid()','{"kind":"follow","target":"x"}','a target that is a word'),('follow_page','gen_random_uuid()','{"kind":"follow","target":{"kind":"producer_page"}}','no id'),('follow_page','gen_random_uuid()','[]','a list'),
 ('follow_page','gen_random_uuid()','{"kind":"follow","target":{"kind":"wine_page","id":"f2480000-0000-4000-8000-000000000000"}}','a wine, which has its own command'),('follow_page','gen_random_uuid()','{"kind":"follow","target":{"kind":"producer_page","id":"F2480000-0000-4000-8000-000000000000"}}','an id in capitals'),
 ('follow_page','gen_random_uuid()','{"kind":"follow","target":{"id":"f2480000-0000-4000-8000-000000000000"}}','no kind'),('follow_page','gen_random_uuid()','{"kind":"follow","target":{"kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000","more":1}}','more in the target'),
 ('follow_page','gen_random_uuid()','{"kind":"follow","more":1,"target":{"kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000"}}','more beside it')) v(f,k,c,w);
select is(pg_temp.after(f,$$select pg_temp.said('select pg_temp.does(''eve'',''follow'',''estate'')->>''kind''')||' / '||pg_temp.said('select pg_temp.does(''fay'',''unfollow'',''estate'')->>''kind''')||' '||pg_temp.follows('fay','estate')$$),want||' / unfollow false',w) from (values
 ('select pg_temp.old_age(x) from unnest(array[''eve'',''fay'']) x','42501 PEOPLE_AGE_NEEDED','with an old age answer nobody follows, and anybody stops'),('select pg_temp.withdraw(x) from unnest(array[''eve'',''fay'']) x','42501 PEOPLE_CONSENT_NEEDED','also once they withdrew their consent'),
 ('select pg_temp.moderate(''member_profile'',x,''suspend'') from unnest(array[''eve'',''fay'']) x','42501 SAFETY_SUSPENDED','while they are suspended'),('update public.write_allowances set hourly=1 where action=''follow'';select pg_temp.does(''eve'',''follow'',''rival'')','54000 SAFETY_SLOW_DOWN','after as many as an hour allows'),
 ('update public.write_allowances set hourly=1 where action=''follow'';select pg_temp.as_user(''eve'');select public.follow_member(pg_temp.key(),pg_temp.id(''tom''))','54000 SAFETY_SLOW_DOWN','people and pages together'),
 ('select pg_temp.moderate(''producer_page'',''estate'')','42501 FEED_NOT_FOUND','a page that is hidden'),('update public.surface_switches set is_on=false','follow','with everything switched off it goes on')) v(f,want,w);
select is(pg_temp.after('select pg_temp.off(''gil''),pg_temp.moderate(''producer_page'',''estate'')','select string_agg(pg_temp.said(format(''select pg_temp.does(%L,''''follow'''',''''estate'''')->>''''kind'''''',n)),'', '' order by o) from unnest(array[''mia'',''tom'',''gil'']) with ordinality v(n,o)'),'follow, follow, 42501 FEED_NOT_FOUND','while it is hidden its team follows it, as they can open it, and who left does not');

-- One's own list, and what the page says to each.
select is((select string_agg(coalesce(n,'-')||':'||pg_temp.said(format('select pg_temp.follows(%L,''estate'')',n)),' ' order by o) from unnest(array['fay','kay','sid','ada','mia','eve','nox']) with ordinality v(n,o)),'fay:true kay:true sid:true ada:true mia:false eve:false nox:42501 PEOPLE_NOT_JOINED','each reads their own row, also with an old age answer and while suspended');
select is(pg_temp.after(f,'select concat_ws('' '',pg_temp.follows(''fay'',''estate''),jsonb_array_length(pg_temp.list(''fay'')#>''{body,rows}''),pg_temp.follows(''mia'',''estate''),jsonb_array_length(pg_temp.list(''mia'')#>''{body,rows}''),pg_temp.follows(''fay'',''nowhere''))'),want,w) from (values('select pg_temp.does(''mia'',''follow'',''estate'')','true 1 true 1 false','one page'),
 ('select pg_temp.does(''mia'',''follow'',''estate''),pg_temp.moderate(''producer_page'',''estate'')','true 0 true 1 false','while it is hidden only its team finds it in the list, and everybody can still ask about it'),
 ('select pg_temp.does(''mia'',''follow'',''estate''),pg_temp.moderate(''producer_page'',''estate''),pg_temp.moderate(''producer_page'',''estate'',''restore'')','true 1 true 1 false','and then it is back')) v(f,want,w);
select is(pg_temp.list('fay')-'accountId',jsonb_build_object('version',1,'view','follows','body',jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('kind','producer_page','pageId',pg_temp.id('estate'),'name','Estate 0248','since',
 (select member_internal.moment(f.since) from public.producer_follows f where f.member_id=pg_temp.id('fay')))))),'the whole answer of the list');
select is((select j-'accountId' from pg_temp.as_user('fay'),public.read_followed_pages(jsonb_build_object('view','follow','kind','producer_page','id',pg_temp.id('estate'))) j),jsonb_build_object('version',1,'view','follow','body',jsonb_build_object('iFollow',true,'target',jsonb_build_object('kind','producer_page','id',pg_temp.id('estate')))),'and of one page');
select is(pg_temp.said(format('select public.read_followed_pages(%L)',q)),'22023 FEED_REQUEST_INVALID',coalesce(q,'nothing')) from pg_temp.as_user('fay'),unnest(array[null,'[]','{}','{"view":"feed"}','{"view":"follow"}','{"view":"follow","kind":"producer_page"}','{"view":"follow","kind":"wine_page","id":"f2480000-0000-4000-8000-000000000000"}','{"view":"follow","kind":"producer_page","id":"x"}',
 '{"view":"follow","kind":"producer_page","id":"f2480000-0000-4000-8000-000000000000","after":"x"}','{"view":"follows","id":"f2480000-0000-4000-8000-000000000000"}','{"view":"follows","after":null}','{"view":"follows","after":5}','{"view":"follows","after":"x"}']) q;
-- 120 pages, of which some were followed at one moment, and every seventh is hidden.
create function pg_temp.pages(who text) returns text language sql as $$ with recursive p(n,j) as (select 1,pg_temp.list(who) union all select n+1,pg_temp.list(who,p.j#>>'{body,next}') from p where p.j#>>'{body,next}' is not null and n<9)
 select string_agg(jsonb_array_length(p.j#>'{body,rows}')::text,' ' order by n)||' '||md5((select string_agg(r->>'pageId',' ' order by p.n,o) from p,jsonb_array_elements(p.j#>'{body,rows}') with ordinality x(r,o))) from p $$;
create function pg_temp.many() returns void language sql as $$ insert into public.producer_pages(page_id,name,country,added_by) select md5('0248 page '||n)::uuid,'Many '||n,'FR',pg_temp.id('eve') from generate_series(1,120) n;
 insert into public.producer_follows(member_id,page_id,since) select pg_temp.id('eve'),md5('0248 page '||n)::uuid,timestamptz '2026-03-01'+(n/25)*interval '1 minute' from generate_series(1,120) n;
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) select 'producer_page',md5('0248 page '||n)::uuid,1,'hide','spam','x',1,pg_temp.actor('ned'),pg_temp.id('ned') from generate_series(7,120,7) n $$;
select is(pg_temp.after('select pg_temp.many()','select pg_temp.pages(''eve'')='||$$(select '50 50 3 '||md5(string_agg(f.page_id::text,' ' order by f.since desc,f.page_id desc)) from public.producer_follows f where f.member_id=pg_temp.id('eve') and not member_internal.is_hidden('producer_page',f.page_id))$$),'true','fifty a page, newest first and then by id, each once');
create function pg_temp.me(who text,n text) returns jsonb language plpgsql as $$ declare q jsonb:=jsonb_build_object('view','page','id',pg_temp.id(n));begin perform pg_temp.as_user(who);return case when who is null then public.public_producers(q) else public.read_producers(q) end#>'{body,me}';end $$;
select is((select string_agg(coalesce(n,'-')||':'||coalesce(pg_temp.me(n,'estate')->>'iFollow','-'),' ' order by o) from unnest(array['fay','kay','mia','eve',null]) with ordinality v(n,o)),'fay:yes kay:yes mia:no eve:no -:-','the page says whether one follows it, and nothing to a visitor');
select is(pg_temp.after('select pg_temp.does(''mia'',''follow'',''estate''),pg_temp.moderate(''producer_page'',''estate'')','select pg_temp.me(''mia'',''estate'')->>''iFollow'''),'yes','also to its team while it is hidden');

-- What is written: for the page by wes, mia and gil, on the other page by lou, and by wes and eve as themselves. Then gil and olaf are taken off the team.
insert into s_id select n,pg_temp.writes(who,pg,a,wi,n) from (values('all','wes','estate','everyone','hill',1),('inner','mia','estate','members',null,2),('fol','wes','estate','followers','hill',3),('mias','mia','estate','followers',null,4),('gils','gil','estate','followers','hill',5),
 ('rivals_','lou','rival','followers','hill',6),('own','wes',null,'everyone',null,7),('close','wes',null,'followers','hill',8),('eves','eve',null,'everyone','hill',9)) v(n,who,pg,a,wi,o) order by o;
insert into s_id values('says',pg_temp.say('fay','fol','From fay'));
select pg_temp.off(n) from unnest(array['gil','olaf']) n;
-- Where somebody finds a post: l the newest, p the page's list, w the list of the wine, f what they follow, o by its id, t the comments below it, s the story of the wine, c whether they could report it.
create function pg_temp.feed(who text,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_feed(q) else public.read_feed(q) end->'body';end $$;
create function pg_temp.has(who text,q jsonb,n text) returns boolean language plpgsql as $$ begin return exists(select 1 from jsonb_array_elements(pg_temp.feed(who,q)->'rows') r where r->>'postId'=pg_temp.id(n)::text);exception when insufficient_privilege then return false;end $$;
create function pg_temp.opens(who text,n text) returns text language plpgsql as $$ declare o text:='';j jsonb;begin perform pg_temp.as_user(who);
 j:=case when who is null then public.public_post(pg_temp.id(n)) else public.read_post(pg_temp.id(n)) end;if j#>>'{body,state}'='shown' then o:='o';end if;
 j:=case when who is null then public.public_comments(pg_temp.id(n),null) else public.read_comments(pg_temp.id(n),null) end;return o||'t';exception when insufficient_privilege then return o;end $$;
create function pg_temp.told(who text,n text) returns boolean language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (case when who is null then public.public_wine_story(pg_temp.id('hill'),null,null) else public.read_wine_story(pg_temp.id('hill'),null,null,null) end)::text like '%'||pg_temp.id(n)||'%';exception when insufficient_privilege then return false;end $$;
create function pg_temp.finds(who text,n text) returns text language sql as $$ select coalesce(nullif((select string_agg(x.l,'' order by o) from (values('l','{"view":"latest"}'::jsonb,1),('p',jsonb_build_object('view','producer','id',pg_temp.id('estate')),2),('w',jsonb_build_object('view','wine','id',pg_temp.id('hill')),3),('f','{"view":"following"}',4)) x(l,q,o)
  where pg_temp.has(who,x.q,n)),'')||'','')||pg_temp.opens(who,n)||case when pg_temp.told(who,n) then 's' else '' end||case when member_internal.could_open(pg_temp.actor(who),'post',pg_temp.id(n)) then 'c' else '' end $$;
create function pg_temp.grid(n text,variadic w text[] default array['mia','wes','tom','sue','fay','kay','olaf','sid','ada','gil','eve','pia','wat','lou','ned','nox',null]) returns text language sql as $$ select string_agg(x.f||':'||x.who,' ' order by x.o) from (select f,string_agg(who,'+' order by o) who,min(o) o
  from (select coalesce(v.n,'-') who,v.o,coalesce(nullif(pg_temp.finds(v.n,$1),''),'-') f from unnest(w) with ordinality v(n,o)) y group by f) x $$;
select is(pg_temp.grid(n),want,w) from (values
 ('fol','lpwotsc:mia+wes+tom c:sue+gil+eve+pia+wat+lou+ned lpwfotsc:fay+kay+olaf+sid -:ada+nox+-','for its followers: who follows the page and who is on its team now finds it, and nobody by following its writer'),
 ('gils','lpwotsc:mia+wes+tom c:sue+gil+eve+pia+wat+lou+ned lpwfotsc:fay+kay+olaf+sid -:ada+nox+-','what somebody wrote who left the team since: not they themselves'),
 ('mias','lpotc:mia+wes+tom c:sue+gil+eve+pia+wat+lou+ned lpfotc:fay+kay+olaf+sid -:ada+nox+-','one without a wine'),
 ('rivals_','c:mia+wes+tom+sue+fay+kay+olaf+sid+gil+eve+pia+wat+ned -:ada+nox+- lwotsc:lou','that of another page'),
 ('all','lpwotsc:mia+wes+tom+sue+gil+eve+pia+lou+ned+- lpwfotsc:fay+kay+olaf+sid+wat c:ada+nox','for everyone: as before, and for its followers in what they follow'),
 ('inner','lpotc:mia+wes+tom+sue+gil+eve+pia+wat+lou+ned lpfotc:fay+kay+olaf+sid -:ada+nox+-','for members'),
 ('own','lotc:mia+wes+tom+sue+fay+olaf+sid+gil+eve+wat+lou+ned+- lfotc:kay+pia c:ada+nox','what its writer says as themselves is for their own followers'),
 ('close','c:mia+tom+sue+fay+olaf+sid+gil+eve+wat+lou+ned lwotsc:wes lwfotsc:kay+pia -:ada+nox+-','also what is for those alone'),
 ('eves','lwotsc:mia+wes+tom+sue+fay+olaf+sid+gil+eve+pia+lou+ned+- lwfotsc:kay+wat c:ada+nox','with a wine that somebody follows')) v(n,want,w);
-- What changes it, and what doesn't.
select is(pg_temp.after(f,$$select pg_temp.grid('fol','mia','wes','sue','fay','kay','gil','pia','eve')$$),want,w) from (values
 ('select pg_temp.does(''fay'',''unfollow'',''estate''),pg_temp.does(''kay'',''unfollow'',''estate'');insert into public.producer_follows(member_id,page_id) values(pg_temp.id(''sue''),pg_temp.id(''estate''))','lpwotsc:mia+wes lpwfotsc:sue+kay c:fay+gil+pia+eve','who stops, and a suspended manager who follows'),
 ('select pg_temp.moderate(''producer_page'',''estate'')','lpwotsc:mia+wes -:sue+fay+gil+pia+eve lpwfotsc:kay','while the page is hidden only its team'),
 ('select pg_temp.moderate(''producer_page'',''estate''),pg_temp.moderate(''producer_page'',''estate'',''restore'')','lpwotsc:mia+wes c:sue+gil+pia+eve lpwfotsc:fay+kay','and after that as before'),
 ('select pg_temp.moderate(''post'',''fol'')','-:mia+wes+sue+fay+kay+gil+pia+eve','nobody while it is hidden itself'),('select pg_temp.del(''wes'',''fol'')','tc:mia+wes+fay+kay c:sue+gil+pia+eve','once it is deleted the same people read the talk below it'),
 ('select pg_temp.over(''ended'')','c:mia+wes+sue+gil+pia+eve lpwfotsc:fay+kay','a team that ended loses it, and who follows the page does not'),('select pg_temp.over(''ended''),pg_temp.next_team(''eve'')','c:mia+wes+sue+gil+pia lpwfotsc:fay+kay lpwotsc:eve','the next team reads it'),
 ('select pg_temp.over(''taken_away'')','-:mia+wes+sue+fay+kay+gil+pia+eve','over a false claim it goes for everybody'),('select pg_temp.over(''taken_away''),pg_temp.next_team(''eve'')','-:mia+wes+sue+fay+kay+gil+pia+eve','also for the next team'),
 ('select pg_temp.moderate(''member_profile'',''mia'',''suspend''),pg_temp.moderate(''member_profile'',''wes'',''suspend'')','c:mia+sue+gil+pia+eve lpwotsc:wes lpwfotsc:fay+kay','suspended, a manager loses it and its writer does not'),
 ('select pg_temp.off(''wes''),pg_temp.off(''kay'')','lpwotsc:mia c:wes+sue+gil+pia+eve lpwfotsc:fay+kay','a writer who left loses it, unless they follow the page'),
 ('select pg_temp.old_age(''fay''),pg_temp.old_age(''wes''),pg_temp.old_age(''mia'')','-:mia+fay oc:wes c:sue+gil+pia+eve lpwfotsc:kay','with an old age answer only its writer opens it'),
 ('select pg_temp.contact(''fay'',''mute'',''wes''),pg_temp.contact(''mia'',''mute'',''wes'')','lpwotsc:mia+wes c:sue+gil+pia+eve lpwfotsc:fay+kay','a mute of its writer changes nothing'),
 ('select pg_temp.contact(''fay'',''block'',''wes''),pg_temp.contact(''wes'',''block'',''mia'')','lpwotsc:mia+wes c:sue+gil+pia+eve lpwfotsc:fay+kay','nor does a block'),
 ('select pg_temp.contact(''fay'',''block'',''mia'')','lpwotsc:mia+wes c:sue+gil+pia+eve lpwfotsc:fay+kay','nor one between a follower and the team'),
 ('select pg_temp.withdraw(''wes'')','lpwotsc:mia+wes c:sue+gil+pia+eve lpwfotsc:fay+kay','nor a withdrawn consent of its writer'),('select pg_temp.leave(''wes'')','lpwotsc:mia -:wes c:sue+gil+pia+eve lpwfotsc:fay+kay','nor when they leave Terroir')) v(f,want,w);
-- The talk below it stays, and who stopped can take back what they said.
select is(pg_temp.after('select pg_temp.does(''fay'',''unfollow'',''estate'')','select pg_temp.said(''select pg_temp.say(''''fay'''',''''fol'''',''''x'''')'')||'', ''||(select count(*) from pg_temp.as_user(''mia''),jsonb_array_elements(public.read_comments(pg_temp.id(''fol''),null)#>''{body,rows}''))||'', ''||pg_temp.said(''select public.delete_comment(pg_temp.key(),jsonb_build_object(''''kind'''',''''delete_comment'''',''''commentId'''',pg_temp.id(''''says'''')))->>''''kind'''' from pg_temp.as_user(''''fay'''')'')'),
 '42501 FEED_NOT_FOUND, 1, delete_comment','who stopped says nothing more there, and can take back what they said');
select is((select string_agg(w.name||':'||member_internal.could_open(pg_temp.actor(w.name),'comment',pg_temp.id('says')),' ' order by w.i) from s_who w where w.name in ('mia','fay','eve','gil','ada')),'mia:true fay:true eve:true ada:false gil:true','and a comment there can be reported by whom the post could be');
-- One rule in two forms: for one page, and as the list of all.
select is((select count(*)||' '||count(*) filter(where member_internal.reads_page(pg_temp.actor(w.name),g.page_id))||' '||bool_and(member_internal.reads_page(pg_temp.actor(w.name),g.page_id)=(g.page_id=any(member_internal.pages_read(pg_temp.actor(w.name))))) from s_who w cross join public.producer_pages g where g.name like '% 0248'),
 '34 10 true','the list of pages says the same as the question about one');
select is(member_internal.pages_read(null)::text||coalesce(member_internal.reads_page(null,pg_temp.id('estate'))::text,'?'),'{}false','and a visitor has none');

-- What somebody follows: each once, without their own.
create function pg_temp.texts(who text,q jsonb default '{"view":"following"}') returns text language sql as $$ select coalesce(string_agg(r->>'text',' ' order by o),'-') from jsonb_array_elements(pg_temp.feed(who,q)->'rows') with ordinality x(r,o) $$;
select is((select string_agg(w.name||': '||pg_temp.texts(w.name),', ' order by w.i) from s_who w where w.name in ('mia','fay','pia','wat','kay','eve')),'mia: -, fay: gils mias fol inner all, eve: -, pia: close own, wat: eves all, kay: eves close own gils mias fol inner all','newest first, by people, by pages and with a wine');
select is(pg_temp.after(f,format('select pg_temp.texts(%L)',who)),want,w) from (values
 ('select pg_temp.contact(''kay'',''mute'',''wes''),pg_temp.contact(''kay'',''mute'',''eve'')','kay','gils mias fol inner all','a mute takes out what people say as themselves, also with a wine, and nothing of a page'),('select pg_temp.contact(''kay'',''block'',''wes'')','kay','eves gils mias fol inner all','so does a block'),
 ('insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.id(''tom''),pg_temp.id(''wes''),''requested'')','tom','-','who waits for an answer follows nobody yet'),
 ('insert into pg_temp.s_id values(''kays'',pg_temp.writes(''kay'',''estate'',''followers'',''hill'',''kays'')),(''kayme'',pg_temp.writes(''kay'',null,''everyone'',''hill'',''kayme''))','kay','eves close own gils mias fol inner all','without what they wrote, for the page or as themselves'),
 ('insert into pg_temp.s_id values(''kays'',pg_temp.writes(''kay'',''estate'',''followers'',''hill'',''kays'')),(''kayme'',pg_temp.writes(''kay'',null,''everyone'',''hill'',''kayme''));select pg_temp.off(''kay'')','kay','kays eves close own gils mias fol inner all','and with what they wrote for a page whose team they left: it is the page''s'),
 ('insert into pg_temp.s_id values(''kays'',pg_temp.writes(''kay'',''estate'',''everyone'',''hill'',''kays''));select pg_temp.off(''kay''),pg_temp.does(''kay'',''unfollow'',''estate'')','kay','kays eves close own all','also by the wine alone'),
 ('insert into pg_temp.s_id values(''wats'',pg_temp.writes(''wat'',null,''everyone'',''hill'',''wats''))','wat','eves all','a wine doesn''t bring back one''s own'),
 ('select pg_temp.moderate(''wine_page'',''hill'')','wat','-','a wine that is hidden brings nothing'),('insert into pg_temp.s_id values(''sloped'',pg_temp.writes(''eve'',null,''everyone'',''slope'',''sloped''));select member_internal.merge_wine_pages(pg_temp.id(''slope''),pg_temp.id(''hill''))','wat','sloped eves all','also those that named a page which is part of it now'),
 ('insert into pg_temp.s_id values(''sloped'',pg_temp.writes(''eve'',null,''everyone'',''slope'',''sloped''));select member_internal.merge_wine_pages(pg_temp.id(''hill''),pg_temp.id(''slope''))','wat','sloped eves all','and the other way round'),
 ('insert into pg_temp.s_id values(''sloped'',pg_temp.writes(''eve'',null,''everyone'',''slope'',''sloped''))','wat','eves all','and no other wine'),('select pg_temp.moderate(''producer_page'',''estate'')','fay','-','a page that is hidden brings nothing'),
 ('insert into pg_temp.s_id values(''kays'',pg_temp.writes(''wes'',''estate'',''members'',''hill'',''members'')),(''kayme'',pg_temp.writes(''wes'',null,''members'',''hill'',''mine''))','wat','mine members eves all','what is for members comes by a wine too'),
 ('select pg_temp.leave(''wes'')','kay','eves gils mias fol inner all','who left Terroir took their own along')) v(f,who,want,w);
select is(pg_temp.said(format('select pg_temp.feed(%L,%L)->>''rows''',who,q)),want,w) from (values('eve','{"view":"following"}','[]','somebody who follows nothing'),('ada','{"view":"following"}','42501 PEOPLE_AGE_NEEDED','with an old age answer'),('nox','{"view":"following"}','42501 PEOPLE_NOT_JOINED','somebody who has not joined'),
 (null,'{"view":"following"}','42501 SAFETY_NOT_OPEN','a visitor'),('eve','{"view":"following","id":"f2480000-0000-4000-8000-000000000000"}','22023 FEED_REQUEST_INVALID','with an id'),('eve','{"view":"following","fromYear":2010}','22023 FEED_REQUEST_INVALID','with a year'),
 ('eve','{"view":"following","toYear":2010}','22023 FEED_REQUEST_INVALID','with the last year'),('eve','{"view":"following","editionId":"f2480000-0000-4000-8000-000000000000"}','22023 FEED_REQUEST_INVALID','with a vintage'),('eve','{"view":"following","after":"x"}','22023 FEED_REQUEST_INVALID','with a place that isn''t one'),(null,'{"view":"following","after":5}','22023 FEED_REQUEST_INVALID','a visitor with a wrong request')) v(who,q,want,w);
select is(pg_temp.feed('pia','{"view":"following"}')#>'{rows,1}',(pg_temp.feed('pia','{"view":"latest"}')#>'{rows,2}'),'a post reads as in every list');

-- To show a post of the page to fewer people.
create function pg_temp.acts() returns text language sql as $$ select coalesce(string_agg(h.act||':'||coalesce((select w.name from pg_temp.s_who w where pg_temp.id(w.name)=h.by_member),'-')||':'||coalesce((select s.name from pg_temp.s_id s where s.id=h.item_id),'-')||(h.about_member is null and h.role is null)::text||(h.team_id=pg_temp.id('team'))::text,', ' order by h.at),'-') from public.producer_history h where h.act in ('post_changed','post_deleted') and h.item_id in (select id from pg_temp.s_id) $$;
create function pg_temp.stands(n text) returns text language sql as $$ select p.audience||p.version||(p.changed_at is null)::text from public.posts p where p.post_id=pg_temp.id(n) $$;
select is(pg_temp.after('select pg_temp.narrows(''wes'',''all'',''followers'',1,''f2482000-0000-4000-8000-000000000011'')','select concat_ws('' / '',pg_temp.stands(''all''),pg_temp.acts(),pg_temp.narrows(''wes'',''all'',''followers'',1,''f2482000-0000-4000-8000-000000000011'')=jsonb_build_object(''version'',1,''operationKey'',''f2482000-0000-4000-8000-000000000011'',''replayed'',true,''kind'',''change_audience'',''postId'',pg_temp.id(''all''),''postVersion'',2),pg_temp.grid(''all'',''mia'',''fay'',''eve'',null))'),
 'followers2true / post_changed:wes:alltruetrue / t / lpwotsc:mia lpwfotsc:fay c:eve -:-','its writer narrows it, the team''s history says so, and it is gone for the others');
select is(pg_temp.after(f,format('select pg_temp.said(%L)||'' / ''||pg_temp.acts()',format('select pg_temp.narrows(%L,%L,%L,%s)->>''postVersion''',who,n,a,v))),want,w) from (values
 ('select 1','wes','all','members',1,'2 / post_changed:wes:alltruetrue','to members'),('select 1','wes','all','everyone',1,'1 / -','the same again changes nothing and says nothing'),('select 1','wes','fol','followers',1,'1 / -','also where it is for followers'),
 ('select 1','wes','all','only_me',1,'22023 FEED_REQUEST_INVALID / -','not for nobody else: then it would be no post of the page'),('select 1','wes','fol','members',1,'PT409 FEED_AUDIENCE_FIXED / -','never to more people'),('select 1','wes','all','followers',2,'PT409 FEED_POST_CHANGED / -','one that was changed since'),
 ('select 1','mia','all','followers',1,'42501 FEED_NOT_FOUND / -','not a manager'),('select 1','tom','all','followers',1,'42501 FEED_NOT_FOUND / -','nor a colleague'),('select 1','eve','all','only_me',1,'42501 FEED_NOT_FOUND / -','anybody else learns nothing, also with nobody'),('select 1','gil','gils','followers',1,'42501 FEED_NOT_FOUND / -','nor who wrote it and left'),
 ('select pg_temp.narrows(''wes'',''all'',''members'')','wes','all','followers',2,'3 / post_changed:wes:alltruetrue, post_changed:wes:alltruetrue','step by step'),('select pg_temp.moderate(''member_profile'',''wes'',''suspend'')','wes','all','followers',1,'2 / post_changed:wes:alltruetrue','also while they are suspended'),
 ('select pg_temp.moderate(''producer_page'',''estate'')','wes','all','followers',1,'2 / post_changed:wes:alltruetrue','while the page is hidden'),('select pg_temp.moderate(''post'',''all'')','wes','all','followers',1,'2 / post_changed:wes:alltruetrue','while the post is hidden'),
 ('select pg_temp.withdraw(''wes''),pg_temp.old_age(''wes'')','wes','all','followers',1,'2 / post_changed:wes:alltruetrue','without a consent and with an old age answer'),('update public.surface_switches set is_on=false','wes','all','followers',1,'2 / post_changed:wes:alltruetrue','with everything switched off'),
 ('select pg_temp.off(''wes'')','wes','all','followers',1,'42501 FEED_NOT_FOUND / -','not once they left'),('select pg_temp.over(''ended'')','wes','all','followers',1,'42501 FEED_NOT_FOUND / -','nor when the team ended'),
 ('select pg_temp.del(''mia'',''all'')','wes','all','followers',1,'42501 FEED_NOT_FOUND / post_deleted:mia:alltruetrue','nor one that a manager deleted'),('select 1','wes','own','only_me',1,'2 / -','and their own as before, to nobody else too')) v(f,who,n,a,v,want,w);
-- Whoever was taken off the team, and a post that was deleted, while the command waited for its lock.
create function pg_temp.meanwhile(p_kind text,p_do text) returns void language plpgsql as $f$ begin
 execute format('create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='''' as $l$ begin if p_kind=%L then %s;end if;end $l$',p_kind,p_do);end $f$;
select is(pg_temp.after(format('select pg_temp.meanwhile(%L,%L)',k,d),'select pg_temp.said(''select pg_temp.narrows(''''wes'''',''''all'''',''''followers'''')->>''''postVersion'''''')||'' / ''||pg_temp.acts()||'' / ''||pg_temp.stands(''all'')'),want,w) from (values
 ('producer_page','update public.producer_places set until=clock_timestamp() where until is null','42501 FEED_NOT_FOUND / - / everyone1true','who is taken off while it waits for the page changes nothing'),('post','update public.posts set text=null,deleted_at=clock_timestamp() where post_id=p_item','42501 FEED_NOT_FOUND / - / everyone1true','nor is one changed that was deleted meanwhile'),
 ('post','update public.posts set version=version+1,audience=''members'' where post_id=p_item','PT409 FEED_POST_CHANGED / - / everyone1true','nor one that was changed')) v(k,d,want,w);
select is((select string_agg(x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'(lock_item\(''post''|lock_item\(''producer_page''|post_part|note_page_act|update public.posts|FEED_POST_CHANGED|FEED_AUDIENCE_FIXED)','g') x where p.oid='public.change_audience(uuid,jsonb)'::regprocedure),
 'post_part lock_item(''post'' lock_item(''producer_page'' post_part FEED_POST_CHANGED FEED_AUDIENCE_FIXED update public.posts note_page_act','the post before the page, as deleting does, and the rules are asked again once both are held');
select is((select string_agg(concat_ws(' ',coalesce(n,'-'),x->>'canChange',x->>'canDelete',coalesce(x->>'postVersion','none')),', ' order by o) from unnest(array['mia','wes','tom','fay']) with ordinality v(n,o) cross join lateral (select pg_temp.feed(n,jsonb_build_object('view','producer','id',pg_temp.id('estate')))#>'{rows,2}' x) z),
 'mia false true none, wes true true 1, tom false false none, fay false false none','a post says to its writer that they can change it');
select is(pg_temp.after(f,$$select concat_ws(' ',x->>'canChange',x->>'canDelete',coalesce(x->>'postVersion','none')) from pg_temp.as_user('wes'),lateral (select public.read_post(pg_temp.id('all'))#>'{body,post}' x) z$$),want,w) from (values('select pg_temp.moderate(''member_profile'',''wes'',''suspend'')','true true 1','also while suspended'),('select pg_temp.off(''wes'')','false false none','and not once they left')) v(f,want,w);
-- What the team's history can hold.
select is(pg_temp.said(format('insert into public.producer_history(team_id,act,by_member,item_id) values(pg_temp.id(''team''),%L,pg_temp.id(''wes''),%s)',a,i)),want,w) from (values('post_changed','null','23514 new row for relation "producer_history" violates check constraint "producer_history_act_check"','a changed post that isn''t named'),
 ('post_moved','gen_random_uuid()','23514 new row for relation "producer_history" violates check constraint "producer_history_act_check"','an act that there isn''t')) v(a,i,want,w);
select is(pg_temp.after('select pg_temp.narrows(''wes'',''all'',''followers'')','select r->>''act''||'' ''||(r->>''itemId''=pg_temp.id(''all'')::text)||'' ''||(r#>>''{by,state}'') from pg_temp.as_user(''mia''),lateral (select public.read_producers(jsonb_build_object(''view'',''history'',''id'',pg_temp.id(''estate'')))#>''{body,rows,0}'' r) x'),'post_changed true member','its manager reads who changed which post');

-- The story of a wine that somebody follows counts what is new, by the page and never by the writer.
create function pg_temp.news(who text) returns integer language plpgsql as $$ begin perform pg_temp.as_user(who);return (select (r#>>'{watch,newCount}')::integer from jsonb_array_elements(public.read_watched_wines()#>'{body,rows}') r where r->>'wineId'=pg_temp.id('hill')::text);end $$;
select is(pg_temp.after(f,'select pg_temp.news(''wat'')||'' ''||pg_temp.news(''kay'')'),want,w) from (values('select 1','3 6','the page of the wine and two posts for everyone, and for who follows the page and its writer three more'),
 ('select pg_temp.does(''kay'',''unfollow'',''estate'')','3 6','being on the team is enough'),('select pg_temp.does(''kay'',''unfollow'',''estate''),pg_temp.off(''kay'')','3 4','without either, those of the page are gone'),
 ('insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.id(''wat''),pg_temp.id(''gil''),''yes'')','3 6','following who wrote it for the page brings nothing'),('select pg_temp.does(''wat'',''follow'',''estate'')','5 6','and following the page does'),
 ('select pg_temp.does(''wat'',''follow'',''estate''),pg_temp.contact(''wat'',''mute'',''wes''),pg_temp.contact(''wat'',''mute'',''gil'')','5 6','whoever they muted')) v(f,want,w);

-- A copy of one's own data.
create function pg_temp.records(who text,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_feed_records(p_after)->'body';end $$;
create function pg_temp.kept(who text) returns text language sql as $$ select coalesce(string_agg(case r->>'kind' when 'post' then r->>'text'||(r->>'audience') when 'comment' then 'said '||(r->>'text') else concat_ws(':','follow',r#>>'{target,kind}',(select s.name from pg_temp.s_id s where s.id::text=r#>>'{target,id}')) end,', ' order by o),'-') from jsonb_array_elements(pg_temp.records(who)->'rows') with ordinality x(r,o) $$;
select is(pg_temp.after(f,format('select pg_temp.kept(%L)',who)),want,w) from (values('select 1','fay','said From fay, follow:producer_page:estate','the pages that somebody follows are in it'),('select pg_temp.moderate(''producer_page'',''estate'')','fay','said From fay, follow:producer_page:estate','also one that is hidden'),
 ('select 1','kay','follow:producer_page:estate, follow:wine_page:hill','beside the wines'),('select 1','ada','follow:producer_page:estate','with an old age answer too'),('select 1','mia','miasfollowers, innermembers','who only is on the team follows nothing'),
 ('select 1','gil','gilsfollowers','and what somebody wrote for a page stays in theirs after they left'),('select pg_temp.moderate(''member_profile'',''wes'',''suspend''),pg_temp.moderate(''producer_page'',''estate''),pg_temp.old_age(''wes'')','wes','closefollowers, owneveryone, folfollowers, alleveryone','whatever happens to them or the page')) v(f,who,want,w);
select is((select r-'at' from jsonb_array_elements(pg_temp.records('fay')->'rows') r where r->>'kind'='follow'),jsonb_build_object('kind','follow','target',jsonb_build_object('kind','producer_page','id',pg_temp.id('estate'))),'a follow in full');
select is(pg_temp.after('select pg_temp.many();insert into public.wine_watches(member_id,wine_id,since,seen_until) select pg_temp.id(''eve''),pg_temp.id(x),timestamptz ''2026-03-01 00:02:00+00'',now() from unnest(array[''hill'',''slope'']) x',
 $$with recursive p(n,j) as (select 1,pg_temp.records('eve') union all select n+1,pg_temp.records('eve',p.j->>'next') from p where p.j->>'next' is not null and n<9)
 select string_agg(jsonb_array_length(p.j->'rows')::text,' ' order by n)||' '||(md5((select string_agg(r#>>'{target,id}',' ' order by p.n,o) from p,jsonb_array_elements(p.j->'rows') with ordinality x(r,o) where r->>'kind'='follow'))=(select md5(string_agg(f.id::text,' ' order by f.since desc,f.id desc)) from
  (select page_id id,since from public.producer_follows where member_id=pg_temp.id('eve') union all select wine_id,since from public.wine_watches where member_id=pg_temp.id('eve')) f))::text from p$$),'50 50 23 true','pages and wines stand in one order, and none is lost between two pages');

-- Who leaves Terroir follows nothing any more, and joining again brings nothing back.
select is(pg_temp.after('select pg_temp.leave(''leo'')','select (select count(*) from public.producer_follows f where f.member_id=pg_temp.id(''leo''))||'' ''||(select count(*) from public.producer_follows)'),'0 5','a profile that closes takes its follows along, and nobody else''s');
select is(pg_temp.after('select pg_temp.leave(''leo'');update pg_temp.s_id set id=pg_temp.join_as(''leo'',''leo_again'') where name=''leo''','select pg_temp.follows(''leo'',''estate'')||'' ''||pg_temp.texts(''leo'')'),'false -','and joining again brings none back');
select is(pg_temp.after('delete from auth.users where id=pg_temp.account(16)','select count(*)::text from public.producer_follows f where f.member_id=pg_temp.id(''leo'')'),'0','also when the account is removed');

-- Nothing about the person who wrote it changes one letter of what who follows the page reads in any list.
create function pg_temp.letter(who text) returns text language sql as $$ select string_agg(pg_temp.feed(who,q)::text,E'\n') from (values('{"view":"latest"}'::jsonb),('{"view":"following"}'),(jsonb_build_object('view','producer','id',pg_temp.id('estate'))),(jsonb_build_object('view','wine','id',pg_temp.id('hill')))) v(q) $$;
select pg_temp.del('wes',n) from unnest(array['own','close']) n;
create temporary table s_letters as select n,pg_temp.letter(n) t from unnest(array['fay','tom']) n;
select is((select t ~ (pg_temp.id('wes')||'|'||pg_temp.id('mia')||'|'||pg_temp.id('gil')) from s_letters where n='fay'),false,'no answer names who wrote for the page');
select is(pg_temp.after(f,'select bool_and(pg_temp.letter(n)=t)::text from pg_temp.s_letters'),'true',w) from (values('select pg_temp.contact(''fay'',''block'',''wes''),pg_temp.contact(''wes'',''block'',''tom'')','blocked'),('select pg_temp.contact(''fay'',''mute'',''wes''),pg_temp.contact(''tom'',''mute'',''wes'')','muted'),('select pg_temp.withdraw(''wes'')','without a consent'),
 ('select pg_temp.as_user(''fay'');select public.follow_member(pg_temp.key(),pg_temp.id(''wes''))','followed'),('select pg_temp.moderate(''member_profile'',''wes'',''suspend'')','suspended'),('select pg_temp.off(''wes'')','off the team'),('select pg_temp.leave(''wes'')','gone from Terroir')) v(f,w);

-- A made-up world, and the rules said once more in another way. Each list must hold just what they say, in order, each post once, in pages of seven.
create function pg_temp.pick(s text,n integer) returns integer language sql immutable as $$ select (('x'||left(md5(s),7))::bit(28)::integer)%n $$;
create temporary table s_wine(n integer,id uuid);create temporary table s_page(n integer,id uuid,team uuid,before uuid);
create function pg_temp.world(s text) returns void language plpgsql as $$ declare people uuid[]:=array(select pg_temp.id(w.name) from pg_temp.s_who w where w.name not in ('nox','ada') order by w.i);begin
 insert into pg_temp.s_wine select n,gen_random_uuid() from generate_series(0,7) n;
 insert into public.wine_pages(wine_id,added_by,producer,name,style) select w.id,people[1],'World 0248','Wine '||w.n,'red' from pg_temp.s_wine w;
 perform member_internal.merge_wine_pages((select id from pg_temp.s_wine where n=6),(select id from pg_temp.s_wine where n=0)),member_internal.merge_wine_pages((select id from pg_temp.s_wine where n=7),(select id from pg_temp.s_wine where n=1));
 insert into pg_temp.s_page select n,gen_random_uuid(),gen_random_uuid(),gen_random_uuid() from generate_series(0,5) n;
 insert into public.producer_pages(page_id,name,country,added_by) select g.id,'World 0248 '||g.n,'FR',people[1] from pg_temp.s_page g;
 insert into public.producer_claims(claim_id,page_id,member_id,statement,state) select g.before,g.id,people[1],'x',(array['ended','taken_away'])[1+pg_temp.pick(s||'before'||g.n,2)] from pg_temp.s_page g union all select g.team,g.id,people[1],'x',case when g.n=5 then 'ended' else 'accepted' end from pg_temp.s_page g;
 insert into public.producer_places(team_id,member_id,role,until) select g.team,p.id,(array['manager','writer'])[1+pg_temp.pick(s||'role'||p.o||g.n,2)],case when g.n=5 or pg_temp.pick(s||'until'||p.o||g.n,3)=0 then clock_timestamp()+interval '1 minute' end from pg_temp.s_page g,unnest(people) with ordinality p(id,o) where pg_temp.pick(s||'place'||p.o||g.n,3)=0;
 insert into public.producer_follows(member_id,page_id) select p.id,g.id from pg_temp.s_page g,unnest(people) with ordinality p(id,o) where pg_temp.pick(s||'follow'||p.o||g.n,3)=0;
 insert into public.member_follows(follower_id,followed_id,state) select a.id,b.id,(array['yes','yes','requested'])[1+pg_temp.pick(s||'state'||a.o||'-'||b.o,3)] from unnest(people) with ordinality a(id,o),unnest(people) with ordinality b(id,o) where a.o<>b.o and pg_temp.pick(s||'person'||a.o||'-'||b.o,4)=0 on conflict do nothing;
 insert into public.member_mutes(muter_actor_id,muted_actor_id,member_id) select x.actor_id,y.actor_id,y.member_id from unnest(people) with ordinality a(id,o) join public.member_profiles x on x.member_id=a.id,unnest(people) with ordinality b(id,o) join public.member_profiles y on y.member_id=b.id where a.o<>b.o and pg_temp.pick(s||'mute'||a.o||'-'||b.o,7)=0;
 insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) select x.actor_id,y.actor_id,y.member_id from unnest(people) with ordinality a(id,o) join public.member_profiles x on x.member_id=a.id,unnest(people) with ordinality b(id,o) join public.member_profiles y on y.member_id=b.id where a.o<>b.o and pg_temp.pick(s||'block'||a.o||'-'||b.o,12)=0;
 insert into public.wine_watches(member_id,wine_id,seen_until) select p.id,w.id,clock_timestamp()+interval '1 day' from pg_temp.s_wine w,unnest(people) with ordinality p(id,o) where pg_temp.pick(s||'watch'||p.o||w.n,6)=0;
 insert into public.posts(post_id,author_member_id,page_id,team_id,audience,text,posted_at,deleted_at) select md5(s||'post'||x.n)::uuid,people[1+pg_temp.pick(s||'writer'||x.n,cardinality(people))],g.id,case when pg_temp.pick(s||'team'||x.n,4)=0 then g.before else g.team end,(array['everyone','members','followers','followers','only_me'])[1+pg_temp.pick(s||'audience'||x.n,case when g.id is null then 5 else 4 end)],
  case when pg_temp.pick(s||'gone'||x.n,15)>0 then 'World '||x.n end,timestamptz '2026-08-01'+pg_temp.pick(s||'time'||x.n,60)*interval '1 minute',case when pg_temp.pick(s||'gone'||x.n,15)=0 then now() end from generate_series(1,220) x(n) left join pg_temp.s_page g on g.n=pg_temp.pick(s||'page'||x.n,10);
 insert into public.post_items(post_id,wine_id,position,named_at) select md5(s||'post'||x.n)::uuid,w.id,1+w.n,now() from generate_series(1,220) x(n),pg_temp.s_wine w where pg_temp.pick(s||'names'||x.n||'-'||w.n,9)=0;
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) select k,i,1,'hide','spam','x',1,pg_temp.actor('ned'),pg_temp.id('ned') from (select 'post' k,md5(s||'post'||n)::uuid i from generate_series(1,220) n where pg_temp.pick(s||'hide'||n,20)=0 union all select 'producer_page',id from pg_temp.s_page where n=pg_temp.pick(s||'page',6) union all select 'wine_page',id from pg_temp.s_wine where n=2+pg_temp.pick(s||'wine',3)) h;
end $$;
-- What the rules say of each post for one reader: whether they can read it, whether it is their own, and what brings it into a list.
create function pg_temp.rules(who text) returns table(post_id uuid,posted_at timestamptz,page_id uuid,own boolean,muted boolean,followed boolean,wines uuid[]) language sql as $$
 with me as materialized (select p.member_id,p.actor_id,pg_temp.id(who) in (pg_temp.id('sue'),pg_temp.id('sid')) suspended from public.member_profiles p where p.member_id=pg_temp.id(who)),
  hidden as materialized (select m.kind,m.item_id from public.moderation_actions m group by m.kind,m.item_id having (array_agg(m.action order by m.number desc))[1]='hide'),
  seat as materialized (select c.page_id,c.claim_id from me join public.producer_places s on s.member_id=me.member_id and s.until is null join public.producer_claims c on c.claim_id=s.team_id and c.state='accepted'),
  x as (select p.*,me.suspended,a.actor_id,coalesce(p.author_member_id=me.member_id and (p.page_id is null or p.team_id in (select claim_id from seat)),false) own,p.page_id in (select page_id from seat) and not me.suspended seated,
   case when p.page_id is null then exists(select 1 from public.member_follows f where f.follower_id=me.member_id and f.followed_id=p.author_member_id and f.state='yes') else exists(select 1 from public.producer_follows f where f.member_id=me.member_id and f.page_id=p.page_id) end followed,
   p.page_id is null and exists(select 1 from public.member_mutes m where m.muter_actor_id=me.actor_id and m.muted_actor_id=a.actor_id) muted,
   p.page_id is null and exists(select 1 from public.member_blocks b where (b.blocker_actor_id,b.blocked_actor_id) in ((me.actor_id,a.actor_id),(a.actor_id,me.actor_id))) blocked from me,public.posts p join public.member_profiles a on a.member_id=p.author_member_id)
 select x.post_id,x.posted_at,x.page_id,x.own,x.muted,x.followed,array(select coalesce(w.merged_into,w.wine_id) from public.post_items i join public.wine_pages w on w.wine_id=i.wine_id where i.post_id=x.post_id and not exists(select 1 from hidden h where h.item_id=coalesce(w.merged_into,w.wine_id)))
 from x where x.deleted_at is null and not exists(select 1 from hidden h where h.item_id=x.post_id) and case when x.page_id is null then x.own or (not x.blocked and (x.audience in ('everyone','members') or (x.audience='followers' and x.followed)))
  else (x.seated or not exists(select 1 from hidden h where h.item_id=x.page_id)) and not exists(select 1 from public.producer_claims c where c.claim_id=x.team_id and c.state='taken_away') and (x.audience in ('everyone','members') or x.followed or x.seated or x.own) end $$;
create function pg_temp.walk(who text,q jsonb) returns uuid[] language plpgsql as $$ declare mine public.member_profiles%rowtype;mark record;found uuid[]:='{}';r public.posts;n integer;begin
 select * into mine from public.member_profiles p where p.member_id=pg_temp.id(who);mark:=member_internal.page_after('FEED',null);
 loop n:=0;for r in select * from member_internal.feed_rows(mine,q,mark.at,mark.id,7) f order by f.posted_at desc,f.post_id desc loop found:=found||r.post_id;n:=n+1;select r.posted_at at,r.post_id id into mark;end loop;exit when n<7;end loop;
 return found;end $$;
create function pg_temp.differs() returns text language sql as $$
 with r as materialized (select w.name,x.* from pg_temp.s_who w cross join lateral pg_temp.rules(w.name) x where w.name not in ('nox','ada')),
  lists as (select w.name,q,(select coalesce(array_agg(r.post_id order by r.posted_at desc,r.post_id desc),'{}') from r where r.name=w.name and case q->>'view' when 'latest' then not r.muted when 'producer' then r.page_id=(q->>'id')::uuid
     when 'wine' then not r.muted and (select coalesce(g.merged_into,g.wine_id) from public.wine_pages g where g.wine_id=(q->>'id')::uuid)=any(r.wines)
     else not r.muted and not r.own and (r.followed or exists(select 1 from public.wine_watches t join public.wine_pages g on g.wine_id=t.wine_id where t.member_id=pg_temp.id(w.name) and coalesce(g.merged_into,g.wine_id)=any(r.wines))) end) want
   from pg_temp.s_who w cross join (select '{"view":"latest"}'::jsonb q union all select '{"view":"following"}' union all select jsonb_build_object('view','producer','id',id) from pg_temp.s_page union all select jsonb_build_object('view','wine','id',id) from pg_temp.s_wine) l where w.name not in ('nox','ada'))
 select (select count(*) from pg_temp.s_who w join public.member_profiles m on m.member_id=pg_temp.id(w.name) cross join public.posts p where w.name<>'ada' and member_internal.can_see(m.actor_id,'post',p.post_id)<>exists(select 1 from r where r.name=w.name and r.post_id=p.post_id))||' wrong by their id, '||count(*)||' lists, '||sum(cardinality(want))||' posts: '||coalesce(string_agg(name||' '||q||' '||cardinality(want)||' '||cardinality(got),', ') filter(where want<>got),'all as the rules say') from (select l.*,pg_temp.walk(l.name,l.q) got from lists l) z $$;
select alike(pg_temp.after('select pg_temp.world(''first'')','select pg_temp.differs()'),'0 wrong by their id, 240 lists, %: all as the rules say','each post by its id, and sixteen lists of fifteen people');

-- Nobody else learns of a follow, and it waits for nobody. Here each wait for an item fails.
select is(pg_temp.after('create temporary table s_rows as select (select count(*) from public.notices) n,(select count(*) from public.producer_history) h;create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='''' as $l$ begin raise exception using errcode=''55P03'',message=''WAITS'';end $l$;select pg_temp.does(''eve'',''follow'',''estate''),pg_temp.does(''fay'',''unfollow'',''estate'')',
 'select pg_temp.follows(''eve'',''estate'')||'' ''||pg_temp.follows(''fay'',''estate'')||'' ''||(select (select count(*) from public.notices)=n and (select count(*) from public.producer_history)=h from pg_temp.s_rows)||'' ''||pg_temp.said(''select pg_temp.narrows(''''wes'''',''''all'''',''''members'''')'')'),
 'true false true 55P03 WAITS','to follow and to stop write nothing that another person reads, and wait for no page');
select is((select string_agg(x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'(writer_profile|replay|for share|assert_can_act|can_see|insert into|delete from|remember)','g') x where p.proname='change_page_follow'),'writer_profile replay for share assert_can_act can_see insert into delete from remember','the steps of a follow come in this order');

-- The undo.
create function pg_temp.undo() returns text language plpgsql as $f$ begin execute $down$do $$begin
 if exists(select 1 from public.producer_follows) or exists(select 1 from public.posts p where p.page_id is not null and p.audience='followers') or exists(select 1 from public.producer_history h where h.act='post_changed') then
  raise exception using errcode='55000',message='PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $f$;
select throws_ok($down$do $$begin
 if exists(select 1 from public.producer_follows) or exists(select 1 from public.posts p where p.page_id is not null and p.audience='followers') or exists(select 1 from public.producer_history h where h.act='post_changed') then
  raise exception using errcode='55000',message='PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS','the undo stops while somebody follows a page');
select is(pg_temp.after(f,'select pg_temp.undo()'),want,w) from (values
 ('delete from public.producer_follows','55000 PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS','while a page''s post is for its followers'),
 ('delete from public.producer_follows;update public.posts set audience=''members'' where page_id is not null;update public.posts set audience=''followers'',text=null,deleted_at=now() where post_id=pg_temp.id(''all'')','55000 PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS','also a deleted one'),
 ('delete from public.producer_follows;update public.posts set audience=''members'' where page_id is not null;select pg_temp.narrows(''wes'',''all'',''members'');insert into public.producer_history(team_id,act,by_member,item_id) values(pg_temp.id(''team''),''post_changed'',pg_temp.id(''wes''),pg_temp.id(''all''))','55000 PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS','while a history says that a post was changed'),
 ('delete from public.producer_follows;update public.posts set audience=''members'' where page_id is not null','ok','and not over what people say to their own followers')) v(f,want,w);
select is((select string_agg(distinct r.kind,' ' order by r.kind) from member_internal.requests r where r.kind ~ '_page$' and r.result->>'kind' in ('follow','unfollow')),'follow_page unfollow_page','each command left an answer here');
delete from member_internal.requests where kind in ('follow_page','unfollow_page');
select is((select count(*)::integer from member_internal.requests r where r.result#>>'{target,kind}'='producer_page'),0,'the down file deletes them all');
select * from finish();
