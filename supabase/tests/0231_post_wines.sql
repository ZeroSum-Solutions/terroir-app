-- 0231: wines on a post, the posts that name a wine, and what a visitor reads. Run as postgres; rollback-only, synthetic rows only. The
-- runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
delete from public.post_items;
set local session_replication_role=replica;update public.posts set audience='only_me' where audience<>'only_me';set local session_replication_role=origin;

-- 1 mia writes, 2 max follows her, 3 ben is blocked by her, 4 ada has an old age answer, 5 eve is anybody, 6 ned moderates, 7 has not joined, 8 tom writes too.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2311000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2312000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary sequence s_key start 1000;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary table s_wine(name text primary key,id uuid);
insert into s_wine select n,gen_random_uuid() from unnest(array['hill','other','third','bulk','unknown']) n;
create function pg_temp.w(p text) returns uuid language sql as $$ select x.id from pg_temp.s_wine x where x.name=p $$;
create function pg_temp.ed(p text,y integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.w(p) and e.year is not distinct from y $$;
-- A wine as a command names it: "hill", "hill 2018" or "hill nv".
create function pg_temp.one(p text) returns jsonb language sql as $$ select jsonb_build_object('wineId',pg_temp.w(split_part(p,' ',1)),'editionId',
 case when p like '% nv' then pg_temp.ed(split_part(p,' ',1),null) when p like '% %' then pg_temp.ed(split_part(p,' ',1),split_part(p,' ',2)::integer) end) $$;
create function pg_temp.wines(variadic p text[]) returns jsonb language sql as $$ select coalesce(jsonb_agg(pg_temp.one(x) order by n),'[]') from unnest(p) with ordinality u(x,n) $$;
create function pg_temp.command(p_text text,p_audience text,p_wines jsonb) returns jsonb language sql as $$
 select jsonb_build_object('kind','create_post','asPage',null,'audience',p_audience,'text',p_text,'wines',p_wines,'photos',null) $$;
create function pg_temp.write(who integer,p jsonb,k uuid default pg_temp.key(nextval('pg_temp.s_key')::integer)) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.create_post(k,p);end $$;
create temporary table s_post(name text primary key,id uuid);
create function pg_temp.p(n text) returns uuid language sql as $$ select x.id from pg_temp.s_post x where x.name=n $$;
create function pg_temp.post(who integer,n text,p_audience text,variadic p text[]) returns void language sql as $$ insert into pg_temp.s_post select n,(pg_temp.write(who,pg_temp.command(n,p_audience,pg_temp.wines(variadic p)))->>'postId')::uuid $$;
-- Each reader, and null for a visitor: a list, a post, its comments. An answer in short: the words of the posts.
create function pg_temp.feed(who integer,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_feed(q) else public.read_feed(q) end;end $$;
create function pg_temp.opened(who integer,n text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_post(pg_temp.p(n)) else public.read_post(pg_temp.p(n)) end;end $$;
create function pg_temp.talk(who integer,n text,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_comments(pg_temp.p(n),p_after) else public.read_comments(pg_temp.p(n),p_after) end;end $$;
create function pg_temp.q(p text,p_after text default null) returns jsonb language sql as $$ select jsonb_strip_nulls(jsonb_build_object('view','wine','id',x->'wineId','editionId',x->'editionId','after',p_after)) from pg_temp.one(p) x $$;
create function pg_temp.short(j jsonb) returns text language sql as $$ select coalesce(string_agg(x->>'text',' ' order by n),'none') from jsonb_array_elements(j#>'{body,rows}') with ordinality l(x,n) $$;
create function pg_temp.about(who integer,p text) returns text language sql as $$ select pg_temp.short(pg_temp.feed(who,pg_temp.q(p))) $$;
-- The wines of an answer, as "name vintage".
create function pg_temp.named(j jsonb) returns text language sql as $$ select coalesce(string_agg(coalesce(x->>'name','?')||coalesce(' '||(x->>'vintage'),''),', ' order by n),'none') from jsonb_array_elements(j#>'{body,post,wines}') with ordinality l(x,n) $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.hide(p_kind text,p_item uuid) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(p_kind,p_item,1,'hide','spam','x',1,pg_temp.actor(6),pg_temp.member(6)) $$;
create function pg_temp.contact(who integer,p_kind text,whom integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(nextval('pg_temp.s_key')::integer),p_kind,pg_temp.member(whom));end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,8) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0231-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,8) i;
insert into s_member select i,pg_temp.join_as(i::integer,i::integer,h||'_0231'),null from unnest(array['mia','max','ben','ada','eve','ned',null,'tom']) with ordinality v(h,i) where i<>7;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(2),pg_temp.member(1),'yes'),(pg_temp.member(5),pg_temp.member(1),'requested');
select pg_temp.contact(1,'block',3);
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
insert into public.wine_pages(wine_id,added_by,producer,name,style) select id,pg_temp.member(2),'Suite 0231',initcap(name),'red' from s_wine where name<>'unknown';
insert into public.wine_page_editions(wine_id,year) select pg_temp.w(w),y from (values('hill',2018),('hill',2016),('hill',null),('other',2018),('other',2017),('third',2018)) v(w,y);
update public.surface_switches set is_on=true where kind in ('post','comment');
update public.write_allowances set hourly=10000 where action in ('post','comment');

-- Who may call what, and who reads the table.
select is((select string_agg(p.proname||':'||r,' ' order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('create_post','delete_post','read_feed','read_post','read_comments','public_feed','public_post','public_comments') and has_function_privilege(r,p.oid,'execute')),
 'create_post:authenticated delete_post:authenticated public_comments:service_role public_feed:service_role public_post:service_role read_comments:authenticated read_feed:authenticated read_post:authenticated','the functions, by name');
create temporary table s_inner as select p.oid,p.proname,p.proconfig,p.prosecdef,p.provolatile from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proname in ('post_wines_ok','name_post_wines','feed_query_ok','feed_rows','first_shown','feed_view','post_answer','comments_answer','end_posts','item_facts_but_pages','comments_for','post_view');
select is((select count(*)::integer from s_inner),12,'all the inner ones are looked at');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'the inner ones, nobody');
select is((select string_agg(proname,' ') from s_inner where proconfig is null or not proconfig @> array['search_path=""']),null,'each has an empty search path');
select is((select string_agg(r||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['select','insert','update','delete','truncate']) p where has_table_privilege(r,'public.post_items',p)),null,'nobody reads or writes the table');
select ok((select relrowsecurity from pg_class where oid='public.post_items'::regclass),'row security is on');

-- What a command may name.
select is(pg_temp.said(format('select pg_temp.write(1,%L)',pg_temp.command('x','everyone',w))),'22023 FEED_REQUEST_INVALID',t) from (values
 ('null'::jsonb,'no list'),('{}','an object for the list'),('"x"','a word for the list'),('[null]','nothing for a wine'),('["x"]','a word for a wine'),('[{}]','a wine without anything'),(jsonb_build_array(pg_temp.one('hill')-'editionId'),'no word about the vintage'),
 (jsonb_build_array(pg_temp.one('hill 2018')-'wineId'),'a vintage without its wine'),(jsonb_build_array(pg_temp.one('hill')||'{"more":1}'),'a part too many'),(jsonb_build_array(pg_temp.one('hill')||'{"wineId":null}'),'null for the wine'),
 (jsonb_build_array(pg_temp.one('hill')||'{"wineId":"x"}'),'no id'),(jsonb_build_array(pg_temp.one('hill')||'{"editionId":"x"}'),'no id of a vintage'),(jsonb_build_array(pg_temp.one('hill')||'{"editionId":false}'),'false for the vintage'),
 (jsonb_build_array(jsonb_build_object('wineId',upper(pg_temp.w('hill')::text),'editionId',null)),'capitals'),(jsonb_build_array(jsonb_build_object('wineId',pg_temp.w('hill')::text||chr(10),'editionId',null)),'a line break'),
 (pg_temp.wines('hill','hill'),'the same wine twice'),(pg_temp.wines('hill 2018','other','hill 2018'),'the same vintage twice'),
 ((select jsonb_agg(jsonb_build_object('wineId',gen_random_uuid(),'editionId',null)) from generate_series(1,13)),'thirteen')) v(w,t);
select is(pg_temp.said(format('select pg_temp.write(1,%L)',pg_temp.command('x','everyone',w))),'PT409 FEED_WINE_NOT_FOUND',t) from (values
 (pg_temp.wines('unknown'),'no such wine'),(pg_temp.wines('hill','unknown'),'one of two'),(pg_temp.wines('unknown','hill'),'the first of two'),(jsonb_build_array(jsonb_build_object('wineId',pg_temp.w('hill'),'editionId',pg_temp.ed('other',2018))),'a vintage of another wine'),
 (jsonb_build_array(jsonb_build_object('wineId',pg_temp.w('hill'),'editionId',gen_random_uuid())),'no such vintage'),((select jsonb_agg(jsonb_build_object('wineId',gen_random_uuid(),'editionId',null)) from generate_series(1,12)),'twelve are read, and none is there')) v(w,t);
select is((select count(*)::integer from public.posts p where p.author_member_id=pg_temp.member(1))+(select count(*)::integer from public.post_items),0,'and nothing was saved');
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.w('hill'))$$,$$select pg_temp.said('select pg_temp.write(1,pg_temp.command(''x'',''everyone'',pg_temp.wines(''hill'')))')$$),'PT409 FEED_WINE_NOT_FOUND','nor one whose page is hidden');
select is(pg_temp.said($$select pg_temp.write(1,pg_temp.command(null,'everyone','[]'))$$),'PT422 FEED_POST_EMPTY','nothing at all is no post');
select is(pg_temp.said($$select pg_temp.write(1,pg_temp.command('x','everyone',pg_temp.wines('hill'))||jsonb_build_object('asPage',pg_temp.key(1)))$$),'42501 SAFETY_NOT_OPEN','a page''s post waits for its migration');
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind='post'$$,$$select pg_temp.said('select pg_temp.write(1,pg_temp.command(''x'',''everyone'',pg_temp.wines(''unknown'')))')$$),'42501 SAFETY_NOT_OPEN','while posts are off, nobody learns whether a wine is there');

-- A post with wines.
select is(pg_temp.write(1,pg_temp.command(null,'everyone',pg_temp.wines('hill 2018')),pg_temp.key(50))->>'kind','create_post','a wine alone is a post');
select is(pg_temp.write(1,pg_temp.command(null,'everyone',pg_temp.wines('hill 2018')),pg_temp.key(50))->>'replayed','true','the same key says it again');
select is((select count(*)::integer from public.post_items),1,'and names the wine once');
select is(pg_temp.said($$select pg_temp.write(1,pg_temp.command(null,'everyone',pg_temp.wines('hill 2016')),pg_temp.key(50))$$),'23505 FEED_KEY_CONFLICT','for another wine it can''t');
delete from public.post_items;delete from public.posts where author_member_id=pg_temp.member(1);
select pg_temp.post(1,'three','everyone','other 2018','hill','hill nv');
select is(pg_temp.opened(5,'three')#>'{body,post,wines}',(select jsonb_build_array(member_internal.name_wine(pg_temp.w('other'),pg_temp.ed('other',2018)),member_internal.name_wine(pg_temp.w('hill'),null),member_internal.name_wine(pg_temp.w('hill'),pg_temp.ed('hill',null)))),'each as name_wine has it, in the order of the writer');
select is(pg_temp.named(pg_temp.opened(5,'three')),'Other 2018, Hill, Hill non_vintage','which is this');
select is((select bool_and(i.named_at=p.posted_at) from public.post_items i join public.posts p using(post_id)),true,'named when it was posted');
select is((select string_agg(i.position::text,' ' order by i.position) from public.post_items i where i.post_id=pg_temp.p('three')),'1 2 3','one place each');
select is(pg_temp.named(jsonb_build_object('body',jsonb_build_object('post',pg_temp.feed(5,'{"view":"latest"}')#>'{body,rows,0}'))),'Other 2018, Hill, Hill non_vintage','the list has them too');
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.key(700+n),pg_temp.member(2),'Suite 0231','No '||n from generate_series(1,12) n;
select is(jsonb_array_length(pg_temp.feed(1,jsonb_build_object('view','wine','id',pg_temp.key(712)))#>'{body,rows}'),0,'nobody named this one');
select lives_ok($$insert into s_post select 'twelve',(pg_temp.write(1,pg_temp.command('twelve','only_me',(select jsonb_agg(jsonb_build_object('wineId',pg_temp.key(700+n),'editionId',null) order by n desc) from generate_series(1,12) n)))->>'postId')::uuid$$,'twelve wines');
select is(pg_temp.named(pg_temp.opened(1,'twelve')),(select string_agg('No '||n,', ' order by n desc) from generate_series(1,12) n),'all twelve, in order');

select throws_ok(format('insert into public.post_items(post_id,position,wine_id,edition_id,named_at) select i.post_id,12,i.wine_id,i.edition_id,i.named_at from public.post_items i where i.post_id=%L and i.position=%s',pg_temp.p('three'),n),'23505',null,'the table holds no wine twice: '||n) from generate_series(1,2) n;
select throws_ok(format('insert into public.post_items(post_id,position,wine_id,named_at) values(%L,%s,%L,now())',pg_temp.p('three'),n,pg_temp.w('third')),'23514',null,'and no place '||n) from unnest(array[0,13]) n;

-- A report has the words and then the wines.
select is((select f.words from member_internal.item_facts('post',pg_temp.p('three')) f),'three'||chr(10)||'Suite 0231 Other 2018'||chr(10)||'Suite 0231 Hill'||chr(10)||'Suite 0231 Hill non-vintage','a line for each');
select is(pg_temp.after('update public.posts set text=null where post_id=pg_temp.p(''three'')',$$select f.words from member_internal.item_facts('post',pg_temp.p('three')) f$$),'Suite 0231 Other 2018'||chr(10)||'Suite 0231 Hill'||chr(10)||'Suite 0231 Hill non-vintage','without words, the wines alone');
select is((select f.words from member_internal.item_facts('post',pg_temp.p('twelve')) f),(select 'twelve'||string_agg(chr(10)||'Suite 0231 No '||n,'' order by n desc) from generate_series(1,12) n),'in order');
select is(pg_temp.after('delete from public.post_items;update public.posts set text=null where post_id=pg_temp.p(''three'')',$$select f.words from member_internal.item_facts('post',pg_temp.p('three')) f$$),'','and nothing for nothing');

-- The posts that name a wine, for each reader.
select pg_temp.post(1,'all','everyone','hill 2018');
select pg_temp.post(1,'joined','members','hill 2018');
select pg_temp.post(1,'close','followers','hill 2018');
select pg_temp.post(1,'mine','only_me','hill 2018');
select pg_temp.post(8,'toms','everyone','hill 2016','third');
select is(pg_temp.about(who,'hill'),answer,t) from (values(1,'toms mine close joined all three','its writer'),(2,'toms close joined all three','a follower'),(5,'toms joined all three','a member, who asked to follow'),(3,'toms','whom she blocked'),(null,'toms all three','a visitor'),(8,'toms joined all three','another writer')) v(who,answer,t);
select is(pg_temp.about(who,'hill 2018'),answer,t||', one vintage') from (values(1,'mine close joined all','its writer'),(2,'close joined all','a follower'),(5,'joined all','a member'),(3,'none','whom she blocked'),(null,'all','a visitor')) v(who,answer,t);
select is(pg_temp.about(5,w),answer,w) from (values('hill 2016','toms'),('hill nv','three'),('other','three'),('other 2017','none'),('third','toms'),('bulk','none'),('unknown','none')) v(w,answer);
select is(pg_temp.short(pg_temp.feed(5,jsonb_build_object('view','wine','id',pg_temp.w('hill'),'editionId',pg_temp.ed('other',2018)))),'none','a vintage of another wine is none');
select is(pg_temp.feed(who,pg_temp.q('unknown')),jsonb_build_object('version',1,'accountId',pg_temp.account(who),'view','wine','body','{"rows":[],"next":null}'::jsonb),'the whole answer for no such wine, for '||coalesce(who::text,'a visitor')) from unnest(array[5,null]) who;
select is(pg_temp.short(pg_temp.feed(who,'{"view":"latest"}')),answer,'latest for '||t) from (values(1,'toms mine close joined all twelve three','its writer'),(2,'toms close joined all three','a follower'),(5,'toms joined all three','a member'),(3,'toms','whom she blocked'),(null,'toms all three','a visitor')) v(who,answer,t);
-- Each list has the same row as the post's own page.
select is((select count(*)::integer from unnest(array[1,2,5,null]) who cross join unnest(array['{"view":"latest"}'::jsonb,pg_temp.q('hill')]) q cross join lateral jsonb_array_elements(pg_temp.feed(who,q)#>'{body,rows}') r join s_post p on p.id=(r->>'postId')::uuid
 where r is distinct from pg_temp.opened(who,p.name)#>'{body,post}'),0,'a row is the post as it opens');
select is(pg_temp.opened(null,'all'),jsonb_build_object('version',1,'accountId',null,'view','post','body',jsonb_build_object('state','shown','post',
 (pg_temp.opened(5,'all')#>'{body,post}'))),'a visitor gets what a member gets');
select is((select string_agg(k||'='||(x->k)::text,' ' order by k) from (select pg_temp.opened(who,'all')#>'{body,post}') l(x),unnest(array['canChange','canDelete','postVersion']) k),answer,'for '||t) from (values(1,'canChange=true canDelete=true postVersion=1','its writer'),
 (5,'canChange=false canDelete=false postVersion=null','a member'),(null,'canChange=false canDelete=false postVersion=null','a visitor')) v(who,answer,t);
select is(pg_temp.said(format('select pg_temp.opened(null,%L)',n)),case when n in ('all','three') then 'ok' else '42501 FEED_NOT_FOUND' end,'a visitor opens: '||n) from unnest(array['all','three','joined','close','mine','nothing']) n where n<>'nothing';
select is(pg_temp.said($$select public.public_post(null)$$)||', '||pg_temp.said($$select public.public_post(pg_temp.key(999))$$),'22023 FEED_REQUEST_INVALID, 42501 FEED_NOT_FOUND','no post');
-- A visitor is nobody, also while a member's session is there.
select pg_temp.as_user(1);
select is(concat_ws(' / ',pg_temp.short(public.public_feed('{"view":"latest"}')),public.public_feed('{"view":"latest"}')->>'accountId',public.public_post(pg_temp.p('all'))->>'accountId',public.public_post(pg_temp.p('all'))#>>'{body,post,canChange}',public.public_comments(pg_temp.p('all'),null)->>'accountId'),'toms all three / false','the visitor''s answers don''t look at who is signed in');

-- What closes a post closes it here, and what closes a wine takes only the wine.
select is(pg_temp.after($$select pg_temp.contact(5,'mute',1)$$,$$select concat_ws(' / ',pg_temp.about(5,'hill'),pg_temp.about(5,'hill 2018'),pg_temp.named(pg_temp.opened(5,'all')))$$),'toms / none / Hill 2018','a mute takes her out of the lists, and the post still opens');
select is(pg_temp.after($$select pg_temp.contact(3,'block',8)$$,$$select pg_temp.about(3,'hill')$$),'none','a block from this side');
select is(pg_temp.after($$select pg_temp.hide('post',pg_temp.p('all'))$$,$$select concat_ws(' / ',pg_temp.about(1,'hill 2018'),pg_temp.about(5,'hill 2018'),pg_temp.about(null,'hill 2018'),pg_temp.short(pg_temp.feed(null,'{"view":"latest"}')),pg_temp.said('select pg_temp.opened(null,''all'')'))$$),
 'mine close joined / joined / none / toms three / 42501 FEED_NOT_FOUND','a hidden post');
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.w('hill'))$$,$$select concat_ws(' / ',pg_temp.about(5,'hill'),pg_temp.about(5,'hill 2018'),pg_temp.about(1,'hill'),pg_temp.named(pg_temp.opened(5,'three')),pg_temp.named(pg_temp.opened(1,'all')),pg_temp.named(pg_temp.opened(null,'three')),
 (select f.words from member_internal.item_facts('post',pg_temp.p('three')) f))$$),'none / none / none / Other 2018 / none / Other 2018 / three'||chr(10)||'Suite 0231 Other 2018','a hidden wine is named nowhere, also not to the writer, and the post stays');
select is(pg_temp.after($$update public.member_follows set state='requested' where follower_id=pg_temp.member(2)$$,$$select pg_temp.about(2,'hill 2018')$$),'joined all','who follows no more');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(60),false,'membership-test-1')$$,$$select concat_ws(' / ',pg_temp.about(5,'hill'),pg_temp.about(null,'hill'),pg_temp.short(pg_temp.feed(null,'{"view":"latest"}')))$$),'toms / toms / toms','a writer who withdrew their consent');
-- Two pages that became one.
create function pg_temp.merge() returns void language sql as $$ update public.wine_pages set merged_into=pg_temp.w('hill') where wine_id=pg_temp.w('other') $$;
select is(pg_temp.after('select pg_temp.merge()',$$select concat_ws(' / ',pg_temp.about(5,'other'),pg_temp.about(5,'hill'),pg_temp.about(5,'other 2018'),pg_temp.about(5,'hill 2018'),pg_temp.named(pg_temp.opened(5,'three')))$$),
 'toms joined all three / toms joined all three / joined all three / joined all three / Hill 2018, Hill, Hill non_vintage','either page finds all, and the post names the one that is there');
select pg_temp.post(8,'both','everyone','other 2018','third','hill 2018');
select is(pg_temp.after('select pg_temp.merge()',$$select pg_temp.named(pg_temp.opened(5,'both'))||' / '||pg_temp.about(5,'hill 2018')$$),'Hill 2018, Third / both joined all three','two that became one are named once, and the post is listed once');
select is(pg_temp.after('select pg_temp.merge()',$$select f.words from member_internal.item_facts('post',pg_temp.p('both')) f$$),'both'||chr(10)||'Suite 0231 Hill 2018'||chr(10)||'Suite 0231 Third','also in a report');
select is(pg_temp.after('select pg_temp.merge()',$$select pg_temp.named(jsonb_build_object('body',jsonb_build_object('post',pg_temp.feed(8,'{"view":"latest"}')#>'{body,rows,0}'))) from (select pg_temp.write(8,pg_temp.command('new','everyone',pg_temp.wines('third','other 2018','hill 2018'))) offset 0) x$$),
 'Third, Hill 2018','and are kept once, at the first place');
select is(pg_temp.after($$select pg_temp.merge();insert into s_post select 'new',(pg_temp.write(8,pg_temp.command('new','everyone',pg_temp.wines('other 2018','third','hill 2018')))->>'postId')::uuid$$,
 $$select string_agg(i.position||' '||case i.wine_id when pg_temp.w('hill') then 'hill' when pg_temp.w('third') then 'third' else 'other' end,', ' order by i.position) from public.post_items i where i.post_id=pg_temp.p('new')$$),'1 hill, 2 third','stored on the page that is there');

-- Taking back a post and closing a profile take the wines too.
create function pg_temp.del(who integer,n text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.delete_post(pg_temp.key(nextval('pg_temp.s_key')::integer),jsonb_build_object('kind','delete_post','postId',pg_temp.p(n)))->>'kind';end $$;
select is(pg_temp.said($$select pg_temp.del(2,'three')$$)||' '||(select count(*) from public.post_items i where i.post_id=pg_temp.p('three')),'42501 FEED_NOT_FOUND 3','nobody else takes it back');
select is(pg_temp.after($$select pg_temp.del(1,'three')$$,$$select concat_ws(' / ',(select count(*) from public.post_items i where i.post_id=pg_temp.p('three')),(select count(*)>0 from public.post_items),pg_temp.about(5,'hill nv'),(select f.words from member_internal.item_facts('post',pg_temp.p('three')) f))$$),'0 / t / none / ','the wines of that post go with it, and no other');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.close_membership(pg_temp.key(61))$$,$$select (select string_agg(distinct p.name,' ') from public.post_items i join s_post p on p.id=i.post_id)||' / '||pg_temp.about(null,'hill')$$),'both toms / both toms','a profile that closes takes those of its posts, and no other');

-- Comments for a visitor.
create function pg_temp.say(who integer,n text,t text,r uuid default null) returns uuid language plpgsql as $$ begin perform pg_temp.as_user(who);return (public.add_comment(pg_temp.key(nextval('pg_temp.s_key')::integer),jsonb_build_object('kind','add_comment','postId',pg_temp.p(n),'replyTo',r,'text',t))->>'commentId')::uuid;end $$;
insert into s_post values('c1',pg_temp.say(5,'toms','c1'));insert into s_post values('c2',pg_temp.say(1,'toms','c2',pg_temp.p('c1')));insert into s_post values('c3',pg_temp.say(8,'joined','c3'));
select is(pg_temp.short(pg_temp.talk(null,'toms'))||' / '||(pg_temp.opened(null,'toms')#>>'{body,post,comments}')||' / '||(pg_temp.feed(null,'{"view":"latest"}')#>>'{body,rows,1,comments}'),'c1 c2 / 2 / 2','a visitor reads them and has the same count');
select is(pg_temp.talk(null,'toms'),pg_temp.talk(2,'toms')||'{"accountId":null}','as a member who wrote none of them');
select is((select string_agg(r->>'isMine',' ') from jsonb_array_elements(pg_temp.talk(null,'toms')#>'{body,rows}') r)||' / '||(select string_agg(r->>'isMine',' ' order by n) from jsonb_array_elements(pg_temp.talk(5,'toms')#>'{body,rows}') with ordinality l(r,n)),'false false / true false','none is a visitor''s own');
select is(pg_temp.said(format('select pg_temp.talk(null,%L)',n)),'42501 FEED_NOT_FOUND','none below a post that isn''t for everyone: '||n) from unnest(array['joined','close','mine']) n;
select is(pg_temp.said('select public.public_comments(null,null)')||', '||pg_temp.said($$select public.public_comments(pg_temp.p('toms'),'x')$$)||', '||pg_temp.said($$select public.public_comments(pg_temp.p('toms'),pg_temp.p('c3')::text)$$),'22023 FEED_REQUEST_INVALID, 22023 FEED_REQUEST_INVALID, 22023 FEED_REQUEST_INVALID','what a place must be');
select is(pg_temp.short(pg_temp.talk(null,'toms',pg_temp.p('c1')::text)),'c2','the page after the first');
select is(pg_temp.after($$select pg_temp.hide('comment',pg_temp.p('c1'))$$,$$select (select string_agg(r->>'state',' ' order by n) from jsonb_array_elements(pg_temp.talk(null,'toms')#>'{body,rows}') with ordinality l(r,n))||' '||(pg_temp.opened(null,'toms')#>>'{body,post,comments}')$$),'gone shown 1','a hidden one is gone');
select is(pg_temp.after($$select pg_temp.del(8,'toms')$$,$$select concat_ws(' / ',pg_temp.opened(null,'toms'),pg_temp.short(pg_temp.talk(null,'toms')),pg_temp.about(null,'hill 2016'))$$),jsonb_build_object('version',1,'accountId',null,'view','post','body',jsonb_build_object('state','deleted','postId',pg_temp.p('toms')))::text||' / c1 c2 / none','a deleted post still has its comments, for a visitor too');
create function pg_temp.shut(n text) returns text language sql as $$ select pg_temp.said(format('select pg_temp.opened(null,%L)',n))||', '||pg_temp.said(format('select pg_temp.talk(null,%L)',n)) $$;
select is(pg_temp.after(format('select pg_temp.say(%s,%L,%L);select pg_temp.del(1,%L)',case n when 'mine' then 1 else 2 end,n,'c9',n),format('select pg_temp.shut(%L)',n)),'42501 FEED_NOT_FOUND, 42501 FEED_NOT_FOUND','a deleted one that wasn''t for everyone says nothing to a visitor: '||n) from unnest(array['joined','close','mine']) n;
select is(pg_temp.after($$select pg_temp.say(2,'all','c9');select pg_temp.del(1,'all')$$,$$select pg_temp.said('select pg_temp.opened(3,''all'')')||', '||(pg_temp.opened(5,'all')#>>'{body,state}')||', '||(pg_temp.opened(null,'all')#>>'{body,state}')$$),'42501 FEED_NOT_FOUND, deleted, deleted','nor to whom its writer blocked');
select is(pg_temp.after($$select pg_temp.del(1,'all')$$,$$select pg_temp.said('select pg_temp.opened(null,''all'')')$$),'42501 FEED_NOT_FOUND','and without comments it is not there');

-- Requests.
select is(pg_temp.said(format('select pg_temp.feed(%s,%L)',coalesce(who::text,'null'),q)),'22023 FEED_REQUEST_INVALID',coalesce(who::text,'a visitor')||': '||q) from unnest(array[5,null]) who cross join lateral (values('null'::jsonb),('[]'),('{}'),('{"view":"all"}'),('{"view":"latest","more":1}'),('{"view":"latest","after":5}'),
 ('{"view":"latest","after":"x"}'),('{"view":"wine"}'),('{"view":"wine","id":"x"}'),('{"view":"wine","id":null}'),(pg_temp.q('hill')||'{"editionId":"x"}'),(pg_temp.q('hill')||'{"editionId":null}'),(pg_temp.q('hill')||'{"fromYear":2018}'),(pg_temp.q('hill')||'{"after":"x"}'),(pg_temp.q('hill')||'{"after":null}'),(pg_temp.q('hill')||'{"more":1}')) v(q);
select is(pg_temp.said(format('select pg_temp.feed(%s,%L)',coalesce(who::text,'null'),q)),'42501 SAFETY_NOT_OPEN',coalesce(who::text,'a visitor')||': '||q) from unnest(array[5,null]) who cross join (values('{"view":"following"}'::jsonb),(jsonb_build_object('view','person','id',pg_temp.member(1))),(jsonb_build_object('view','producer','id',pg_temp.key(1))),
 ('{"view":"latest","fromYear":2018,"toYear":2019}'),('{"view":"latest","id":"f2312000-0000-4000-8000-000000000001"}')) v(q);
select is(pg_temp.said('select public.read_feed(null)')||', '||pg_temp.said('select public.public_feed(null)'),'22023 FEED_REQUEST_INVALID, 22023 FEED_REQUEST_INVALID','no query');
select is(pg_temp.said(format('select pg_temp.feed(%s,pg_temp.q(''hill''))',who)),answer,t) from (values(4,'42501 PEOPLE_AGE_NEEDED','an old age answer'),(7,'42501 PEOPLE_NOT_JOINED','somebody who has not joined')) v(who,answer,t);
select is(pg_temp.said($$select pg_temp.feed(4,pg_temp.q('hill'))$$),pg_temp.said($$select pg_temp.feed(4,'{"view":"latest"}')$$),'as for the latest');
select pg_temp.as_user(null);
select is(pg_temp.said($$select public.read_feed(pg_temp.q('hill'))$$),'42501 SETUP_AUTH_REQUIRED','signed out');

-- Pages of twenty, in one order, for a member and a visitor.
select pg_temp.post(1,'n'||n,case when n%4=0 then 'members' else 'everyone' end,'bulk') from generate_series(1,60) n;
create function pg_temp.walk(who integer,q jsonb) returns text language plpgsql as $$ declare j jsonb;m text;r text:='';begin loop j:=pg_temp.feed(who,q||jsonb_strip_nulls(jsonb_build_object('after',m)));r:=r||jsonb_array_length(j#>'{body,rows}')||' ('||pg_temp.short(j)||') ';m:=j#>>'{body,next}';exit when m is null or length(r)>2000;end loop;return r;end $$;
create function pg_temp.pages(p text[]) returns text language sql as $$ select string_agg(c||' ('||t||') ','' order by g) from (select (n-1)/20 g,count(*) c,string_agg(x,' ' order by n) t from unnest(p) with ordinality u(x,n) group by 1) y $$;
select is(pg_temp.walk(5,pg_temp.q('bulk')),pg_temp.pages(array(select 'n'||n from generate_series(60,1,-1) n)),'three full pages for a member');
select is(pg_temp.walk(null,pg_temp.q('bulk')),pg_temp.pages(array(select 'n'||n from generate_series(60,1,-1) n where n%4<>0)),'two and a part for a visitor');
select is(pg_temp.walk(null,'{"view":"latest"}'),pg_temp.pages(array(select 'n'||n from generate_series(60,1,-1) n where n%4<>0)||array['both','toms','all','three']),'the latest for a visitor');
-- Posts of the same moment are ordered by their id, and none is lost between two pages.
update public.posts set posted_at=timestamptz '2026-05-01' where text ~ '^n[0-9]+$' and author_member_id=pg_temp.member(1);
select is(pg_temp.walk(who,pg_temp.q('bulk')),pg_temp.pages(array(select p.text from public.posts p where p.text ~ '^n[0-9]+$' and p.author_member_id=pg_temp.member(1) and (who is not null or p.audience='everyone') order by p.post_id desc)),'at one moment, for '||coalesce(who::text,'a visitor')) from unnest(array[5,null]) who;
-- The newest posts come from three places: for all, one's own, and for followers. They are one list, and every page goes on where the last one ended.
update public.posts set posted_at=timestamptz '2026-04-01'+substr(text,2)::integer*interval '1 minute',audience=(array['members','everyone','followers','only_me'])[1+substr(text,2)::integer%4] where text ~ '^n[0-9]+$' and author_member_id=pg_temp.member(1);
select is(pg_temp.walk(who,'{"view":"latest"}'),pg_temp.pages(array(select p.text from public.posts p where p.deleted_at is null and (p.author_member_id=pg_temp.member(who) or p.audience in ('everyone','members') or (who=2 and p.audience='followers')) order by p.posted_at desc,p.post_id desc)),w) from (values(1,'for who wrote them'),(2,'for a follower'),(5,'for anybody')) v(who,w);

-- A writer who is shut to the reader costs one question, however much they wrote. Tom's sixty are the newest, and eve follows him.
set local track_functions='all';
update public.posts set audience='everyone' where text ~ '^n[0-9]+$' and author_member_id=pg_temp.member(1);
create function pg_temp.asks(q text) returns text language plpgsql as $$ declare o constant oid:='member_internal.can_see(uuid,text,uuid)'::regprocedure;before bigint:=coalesce(pg_stat_get_xact_function_calls(o),0);answer text;
begin execute q into answer;return answer||case when pg_stat_get_xact_function_calls(o)-before between 1 and 25 then ' few' else ' many' end;end $$;
select pg_temp.post(8,'t'||n,'everyone','bulk') from generate_series(1,60) n;
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(5),pg_temp.member(8),'yes');
create function pg_temp.top(who integer,q jsonb) returns text language sql as $$ select pg_temp.asks(format($q$select case when j#>>'{body,rows,0,text}' ~ '^t[0-9]+$' then 'his ' else 'others ' end||jsonb_array_length(j#>'{body,rows}') from pg_temp.feed(%s,%L) j$q$,coalesce(who::text,'null'),q)) $$;
create function pg_temp.tops() returns text language sql as $$ select concat_ws(', ',pg_temp.top(5,'{"view":"latest"}'),pg_temp.top(5,pg_temp.q('bulk')),pg_temp.top(null,'{"view":"latest"}'),pg_temp.top(null,pg_temp.q('bulk'))) $$;
select is(pg_temp.tops(),'his 20 few, his 20 few, his 20 few, his 20 few','his are on top: for a member the newest and those with the wine, and the same for a visitor');
select is(pg_temp.after(f,'select pg_temp.tops()'),want,w) from (values
 ($$select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(900),false,'membership-test-1')$$,'others 20 few, others 20 few, others 20 few, others 20 few','he withdrew his consent'),
 ($$update public.actors set disabled_at=now() where id=pg_temp.actor(8)$$,'others 20 few, others 20 few, others 20 few, others 20 few','his account is off'),
 ($$select pg_temp.contact(8,'block',5)$$,'others 20 few, others 20 few, his 20 few, his 20 few','he blocks the member'),
 ($$select pg_temp.contact(5,'mute',8)$$,'others 20 few, others 20 few, his 20 few, his 20 few','the member mutes him')) v(f,want,w);
select is(pg_temp.after($$update public.posts set audience='followers' where author_member_id=pg_temp.member(8);select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(900),false,'membership-test-1')$$,$$select pg_temp.top(5,'{"view":"latest"}')$$),'others 20 few','also of what is for his followers');
select is(pg_temp.after($$update public.posts set audience='followers' where author_member_id=pg_temp.member(8);select pg_temp.contact(5,'mute',8)$$,$$select pg_temp.top(5,'{"view":"latest"}')$$),'others 20 few','a mute takes those out too');
select is(pg_temp.after($$select pg_temp.hide('post',pg_temp.p('t60'));select pg_temp.hide('post',pg_temp.p('t58'))$$,$$select string_agg(concat_ws(' ',j#>>'{body,rows,0,text}',j#>>'{body,rows,1,text}',j#>>'{body,rows,19,text}'),', ') from (values(pg_temp.feed(5,'{"view":"latest"}')),(pg_temp.feed(5,pg_temp.q('bulk'))),(pg_temp.feed(null,'{"view":"latest"}')),(pg_temp.feed(null,pg_temp.q('bulk')))) v(j)$$),
 't59 t57 t39, t59 t57 t39, t59 t57 t39, t59 t57 t39','one post that a moderator hid takes no other of his along');

-- The down file refuses while a post names a wine.
select throws_ok($down$do $$begin
 if exists(select 1 from public.post_items) then raise exception using errcode='55000',message='POST_WINES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','POST_WINES_DOWN_REQUIRES_NO_ROWS','the down file stops while there is a wine on a post');
select * from finish();
