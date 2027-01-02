-- 0207: one's own reports, notices and standing, the desk and one case. Run as postgres; rollback-only, synthetic rows only. The
-- runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Every check of the desk looks at this suite's cases only.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 mia, 2 max, 3 una (suspended), 4 oda (an old age answer) and 5 wes (withdrew consent) moderate; 6 ben and 7 dan are reported; 8 ana,
-- blocked by ben, and 9 cleo, who follows him, report; 10 has not joined, 11 is turned off.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2071000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2072000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid,name text);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.report(who integer,k integer,target integer,reason text default 'spam',note text default null) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'member_profile',pg_temp.member(target),reason,note)->>'outcome';end $$;
create function pg_temp.decide(who integer,k integer,target integer,action text,days integer default null) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select public.decide_case(pg_temp.key(k),'member_profile',pg_temp.member(target),action,case when action in ('hide','warn','suspend') then 'hate' end,days,'Reason '||k,c.reports,c.decisions,c.suspensions)->>'action'
  from member_internal.case_facts('member_profile',pg_temp.member(target)) c);end $$;
-- A new name makes a new version of a profile.
create function pg_temp.rename(who integer,k integer,name text) returns void language plpgsql as $$
begin perform pg_temp.as_user(who);perform public.save_member_profile(pg_temp.key(k),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,name,'members');end $$;
create function pg_temp.names(p jsonb) returns text language sql as $$
 select coalesce((select string_agg(m.name,' ' order by o) from jsonb_array_elements(p->'body'->'rows') with ordinality x(j,o) join s_member m on m.id=(j->'item'->>'id')::uuid),'none') $$;
create function pg_temp.desk(who integer,state text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return pg_temp.names(public.read_case_desk(state,null));end $$;
create function pg_temp.case_of(who integer,target integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_case('member_profile',pg_temp.member(target),null)->'body';end $$;
create function pg_temp.outcomes(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select string_agg(j->>'outcome'||case when j->>'decidedAt' is null then '' else '!' end,' ' order by o) from jsonb_array_elements(public.read_my_reports(null)->'body'->'rows') with ordinality x(j,o));end $$;
-- "ok" or the refusal of each of the five reads.
create function pg_temp.all_reads(who integer,target integer) returns text language plpgsql as $$
declare q text;said text:='';
begin
 perform pg_temp.as_user(who);
 foreach q in array array['public.read_my_standing()','public.read_my_reports(null)','public.read_my_notices(null)','public.read_case_desk(''open'',null)',format('public.read_case(''member_profile'',%L,null)',pg_temp.member(target))] loop
  begin execute 'select '||q;said:=said||' ok';exception when insufficient_privilege then said:=said||' '||sqlerrm;end;
 end loop;
 return btrim(said);
end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,10) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-207-'||i||'@example.test',now(),now(),now() from generate_series(1,11) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.account(11),now());
insert into s_member(i,id,name) select i,pg_temp.join_as(i::integer,i::integer,h||'_seven'),h from unnest(array['mia','max','una','oda','wes','ben','dan','ana','cleo']) with ordinality x(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) select pg_temp.actor(i) from generate_series(1,5) i;
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(9),pg_temp.member(6),'yes');
select pg_temp.as_user(6);
select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(8));

-- The access matrix, with a report on ben, one on max and one on una.
select is(pg_temp.report(8,30,6,'hate','He wrote this.')||' '||pg_temp.report(8,31,2)||' '||pg_temp.report(8,32,3),'done done done','ana reports ben, max and una');
select is(pg_temp.decide(1,33,3,'suspend'),'suspend','una is suspended');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
select pg_temp.as_user(5);
select public.set_member_consent(pg_temp.key(34),false,'membership-test-1');
select is(pg_temp.all_reads(i,t),e,'matrix: '||w) from (values
 (6,6,'ok ok ok SAFETY_NOT_MODERATOR SAFETY_NOT_MODERATOR','the person reported, about themselves'),
 (7,6,'ok ok ok SAFETY_NOT_MODERATOR SAFETY_NOT_MODERATOR','a member'),
 (9,6,'ok ok ok SAFETY_NOT_MODERATOR SAFETY_NOT_MODERATOR','a follower'),
 (8,6,'ok ok ok SAFETY_NOT_MODERATOR SAFETY_NOT_MODERATOR','blocked, and the one who reported it'),
 (3,6,'ok ok ok SAFETY_SUSPENDED SAFETY_SUSPENDED','a suspended moderator still reads their own'),
 (4,6,'ok ok ok PEOPLE_AGE_NEEDED PEOPLE_AGE_NEEDED','a moderator with an old age answer'),
 (1,6,'ok ok ok ok ok','a moderator'),(5,6,'ok ok ok ok ok','a moderator who withdrew consent'),
 (2,2,'ok ok ok ok SAFETY_NOT_FOUND','a moderator in their own case'),(1,7,'ok ok ok ok SAFETY_NOT_FOUND','a case that nobody made'),
 (10,6,'PEOPLE_NOT_JOINED PEOPLE_NOT_JOINED PEOPLE_NOT_JOINED PEOPLE_NOT_JOINED PEOPLE_NOT_JOINED','not joined'),
 (11,6,'SETUP_ACTOR_DISABLED SETUP_ACTOR_DISABLED SETUP_ACTOR_DISABLED SETUP_ACTOR_DISABLED SETUP_ACTOR_DISABLED','turned off'),
 (null,6,'SETUP_AUTH_REQUIRED SETUP_AUTH_REQUIRED SETUP_AUTH_REQUIRED SETUP_AUTH_REQUIRED SETUP_AUTH_REQUIRED','signed out')) v(i,t,e,w);
select is((select array_agg(p.proname||' '||r order by p.proname) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('read_my_standing','read_my_reports','read_my_notices','read_case_desk','read_case') and has_function_privilege(r,p.oid,'execute')),
 array['read_case authenticated','read_case_desk authenticated','read_my_notices authenticated','read_my_reports authenticated','read_my_standing authenticated'],'signed-in people only');
select is((select count(*)::integer from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody a private helper');
select pg_temp.as_user(1);
select throws_ok('select '||q,'22023','SAFETY_REQUEST_INVALID','refused: '||q) from unnest(array['public.read_my_reports(''x'')','public.read_my_notices('''')','public.read_case_desk(null,null)','public.read_case_desk(''all'',null)','public.read_case_desk(''open'',''1'')',
 'public.read_case(null,pg_temp.key(1),null)','public.read_case(''member_profile'',null,null)','public.read_case(''Post'',pg_temp.key(1),null)','public.read_case(''member_profile'',pg_temp.member(6),''0'')','public.read_case(''member_profile'',pg_temp.member(6),''12345678901'')']) q;
select throws_ok($$select public.read_case('no_such_kind',pg_temp.key(1),null)$$,'42501','SAFETY_NOT_FOUND','a kind that has not landed');

-- The desk: what waits longest comes first, and one's own case is left out without a word.
select is(pg_temp.report(9,40,7,'other','First')||' '||pg_temp.report(9,41,6,'hate'),'done done','cleo reports dan and ben');
select is(pg_temp.desk(1,'open')||' / '||pg_temp.desk(2,'open')||' / '||pg_temp.desk(1,'decided'),'ben max dan / ben dan / una','mia''s desk, max''s desk, and what is decided');
select is((select j-'firstAt'-'lastAt' from jsonb_array_elements(public.read_case_desk('open',null)->'body'->'rows') j where j->'item'->>'id'=pg_temp.member(6)::text),
 jsonb_build_object('item',jsonb_build_object('kind','member_profile','id',pg_temp.member(6)),'itemState','visible','about',jsonb_build_object('memberId',pg_temp.member(6),'handle','ben_seven','displayName','Ben_seven'),
 'openReports',2,'reasons','[{"reason":"hate","count":2}]'::jsonb),'one row, whole');
select is((select array[j->>'firstAt',j->>'lastAt'] from jsonb_array_elements(public.read_case_desk('open',null)->'body'->'rows') j where j->'item'->>'id'=pg_temp.member(6)::text),
 (select array[member_internal.moment(min(r.created_at)),member_internal.moment(max(r.created_at))] from public.content_reports r where r.item_id=pg_temp.member(6)),'from the first report to the last');
-- A moderator can't report their way past a block.
select pg_temp.as_user(5);
select public.set_member_contact(pg_temp.key(42),'block',pg_temp.member(9));
select is(pg_temp.report(5,43,9)||' '||pg_temp.desk(5,'open')||' / '||pg_temp.desk(1,'open'),'done ben max dan / ben max dan cleo','wes blocked cleo: his own report doesn''t open her case to him');
select throws_ok($$select pg_temp.case_of(5,9)$$,'42501','SAFETY_NOT_FOUND','nor by name');

-- One case, whole. Nothing in it says who reported.
create temporary table s_case as select pg_temp.case_of(1,6) j;
select is((select array_agg(k order by k) from s_case,jsonb_object_keys(j) k),array['about','actions','copies','decisions','firstAt','item','itemState','lastAt','openReports','reasons','reports','seen','suspensions','writtenAs'],'the fields of a case');
select is((select j-'firstAt'-'lastAt'-'item'-'about'-'copies'-'reports'-'reasons' from s_case),'{"seen":{"reports":2,"decisions":0,"suspensions":0},"actions":["dismiss","hide","warn","suspend"],"decisions":[],"itemState":"visible","openReports":2,"suspensions":[],"writtenAs":null}','nothing decided yet');
select is((select j->'copies' from s_case),(select jsonb_build_array(jsonb_build_object('at',member_internal.moment(max(r.created_at)),'text','Ben_seven (@ben_seven)','photoIds','[]'::jsonb)) from public.content_reports r where r.item_id=pg_temp.member(6)),
 'two reports of one version make one copy, at the time of the later one');
select is((select j->'reports' from s_case),(select jsonb_build_object('next',null,'rows',jsonb_agg(jsonb_build_object('reportId',r.report_id,'reason',r.reason,'note',r.note,'at',member_internal.moment(r.created_at),'open',true) order by r.number)) from public.content_reports r where r.item_id=pg_temp.member(6)),'the reports in order');
select is((select count(*)::integer from s_case,s_member m where m.i in (8,9) and (j::text like '%'||m.id||'%' or j::text like '%'||m.actor||'%' or j::text like '%'||m.name||'_seven%')),0,'no reporter is named');

-- Decisions, what they close, and what each side reads of them.
select is(pg_temp.decide(1,50,6,'hide')||' '||pg_temp.desk(1,'open')||' / '||pg_temp.desk(1,'decided'),'hide max dan cleo / ben una','a hide closes ben''s case, now the latest decision');
select is(pg_temp.outcomes(8)||' / '||pg_temp.outcomes(9),'acted! waiting acted! / acted! waiting','ana and cleo read what became of theirs, newest first');
select pg_temp.as_user(8);
select is((select j from jsonb_array_elements(public.read_my_reports(null)->'body'->'rows') with ordinality x(j,o) where o=3),(select jsonb_build_object('reportId',r.report_id,'kind','member_profile','reason','hate','note','He wrote this.','at',member_internal.moment(r.created_at),
 'outcome','acted','decidedAt',(select member_internal.moment(m.created_at) from public.moderation_actions m where m.item_id=r.item_id)) from public.content_reports r where r.reporter_actor_id=pg_temp.actor(8) and r.item_id=pg_temp.member(6)),'one report, whole: neither the item nor its writer');
select is(pg_temp.decide(2,51,6,'restore')||' '||pg_temp.outcomes(9),'restore reversed! waiting','a restore takes the hide back');
select is(pg_temp.report(9,52,6)||' '||pg_temp.desk(1,'open')||' '||(pg_temp.case_of(1,6)->>'openReports'),'done max dan cleo ben 1','a new report waits, behind the others');
select is(pg_temp.case_of(1,6)->'reasons','[{"reason":"spam","count":1}]','and only it is counted');
select is((select array_agg((r->>'open')::boolean order by o) from jsonb_array_elements(pg_temp.case_of(1,6)->'reports'->'rows') with ordinality x(r,o)),array[false,false,true],'the two before it are closed');
select is(pg_temp.decide(1,53,6,'dismiss')||' '||pg_temp.outcomes(9),'dismiss not_acted! reversed! waiting','dismissed');
select is(pg_temp.decide(1,54,6,'hide')||' '||pg_temp.outcomes(9),'hide acted! acted! waiting','hidden after all: that counts for every closed report');
select is(pg_temp.decide(1,55,6,'restore')||' '||pg_temp.decide(1,56,7,'suspend',7)||' '||pg_temp.outcomes(9),'restore suspend not_acted! reversed! acted!','dan is suspended for a week');
select is(pg_temp.report(8,57,7)||' '||pg_temp.decide(2,58,7,'suspend')||' '||pg_temp.decide(2,59,7,'warn'),'done suspend warn','and then without an end');
select is((select jsonb_agg(s-'at'-'until')::text from jsonb_array_elements(pg_temp.case_of(1,7)->'suspensions') s)||' '||(select string_agg(coalesce(s->>'until','open'),' ' order by o)~'^20[^ ]*Z open$' from jsonb_array_elements(pg_temp.case_of(1,7)->'suspensions') with ordinality x(s,o)),
 '[{"rule": "hate"}, {"rule": "hate"}] true','a case shows both');
select pg_temp.as_user(7);
select is(public.read_my_standing()->'body',(select jsonb_build_object('moderator',false,'suspension',jsonb_build_object('rule','hate','at',member_internal.moment(m.created_at),'until',null)) from public.moderation_actions m where m.author_actor_id=pg_temp.actor(7) and m.action='suspend' and m.until is null),'dan''s standing: the one that ends last');
select is((select jsonb_agg(j->>'action' order by o) from jsonb_array_elements(public.read_my_notices(null)->'body'->'rows') with ordinality x(j,o)),'["warn","suspend","suspend"]','his notices, newest first');
select is((select j-'decisionId'-'at' from jsonb_array_elements(public.read_my_notices(null)->'body'->'rows') with ordinality x(j,o) where o=1),
 (select jsonb_build_object('action','warn','kind','member_profile','madeAt',member_internal.moment(p.joined_at),'rule','hate','until',null) from public.member_profiles p where p.member_id=pg_temp.member(7)),'one notice: neither the moderator nor their note');
select is((select j-'decisionId'-'at' from jsonb_array_elements(public.read_my_notices(null)->'body'->'rows') with ordinality x(j,o) where o=3),
 (select jsonb_build_object('action','suspend','kind','member_profile','madeAt',member_internal.moment(p.joined_at),'rule','hate','until',member_internal.moment(m.until)) from public.member_profiles p join public.moderation_actions m on m.item_id=p.member_id
  where p.member_id=pg_temp.member(7) and m.until is not null),'and a week''s suspension says when it ends');
select pg_temp.as_user(6);
select is((select jsonb_agg(j->>'action' order by o) from jsonb_array_elements(public.read_my_notices(null)->'body'->'rows') with ordinality x(j,o)),'["restore","hide","restore","hide"]','ben is not told of the dismissed report');
select is(pg_temp.decide(1,60,7,'lift')||' '||pg_temp.outcomes(9)||' / '||pg_temp.outcomes(8),'lift not_acted! reversed! reversed! / reversed! acted! waiting reversed!','a lift takes both suspensions back');
select pg_temp.as_user(7);
select is(public.read_my_standing(),jsonb_build_object('version',1,'accountId',pg_temp.account(7),'view','standing','body','{"moderator":false,"suspension":null}'::jsonb),'and dan stands as before');
select pg_temp.as_user(1);
select is(public.read_my_standing()->'body','{"moderator":true,"suspension":null}','mia moderates');
select is((select string_agg(concat_ws(' ',d->>'action',d->'by'->>'handle',d->>'note'),', ' order by o) from jsonb_array_elements(pg_temp.case_of(1,7)->'decisions') with ordinality x(d,o)),
 'suspend mia_seven Reason 56, suspend max_seven Reason 58, warn max_seven Reason 59, lift mia_seven Reason 60','a case shows who decided and why, oldest first');
-- A suspension that ran out was not taken back by a lift that came later.
insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,created_at)
 select 'member_profile',pg_temp.member(9),1,'suspend','spam',now()-interval '1 day','Ran out',1,pg_temp.actor(1),pg_temp.member(1),pg_temp.actor(9),now()-interval '2 days';
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 select 'member_profile',pg_temp.member(9),2,'lift','Late',1,pg_temp.actor(1),pg_temp.member(1),pg_temp.actor(9);
select is(pg_temp.outcomes(5),'acted!','it still counts');

-- Versions: the twenty reported last, with the words of the photos.
create function pg_temp.copy(p_number integer,p_text text,p_photos jsonb) returns void language sql as $$
 insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('member_profile',pg_temp.member(2),p_number,pg_temp.actor(8),pg_temp.actor(2),pg_temp.member(2),false,'spam',p_text,p_photos,array(select (x->>'mediaId')::uuid from jsonb_array_elements(p_photos) x),member_internal.request_digest(jsonb_build_array(p_text,p_photos))) $$;
select pg_temp.copy(n,'Version '||n,'[]') from generate_series(2,51) n;
select pg_temp.copy(52,'Version 40','[]'),pg_temp.copy(53,'Version 40',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.key(1),'description',null),jsonb_build_object('mediaId',pg_temp.key(2),'description','A cellar')));
create temporary table s_long as select pg_temp.case_of(1,2) j;
select is((select string_agg(replace(c->>'text','Version ',''),',' order by o) from s_long,jsonb_array_elements(j->'copies') with ordinality x(c,o)),'33,34,35,36,37,38,39,41,42,43,44,45,46,47,48,49,50,51,40,40'||E'\nPhoto 2: A cellar','each version by its latest report, oldest first');
select is((select j->'copies'->19->'photoIds' from s_long),jsonb_build_array(pg_temp.key(1),pg_temp.key(2)),'with its photos');
select is((select concat_ws(' ',jsonb_array_length(j->'reports'->'rows'),j->'reports'->>'next',j->'seen'->>'reports') from s_long),'50 50 53','fifty reports a page');
select is((select concat_ws(' ',jsonb_array_length(j->'rows'),coalesce(j->>'next','end')) from (select public.read_case('member_profile',pg_temp.member(2),'50')->'body'->'reports' j) x),'3 end','and the rest');
-- Pages of one's own reports and notices, and of the desk: nothing twice, nothing lost, also when times are equal.
create function pg_temp.walk(q text,id text) returns text language plpgsql as $$
declare mark text;j jsonb;ids text[]:='{}';pages integer:=0;
begin
 loop
  execute format('select public.%s->''body''',format(q,mark)) into j;pages:=pages+1;ids:=ids||array(select x#>>string_to_array(id,',') from jsonb_array_elements(j->'rows') x);mark:=j->>'next';exit when mark is null or pages>9;
 end loop;
 return pages||' '||cardinality(ids)||' '||(select count(distinct i) from unnest(ids) i);
end $$;
select pg_temp.as_user(8);
select is(pg_temp.walk('read_my_reports(%L)','reportId'),'2 56 56','ana''s reports');
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,created_at)
 select 'member_profile',pg_temp.member(7),4+n,'restore','Many',1,pg_temp.actor(1),pg_temp.member(1),pg_temp.actor(7),now() from generate_series(1,100) n;
select pg_temp.as_user(7);
select is(pg_temp.walk('read_my_notices(%L)','decisionId'),'3 104 104','dan''s notices, a hundred at one moment');
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest,created_at)
 select 'member_profile',pg_temp.key(1000+n),1,pg_temp.actor(8),pg_temp.actor(case when n%2=0 then 2 else 6 end),pg_temp.member(case when n%2=0 then 2 else 6 end),false,'spam','Gone','[]','{}',repeat('a',64),now() from generate_series(1,120) n;
create function pg_temp.pages(who integer,state text) returns text language plpgsql as $$
declare mark text;j jsonb;sizes text:='';ids text[]:='{}';
begin
 perform pg_temp.as_user(who);
 loop
  j:=public.read_case_desk(state,mark)->'body';sizes:=sizes||jsonb_array_length(j->'rows')||' ';ids:=ids||array(select x->'item'->>'id' from jsonb_array_elements(j->'rows') x where x->'item'->>'id' like 'f2072000-%');
  mark:=j->>'next';exit when mark is null;
 end loop;
 return cardinality(ids)||' '||(select count(distinct i) from unnest(ids) i)||' '||split_part(sizes,' ',1);
end $$;
select is(pg_temp.pages(1,'open')||' / '||pg_temp.pages(2,'open'),'120 120 50 / 60 60 50','the desk: max''s first page is full too, though half of the cases are his own');
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,created_at)
 select 'member_profile',pg_temp.key(1000+n),1,'dismiss','Many',1,pg_temp.actor(1),pg_temp.member(1),pg_temp.actor(case when n%2=0 then 2 else 6 end),now() from generate_series(1,120) n;
-- The open desk can hold other cases, so only this suite's are counted there and not the size of its page.
select is(pg_temp.pages(1,'decided')||' / '||pg_temp.pages(2,'decided')||' / '||split_part(pg_temp.pages(1,'open'),' ',1),'120 120 50 / 60 60 50 / 0','and the decided ones');

-- Cases made by hand, each about an item that is gone, to tell apart what the ones above don't.
create function pg_temp.rep(item uuid,number integer,who integer,about integer,reason text,at timestamptz,kind text default 'member_profile') returns void language sql as $$
 insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest,created_at,note)
 values(kind,item,number,pg_temp.actor(who),pg_temp.actor(about),pg_temp.member(about),false,reason,'Gone','[]','{}',repeat('a',64),at,null) $$;
create function pg_temp.act(item uuid,number integer,about integer,action text,at timestamptz) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,created_at)
 values('member_profile',item,number,action,case when action in ('hide','suspend') then 'spam' end,'D'||number,1,pg_temp.actor(1),pg_temp.member(1),pg_temp.actor(about),at) $$;
create function pg_temp.by_hand(n integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(1);return public.read_case('member_profile',pg_temp.key(n),null)->'body';end $$;
create function pg_temp.newest(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_my_reports(null)->'body'->'rows'->0->>'outcome';end $$;
select pg_temp.rep(pg_temp.key(2001),n,8,7,r,now()-(50-n)*interval '1 minute') from (values(1,'spam'),(2,'hate'),(3,'spam')) v(n,r);
select is((select jsonb_build_array(j->'reasons',j->'firstAt',j->'lastAt') from pg_temp.by_hand(2001) j),jsonb_build_array('[{"reason":"spam","count":2},{"reason":"hate","count":1}]'::jsonb,member_internal.moment(now()-interval '49 minutes'),member_internal.moment(now()-interval '47 minutes')),
 'two reasons, in the order they first came, from the first report to the last');
select pg_temp.rep(pg_temp.key(2003),1,5,9,'spam',clock_timestamp()),pg_temp.act(pg_temp.key(2004),1,9,'lift',clock_timestamp());
select pg_temp.act(pg_temp.key(2003),1,9,'suspend',clock_timestamp());
select is(pg_temp.newest(5),'acted','a lift from before the suspension takes nothing back');
select pg_temp.act(pg_temp.key(2004),2,9,'lift',clock_timestamp());
select is(pg_temp.newest(5),'reversed','one in another case, after it, does');
select pg_temp.rep(pg_temp.member(5),1,8,5,'spam',now());
select is(pg_temp.case_of(1,5)->'about'->>'handle','wes_seven','a moderator reads the name of somebody who withdrew consent');
select pg_temp.act(pg_temp.member(5),1,5,'hide',clock_timestamp());
select is(pg_temp.case_of(1,5)->>'itemState'||' '||(pg_temp.case_of(1,5)->'about'->>'handle'),'hidden wes_seven','and one that is hidden');
select pg_temp.rep(pg_temp.key(2004+n),1,8,7,'spam',now()-interval '9 hours') from generate_series(1,2) n;
select pg_temp.act(pg_temp.key(2005),1,7,'dismiss',now()-interval '3 hours'),pg_temp.act(pg_temp.key(2005),2,7,'dismiss',clock_timestamp()),pg_temp.act(pg_temp.key(2006),1,7,'dismiss',now()-interval '2 hours');
select pg_temp.as_user(1);
select is((select array_agg(right(j->'item'->>'id',4) order by o) from jsonb_array_elements(public.read_case_desk('decided',member_internal.page_mark(clock_timestamp(),pg_temp.key(1)))->'body'->'rows') with ordinality x(j,o) where j->'item'->>'id' in (pg_temp.key(2005)::text,pg_temp.key(2006)::text)),
 array['2005'],'the latest decision counts, not the first: 2006 comes a page later');
select pg_temp.rep(pg_temp.key(2007),1,8,7,'spam',now()),pg_temp.act(pg_temp.key(2007),n,7,'dismiss',now()) from generate_series(1,1) n;
select pg_temp.act(pg_temp.key(2007),n,7,'dismiss',now()) from generate_series(2,201) n;
select is((select concat_ws(' ',jsonb_array_length(j->'decisions'),j->'decisions'->0->>'note',j->'decisions'->199->>'note') from pg_temp.by_hand(2007) j),'200 D2 D201','the newest two hundred decisions');
select pg_temp.rep(pg_temp.key(2008),n,4,7,'spam',now()) from generate_series(1,50) n;
select is((select concat_ws(' ',jsonb_array_length(j->'rows'),coalesce(j->>'next','end')) from (select pg_temp.by_hand(2008)->'reports' j) x),'50 end','exactly fifty reports are one page');
select pg_temp.as_user(4);
select is(pg_temp.walk('read_my_reports(%L)','reportId'),'1 50 50','also of one''s own');
select pg_temp.rep(pg_temp.key(2009),n,3,7,'spam',now()) from generate_series(1,60) n;
select pg_temp.as_user(3);
select is(pg_temp.walk('read_my_reports(%L)','reportId'),'2 60 60','sixty at one moment');
update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(3);
select is(public.read_my_standing()->'body'->>'moderator','false','a grant that was taken back');
create temporary table s_desk as select public.read_case_desk('open',null) j from pg_temp.as_user(1);
select pg_temp.rep(pg_temp.key(2010),1,8,7,'spam',now()-interval '1 year','no_such_kind');
select is(public.read_case_desk('open',null),(select j from s_desk),'a case of a kind that is_party doesn''t know closes no other') from pg_temp.as_user(1);
select throws_ok($$select public.read_case('no_such_kind',pg_temp.key(2010),null)$$,'42501','SAFETY_NOT_OPEN','and nobody opens it');

-- Fifty cases for max and then two of his own, later than any other. His page says nothing of what he may not see.
select pg_temp.rep(pg_temp.key(3000+n),1,8,case when n<=50 then 7 else 2 end,'spam',now()+interval '1 year'+n*interval '1 second') from generate_series(1,52) n;
create function pg_temp.last_page(who integer) returns text language sql as $$
 select concat_ws(' ',jsonb_array_length(j->'rows'),coalesce(right(j->'rows'->49->'item'->>'id',4),'none'),case jsonb_typeof(j->'next') when 'null' then 'end' when 'string' then 'more' else 'missing' end)
 from pg_temp.as_user(who),lateral (select public.read_case_desk('open',member_internal.page_mark(now()+interval '1 year',pg_temp.key(1)))->'body' j) x $$;
select is(pg_temp.last_page(2)||' / '||pg_temp.last_page(1),'50 3050 end / 50 3050 more','a moderator''s own cases after a full page make no further page');

-- Whoever leaves: their name goes, their case and their own rows stay with the person.
select pg_temp.as_user(6);
select public.close_membership(pg_temp.key(70));
select is(pg_temp.case_of(1,6)-'copies'-'reports'-'decisions'-'reasons'-'firstAt'-'lastAt'-'item'-'seen','{"about":null,"actions":["warn","suspend"],"itemState":"deleted","openReports":0,"suspensions":[],"writtenAs":null}','a closed profile has no name in its case');
delete from member_internal.accounts where account_id=pg_temp.account(2);
select pg_temp.as_user(2);
select public.close_membership(pg_temp.key(71));
select is((select jsonb_agg(d->'by'->'handle' order by o) from jsonb_array_elements(pg_temp.case_of(1,7)->'decisions') with ordinality x(d,o) where o<=4),'["mia_seven",null,null,"mia_seven"]','nor in what it decided');
select throws_ok($$select pg_temp.desk(2,'open')$$,'42501','PEOPLE_NOT_JOINED','max left, and has no desk');
select isnt(pg_temp.join_as(2,72,'max_again'),null,'he joins again');
select throws_ok($$select pg_temp.case_of(2,2)$$,'42501','SAFETY_NOT_FOUND','and still can''t open the case of his old profile');
select is(pg_temp.desk(2,'open') like '%max%',false,'nor see it on his desk');
select pg_temp.as_user(2);
select is(public.read_my_standing()->'body'->>'moderator','true','he still moderates');
select * from finish();
