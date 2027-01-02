-- 0243: lessons by a producer's page. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by src/test/contracts/pilot-page-lesson-matrix.test.ts too, which holds them
-- against the fake of Learn's port: so the database and the fake can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.lesson_progress,public.lesson_versions,public.lessons;
delete from public.moderator_grants;

-- 1 mia manages the page, 2 wes writes for it and wrote the lesson, 3 tom writes for it too, 4 sue manages it and is suspended, 5 sam wrote for it and is suspended, 6 lou wrote
-- for it and left, 7 eve manages another page, 8 ned moderates, 9 pat moderates and is on no page, 10 kim is a member, 11 max moderates and
-- once claimed the page. Null is a visitor.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2431000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2432000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- "ok" or the refusal. `tried` keeps nothing of it.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.tried(q text) returns text language plpgsql as $$ begin execute q;raise exception using errcode='P0001',message='ok';exception when others then return case when sqlerrm='ok' then 'ok' else sqlstate||' '||sqlerrm end;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text,p_number integer default 1) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  values(p_kind,p_item,p_number,p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor(8),pg_temp.member(8),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,11) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0243-'||i||'@example.test',now(),now(),now() from generate_series(1,11) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0243'),null from unnest(array['mia','wes','tom','sue','sam','lou','eve','ned','pat','kim','max']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) select pg_temp.actor(i) from unnest(array[8,9,11]) i;
update public.surface_switches set is_on=true where kind in ('lesson','producer_page');
update public.write_allowances set hourly=10000 where action='write_lesson';
select pg_temp.moderate('member_profile',pg_temp.member(4),'suspend'),pg_temp.moderate('member_profile',pg_temp.member(5),'suspend');

-- The page `estate`, and `rival` of somebody else. A claim has the id of its page with another first digit.
create function pg_temp.page(n text) returns uuid language sql immutable strict as $$ select ('e2430000-0000-4000-8000-'||lpad(case n when 'estate' then '1' when 'rival' then '2' else '9' end,12,'0'))::uuid $$;
create function pg_temp.team(n text) returns uuid language sql immutable strict as $$ select ('c'||substr(pg_temp.page(n)::text,2))::uuid $$;
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.page(n),initcap(n)||' 0243','FR',pg_temp.member(10) from unnest(array['estate','rival']) n;
insert into public.producer_saves(page_id,part,value,saved_by) select page_id,'name',name,added_by from public.producer_pages where name like '% 0243';
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.team('estate'),pg_temp.page('estate'),pg_temp.member(1),'x','accepted'),(pg_temp.team('rival'),pg_temp.page('rival'),pg_temp.member(7),'x','accepted'),
 (gen_random_uuid(),pg_temp.page('estate'),pg_temp.member(11),'x','declined');
create function pg_temp.places(p_team uuid) returns void language sql as $$
 insert into public.producer_places(team_id,member_id,role) select p_team,pg_temp.member(i),r from (values(1,'manager'),(2,'writer'),(3,'writer'),(4,'manager'),(5,'writer')) v(i,r) $$;
select pg_temp.places(pg_temp.team('estate'));
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('estate'),pg_temp.member(6),'writer'),(pg_temp.team('rival'),pg_temp.member(7),'manager');
create function pg_temp.off(i integer) returns void language sql as $$ select member_internal.end_page_place(pg_temp.page('estate'),pg_temp.member(i),'removed',pg_temp.member(1)) $$;
create function pg_temp.over(p_state text) returns void language sql as $$ select member_internal.end_page_team(pg_temp.team('estate'),p_state) $$;
-- The same people, with the same roles, in a team that was accepted later.
create function pg_temp.later() returns void language sql as $$ select pg_temp.over('ended');
 insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values('c2430000-0000-4000-8000-000000000011',pg_temp.page('estate'),pg_temp.member(1),'x','accepted');select pg_temp.places('c2430000-0000-4000-8000-000000000011') $$;

create function pg_temp.content(p_title text,p_wines jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('title',p_title,'summary','What it is about','sections',jsonb_build_array(jsonb_build_object('heading','One','text','Words')),'sources',jsonb_build_array(jsonb_build_object('title','A book','by','Some Press','url',null)),'wines',p_wines) $$;
create function pg_temp.new(p_page text,p_title text,p_wines jsonb default '[]') returns jsonb language sql as $$ select jsonb_build_object('kind','publish',
 'author',case when p_page is null then '{"kind":"terroir"}'::jsonb else jsonb_build_object('kind','producer','pageId',pg_temp.page(p_page)) end,'content',pg_temp.content(p_title,p_wines)) $$;
create function pg_temp.write(who integer,p jsonb,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.write_lesson(k,p);end $$;
create temporary table s_lesson(name text primary key,id uuid);
create function pg_temp.l(n text) returns uuid language sql as $$ select coalesce((select x.id from pg_temp.s_lesson x where x.name=n),pg_temp.account(99)) $$;
create function pg_temp.publish(who integer,p_page text,n text,p_wines jsonb default '[]') returns void language sql as $$ insert into pg_temp.s_lesson select n,(pg_temp.write(who,pg_temp.new(p_page,n,p_wines))->>'lessonId')::uuid $$;
create function pg_temp.change(n text,p_title text,p_version integer default 1,p_wines jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('kind','revise','lessonId',pg_temp.l(n),'expectedVersion',p_version,'note','Clearer','content',pg_temp.content(p_title,p_wines)) $$;
create function pg_temp.drop_it(n text) returns jsonb language sql as $$ select jsonb_build_object('kind','remove','lessonId',pg_temp.l(n)) $$;
create function pg_temp.lessons(who integer,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_lessons(q) else public.read_lessons(q) end->'body';end $$;
create function pg_temp.mine(who integer,p_view text default 'authoring') returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_my_lessons(jsonb_build_object('view',p_view))->'body';end $$;
create function pg_temp.one(who integer,n text) returns jsonb language sql as $$ select pg_temp.lessons(who,jsonb_build_object('view','lesson','id',pg_temp.l(n))) $$;
create function pg_temp.titles(j jsonb) returns text language sql as $$ select coalesce(string_agg(coalesce(r->>'title',r#>>'{lesson,title}','-'),', ' order by o),'none') from jsonb_array_elements(j->'rows') with ordinality x(r,o) $$;
create function pg_temp.acts() returns text language sql as $$ select coalesce(string_agg(concat_ws(' ',h.act,(select m.i from pg_temp.s_member m where m.id=h.by_member),(select s.name from pg_temp.s_lesson s where s.id=h.item_id),h.about_member,h.role),', ' order by h.at),'none')
 from public.producer_history h where h.team_id=pg_temp.team('estate') and h.act like 'lesson%' $$;

-- Who may call what.
create temporary table s_inner as select p.oid,p.proname,p.proconfig,p.prosecdef,p.provolatile from pg_proc p where p.pronamespace='member_internal'::regnamespace
 and p.proname in ('lesson_part','lesson_author','written_as','lesson_words','lesson_head','lessons_view','can_see','is_party');
select is((select count(*)::integer from s_inner),8,'all the inner ones are looked at');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'nobody calls them');
select is((select string_agg(proname,' ') from s_inner where not (prosecdef or proname='lesson_head') or proconfig is distinct from array['search_path=""'] or provolatile<>'s'),null,'each only reads, as its owner and with no path');
select is((select string_agg(p.proname||':'||r,' ' order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('write_lesson','read_lessons','read_my_lessons','public_lessons','read_case') and has_function_privilege(r,p.oid,'execute')),
 'public_lessons:service_role read_case:authenticated read_lessons:authenticated read_my_lessons:authenticated write_lesson:authenticated','and the functions for the app stay with whom they were for');

-- Who waits for what, before anything here holds a lock. A refused command gives its locks back, so what it asks lock_item for is counted by two sequences, which nothing undoes.
create function pg_temp.held(p text) returns boolean language sql as $$ select exists(select 1 from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' and l.objsubid=1 and l.granted and (l.classid::bigint<<32|l.objid::bigint)=hashtextextended(p,202)) $$;
create temporary sequence s_page_waits;create temporary sequence s_lesson_waits;
create function pg_temp.waits(who integer,p jsonb) returns text language plpgsql as $$
declare answer text;
begin
 perform setval('pg_temp.s_page_waits',1,false),setval('pg_temp.s_lesson_waits',1,false);
 begin
  execute $f$create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $l$
   begin perform nextval(case p_kind when 'lesson' then 'pg_temp.s_lesson_waits' else 'pg_temp.s_page_waits' end);end $l$ $f$;
  begin answer:=pg_temp.write(who,p)->>'outcome';exception when others then answer:=sqlerrm;end;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then null;end;
 return concat_ws(' ',answer,case when (select is_called from pg_temp.s_page_waits) then 'page' end,case when (select is_called from pg_temp.s_lesson_waits) then 'lesson' end);
end $$;
with made as (insert into public.lessons(author,page_id,team_id) values('producer',pg_temp.page('estate'),pg_temp.team('estate')) returning lesson_id) insert into s_lesson select 'First',lesson_id from made;
insert into public.lesson_versions(lesson_id,version,content,published_by) values(pg_temp.l('First'),1,pg_temp.content('First'),pg_temp.member(2));
select is((select string_agg(pg_temp.waits(w,p),', ') from unnest(array[pg_temp.change('First','x'),pg_temp.drop_it('First'),pg_temp.new('estate','x')]) p),want,n) from (values
 (9,'LEARN_NOT_AUTHOR, LEARN_NOT_AUTHOR, LEARN_NOT_AUTHOR','a moderator who isn''t on the team asks for no lock'),(10,'LEARN_NOT_AUTHOR, LEARN_NOT_AUTHOR, LEARN_NOT_AUTHOR','nor does a member'),
 (3,'LEARN_NOT_AUTHOR, LEARN_NOT_AUTHOR, done page','nor a colleague, for what they didn''t write'),(2,'done page lesson, done page lesson, done page','who may waits for the page and the lesson')) v(w,want,n);
select is(pg_temp.waits(2,pg_temp.drop_it('unknown')),'LEARN_NOT_AUTHOR','nor is one asked for an id that nobody has');
select is(pg_temp.after($$select pg_temp.write(1,pg_temp.drop_it('First'))$$,$$select concat_ws(' ',pg_temp.held('safety_item:producer_page:'||pg_temp.page('estate')),pg_temp.held('safety_item:lesson:'||pg_temp.l('First')),pg_temp.held('safety_person:'||pg_temp.actor(1)),pg_temp.held('safety_person:'||pg_temp.actor(2)))$$),
 't t t f','a removal holds the page, the lesson and whoever removes it, and not its writer');
select is((select string_agg(x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'(for share|loop|lock_item..producer_page|lock_item..lesson|safety_person|pg_advisory_xact_lock|assert_page_act|assert_can_act)','g') x where p.oid='public.write_lesson(uuid,jsonb)'::regprocedure),
 'for share loop for share lock_item(''producer_page lock_item(''lesson loop pg_advisory_xact_lock safety_person assert_page_act assert_can_act','the source takes no other lock, and these in this order');
-- What happens while somebody waits: here lock_item does it in place of waiting. Two sessions at once gave the same on a copy.
create function pg_temp.meanwhile(who integer,p jsonb,p_kind text,p_change text) returns text language plpgsql as $$
declare answer text;
begin
 begin
  execute format($f$create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $l$
   begin if p_kind=%L and coalesce(current_setting('terroir.meanwhile',true),'')<>'done' then perform set_config('terroir.meanwhile','done',true);%s;perform pg_temp.as_user(%s);end if;end $l$ $f$,p_kind,p_change,who);
  begin answer:=pg_temp.write(who,p)->>'outcome';exception when others then answer:=sqlerrm;end;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
select is(pg_temp.meanwhile(w,p,k,c),want,n) from (values
 (1,pg_temp.drop_it('First'),'producer_page','perform pg_temp.off(1)','LEARN_NOT_AUTHOR','a manager who is put out while they wait removes nothing'),
 (2,pg_temp.change('First','x'),'lesson','perform pg_temp.off(2)','LEARN_NOT_AUTHOR','nor does a writer revise'),
 (2,pg_temp.new('estate','x'),'producer_page','perform pg_temp.over(''taken_away'')','LEARN_NOT_AUTHOR','nor publish once the claim was false'),
 (2,pg_temp.new('estate','x'),'producer_page','perform pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'')','LEARN_NOT_AUTHOR','nor for a page that is hidden'),
 (2,pg_temp.drop_it('First'),'lesson','perform pg_temp.write(1,pg_temp.drop_it(''First''))','unchanged','what a manager removed meanwhile isn''t removed twice'),
 (2,pg_temp.change('First','x'),'lesson','perform pg_temp.write(1,pg_temp.change(''First'',''y''))','LEARN_LESSON_CHANGED','and what they revised meanwhile isn''t written over'),
 (1,pg_temp.drop_it('First'),'lesson','perform pg_temp.moderate(''member_profile'',pg_temp.member(1),''suspend'')','SAFETY_SUSPENDED','a manager who is suspended meanwhile doesn''t remove it')) v(w,p,k,c,want,n);
delete from s_lesson;
truncate public.lesson_versions,public.lessons cascade;

-- Writing for a page.
select pg_temp.publish(2,'estate','Ours');
select is((select concat_ws(' ',l.author,l.page_id=pg_temp.page('estate'),l.team_id=pg_temp.team('estate'),v.published_by=pg_temp.member(2)) from public.lessons l join public.lesson_versions v using(lesson_id) where l.lesson_id=pg_temp.l('Ours')),
 'producer t t t','the lesson has the page, its team, and who wrote it');
select is(pg_temp.acts(),'lesson_written 2 Ours','and leaves a row in the history of the team');
select is(pg_temp.one(null,'Ours')->'author',jsonb_build_object('kind','producer','pageId',pg_temp.page('estate'),'name','Estate 0243'),'readers see the page as its author');
select is(pg_temp.said(q),'23514 new row for relation "lessons" violates check constraint "lessons_author_check"',w) from (values
 ($$insert into public.lessons(author,page_id) values('producer',pg_temp.page('estate'))$$,'no page without its team'),($$insert into public.lessons(author,team_id) values('terroir',pg_temp.team('estate'))$$,'no team without its page'),
 ($$insert into public.lessons(author,page_id,team_id) values('terroir',pg_temp.page('estate'),pg_temp.team('estate'))$$,'no page on one of Terroir''s'),($$insert into public.lessons(author) values('producer')$$,'no producer''s without a page')) v(q,w);
select is(pg_temp.said(q),'23514 new row for relation "producer_history" violates check constraint "producer_history_act_check"',w) from (values
 ($$insert into public.producer_history(team_id,act,by_member) values(pg_temp.team('estate'),'lesson_changed',pg_temp.member(2))$$,'a row about a lesson names it'),
 ($$insert into public.producer_history(team_id,act,by_member,item_id) values(pg_temp.team('estate'),'left',pg_temp.member(2),pg_temp.key())$$,'and no other row names one')) v(q,w);

-- Each person, in each state of the page and the lesson. Six letters: whether the lesson opens (y n), whether it says that they may change it (y n, - when it doesn't open),
-- what a revision and a removal answer (d done, u unchanged, A LEARN_NOT_AUTHOR, O SAFETY_NOT_OPEN, S SAFETY_SUSPENDED, N LEARN_NOT_FOUND), whether it stands in `authoring`
-- (T with its title, t without, . not at all), and what a new lesson for the page answers.
select pg_temp.publish(5,'estate','Sams'),pg_temp.publish(6,'estate','Lous') from (select pg_temp.moderate('member_profile',pg_temp.member(5),'lift',2)) x;
select pg_temp.moderate('member_profile',pg_temp.member(5),'suspend',3),pg_temp.off(6);
create function pg_temp.letter(who integer,p jsonb) returns text language plpgsql as $$
declare answer text;
begin
 begin answer:=left(pg_temp.write(who,p)->>'outcome',1);raise exception using errcode='P0001',message='undo';
 exception when raise_exception then return answer;when others then return case sqlerrm when 'LEARN_NOT_AUTHOR' then 'A' when 'SAFETY_NOT_OPEN' then 'O' when 'SAFETY_SUSPENDED' then 'S' when 'LEARN_NOT_FOUND' then 'N' else sqlerrm end;end;
end $$;
create function pg_temp.opens(who integer,n text) returns text language plpgsql as $$
declare j jsonb;
begin j:=pg_temp.one(who,n);return 'y'||case j#>>'{mine,canChange}' when 'true' then 'y' when 'false' then 'n' else '-' end;
exception when insufficient_privilege then return case sqlerrm when 'LEARN_NOT_FOUND' then 'n-' else sqlerrm end;end $$;
create function pg_temp.letters(who integer,n text) returns text language sql as $$ select pg_temp.opens(who,n)||case when who is null then '----' else pg_temp.letter(who,pg_temp.change(n,'Changed'))||pg_temp.letter(who,pg_temp.drop_it(n))
  ||coalesce((select case when r->>'title' is null then 't' else 'T' end from jsonb_array_elements(pg_temp.mine(who)->'rows') r where r->>'lessonId'=pg_temp.l(n)::text),'.')||pg_temp.letter(who,pg_temp.new('estate','New')) end $$;
create temporary table s_state as select * from (values('plain','select 1'),('hidden_lesson',$$select pg_temp.moderate('lesson',s.id,'hide') from pg_temp.s_lesson s$$),('hidden_page',$$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$),
 ('false_claim',$$select pg_temp.over('taken_away')$$),('later_team','select pg_temp.later()'),('switched_off',$$update public.surface_switches set is_on=false where kind='producer_page'$$),
 ('removed',$$select pg_temp.write(1,pg_temp.drop_it(s.name)) from pg_temp.s_lesson s$$)) v(state,f);
create temporary table s_person as select * from (values('writer',2,'Ours'),('colleague',3,'Ours'),('manager',1,'Ours'),('suspended_writer',5,'Sams'),('suspended_manager',4,'Ours'),('left',6,'Lous'),('rival',7,'Ours'),('moderator',9,'Ours'),('member',10,'Ours'),('visitor',null,'Ours')) v(person,i,lesson);
select is(pg_temp.after(s.f,format('select pg_temp.letters(%s,%L)',coalesce(p.i::text,'null'),p.lesson)),v.want,v.person||', '||v.state) from (values
-- matrix
 ('writer','plain','yyddTd'),('colleague','plain','ynAA.d'),('manager','plain','yyddTd'),('suspended_writer','plain','yySdTS'),('suspended_manager','plain','yySSTS'),
 ('left','plain','ynAA.A'),('rival','plain','ynAA.A'),('moderator','plain','ynAA.A'),('member','plain','ynAA.A'),('visitor','plain','y-----'),
 ('writer','hidden_lesson','n-Ndtd'),('colleague','hidden_lesson','n-AA.d'),('manager','hidden_lesson','n-Ndtd'),('suspended_writer','hidden_lesson','n-SdtS'),('suspended_manager','hidden_lesson','n-SStS'),
 ('left','hidden_lesson','n-AA.A'),('rival','hidden_lesson','n-AA.A'),('moderator','hidden_lesson','n-AA.A'),('member','hidden_lesson','n-AA.A'),('visitor','hidden_lesson','n-----'),
 ('writer','hidden_page','n-AdTA'),('colleague','hidden_page','n-AA.A'),('manager','hidden_page','n-AdTA'),('suspended_writer','hidden_page','n-AdTA'),('suspended_manager','hidden_page','n-ASTA'),
 ('left','hidden_page','n-AA.A'),('rival','hidden_page','n-AA.A'),('moderator','hidden_page','n-AA.A'),('member','hidden_page','n-AA.A'),('visitor','hidden_page','n-----'),
 ('writer','false_claim','n-AA.A'),('colleague','false_claim','n-AA.A'),('manager','false_claim','n-AA.A'),('suspended_writer','false_claim','n-AA.A'),('suspended_manager','false_claim','n-AA.A'),
 ('left','false_claim','n-AA.A'),('rival','false_claim','n-AA.A'),('moderator','false_claim','n-AA.A'),('member','false_claim','n-AA.A'),('visitor','false_claim','n-----'),
 ('writer','later_team','ynAA.d'),('colleague','later_team','ynAA.d'),('manager','later_team','ynAA.d'),('suspended_writer','later_team','ynAA.S'),('suspended_manager','later_team','ynAA.S'),
 ('left','later_team','ynAA.A'),('rival','later_team','ynAA.A'),('moderator','later_team','ynAA.A'),('member','later_team','ynAA.A'),('visitor','later_team','y-----'),
 ('writer','switched_off','yyOdTO'),('colleague','switched_off','ynAA.O'),('manager','switched_off','yyOdTO'),('suspended_writer','switched_off','yyOdTO'),('suspended_manager','switched_off','yyOSTO'),
 ('left','switched_off','ynAA.A'),('rival','switched_off','ynAA.A'),('moderator','switched_off','ynAA.A'),('member','switched_off','ynAA.A'),('visitor','switched_off','y-----'),
 ('writer','removed','n-Nu.d'),('colleague','removed','n-AA.d'),('manager','removed','n-Nu.d'),('suspended_writer','removed','n-Su.S'),('suspended_manager','removed','n-SS.S'),
 ('left','removed','n-AA.A'),('rival','removed','n-AA.A'),('moderator','removed','n-AA.A'),('member','removed','n-AA.A'),('visitor','removed','n-----')
-- end of matrix
) v(person,state,want) join s_state s using(state) join s_person p using(person);
select is(pg_temp.after($$select pg_temp.over('taken_away');insert into public.producer_claims(page_id,member_id,statement,state) values(pg_temp.page('estate'),pg_temp.member(10),'x','accepted')$$,$$select pg_temp.opens(null,'Ours')||pg_temp.opens(1,'Ours')$$),'n-n-','what a false team wrote stays gone once another team runs the page');
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind='lesson'$$,$$select pg_temp.letters(2,'Ours')||' '||pg_temp.letters(10,'Ours')$$),'yyOdTO ynAA.A','with lessons switched off a page''s can be removed too, and only its team hears of the switch');
select is(pg_temp.letter(w,pg_temp.change('unknown','x'))||pg_temp.letter(w,pg_temp.drop_it('unknown'))||pg_temp.letter(w,pg_temp.new('unknown','x')),'AAA','an id that nobody has, for '||n) from (values(2,'a writer'),(9,'a moderator'),(10,'a member')) v(w,n);
select is(pg_temp.said(format('select pg_temp.write(2,%L)',q)),want,w) from (values(pg_temp.change('Ours','x',2),'PT409 LEARN_LESSON_CHANGED','a page''s lesson is revised from the version that was read'),
 (jsonb_set(pg_temp.change('Ours','x'),'{content,sources}','[]'),'PT422 LEARN_SOURCE_NEEDED','it needs a source as well'),(pg_temp.change('Ours','x',1,jsonb_build_array(jsonb_build_object('wineId',pg_temp.account(98),'editionId',null))),'PT422 LEARN_WINE_NOT_FOUND','and wines that are there'),
 (jsonb_set(pg_temp.new('estate','x'),'{author,pageId}','"x"'),'22023 LEARN_REQUEST_INVALID','a page has an id'),
 (jsonb_set(pg_temp.new('estate','x'),'{author,teamId}','null'),'22023 LEARN_REQUEST_INVALID','and nothing else'),
 (jsonb_set(pg_temp.drop_it('Ours'),'{lessonId}','"x"'),'22023 LEARN_REQUEST_INVALID','so has a lesson'),(jsonb_set(pg_temp.change('Ours','x'),'{lessonId}','1'),'22023 LEARN_REQUEST_INVALID','and that is a text')) v(q,want,w);
select is(pg_temp.after($$select pg_temp.moderate('member_profile',pg_temp.member(4),'lift',2),pg_temp.publish(4,'estate','Sues'),pg_temp.moderate('member_profile',pg_temp.member(4),'suspend',3)$$,$$select pg_temp.letters(4,'Sues')$$),'yySdTS','a suspended manager removes what they wrote themselves');
select is(pg_temp.after($$select pg_temp.write(1,pg_temp.drop_it('Ours'))$$,$$select string_agg(concat_ws(' ',v.version,v.content,v.note,l.removed_by=pg_temp.member(1)),', ') from public.lesson_versions v join public.lessons l using(lesson_id) where l.lesson_id=pg_temp.l('Ours')$$),'1 t','a removed one keeps no word, and who removed it');
select is(pg_temp.after(f,$$select concat_ws(' ',pg_temp.letter(2,pg_temp.new('estate','x')),pg_temp.letter(2,pg_temp.change('Ours','x')),pg_temp.letter(2,pg_temp.drop_it('Ours')))$$),want||' '||want||' d',n) from (values
 ($$insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(2),'age-0','US','local-synthetic')$$,'PEOPLE_AGE_NEEDED','with an old age answer nobody writes for a page, and everybody removes what they wrote'),
 ($$select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'PEOPLE_CONSENT_NEEDED','nor without consent'),
 ($$update public.write_allowances set hourly=1 where action='write_lesson'$$,'SAFETY_SLOW_DOWN','nor above the hourly allowance')) v(f,want,n);
select is(pg_temp.letter(9,pg_temp.new(null,'x'))||pg_temp.letter(1,pg_temp.new(null,'x')),'dA','Terroir''s own stay with its moderators');

-- The history: one row for each thing that was done.
select pg_temp.write(1,pg_temp.change('Ours','Ours, clearer')),pg_temp.write(2,pg_temp.change('Ours','Ours, clearer',2));
select is(pg_temp.acts(),'lesson_written 2 Ours, lesson_written 5 Sams, lesson_written 6 Lous, lesson_changed 1 Ours','a manager''s change leaves one, and the same words again leave none');
select is(pg_temp.after($$update public.producer_places set role='writer' where member_id=pg_temp.member(1)$$,$$select pg_temp.letters(1,'Ours')$$),'ynAA.d','to revise a lesson makes nobody its writer');
create temporary table s_receipt as select 'f2432000-0000-4000-8000-00000000aaaa'::uuid k,pg_temp.write(2,pg_temp.change('Ours','Ours again',2),'f2432000-0000-4000-8000-00000000aaaa') j;
select is((select pg_temp.after('select pg_temp.off(2)',format('select pg_temp.write(2,pg_temp.change(''Ours'',''Ours again'',2),%L)::text||pg_temp.acts()',k)) from s_receipt),(select (j||'{"replayed":true}')::text||pg_temp.acts() from s_receipt),'the same key answers the same and leaves no second row, also once they left');
select is(pg_temp.after(f,'select pg_temp.acts()'),pg_temp.acts()||more,w) from (values($$select pg_temp.write(1,pg_temp.drop_it('Lous')),pg_temp.write(2,pg_temp.drop_it('Ours'))$$,', lesson_deleted 1 Lous, lesson_deleted 2 Ours','so does each removal'),
 ($$select pg_temp.write(1,pg_temp.drop_it('Lous'));select pg_temp.write(1,pg_temp.drop_it('Lous'))$$,', lesson_deleted 1 Lous','a second one of the same lesson leaves none'),($$select pg_temp.letter(4,pg_temp.drop_it('Ours'))$$,'','nor does a refused one')) v(f,more,w);
select is((select string_agg(concat_ws(' ',r->>'act',r#>>'{by,handle}',(r->>'itemId')=pg_temp.l('Ours')::text),', ' order by o) from (select pg_temp.as_user(3)) u,jsonb_array_elements(public.read_producers(jsonb_build_object('view','history','id',pg_temp.page('estate')))#>'{body,rows}') with ordinality x(r,o) where o<3),
 'lesson_changed wes_0243 t, lesson_changed mia_0243 t','the team reads who did it');

-- Nothing about who wrote it changes one letter of what others read, and no answer names them.
create function pg_temp.all_of_it() returns text language sql as $$ select string_agg(pg_temp.one(i,'Ours')::text||pg_temp.lessons(i,'{"view":"lessons"}')::text,E'\n' order by o) from unnest(array[1,3,9,10,null]) with ordinality v(i,o) $$;
create temporary table s_read as select pg_temp.all_of_it() t;
select is(pg_temp.after(f,$$select (pg_temp.all_of_it()=(select t from pg_temp.s_read))::text$$),'true',w) from (values($$insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id) values(pg_temp.actor(2),pg_temp.member(10),pg_temp.actor(10))$$,'they block a reader'),
 ($$select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'they withdraw their consent'),($$select pg_temp.moderate('member_profile',pg_temp.member(2),'suspend')$$,'they are suspended'),($$select pg_temp.off(2)$$,'they leave the team'),
 ($$select pg_temp.as_user(2);select public.close_membership(pg_temp.key())$$,'they leave Terroir')) v(f,w);
select is(pg_temp.after($$select pg_temp.as_user(2);select public.close_membership(pg_temp.key());update pg_temp.s_member set id=pg_temp.join_as(2,'wes_again') where i=2;insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('estate'),pg_temp.member(2),'writer')$$,$$select pg_temp.letters(2,'Ours')$$),
 'ynAA.d','somebody who left Terroir and is back on the team under a new profile didn''t write it');

-- The lists.
select pg_temp.publish(9,null,'Terroirs'),pg_temp.publish(7,'rival','Rivals');
insert into public.wine_pages(wine_id,added_by,producer,name,style) values(pg_temp.account(70),pg_temp.member(10),'Estate 0243','Hill','red'),(pg_temp.account(71),pg_temp.member(10),'Estate 0243','Other','red');
create function pg_temp.w(i integer) returns jsonb language sql as $$ select jsonb_build_object('wineId',pg_temp.account(i),'editionId',null) $$;
select pg_temp.publish(3,'estate','On the hill',jsonb_build_array(pg_temp.w(70))),pg_temp.publish(3,'estate','No longer',jsonb_build_array(pg_temp.w(70)));
select pg_temp.write(3,pg_temp.change('No longer','No longer',1,jsonb_build_array(pg_temp.w(71))));
select is(pg_temp.titles(pg_temp.lessons(i,'{"view":"lessons"}')),'No longer, On the hill, Rivals, Terroirs, Lous, Sams, Ours again',n||' finds all of them in one list, by when they were first published') from (values(10,'a member'),(null,'a visitor')) v(i,n);
select is((select string_agg(distinct (r->'author')::text,' ' order by (r->'author')::text) from jsonb_array_elements(pg_temp.lessons(10,'{"view":"lessons"}')->'rows') r),(select string_agg(a::text,' ' order by a::text) from (select '{"kind":"terroir"}'::jsonb a union all select jsonb_build_object('kind','producer','pageId',pg_temp.page(n),'name',initcap(n)||' 0243') from unnest(array['estate','rival']) n) x),'each with who it is by');
select is(pg_temp.titles(pg_temp.lessons(10,jsonb_build_object('view','lessons','wineId',pg_temp.account(70))))||' / '||pg_temp.titles(pg_temp.lessons(null,jsonb_build_object('view','lessons','wineId',pg_temp.account(71)))),'On the hill / No longer','those of a wine are the ones that name it now');
select is(pg_temp.after($$select pg_temp.publish(3,'estate','Beside',jsonb_build_array(pg_temp.w(71))),member_internal.merge_wine_pages(pg_temp.account(70),pg_temp.account(71))$$,format('select pg_temp.titles(pg_temp.lessons(10,%L))',jsonb_build_object('view','lessons','wineId',pg_temp.account(i)))),
 'Beside, No longer, On the hill','once two pages are one, '||n||' finds what named either') from (values(70,'the old id'),(71,'the new id')) v(i,n);
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,$$select concat_ws(' / ',pg_temp.titles(pg_temp.lessons(1,'{"view":"lessons"}')),pg_temp.titles(pg_temp.lessons(null,'{"view":"lessons"}')),pg_temp.titles(pg_temp.lessons(10,jsonb_build_object('view','lessons','wineId',pg_temp.account(70)))))$$),
 'Rivals, Terroirs / Rivals, Terroirs / none','a hidden page takes its lessons out of every list, for its team too');
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide'),pg_temp.moderate('producer_page',pg_temp.page('estate'),'restore',2)$$,$$select pg_temp.titles(pg_temp.lessons(null,'{"view":"lessons"}'))$$),'No longer, On the hill, Rivals, Terroirs, Lous, Sams, Ours again','and gives them back with the page');
select is((select string_agg(e.kind||' '||(e.shows->>'title'),', ') from member_internal.story_entries(null,pg_temp.account(70),null) e where e.kind='lesson'),null,'a page''s lesson isn''t in the story of the wine yet');
select pg_temp.as_user(10);
select public.save_lesson_progress(pg_temp.key(),jsonb_build_object('kind','finish','lessonId',pg_temp.l('Ours'),'version',3));
select is(pg_temp.mine(10,'finished')#>'{rows,0,lesson}',jsonb_build_object('author',jsonb_build_object('kind','producer','pageId',pg_temp.page('estate'),'name','Estate 0243'),'title','Ours again','version',3),'a page''s lesson can be finished');
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,$$select (pg_temp.mine(10,'finished')#>'{rows,0,lesson}')::text||pg_temp.tried(format('select pg_temp.as_user(3),public.save_lesson_progress(pg_temp.key(),%L)',jsonb_build_object('kind','finish','lessonId',pg_temp.l('Ours'),'version',3)))$$),
 'null42501 LEARN_NOT_FOUND','while its page is hidden it shows nothing there and nobody finishes it');

-- For whom somebody writes, and what.
create function pg_temp.for_whom(who integer) returns text language sql as $$ select coalesce(string_agg(coalesce(a->>'name',a->>'kind'),', ' order by o),'none')||' / '||pg_temp.titles(pg_temp.mine(who)) from jsonb_array_elements(pg_temp.mine(who)->'authors') with ordinality x(a,o) $$;
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('rival'),pg_temp.member(3),'manager');
select is(pg_temp.for_whom(i),want,n) from (values(1,'Estate 0243 / No longer, On the hill, Lous, Sams, Ours again','a manager writes for the page and has all of its lessons'),(2,'Estate 0243 / Ours again','a writer has their own'),
 (3,'Estate 0243, Rival 0243 / No longer, On the hill, Rivals','somebody on two teams has both'),(9,'terroir / Terroirs','a moderator has Terroir''s and no page''s'),(4,'Estate 0243 / No longer, On the hill, Lous, Sams, Ours again','somebody suspended is told when they write'),
 (6,'none / none','whoever left has none'),(10,'none / none','nor has a member')) v(i,want,n);
select is(pg_temp.after($$insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('rival'),pg_temp.member(9),'writer')$$,$$select pg_temp.for_whom(9)$$),'terroir, Rival 0243 / Terroirs','a moderator who is on a team has both, and there only what they wrote');
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,$$select pg_temp.for_whom(3)||' '||(pg_temp.mine(3)#>>'{rows,0,author,name}')$$),'Rival 0243 / No longer, On the hill, Rivals Estate 0243','nobody writes for a hidden page, and its lessons stand there with its name and their titles, so that the team knows which one it removes');
select is(pg_temp.after('select pg_temp.later()','select pg_temp.for_whom(1)'),'Estate 0243 / none','a later team has none of the earlier one''s');
-- 52 more: two pages, each lesson once.
insert into public.lessons(lesson_id,author,page_id,team_id,published_at) select ('f2433000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'producer',pg_temp.page('rival'),pg_temp.team('rival'),now()-interval '1 day'-(n/2)*interval '1 minute' from generate_series(1,52) n;
insert into public.lesson_versions(lesson_id,version,content,published_at,published_by) select l.lesson_id,1,pg_temp.content('Many'),l.published_at,pg_temp.member(7) from public.lessons l where l.lesson_id::text like 'f2433%';
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n)||' '||(select count(distinct r->>'lessonId') from jsonb_path_query(jsonb_agg(j),'$[*].rows[*]') r) from (with recursive p(n,j) as (select 1,pg_temp.mine(7) union all
 select n+1,public.read_my_lessons(jsonb_build_object('view','authoring','after',p.j->>'next'))->'body' from p where p.j->>'next' is not null and n<5) select * from p) w),'50 3 53','fifty a page, each once');

-- Safety.
create function pg_temp.report(who integer,n text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(),'lesson',pg_temp.l(n),'spam',null)->>'outcome';exception when others then return sqlerrm;end $$;
create function pg_temp.case_of(who integer,n text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_case('lesson',pg_temp.l(n),null)->'body';end $$;
select is(pg_temp.report(10,'Ours')||' '||pg_temp.report(2,'Ours')||' '||pg_temp.report(10,'Terroirs'),'done done done','anybody reports a page''s lesson, its writer too');
select is(pg_temp.case_of(9,'Ours')->'writtenAs',jsonb_build_object('pageId',pg_temp.page('estate'),'name','Estate 0243'),'a case names the page that readers see');
select is(pg_temp.case_of(8,'Terroirs')->'writtenAs','null'::jsonb,'and none on Terroir''s');
select is(concat_ws(' ',(c->'about')::text,(c->'actions')::text,c#>>'{itemState}'),'null ["dismiss", "hide"] visible','it names no writer, and offers nothing against one') from (select pg_temp.case_of(9,'Ours') c) x;
-- Every answer that anybody but the team's history gives, against all that could name who wrote it or who changed it.
create function pg_temp.as_text(who integer,q text) returns text language plpgsql as $$ declare t text;begin perform pg_temp.as_user(who);execute 'select ('||q||')::text' into t;return t;end $$;
create temporary table s_answers as select 'what people read' n,pg_temp.all_of_it() t union all select 'what a colleague writes',pg_temp.mine(3)::text union all select 'what a manager may change',pg_temp.mine(1)::text
 union all select 'what somebody finished',pg_temp.mine(10,'finished')::text union all select 'a case',pg_temp.case_of(9,'Ours')::text union all select 'the desk',pg_temp.as_text(9,'public.read_case_desk(''open'',null)')
 union all select 'a report',pg_temp.as_text(7,$$public.report_content(pg_temp.key(),'lesson',pg_temp.l('Ours'),'other','x')$$) union all select 'one''s own reports',pg_temp.as_text(10,'public.read_my_reports(null)')
 union all select 'the story of a wine',pg_temp.as_text(10,'public.read_wine_story(pg_temp.account(71),null,null,null)');
select is((select string_agg(h,' ') from unnest(array['wes_','mia_','tom_',pg_temp.team('estate')::text]||array(select unnest(array[m.id,m.actor,pg_temp.account(m.i)])::text from s_member m where m.i<4)) h where position(h in lower(a.t))>0),null,a.n||' names nobody who wrote, and no team') from s_answers a;
select is((select string_agg(a.n,', ' order by a.n) from s_answers a where position(case when a.n='one''s own reports' then '"lesson"' else pg_temp.l('Ours')::text end in a.t)>0),'a case, a report, one''s own reports, the desk, what a manager may change, what people read, what somebody finished','and the lesson is in those that can have it');
select is((select r.item_text from public.content_reports r where r.kind='lesson' and r.item_id=pg_temp.l('Ours') order by r.number limit 1),E'Estate 0243\nOurs again\nWhat it is about\nOne\nWords\nSource: A book, Some Press\nChange: Clearer\nChange: Clearer','what was reported begins with the page''s name');
select is((select split_part(r.item_text,E'\n',1) from public.content_reports r where r.kind='lesson' and r.item_id=pg_temp.l('Terroirs')),'Terroir','and with Terroir on one of its own');
select is(member_internal.is_party(pg_temp.actor(i),'lesson',pg_temp.l('Ours')),want,n) from (values(1,true,'a manager is a party to it'),(2,true,'so is who wrote it'),(3,true,'a colleague who didn''t'),(6,true,'somebody who was on the team'),(11,true,'and who claimed the page'),(9,false,'another moderator isn''t'),(7,false,'nor another page''s manager')) v(i,want,n);
select is(member_internal.is_party(pg_temp.actor(1),'lesson',pg_temp.l('Terroirs')),false,'a page''s team is no party to Terroir''s');
select is(pg_temp.said($$select pg_temp.case_of(11,'Ours')$$),'42501 SAFETY_NOT_FOUND','a party opens no case about it');
select is(pg_temp.after($$select pg_temp.as_user(9),public.decide_case(pg_temp.key(),'lesson',pg_temp.l('Ours'),'hide','spam',null,'x',2,0,0)$$,$$select pg_temp.opens(1,'Ours')||pg_temp.report(10,'Ours')$$),'n-SAFETY_NOT_FOUND','a moderator hides it');
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,$$select pg_temp.report(10,'Ours')||' '||pg_temp.report(1,'Ours')$$),'SAFETY_NOT_FOUND SAFETY_NOT_FOUND','while its page is hidden nobody reports it');
-- The undo. The runner sends the whole file over each kind of row too.
set local session_replication_role=replica;
truncate public.lesson_progress,public.lesson_versions;
create temporary table s_kept as select * from public.lessons where page_id is not null;
delete from public.lessons where page_id is not null;
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons where page_id is not null) or exists(select 1 from public.producer_history where act like 'lesson%') then
  raise exception using errcode='55000',message='PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS','only the history of one stops the undo');
delete from public.producer_history where item_id is not null;
select lives_ok($down$do $$begin
 if exists(select 1 from public.lessons where page_id is not null) or exists(select 1 from public.producer_history where act like 'lesson%') then
  raise exception using errcode='55000',message='PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'Terroir''s own don''t');
insert into public.lessons select * from s_kept limit 1;update public.lessons set removed_at=clock_timestamp(),removed_by=pg_temp.member(1) where page_id is not null;
select throws_ok($down$do $$begin
 if exists(select 1 from public.lessons where page_id is not null) or exists(select 1 from public.producer_history where act like 'lesson%') then
  raise exception using errcode='55000',message='PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS','only a removed one does');
set local session_replication_role=origin;
select * from finish();
