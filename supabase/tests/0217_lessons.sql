-- 0217: lessons by Terroir. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file
-- in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by src/test/contracts/pilot-lesson-matrix.test.ts too,
-- which holds them against the fake of the port: so the database and the fake can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.lesson_progress,public.lesson_versions,public.lessons;
delete from public.moderator_grants;

-- 1 mia writes the lessons, 2 max is a member, 3 ben is blocked by mia, 4 ada has an old age answer, 5 sue moderated and is suspended,
-- 6 ned moderates too, 7 has not joined, 8 wes withdrew his consent.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2171000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2172000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.write(who integer,k integer,p_command jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.write_lesson(pg_temp.key(k),p_command);end $$;
create function pg_temp.progress(who integer,k integer,p_command jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.save_lesson_progress(pg_temp.key(k),p_command);end $$;
create function pg_temp.lessons(who integer,p_query jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_lessons(p_query)->'body';end $$;
create function pg_temp.mine(who integer,p_query jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_my_lessons(p_query)->'body';end $$;
create function pg_temp.visit(p_query jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(null);return public.public_lessons(p_query)->'body';end $$;
create function pg_temp.content(p_title text,p_wines jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('title',p_title,'summary','What it is about','sections',jsonb_build_array(jsonb_build_object('heading','One','text',E'First line\nSecond line')),
  'sources',jsonb_build_array(jsonb_build_object('title','A book','by','Some Press','url',null),jsonb_build_object('title','A page','by','Some Site','url','https://example.org/a?b=c')),'wines',p_wines) $$;
create function pg_temp.new(p_content jsonb) returns jsonb language sql as $$ select jsonb_build_object('kind','publish','author','{"kind":"terroir"}'::jsonb,'content',p_content) $$;
create function pg_temp.change(p_lesson uuid,p_version integer,p_content jsonb,p_note text default 'Clearer') returns jsonb language sql as $$
 select jsonb_build_object('kind','revise','lessonId',p_lesson,'expectedVersion',p_version,'note',p_note,'content',p_content) $$;
create function pg_temp.drop_it(p_lesson uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','remove','lessonId',p_lesson) $$;
create function pg_temp.done(p_lesson uuid,p_version integer) returns jsonb language sql as $$ select jsonb_build_object('kind','finish','lessonId',p_lesson,'version',p_version) $$;
create function pg_temp.undone(p_lesson uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','unfinish','lessonId',p_lesson) $$;
create function pg_temp.one(p_lesson uuid) returns jsonb language sql as $$ select jsonb_build_object('view','lesson','id',p_lesson) $$;
create function pg_temp.w(p_wine uuid,p_edition uuid default null) returns jsonb language sql as $$ select jsonb_build_object('wineId',p_wine,'editionId',p_edition) $$;
create function pg_temp.titles(p_body jsonb) returns text language sql as $$ select coalesce(string_agg(coalesce(r->>'title',r#>>'{lesson,title}','-'),' ' order by o),'none') from jsonb_array_elements(p_body->'rows') with ordinality x(r,o) $$;
create function pg_temp.times(p jsonb,n integer) returns jsonb language sql as $$ select jsonb_agg(p) from generate_series(1,n) $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,8) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0217-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,8) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'mia_0217'),(2,'max_0217'),(3,'ben_0217'),(4,'ada_0217'),(5,'sue_0217'),(6,'ned_0217'),(8,'wes_0217')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(1)),(pg_temp.actor(5)),(pg_temp.actor(6));
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(3));
select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(21),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(5),1,'suspend','spam','x',1,pg_temp.actor(6),pg_temp.member(6),pg_temp.actor(5));

-- Off until somebody turns it on.
select is((select is_on from public.surface_switches where kind='lesson'),false,'lessons land switched off');
select is(pg_temp.said($$select pg_temp.write(1,40,pg_temp.new(pg_temp.content('Early')))$$),'42501 SAFETY_NOT_OPEN','so a moderator is refused too');
select is((select count(*)::integer from public.lessons),0,'and nothing is saved');
update public.surface_switches set is_on=true where kind='lesson';

-- Rights.
select is((select string_agg(t||' '||r||':'||p,' ') from unnest(array['lessons','lesson_versions','lesson_progress']) t,unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('lessons','lesson_versions','lesson_progress') and relrowsecurity),3,'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('save_lesson_progress','write_lesson','read_lessons','read_my_lessons','public_lessons') and has_function_privilege(r,p.oid,'execute')),
 'authenticated read_lessons, authenticated read_my_lessons, authenticated save_lesson_progress, authenticated write_lesson, service_role public_lessons','one role for each function');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');
select is((select hourly from public.write_allowances where action='write_lesson'),20,'twenty an hour');

-- Publishing.
create temporary table s_first as select pg_temp.write(1,41,pg_temp.new(pg_temp.content('Alpha'))) j;
create temporary table s_lesson(what text primary key,id uuid);
create function pg_temp.l(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_lesson p where p.what=p_what $$;
insert into s_lesson select 'alpha',(j->>'lessonId')::uuid from s_first;
select is((select j-'lessonId' from s_first),(select jsonb_build_object('version',1,'operationKey',pg_temp.key(41),'replayed',false,'kind','publish','outcome','done','published',jsonb_build_object('version',1,'at',member_internal.moment(l.published_at)))
 from public.lessons l),'the whole receipt');
select is(pg_temp.write(1,41,pg_temp.new(pg_temp.content('Alpha'))),(select j||'{"replayed":true}' from s_first),'the same key answers the same');
select is((select count(*)::integer from public.lessons),1,'and publishes nothing twice');
select is(pg_temp.said($$select pg_temp.write(1,41,pg_temp.new(pg_temp.content('Other')))$$),'23505 LEARN_KEY_CONFLICT','another command under it is refused');
select is(pg_temp.said($$select pg_temp.progress(1,41,pg_temp.done(pg_temp.l('alpha'),1))$$),'23505 LEARN_KEY_CONFLICT','one of the other function as well');
select is((select count(*)::integer from member_internal.requests r where r.kind like 'lesson%' and to_jsonb(r)::text like '%Alpha%'),0,'no stored answer holds the words');
select is(pg_temp.said(format('select pg_temp.write(%s,42,pg_temp.new(pg_temp.content(''x'')))',coalesce(who::text,'null'))),want,w) from (values
 (2,'42501 LEARN_NOT_AUTHOR','a member'),(4,'42501 LEARN_NOT_AUTHOR','a member with an old age answer'),(5,'42501 SAFETY_SUSPENDED','a suspended moderator'),(7,'42501 PEOPLE_NOT_JOINED','whoever has not joined'),(null,'42501 SETUP_AUTH_REQUIRED','nobody')) v(who,want,w);
select is(pg_temp.said(format('select pg_temp.write(1,43,%L)',pg_temp.new(pg_temp.content('x'))||jsonb_build_object('author',jsonb_build_object('kind','producer','pageId',pg_temp.key(900))))),'42501 LEARN_NOT_AUTHOR','a producer page is nobody''s yet');
select is(pg_temp.after('update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(1)',$$select pg_temp.said('select pg_temp.write(1,43,pg_temp.new(pg_temp.content(''x'')))')$$),'42501 LEARN_NOT_AUTHOR','a grant that was taken back');
select is(pg_temp.after('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),''age-0'',''US'',''local-synthetic'')',$$select pg_temp.said('select pg_temp.write(1,43,pg_temp.new(pg_temp.content(''x'')))')$$),'42501 PEOPLE_AGE_NEEDED','a moderator with an old age answer');
select is(pg_temp.after('insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(1),''write_lesson'' from generate_series(1,20)',$$select pg_temp.said('select pg_temp.write(1,43,pg_temp.new(pg_temp.content(''x'')))')$$),'54000 SAFETY_SLOW_DOWN','all used in this hour');
select is(pg_temp.said(format('select pg_temp.write(1,43,%L)',pg_temp.new(pg_temp.content('x')||'{"sources":[]}'))),'PT422 LEARN_SOURCE_NEEDED','a lesson without a source');
select is(pg_temp.said(format('select pg_temp.write(1,44,%L)',c)),'22023 LEARN_REQUEST_INVALID',w) from (select pg_temp.content('x') g) y,lateral (values
 (pg_temp.new(g||'{"title":" x"}'),'an untrimmed title'),(pg_temp.new(g||jsonb_build_object('title','x'||chr(160))),'a hard space at the end'),(pg_temp.new(g||jsonb_build_object('title',repeat('x',101))),'a long title'),
 (pg_temp.new(g||jsonb_build_object('title','a'||chr(8203)||'b')),'a hidden character'),(pg_temp.new(g||jsonb_build_object('title','a'||chr(8238)||'b')),'one that turns words round'),(pg_temp.new(g||'{"title":"a\nb"}'),'two lines in a title'),
 (pg_temp.new(g||'{"title":"..."}'),'no letter'),(pg_temp.new(g||'{"title":5}'),'a number for a title'),(pg_temp.new(g||'{"summary":""}'),'no summary'),(pg_temp.new(g||jsonb_build_object('summary',repeat('x',201))),'a long summary'),
 (pg_temp.new(g||'{"sections":[]}'),'no section'),(pg_temp.new(g||jsonb_build_object('sections',pg_temp.times(g->'sections'->0,9))),'nine sections'),(pg_temp.new(g||'{"sections":[{"heading":"x"}]}'),'a section without text'),
 (pg_temp.new(g||jsonb_build_object('sections',jsonb_build_array(jsonb_build_object('heading','x','text',repeat('x',2001))))),'a long text'),(pg_temp.new(g||'{"sections":[{"heading":"x","text":"a\tb"}]}'),'a tab'),
 (pg_temp.new(g||'{"sources":[{"title":"x","by":"y","url":"http://example.org"}]}'),'a source without https'),(pg_temp.new(g||'{"sources":[{"title":"x","by":"y","url":"https://user@example.org"}]}'),'a name in an address'),
 (pg_temp.new(g||'{"sources":[{"title":"x","by":"y","url":"https://127.0.0.1/"}]}'),'a number for a host'),(pg_temp.new(g||'{"sources":[{"title":"x","by":"y","url":"https://example.org:8443/"}]}'),'a port'),(pg_temp.new(g||'{"sources":[{"title":"x","by":"y"}]}'),'nothing said about an address'),
 (pg_temp.new(g||jsonb_build_object('sources',pg_temp.times(g->'sources'->0,13))),'thirteen sources'),(pg_temp.new(g||'{"wines":[{"wineId":"x","editionId":null}]}'),'a wine that is no id'),
 (pg_temp.new(g||jsonb_build_object('wines',jsonb_build_array(pg_temp.w(pg_temp.key(1)),pg_temp.w(pg_temp.key(1))))),'the same wine twice'),(pg_temp.new(g||'{"sections":{"0":1}}'),'no list'),
 (pg_temp.new(g-'wines'),'no wines field'),(pg_temp.new(g||'{"more":1}'),'one field too many'),(pg_temp.new(g)-'author','no author'),(pg_temp.new(g)||'{"author":{"kind":"me"}}','another author'),(pg_temp.new(g)||'{"kind":"finish"}','another kind'),
 (pg_temp.change(pg_temp.l('alpha'),1,g)||'{"expectedVersion":1.0}','a version with a point'),(pg_temp.change(pg_temp.l('alpha'),0,g),'version nought'),(pg_temp.change(pg_temp.l('alpha'),1,g)||'{"note":null}','no note'),(pg_temp.drop_it(null),'nothing to remove'),
 ('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said($$select public.write_lesson(null,pg_temp.new(pg_temp.content('x')))$$),'22023 LEARN_REQUEST_INVALID','no key');
select is((select count(*)::integer from public.lessons),1,'none of them left a lesson');
select is(member_internal.lesson_text_ok(to_jsonb(t),20,true),true,'fine: '||t) from unnest(array['Two  spaces','É','酒','१','7']) t;

-- Reading. A member and a visitor get the same but for what is the member's own.
select is(pg_temp.lessons(2,pg_temp.one(pg_temp.l('alpha'))),(select pg_temp.content('Alpha')||jsonb_build_object('lessonId',l.lesson_id,'author','{"kind":"terroir"}'::jsonb,'version',1,'publishedAt',member_internal.moment(l.published_at),
 'changedAt',member_internal.moment(l.published_at),'changes','[]'::jsonb,'mine','{"finished":null,"canChange":false}'::jsonb) from public.lessons l),'all that a member gets');
select is(pg_temp.visit(pg_temp.one(pg_temp.l('alpha'))),pg_temp.lessons(2,pg_temp.one(pg_temp.l('alpha')))||'{"mine":null}','a visitor gets the same without what is their own');
select is(pg_temp.lessons(6,pg_temp.one(pg_temp.l('alpha')))->'mine','{"finished":null,"canChange":true}','every moderator may change it');
select is((select public.read_lessons('{"view":"lessons"}')-'body' from pg_temp.as_user(2)),jsonb_build_object('version',1,'view','lessons','accountId',pg_temp.account(2)),'made for one account');
select is((select public.public_lessons('{"view":"lessons"}')-'body' from pg_temp.as_user(2)),'{"version":1,"view":"lessons","accountId":null}','and for none');
select is((select count(*)::integer from pg_temp.s_member m,(values(pg_temp.lessons(6,pg_temp.one(pg_temp.l('alpha')))),(pg_temp.lessons(6,'{"view":"lessons"}')),(pg_temp.mine(6,'{"view":"authoring"}'))) v(j) where j::text like '%'||m.id||'%' or j::text like '%'||m.actor||'%'),0,'no answer names a person');
select is(pg_temp.said(format('select pg_temp.lessons(2,%L)',q)),'22023 LEARN_REQUEST_INVALID',w) from (values('{"view":"lesson"}'::jsonb,'no id'),('{"view":"lesson","id":"x"}','no such id'),('{"view":"finished"}','a view of the other function'),
 ('{"view":"lessons","after":"x"}','a place that isn''t one'),('{"view":"lessons","after":null}','an empty place'),('{"view":"lessons","more":1}','one field too many'),(jsonb_build_object('view','lessons','editionId',pg_temp.key(1)),'a vintage of no wine'),('[]','no object'),(null,'nothing')) v(q,w);
select is(pg_temp.said(format('select pg_temp.mine(2,%L)',q)),'22023 LEARN_REQUEST_INVALID',w) from (values('{"view":"lessons"}'::jsonb,'a view of the first function'),('{"view":"finished","after":"x"}','a place that isn''t one'),(null,'nothing')) v(q,w);
select is(pg_temp.said(format('select pg_temp.%s%L)',f,q)),'22023 LEARN_REQUEST_INVALID',f||' '||q||' is no object') from unnest(array['lessons(2,','mine(2,','visit(']) f,(values('1'::jsonb),('"lessons"'),('true')) v(q);

-- Changing.
insert into s_lesson select 'beta',(pg_temp.write(1,50,pg_temp.new(pg_temp.content('Beta')))->>'lessonId')::uuid;
select is(pg_temp.write(6,51,pg_temp.change(pg_temp.l('beta'),1,pg_temp.content('Beta2'),'New title'))-'published',jsonb_build_object('version',1,'operationKey',pg_temp.key(51),'replayed',false,'kind','revise','lessonId',pg_temp.l('beta'),'outcome','done'),'another moderator changes it');
select is(pg_temp.visit(pg_temp.one(pg_temp.l('beta')))->'changes',(select jsonb_build_array(jsonb_build_object('version',2,'at',member_internal.moment(v.published_at),'note','New title')) from public.lesson_versions v where v.lesson_id=pg_temp.l('beta') and v.version=2),'and readers see the note');
select is(pg_temp.write(6,52,pg_temp.change(pg_temp.l('beta'),2,pg_temp.content('Beta2'),'Nothing'))->>'outcome','unchanged','the same again');
select is((select count(*)::integer from public.lesson_versions where lesson_id=pg_temp.l('beta')),2,'adds no version');
select is((select count(*)::integer from member_internal.allowance_uses where actor_id=pg_temp.actor(6) and action='write_lesson'),2,'but uses the allowance');
select is(pg_temp.said(format('select pg_temp.write(%s,53,%L)',who,c)),want,w) from (values
 (1,pg_temp.change(pg_temp.l('beta'),1,pg_temp.content('x')),'PT409 LEARN_LESSON_CHANGED','an older version'),(1,pg_temp.change(pg_temp.l('beta'),3,pg_temp.content('x')),'PT409 LEARN_LESSON_CHANGED','one there is not'),
 (1,pg_temp.change(pg_temp.key(999),1,pg_temp.content('x')),'42501 LEARN_NOT_AUTHOR','no such lesson'),(2,pg_temp.change(pg_temp.l('beta'),2,pg_temp.content('x')),'42501 LEARN_NOT_AUTHOR','a member'),(2,pg_temp.change(pg_temp.key(999),2,pg_temp.content('x')),'42501 LEARN_NOT_AUTHOR','who learns nothing from it'),
 (1,pg_temp.change(pg_temp.l('beta'),2,pg_temp.content('x')||'{"sources":[]}'),'PT422 LEARN_SOURCE_NEEDED','the last source can''t go'),(5,pg_temp.change(pg_temp.l('beta'),2,pg_temp.content('x')),'42501 SAFETY_SUSPENDED','a suspended moderator')) v(who,c,want,w);
select is(pg_temp.said(q),'23514 MEMBER_HISTORY_IMMUTABLE',w) from (values('update public.lesson_versions set content=content||''{"title":"x"}''','a version never changes'),('update public.lesson_versions set content=null,note=null,published_at=now()','nor its time while it is wiped'),('delete from public.lesson_versions','nor goes')) v(q,w);

-- Progress.
select is(pg_temp.progress(2,60,pg_temp.done(pg_temp.l('beta'),1))->>'outcome','done','a member finishes the version they read');
select is(pg_temp.lessons(2,pg_temp.one(pg_temp.l('beta')))#>>'{mine,finished,version}','1','it is there at every read, so at every sign-in');
select is((select r#>>'{finished,version}' from jsonb_array_elements(pg_temp.lessons(2,'{"view":"lessons"}')->'rows') r where r->>'title'='Beta2'),'1','in the list too');
select is(pg_temp.lessons(6,pg_temp.one(pg_temp.l('beta')))#>'{mine,finished}','null'::jsonb,'and nobody else gets it');
select is(pg_temp.progress(2,60,pg_temp.done(pg_temp.l('beta'),1))->>'replayed','true','the same key answers the same');
select is(pg_temp.said($$select pg_temp.progress(2,61,pg_temp.done(pg_temp.l('beta'),3))$$),'22023 LEARN_REQUEST_INVALID','a version that was never published');
select is(pg_temp.progress(2,62,pg_temp.done(pg_temp.l('beta'),2))#>>'{finished,version}','2','the newer one moves it up');
select is(pg_temp.progress(2,63,pg_temp.done(pg_temp.l('beta'),1))-'operationKey',(select jsonb_build_object('version',1,'replayed',false,'kind','finish','lessonId',g.lesson_id,'outcome','unchanged','finished',jsonb_build_object('version',2,'at',member_internal.moment(g.finished_at))) from public.lesson_progress g),'an older one changes nothing and tells what is kept');
select is(pg_temp.progress(2,64,pg_temp.undone(pg_temp.l('beta')))->>'outcome'||' '||(pg_temp.progress(2,65,pg_temp.undone(pg_temp.l('beta')))->>'outcome')||' '||(pg_temp.progress(2,66,pg_temp.undone(pg_temp.key(999)))->>'outcome'),'done unchanged unchanged','taken back, once, and the same for any id');
select is(pg_temp.said(format('select pg_temp.progress(2,67,%L)',c)),'22023 LEARN_REQUEST_INVALID',w) from (values(pg_temp.done(pg_temp.l('beta'),0),'version nought'),(pg_temp.done(pg_temp.l('beta'),1000001),'too high a version'),(pg_temp.undone(null),'no lesson'),
 (pg_temp.undone(pg_temp.l('beta'))||'{"version":1}','one field too many'),(pg_temp.drop_it(pg_temp.l('beta')),'another kind'),('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said(format('select pg_temp.progress(%s,68,pg_temp.done(pg_temp.l(''beta''),2))',who)),'ok',w) from (values(8,'consent is not asked'),(5,'nor a suspension'),(3,'nor a block')) v(who,w);
select is(pg_temp.after('update public.surface_switches set is_on=false where kind=''lesson''',$$select pg_temp.said('select pg_temp.progress(2,68,pg_temp.done(pg_temp.l(''beta''),2))')||' '||pg_temp.said('select pg_temp.write(1,68,pg_temp.drop_it(pg_temp.l(''beta'')))')||' '||pg_temp.titles(pg_temp.visit('{"view":"lessons"}'))$$),'ok ok Alpha','with the switch off people still finish, read, and a moderator still removes');
select is(pg_temp.after($$select pg_temp.progress(2,69,pg_temp.done(pg_temp.l('alpha'),1));select pg_temp.as_user(2);select public.close_membership(pg_temp.key(70))$$,'select count(*)::text from public.lesson_progress g where g.member_id=pg_temp.member(2)'),'0','a profile that closes takes its progress with it');
delete from public.lesson_progress;

-- Wines: hill has two vintages, other goes into it later, gone is hidden.
create temporary table s_wine(what text primary key,id uuid);
create function pg_temp.wine(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_wine p where p.what=p_what $$;
insert into s_wine select n,gen_random_uuid() from unnest(array['hill','other','gone']) n;
insert into public.wine_pages(wine_id,added_by,producer,name,style) select id,pg_temp.member(2),'Suite 0217',what,'red' from s_wine;
insert into public.wine_page_editions(wine_id,year) values(pg_temp.wine('hill'),2018),(pg_temp.wine('hill'),2019),(pg_temp.wine('other'),2018);
create function pg_temp.ed(p_what text,p_year integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.wine(p_what) and e.year=p_year $$;
create function pg_temp.hide(p_kind text,p_item uuid,p_number integer default 1,p_action text default 'hide') returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(p_kind,p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6)) $$;
insert into s_lesson select 'gamma',(pg_temp.write(1,71,pg_temp.new(pg_temp.content('Gamma',jsonb_build_array(pg_temp.w(pg_temp.wine('hill'),pg_temp.ed('hill',2018)),pg_temp.w(pg_temp.wine('other'),pg_temp.ed('other',2018)),pg_temp.w(pg_temp.wine('gone'))))))->>'lessonId')::uuid;
select is(pg_temp.said(format('select pg_temp.write(1,72,%L)',pg_temp.new(pg_temp.content('x',jsonb_build_array(c))))),'PT422 LEARN_WINE_NOT_FOUND',w) from (values(pg_temp.w(pg_temp.key(999)),'no such wine'),(pg_temp.w(pg_temp.wine('gone'),pg_temp.ed('hill',2018)),'a vintage of another wine')) v(c,w);
select is(pg_temp.visit(pg_temp.one(pg_temp.l('gamma')))#>'{wines,0}',jsonb_build_object('wineId',pg_temp.wine('hill'),'editionId',pg_temp.ed('hill',2018),'producer','Suite 0217','name','hill','vintage',2018,'style','red'),'a wine by name');
create function pg_temp.about(p_wine uuid,p_edition uuid default null) returns text language sql as $$
 select pg_temp.titles(pg_temp.visit(jsonb_strip_nulls(jsonb_build_object('view','lessons','wineId',p_wine,'editionId',p_edition)))) $$;
select is(pg_temp.about(pg_temp.wine('hill'))||' '||pg_temp.about(pg_temp.wine('hill'),pg_temp.ed('hill',2018))||' '||pg_temp.about(pg_temp.wine('hill'),pg_temp.ed('hill',2019))||' '||pg_temp.about(pg_temp.wine('gone'))||' '||pg_temp.about(pg_temp.key(999)),'Gamma Gamma none Gamma none','the lessons about a wine, and about one vintage');
update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('other');
select pg_temp.hide('wine_page',pg_temp.wine('gone'));
select is((select string_agg(w->>'name',' ') from jsonb_array_elements(pg_temp.visit(pg_temp.one(pg_temp.l('gamma')))->'wines') w),'hill','a merge makes one of two, and a hidden wine is left out');
select is(pg_temp.about(pg_temp.wine('other'))||' '||pg_temp.about(pg_temp.wine('other'),pg_temp.ed('other',2018))||' '||pg_temp.about(pg_temp.wine('gone')),'Gamma Gamma none','an old id answers for the page it went into, a hidden one for nothing');
select is(pg_temp.write(1,73,pg_temp.change(pg_temp.l('gamma'),1,pg_temp.content('Gamma',jsonb_build_array(pg_temp.w(pg_temp.wine('hill'),pg_temp.ed('hill',2018))))))->>'outcome','unchanged','sent back as it was read, with a wine hidden that the author never saw');
select is(pg_temp.said(format('select pg_temp.write(1,74,%L)',pg_temp.change(pg_temp.l('gamma'),1,pg_temp.content('Gamma',jsonb_build_array(pg_temp.w(pg_temp.wine('gone'))))))),'PT422 LEARN_WINE_NOT_FOUND','a hidden wine that the form still sends');
select is(pg_temp.write(1,75,pg_temp.change(pg_temp.l('gamma'),1,pg_temp.content('Gamma')))->>'outcome','done','the shown one is taken off');
select is((select content->'wines' from public.lesson_versions where lesson_id=pg_temp.l('gamma') and version=2),jsonb_build_array(pg_temp.w(pg_temp.wine('gone'))),'and the hidden one stays');

-- Moderation: shared, so nobody is warned for one, and judged by a moderator who published none of its versions.
create function pg_temp.report(who integer,k integer,p_lesson uuid) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'lesson',p_lesson,'spam',null)->>'outcome';end $$;
create function pg_temp.decide(who integer,k integer,p_lesson uuid,p_action text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select public.decide_case(pg_temp.key(k),'lesson',p_lesson,p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts('lesson',p_lesson) c);end $$;
select isnt(pg_temp.report(3,80,pg_temp.l('alpha')),null,'whoever its writer blocked reports it');
select isnt(pg_temp.report(1,81,pg_temp.l('alpha')),null,'and its writer may, as with a wine page');
select is((select item_text from public.content_reports where kind='lesson' order by number limit 1),E'Terroir\nAlpha\nWhat it is about\nOne\nFirst line\nSecond line\nSource: A book, Some Press\nSource: A page, Some Site, https://example.org/a?b=c','the desk gets every word');
select is((select actions from member_internal.case_facts('lesson',pg_temp.l('alpha'))),array['dismiss','hide'],'hide or dismiss, and nothing about a person');
select is(pg_temp.said($$select pg_temp.decide(1,82,pg_temp.l('alpha'),'hide')$$),'42501 SAFETY_NOT_FOUND','who published it can''t judge it');
select is(pg_temp.decide(6,83,pg_temp.l('alpha'),'hide'),'hide','another moderator hides it');
select is(pg_temp.titles(pg_temp.visit('{"view":"lessons"}')),'Gamma Beta2','and it is gone from the list');
select is(pg_temp.said(format('select pg_temp.write(1,84,%L)',pg_temp.change(pg_temp.l('alpha'),1,pg_temp.content('x')))),'42501 LEARN_NOT_FOUND','it can''t be changed then');
select is(pg_temp.titles(pg_temp.mine(1,'{"view":"authoring"}')),'Gamma Beta2 -','its authors get it without the title');
select is(pg_temp.mine(1,'{"view":"authoring"}')->'authors','[{"kind":"terroir"}]','a moderator writes for Terroir');
select is(pg_temp.mine(2,'{"view":"authoring"}'),'{"authors":[],"rows":[],"next":null}','a member for nobody');
select is(pg_temp.said($$select pg_temp.report(2,85,pg_temp.l('alpha'))$$),'42501 SAFETY_NOT_FOUND','nobody reports what they can''t open');
select is(pg_temp.decide(6,86,pg_temp.l('alpha'),'restore'),'restore','it comes back');
select is(pg_temp.titles(pg_temp.visit('{"view":"lessons"}')),'Gamma Beta2 Alpha','for everyone');

-- Removing.
select is(pg_temp.progress(2,87,pg_temp.done(pg_temp.l('beta'),2))->>'outcome','done','finished before it goes');
select is(pg_temp.said($$select pg_temp.write(5,88,pg_temp.drop_it(pg_temp.l('beta')))$$),'42501 SAFETY_SUSPENDED','a suspended moderator removes nothing');
select is(pg_temp.said(format('select pg_temp.write(%s,88,pg_temp.drop_it(%L))',who,c)),'42501 LEARN_NOT_AUTHOR',w) from (values(2,pg_temp.l('beta'),'a member removes nothing'),(1,pg_temp.key(999),'and nobody what is not there')) v(who,c,w);
select is(pg_temp.write(6,89,pg_temp.drop_it(pg_temp.l('beta')))-'operationKey',jsonb_build_object('version',1,'replayed',false,'kind','remove','lessonId',pg_temp.l('beta'),'outcome','done'),'a moderator removes it');
select is(pg_temp.write(1,90,pg_temp.drop_it(pg_temp.l('beta')))->>'outcome','unchanged','a second time changes nothing');
select is((select string_agg(coalesce(content::text,'-')||coalesce(note,'-'),' ') from public.lesson_versions where lesson_id=pg_temp.l('beta')),'-- --','the words and notes of every version are gone');
select is(pg_temp.mine(2,'{"view":"finished"}')#>'{rows,0,lesson}','null'::jsonb,'whoever finished it still has that, without its title');
select is(pg_temp.titles(pg_temp.mine(1,'{"view":"authoring"}')),'Gamma Alpha','its authors don''t get it any more');
select is((select deleted from member_internal.item_facts('lesson',pg_temp.l('beta'))),true,'and the desk knows');
select is(pg_temp.write(1,91,pg_temp.drop_it(pg_temp.l('alpha')))->>'outcome','done','one that was hidden once can be removed too');

-- Pages: 120 lessons, three of them at one moment across the edge of a page.
insert into public.lessons(lesson_id,published_at) select ('f2173000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,timestamptz '2020-01-01'-interval '1 minute'*case when n between 47 and 49 then 48 else n end from generate_series(1,120) n;
insert into public.lesson_versions(lesson_id,version,content,published_at,published_by) select l.lesson_id,1,pg_temp.content('P'||right(l.lesson_id::text,3)),l.published_at,pg_temp.member(1) from public.lessons l where l.published_at<'2021-01-01';
insert into public.lesson_progress(member_id,lesson_id,version,finished_at) select pg_temp.member(2),l.lesson_id,1,l.published_at from public.lessons l where l.published_at<'2021-01-01';
create temporary table s_page(view text,n integer,j jsonb);
do $$declare v text;mark text;j jsonb;n integer;
begin
 foreach v in array array['lessons','finished','authoring'] loop
  mark:=null;n:=0;
  loop
   n:=n+1;
   j:=case v when 'lessons' then pg_temp.visit(jsonb_strip_nulls(jsonb_build_object('view',v,'after',mark))) else pg_temp.mine(case v when 'finished' then 2 else 1 end,jsonb_strip_nulls(jsonb_build_object('view',v,'after',mark))) end;
   insert into s_page values(v,n,j);mark:=j->>'next';exit when mark is null or n>9;
  end loop;
 end loop;
end $$;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n) from s_page where view=v),'50 50 21',v||': three pages') from unnest(array['lessons','finished','authoring']) v;
select is((select count(distinct r->>'lessonId')::integer from s_page,jsonb_array_elements(j->'rows') r where view=v),121,v||': each once') from unnest(array['lessons','finished','authoring']) v;
select is((select string_agg(r->>'title',' ' order by n,o) from s_page,jsonb_array_elements(j->'rows') with ordinality x(r,o) where view='lessons' and r->>'title' in ('P046','P047','P048','P049','P050')),'P046 P047 P048 P049 P050','one moment goes by id');
delete from public.lesson_progress;

-- Who opens a lesson and who finishes one, in each state. As the server asks: for a visitor and whoever has not joined, public_lessons.
insert into s_lesson select s,(pg_temp.write(1,700+n::integer,pg_temp.new(pg_temp.content('State')))->>'lessonId')::uuid from unnest(array['plain','hidden','removed','revised']) with ordinality x(s,n);
insert into s_lesson values('unknown',pg_temp.key(998));
select pg_temp.hide('lesson',pg_temp.l('hidden'));
select pg_temp.write(1,710,pg_temp.drop_it(pg_temp.l('removed')));
select pg_temp.write(1,711,pg_temp.change(pg_temp.l('revised'),1,pg_temp.content('Changed')));
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'writer' then 1 when 'member' then 2 when 'blocked' then 3 when 'old_age' then 4 when 'suspended' then 5 when 'moderator' then 6 when 'not_joined' then 7 when 'withdrawn' then 8 end $$;
create function pg_temp.opens(p_reader text,p_state text) returns text language plpgsql as $$
declare j jsonb;
begin
 j:=case when p_reader in ('visitor','not_joined') then pg_temp.visit(pg_temp.one(pg_temp.l(p_state))) else pg_temp.lessons(pg_temp.reader(p_reader),pg_temp.one(pg_temp.l(p_state))) end;
 return (j->>'version')||coalesce(' '||(j#>>'{mine,canChange}'),'');
exception when others then return sqlerrm;end $$;
create function pg_temp.finishes(p_reader text,p_state text) returns text language plpgsql as $$
begin return pg_temp.progress(pg_temp.reader(p_reader),720,pg_temp.done(pg_temp.l(p_state),1))->>'outcome';exception when others then return sqlerrm;end $$;
select is(pg_temp.after('select 1',format('select pg_temp.opens(%L,%L)||'' / ''||pg_temp.finishes(%L,%L)',reader,state,reader,state)),opens||' / '||finishes,reader||', '||state) from (values
-- matrix
 ('writer','plain','1 true','done'),
 ('writer','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('writer','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('writer','revised','2 true','done'),
 ('writer','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('moderator','plain','1 true','done'),
 ('moderator','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('moderator','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('moderator','revised','2 true','done'),
 ('moderator','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('member','plain','1 false','done'),
 ('member','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('member','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('member','revised','2 false','done'),
 ('member','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('blocked','plain','1 false','done'),
 ('blocked','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('blocked','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('blocked','revised','2 false','done'),
 ('blocked','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('withdrawn','plain','1 false','done'),
 ('withdrawn','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('withdrawn','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('withdrawn','revised','2 false','done'),
 ('withdrawn','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('suspended','plain','1 true','done'),
 ('suspended','hidden','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('suspended','removed','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('suspended','revised','2 true','done'),
 ('suspended','unknown','LEARN_NOT_FOUND','LEARN_NOT_FOUND'),
 ('old_age','plain','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','hidden','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','removed','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','revised','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','unknown','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('not_joined','plain','1','PEOPLE_NOT_JOINED'),
 ('not_joined','hidden','LEARN_NOT_FOUND','PEOPLE_NOT_JOINED'),
 ('not_joined','removed','LEARN_NOT_FOUND','PEOPLE_NOT_JOINED'),
 ('not_joined','revised','2','PEOPLE_NOT_JOINED'),
 ('not_joined','unknown','LEARN_NOT_FOUND','PEOPLE_NOT_JOINED'),
 ('visitor','plain','1','SETUP_AUTH_REQUIRED'),
 ('visitor','hidden','LEARN_NOT_FOUND','SETUP_AUTH_REQUIRED'),
 ('visitor','removed','LEARN_NOT_FOUND','SETUP_AUTH_REQUIRED'),
 ('visitor','revised','2','SETUP_AUTH_REQUIRED'),
 ('visitor','unknown','LEARN_NOT_FOUND','SETUP_AUTH_REQUIRED')
-- end of matrix
) m(reader,state,opens,finishes);

-- The down file. First nothing is there, then each reason alone.
set local session_replication_role=replica;
delete from public.moderation_actions where kind='lesson';
delete from public.content_reports where kind='lesson';
delete from public.lesson_progress;delete from public.lesson_versions;delete from public.lessons;
select lives_ok($down$do $$begin
 if exists(select 1 from public.lessons) or exists(select 1 from public.content_reports where kind='lesson') or exists(select 1 from public.moderation_actions where kind='lesson') then
  raise exception using errcode='55000',message='LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
insert into public.lessons default values;
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons) or exists(select 1 from public.content_reports where kind='lesson') or exists(select 1 from public.moderation_actions where kind='lesson') then
  raise exception using errcode='55000',message='LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','LESSONS_DOWN_REQUIRES_NO_ROWS','only one lesson');
delete from public.lessons;
insert into public.lessons(removed_at,removed_by) values(now(),pg_temp.member(1));
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons) or exists(select 1 from public.content_reports where kind='lesson') or exists(select 1 from public.moderation_actions where kind='lesson') then
  raise exception using errcode='55000',message='LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','LESSONS_DOWN_REQUIRES_NO_ROWS','only a removed one');
delete from public.lessons;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('lesson',pg_temp.key(998),1,pg_temp.actor(2),pg_temp.actor(1),pg_temp.member(1),true,'spam','x','[]','{}',repeat('0',64));
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons) or exists(select 1 from public.content_reports where kind='lesson') or exists(select 1 from public.moderation_actions where kind='lesson') then
  raise exception using errcode='55000',message='LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','LESSONS_DOWN_REQUIRES_NO_ROWS','only a report of one');
delete from public.content_reports where kind='lesson';
select pg_temp.hide('lesson',pg_temp.key(998));
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons) or exists(select 1 from public.content_reports where kind='lesson') or exists(select 1 from public.moderation_actions where kind='lesson') then
  raise exception using errcode='55000',message='LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','LESSONS_DOWN_REQUIRES_NO_ROWS','only a decision about one');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('lesson_finish','lesson_unfinish','lesson_publish','lesson_revise','lesson_remove') and r.actor_id in (select m.actor from pg_temp.s_member m)),5,'an answer of each kind is there');
delete from member_internal.requests where kind in ('lesson_finish','lesson_unfinish','lesson_publish','lesson_revise','lesson_remove');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('lesson_finish','lesson_unfinish','lesson_publish','lesson_revise','lesson_remove')),0,'and none after the down file');

select * from finish();
