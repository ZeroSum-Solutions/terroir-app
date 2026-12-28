-- 0218: a wine's story and watched wines. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs)
-- wraps this file in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by
-- src/test/contracts/pilot-story-matrix.test.ts too, which holds them against the fake of the port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.wine_watches,public.lesson_progress,public.lesson_versions,public.lessons;

-- 1 mia, 2 max, 3 ben is blocked by mia, 4 ada has an old age answer, 5 sue is suspended, 6 ned moderates, 7 has not joined,
-- 8 wes withdrew his consent.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2181000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2182000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.set(who integer,k integer,p_kind text,p_wine uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.set_wine_watch(pg_temp.key(k),p_kind,p_wine);end $$;
create function pg_temp.mark(who integer,p_wine uuid,p_to text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.mark_story_read(pg_temp.key(900),p_wine,p_to)->>'outcome';end $$;
create function pg_temp.story(who integer,p_wine uuid,p_edition uuid default null,p_only text default null,p_after text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.read_wine_story(p_wine,p_edition,p_only,p_after)->'body';end $$;
create function pg_temp.visit(p_wine uuid,p_edition uuid default null,p_after text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(null);return public.public_wine_story(p_wine,p_edition,p_after)->'body';end $$;
create function pg_temp.watched(who integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_watched_wines()#>'{body,rows}';end $$;
-- Each entry in short, a star before a new one.
create function pg_temp.short(p_body jsonb) returns text language sql as $$
 select coalesce(string_agg(case when (r->>'isNew')::boolean then '*' else '' end||case when r->>'kind'='lesson' then r->>'title' when r->'vintages'='[]' then 'page' else r#>>'{vintages,0,vintage}' end,' ' order by o),'none')
 from jsonb_array_elements(p_body->'rows') with ordinality x(r,o) $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,8) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0218-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,8) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'mia_0218'),(2,'max_0218'),(3,'ben_0218'),(4,'ada_0218'),(5,'sue_0218'),(6,'ned_0218'),(8,'wes_0218')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(3));
select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(21),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
create function pg_temp.hide(p_kind text,p_item uuid,p_number integer default 1,p_action text default 'hide') returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)
 values(p_kind,p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6)) $$;
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(5),1,'suspend','spam','x',1,pg_temp.actor(6),pg_temp.member(6),pg_temp.actor(5));

-- Pages and lessons of 2020, so that every watch is later than they are.
create temporary table s_wine(what text primary key,id uuid);
create function pg_temp.wine(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_wine p where p.what=p_what $$;
insert into s_wine select n,gen_random_uuid() from unnest(array['hill','other','gone','bare','merged','many']) n;
insert into s_wine values('unknown',pg_temp.key(999));
insert into public.wine_pages(wine_id,added_by,producer,name,style,added_at) select id,pg_temp.member(2),'Suite 0218',what,'red','2020-01-01' from s_wine where what<>'unknown';
insert into public.wine_page_editions(wine_id,year,added_at) values(pg_temp.wine('hill'),2018,'2020-01-02'),(pg_temp.wine('hill'),2016,'2020-01-03'),(pg_temp.wine('hill'),null,'2020-01-04'),(pg_temp.wine('other'),2018,'2020-01-02');
create function pg_temp.ed(p_what text,p_year integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.wine(p_what) and e.year is not distinct from p_year $$;
create function pg_temp.w(p_what text,p_edition uuid default null) returns jsonb language sql as $$ select jsonb_build_object('wineId',pg_temp.wine(p_what),'editionId',p_edition) $$;
create temporary table s_lesson(what text primary key,id uuid);
create function pg_temp.l(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_lesson p where p.what=p_what $$;
create function pg_temp.content(p_title text,p_wines jsonb) returns jsonb language sql as $$ select jsonb_build_object('title',p_title,'summary','About '||p_title,'sections','[{"heading":"One","text":"Words"}]'::jsonb,
 'sources','[{"title":"A book","by":"Some Press","url":null}]'::jsonb,'wines',p_wines) $$;
create function pg_temp.version(p_what text,n integer,p_at timestamptz,p_wines jsonb) returns void language sql as $$
 insert into public.lesson_versions(lesson_id,version,content,note,published_at,published_by) values(pg_temp.l(p_what),n,pg_temp.content(p_what,p_wines),case when n>1 then 'Clearer' end,p_at,pg_temp.member(1)) $$;
create function pg_temp.lesson(p_what text,p_at timestamptz,p_wines jsonb) returns void language sql as $$
 insert into pg_temp.s_lesson values(p_what,gen_random_uuid());
 insert into public.lessons(lesson_id,published_at) values(pg_temp.l(p_what),p_at);
 select pg_temp.version(p_what,1,p_at,p_wines) $$;

-- Who may call what, and who reads the table.
select is((select string_agg(p.proname||':'||r,' ' order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('read_wine_story','read_watched_wines','set_wine_watch','mark_story_read','public_wine_story') and has_function_privilege(r,p.oid,'execute')),
 'mark_story_read:authenticated public_wine_story:service_role read_watched_wines:authenticated read_wine_story:authenticated set_wine_watch:authenticated','the functions, by name');
select is((select string_agg(p.proname||':'||r,' ') from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='member_internal'::regnamespace and p.proname in ('story_entries','story_view','watch_view','end_wine_watches') and has_function_privilege(r,p.oid,'execute')),null,'the inner ones, nobody');
select is((select string_agg(r||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['select','insert','update','delete','truncate']) p
 where has_table_privilege(r,'public.wine_watches',p)),null,'nobody reads or writes the table');
select is((select string_agg(pg_describe_object(d.classid,d.objid,d.objsubid),', ') from pg_depend d
 where d.refclassid='pg_proc'::regclass and d.refobjid='member_internal.end_wine_watches()'::regprocedure),
 'trigger member_profiles_end_wine_watches_trg on table member_profiles','the down file drops this function with cascade, and that takes only its own trigger');
select ok((select relrowsecurity from pg_class where oid='public.wine_watches'::regclass),'row security is on');
select is((select count(*)::integer from pg_proc p where p.proname in ('read_wine_story','read_watched_wines','set_wine_watch','mark_story_read','public_wine_story','story_entries','story_view','watch_view','end_wine_watches')
 and not (p.prosecdef and p.proconfig @> array['search_path=""'])),0,'each has an empty search path');

-- What a story holds.
select is(pg_temp.short(pg_temp.visit(pg_temp.wine('hill'))),'non_vintage 2016 2018 page','the page and its vintages, newest first');
select is(pg_temp.visit(pg_temp.wine('hill'))#>'{rows,1}',jsonb_build_object('kind','wine_statement','id',pg_temp.ed('hill',2016),'date','2020-01-03T00:00:00.000000Z','arrivedAt','2020-01-03T00:00:00.000000Z','isNew',false,
 'vintages',jsonb_build_array(jsonb_build_object('editionId',pg_temp.ed('hill',2016),'vintage',2016)),'own',null,
 'source','{"state":"outside","source":"Added by a member","link":null,"confidence":"low"}'::jsonb,'text','The 2016 vintage was added to Terroir.','cut',false,'rating',null),'a vintage, with its source and without who added it');
select is((select string_agg(r->>'text',' ' order by o) from jsonb_array_elements(pg_temp.visit(pg_temp.wine('hill'))->'rows') with ordinality x(r,o)),
 'The non-vintage wine was added to Terroir. The 2016 vintage was added to Terroir. The 2018 vintage was added to Terroir. This wine was added to Terroir.','their words');
select pg_temp.lesson('alpha','2020-02-01',jsonb_build_array(pg_temp.w('hill',pg_temp.ed('hill',null)),pg_temp.w('hill',pg_temp.ed('hill',2018)),pg_temp.w('hill',pg_temp.ed('hill',2016)),pg_temp.w('other')));
select is(pg_temp.short(pg_temp.visit(pg_temp.wine('hill')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('other')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('bare'))),'alpha non_vintage 2016 2018 page / alpha 2018 page / page','a lesson is in the story of each wine it names');
select is(pg_temp.visit(pg_temp.wine('hill'))#>'{rows,0}',jsonb_build_object('kind','lesson','id',pg_temp.l('alpha'),'date','2020-02-01T00:00:00.000000Z','arrivedAt','2020-02-01T00:00:00.000000Z','isNew',false,
 'vintages',jsonb_build_array(jsonb_build_object('editionId',pg_temp.ed('hill',2016),'vintage',2016),jsonb_build_object('editionId',pg_temp.ed('hill',2018),'vintage',2018),jsonb_build_object('editionId',pg_temp.ed('hill',null),'vintage','non_vintage')),
 'own',null,'source','{"state":"terroir"}'::jsonb,'title','alpha','summary','About alpha'),'a lesson with its vintages from old to new');
select is(pg_temp.short(pg_temp.visit(pg_temp.wine('hill'),pg_temp.ed('hill',2016))),'alpha 2016','one vintage');
select is(pg_temp.said(format('select pg_temp.visit(%L,%L)',a,b)),r,w) from (values
 (pg_temp.wine('hill'),pg_temp.ed('other',2018),'42501 STORY_NOT_FOUND','a vintage of another wine'),(pg_temp.wine('unknown'),null,'42501 STORY_NOT_FOUND','no such wine'),
 (null,null,'22023 STORY_REQUEST_INVALID','no wine')) v(a,b,r,w);

-- A lesson follows its own rules on each read.
select is(pg_temp.after(first,q),answer,w) from (values
 ($$select pg_temp.hide('lesson',pg_temp.l('alpha'))$$,$$select pg_temp.short(pg_temp.visit(pg_temp.wine('hill')))||' / '||pg_temp.short(pg_temp.story(1,pg_temp.wine('hill')))$$,'non_vintage 2016 2018 page / non_vintage 2016 2018 page','a hidden lesson'),
 ($$select pg_temp.hide('lesson',pg_temp.l('alpha'));select pg_temp.hide('lesson',pg_temp.l('alpha'),2,'restore')$$,$$select pg_temp.short(pg_temp.visit(pg_temp.wine('bare')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('other')))$$,'page / alpha 2018 page','one that came back'),
 ($$update public.lessons set removed_at=now(),removed_by=pg_temp.member(1) where lesson_id=pg_temp.l('alpha')$$,$$select pg_temp.short(pg_temp.visit(pg_temp.wine('other')))$$,'2018 page','a removed one'),
 ($$select pg_temp.version('alpha',2,'2020-03-01',jsonb_build_array(pg_temp.w('other')))$$,$$select pg_temp.short(pg_temp.visit(pg_temp.wine('hill')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('other')))$$,'non_vintage 2016 2018 page / alpha 2018 page','one that names the wine no more'),
 ($$select pg_temp.version('alpha',2,'2020-03-01',jsonb_build_array(pg_temp.w('bare')))$$,$$select concat_ws(' ',r->>'date',r->>'arrivedAt') from jsonb_path_query(pg_temp.visit(pg_temp.wine('bare')),'$.rows[*] ? (@.kind=="lesson")') r$$,'2020-02-01T00:00:00.000000Z 2020-03-01T00:00:00.000000Z','one that names it later stands under its own date and arrives then'),
 ($$update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('other')$$,$$select pg_temp.short(pg_temp.visit(pg_temp.wine('other')))||' '||(pg_temp.visit(pg_temp.wine('other'))->>'wineId'=pg_temp.wine('hill')::text)$$,'alpha non_vintage 2016 2018 page true','an old id answers for the page that stands')
) v(first,q,answer,w);

-- What is private never shows, to its owner either: a message that names the wine, a link from an own wine, a bottle.
set local session_replication_role=replica;
insert into public.conversations(chat_id,at) values(pg_temp.key(500),now());
insert into public.messages(chat_id,writer_id,text,wine_id,edition_id,written_at) values(pg_temp.key(500),pg_temp.member(1),'Secret 0218',pg_temp.wine('bare'),null,now());
insert into public.wine_page_links(owner_tenant_id,release_id,wine_id,linked_by) values(pg_temp.key(501),pg_temp.key(502),pg_temp.wine('bare'),pg_temp.actor(1));
set local session_replication_role=origin;
select is(pg_temp.short(pg_temp.story(1,pg_temp.wine('bare')))||' / '||pg_temp.short(pg_temp.story(2,pg_temp.wine('bare')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('bare'))),'page / page / page','a message and a link stay out of the story, for everyone');
select is((select string_agg(distinct m[1],' ' order by m[1]) from pg_proc p cross join lateral regexp_matches(p.prosrc,'public\.([a-z_]+)','g') m where p.proname in ('story_entries','watch_view','story_view')),
 'lesson_versions lessons wine_page_editions wine_pages wine_watches','a story reads these tables, and none of bottles, messages, links or collections');

-- Watching.
select is(pg_temp.set(1,100,'watch',pg_temp.wine('hill')),jsonb_build_object('version',1,'operationKey',pg_temp.key(100),'replayed',false,'kind','watch','wineId',pg_temp.wine('hill'),'outcome','done'),'watched');
select is(pg_temp.set(1,100,'watch',pg_temp.wine('hill'))->>'replayed','true','the same key says it again');
select is(pg_temp.said($$select pg_temp.set(1,100,'watch',pg_temp.wine('bare'))$$),'23505 STORY_KEY_CONFLICT','for another wine it can''t');
select is(pg_temp.set(1,101,'watch',pg_temp.wine('hill'))->>'outcome','unchanged','twice is once');
select is((select since=seen_until from public.wine_watches where member_id=pg_temp.member(1)),true,'nothing is new at first');
select is(pg_temp.story(1,pg_temp.wine('hill'))#>>'{watch,newCount}','0','and the count says so');
select is(pg_temp.story(2,pg_temp.wine('hill'))->'watch','null'::jsonb,'another member isn''t told');
select is(pg_temp.visit(pg_temp.wine('hill'))->'watch','null'::jsonb,'nor a visitor');
select is(pg_temp.watched(2),'[]'::jsonb,'nor in another list');
insert into public.wine_page_editions(wine_id,year,added_at) values(pg_temp.wine('hill'),2021,clock_timestamp());
select pg_temp.lesson('beta',clock_timestamp(),jsonb_build_array(pg_temp.w('hill')));
select is(pg_temp.short(pg_temp.story(1,pg_temp.wine('hill'))),'*beta *2021 alpha non_vintage 2016 2018 page','what came after is new');
select is(pg_temp.short(pg_temp.story(1,pg_temp.wine('hill'),null,'new'))||' / '||pg_temp.short(pg_temp.story(2,pg_temp.wine('hill'),null,'new')),'*beta *2021 / none','only what is new, and nothing is to who doesn''t watch');
select is(pg_temp.short(pg_temp.story(2,pg_temp.wine('hill')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.wine('hill'))),'beta 2021 alpha non_vintage 2016 2018 page / beta 2021 alpha non_vintage 2016 2018 page','no mark for anybody else');
select is((select r->'wine'||jsonb_build_object('n',r#>'{watch,newCount}','count',jsonb_array_length(pg_temp.watched(1))) from jsonb_array_elements(pg_temp.watched(1)) r),'{"producer":"Suite 0218","name":"hill","n":2,"count":1}','the list says how many');
select is(pg_temp.after($$select pg_temp.hide('lesson',pg_temp.l('beta'))$$,$$select concat_ws(' ',pg_temp.watched(1)#>>'{0,watch,newCount}',pg_temp.watched(1)#>>'{0,watch,readTo}'=member_internal.moment((select max(added_at) from public.wine_page_editions where wine_id=pg_temp.wine('hill'))))$$),'1 t','a hidden lesson counts for nothing, and its time isn''t told');
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.wine('hill'))$$,$$select concat_ws(' ',pg_temp.watched(1)#>'{0,wine}',pg_temp.watched(1)#>>'{0,watch,newCount}',pg_temp.watched(1)#>>'{0,watch,readTo}'=pg_temp.watched(1)#>>'{0,watch,seenUntil}',pg_temp.said('select pg_temp.story(1,pg_temp.wine(''hill''))'),pg_temp.said('select pg_temp.visit(pg_temp.wine(''hill''))'))$$),
 'null 0 t 42501 STORY_NOT_FOUND 42501 STORY_NOT_FOUND','a hidden page keeps its place without its name, and has no story');

-- Marking as read.
select is(pg_temp.said(format('select pg_temp.mark(1,pg_temp.wine(''hill''),%L)',t)),'22023 STORY_REQUEST_INVALID',w) from (values(null,'no time'),('yesterday','a word'),('2026-02-31T00:00:00.000000Z','no such day'),('2026-01-01T00:00:00Z','not to the microsecond'),('infinity','no end')) v(t,w);
select is(pg_temp.mark(2,pg_temp.wine('hill'),'2999-01-01T00:00:00.000000Z')||' '||pg_temp.mark(1,pg_temp.wine('unknown'),'2999-01-01T00:00:00.000000Z'),'unchanged unchanged','without a watch, or a wine, nothing');
select is(pg_temp.mark(1,pg_temp.wine('hill'),'2019-01-01T00:00:00.000000Z'),'unchanged','never backwards');
select is(pg_temp.mark(1,pg_temp.wine('hill'),(select member_internal.moment(added_at) from public.wine_page_editions where edition_id=pg_temp.ed('hill',2021)))||' '||pg_temp.short(pg_temp.story(1,pg_temp.wine('hill'),null,'new')),'done *beta','up to the vintage, so the lesson is still new');
select is(pg_temp.mark(1,pg_temp.wine('hill'),pg_temp.story(1,pg_temp.wine('hill'))#>>'{watch,readTo}')||' '||(pg_temp.story(1,pg_temp.wine('hill'))#>>'{watch,newCount}'),'done 0','up to what was read');
select is(pg_temp.mark(1,pg_temp.wine('hill'),'2999-01-01T00:00:00.000000Z')||' '||(select seen_until<=clock_timestamp() from public.wine_watches where member_id=pg_temp.member(1)),'done true','never past now');
select is((select count(*)::integer from member_internal.requests where kind like 'story%' and kind not in ('story_watch','story_unwatch')),0,'no key is kept for it');

-- Two watched pages that become one, and stopping.
select pg_temp.set(1,110,'watch',pg_temp.wine('merged'));
update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('merged');
select is((select string_agg(concat_ws(' ',r#>>'{wine,name}',(r#>>'{watch,since}')=(select member_internal.moment(min(since)) from public.wine_watches where member_id=pg_temp.member(1))),',') from jsonb_array_elements(pg_temp.watched(1)) r),'hill t','one row, from the earlier start');
select is(pg_temp.set(1,111,'watch',pg_temp.wine('merged'))->>'outcome','unchanged','either id is watched');
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.wine('hill'))$$,$$select pg_temp.set(1,112,'unwatch',pg_temp.wine('hill'))->>'outcome'$$),'done','a hidden wine can be let go');
select is(pg_temp.set(1,113,'unwatch',pg_temp.wine('merged'))->>'outcome','done','either id stops both');
select is((select count(*)::integer from public.wine_watches),0,'and none is left');
select is(pg_temp.set(1,114,'unwatch',pg_temp.wine(x))->>'outcome','unchanged','nothing to stop: '||x) from unnest(array['hill']) x;
select is(pg_temp.set(1,115,'unwatch',pg_temp.wine('unknown'))->>'outcome','unchanged','the same answer for what is not there');
select is(pg_temp.said(q),'22023 STORY_REQUEST_INVALID',w) from (values($$select pg_temp.set(1,116,null,pg_temp.wine('hill'))$$,'no kind'),($$select pg_temp.set(1,116,'like',pg_temp.wine('hill'))$$,'another kind'),($$select pg_temp.set(1,116,'watch',null)$$,'no wine'),
 ($$select pg_temp.set(1,null,'watch',pg_temp.wine('hill'))$$,'no key'),($$select pg_temp.story(1,pg_temp.wine('hill'),null,'old')$$,'another filter'),($$select pg_temp.story(1,pg_temp.wine('hill'),null,null,'x')$$,'a cursor that isn''t one')) v(q,w);

-- At most 200, counted by the page that stands.
insert into public.wine_pages(wine_id,added_by,producer,name,style) select ('f2183000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,pg_temp.member(2),'Suite many',n::text,'red' from generate_series(1,200) n;
insert into public.wine_watches(member_id,wine_id,since,seen_until) select pg_temp.member(1),wine_id,now(),now() from public.wine_pages where producer='Suite many';
select is(pg_temp.said($$select pg_temp.set(1,120,'watch',pg_temp.wine('bare'))$$),'PT409 STORY_WATCHES_FULL','the 201st');
select is(pg_temp.set(1,121,'watch','f2183000-0000-4000-8000-000000000001')->>'outcome','unchanged','one of them again is fine');
select is(jsonb_array_length(pg_temp.watched(1)),200,'and all are in the list');
delete from public.wine_watches;

-- Pages: 45 lessons, three of them at one moment across the edge of a page.
insert into public.lessons(lesson_id,published_at) select ('f2184000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,timestamptz '2021-01-01'-interval '1 minute'*case when n between 19 and 21 then 20 else n end from generate_series(1,45) n;
insert into public.lesson_versions(lesson_id,version,content,published_at,published_by) select l.lesson_id,1,pg_temp.content('P',jsonb_build_array(pg_temp.w('many'))),l.published_at,pg_temp.member(1) from public.lessons l where l.lesson_id::text like 'f2184000%';
create temporary table s_page(n integer,j jsonb);
do $$declare mark text;j jsonb;n integer:=0;
begin
 loop n:=n+1;j:=pg_temp.visit(pg_temp.wine('many'),null,mark);insert into s_page values(n,j);mark:=j->>'next';exit when mark is null or n>5;end loop;
end $$;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n)||' '||(select count(distinct r->>'id') from s_page,jsonb_array_elements(j->'rows') r) from s_page),'20 20 6 46','three pages, each entry once');

-- Closing takes the watches along, by any path.
select pg_temp.set(2,130,'watch',pg_temp.wine('hill'));
select is(pg_temp.after($$select pg_temp.as_user(2);select public.close_membership(pg_temp.key(131))$$,'select count(*)::text from public.wine_watches'),'0','a profile that closes takes its watches along');
select is(pg_temp.after($$update public.member_profiles set display_name=null,closed_at=clock_timestamp() where member_id=pg_temp.member(2)$$,'select count(*)::text from public.wine_watches'),'0','however it closes');
delete from public.wine_watches;

-- Who reads and who watches, in each state. As the server asks: for a visitor and whoever has not joined, public_wine_story.
update s_wine set what=case what when 'bare' then 'plain' when 'gone' then 'hidden' else what end;
select pg_temp.hide('wine_page',pg_temp.wine('hidden'));
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'member' then 2 when 'blocked' then 3 when 'old_age' then 4 when 'suspended' then 5 when 'not_joined' then 7 when 'withdrawn' then 8 end $$;
create function pg_temp.reads(p_reader text,p_state text) returns text language plpgsql as $$
begin return pg_temp.short(case when p_reader in ('visitor','not_joined') then pg_temp.visit(pg_temp.wine(p_state)) else pg_temp.story(pg_temp.reader(p_reader),pg_temp.wine(p_state)) end);
exception when others then return sqlerrm;end $$;
create function pg_temp.watches(p_reader text,p_state text) returns text language plpgsql as $$
begin return pg_temp.set(pg_temp.reader(p_reader),140,'watch',pg_temp.wine(p_state))->>'outcome';exception when others then return sqlerrm;end $$;
select is(pg_temp.after('select 1',format('select pg_temp.reads(%L,%L)||'' / ''||pg_temp.watches(%L,%L)',reader,state,reader,state)),reads||' / '||watches,reader||', '||state) from (values
-- matrix
 ('member','plain','page','done'),
 ('member','hidden','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('member','unknown','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('blocked','plain','page','done'),
 ('blocked','hidden','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('blocked','unknown','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('withdrawn','plain','page','done'),
 ('withdrawn','hidden','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('withdrawn','unknown','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('suspended','plain','page','done'),
 ('suspended','hidden','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('suspended','unknown','STORY_NOT_FOUND','STORY_NOT_FOUND'),
 ('old_age','plain','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','hidden','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','unknown','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('not_joined','plain','page','PEOPLE_NOT_JOINED'),
 ('not_joined','hidden','STORY_NOT_FOUND','PEOPLE_NOT_JOINED'),
 ('not_joined','unknown','STORY_NOT_FOUND','PEOPLE_NOT_JOINED'),
 ('visitor','plain','page','SETUP_AUTH_REQUIRED'),
 ('visitor','hidden','STORY_NOT_FOUND','SETUP_AUTH_REQUIRED'),
 ('visitor','unknown','STORY_NOT_FOUND','SETUP_AUTH_REQUIRED')
-- end of matrix
) m(reader,state,reads,watches);
select is(pg_temp.said('select pg_temp.watched(4)')||', '||pg_temp.said('select pg_temp.watched(7)')||', '||pg_temp.said('select pg_temp.watched(null)'),'42501 PEOPLE_AGE_NEEDED, 42501 PEOPLE_NOT_JOINED, 42501 SETUP_AUTH_REQUIRED','who has no list');

-- The down file. First nothing is there, then one watch.
select lives_ok($down$do $$begin
 if exists(select 1 from public.wine_watches) then
  raise exception using errcode='55000',message='WINE_WATCHES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
select pg_temp.set(1,150,'watch',pg_temp.wine('hill'));
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_watches) then
  raise exception using errcode='55000',message='WINE_WATCHES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_WATCHES_DOWN_REQUIRES_NO_ROWS','only one watch');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('story_watch','story_unwatch')),2,'an answer of each kind is there');
delete from member_internal.requests where kind in ('story_watch','story_unwatch');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('story_watch','story_unwatch')),0,'and none after the down file');

select * from finish();
