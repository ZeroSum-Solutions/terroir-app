-- 0214: comments. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows of s_matrix are read by src/test/contracts/pilot-post-matrix.test.ts too, which holds them against
-- `canSeeComment` and `canReportComment`: so the database and the rules in the port can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
delete from public.comments;
delete from public.post_items;
delete from public.posts;

-- 1 ana writes the posts, 2 max is a member, 3 fay follows her, 4 ben is blocked by her, 5 cleo blocked wes, 6 ada has an old age answer,
-- 7 mia moderates, 8 wes writes the comments, 9 has not joined, 10 dan, 11 eva and 12 gil meet only below the last post.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2141000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2142000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.post_it(who integer,k integer,p_text text,p_audience text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.create_post(pg_temp.key(k),jsonb_build_object('kind','create_post','asPage',null,'audience',p_audience,'text',p_text,'wines','[]'::jsonb,'photos',null))->>'postId')::uuid;end $$;
create function pg_temp.unpost(who integer,k integer,p_post uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.delete_post(pg_temp.key(k),jsonb_build_object('kind','delete_post','postId',p_post));end $$;
create function pg_temp.say(p_post uuid,p_text text,p_reply uuid default null) returns jsonb language sql as $$
 select jsonb_build_object('kind','add_comment','postId',p_post,'replyTo',p_reply,'text',p_text) $$;
create function pg_temp.add(who integer,k integer,p_command jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.add_comment(pg_temp.key(k),p_command);end $$;
create function pg_temp.del(who integer,k integer,p_comment uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.delete_comment(pg_temp.key(k),jsonb_build_object('kind','delete_comment','commentId',p_comment));end $$;
create function pg_temp.opened(who integer,p_post uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_post(p_post)->'body';end $$;
create function pg_temp.talk(who integer,p_post uuid,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_comments(p_post,p_after)->'body';end $$;
-- The words of each comment in the order of the page; - for one that is gone.
create function pg_temp.words(who integer,p_post uuid) returns text language sql as $$
 select coalesce(string_agg(case r->>'state' when 'shown' then r->>'text' else '-' end,' ' order by o),'none') from jsonb_array_elements(pg_temp.talk(who,p_post)->'rows') with ordinality x(r,o) $$;
create function pg_temp.report(who integer,k integer,p_comment uuid) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'comment',p_comment,'spam',null)->>'outcome';end $$;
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

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,12) i where i<>9;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0214-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,12) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'ana_0214'),(2,'max_0214'),(3,'fay_0214'),(4,'ben_0214'),(5,'cleo_0214'),(6,'ada_0214'),(7,'mia_0214'),(8,'wes_0214'),(10,'dan_0214'),(11,'eva_0214'),(12,'gil_0214')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.actors(auth_user_id) values(pg_temp.account(9)) on conflict do nothing;
insert into s_member select 9,null,a.id from public.actors a where a.auth_user_id=pg_temp.account(9);
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7));
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(3),pg_temp.member(1),'yes');
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(4));
select pg_temp.as_user(5);select public.set_member_contact(pg_temp.key(21),'block',pg_temp.member(8));
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(6),'age-0','US','local-synthetic');
update public.surface_switches set is_on=true where kind='post';
create temporary table s_post(what text primary key,id uuid);
create function pg_temp.post(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_post p where p.what=p_what $$;
insert into s_post select a,pg_temp.post_it(1,30+n::integer,'For '||a,a) from unnest(array['everyone','members','followers','only_me']) with ordinality x(a,n);

-- Off until somebody turns it on.
select is((select is_on from public.surface_switches where kind='comment'),false,'comments land switched off');
select is(pg_temp.said($$select pg_temp.add(8,40,pg_temp.say(pg_temp.post('everyone'),'Hello'))$$),'42501 SAFETY_NOT_OPEN','so a direct call is refused');
select is((select count(*)::integer from public.comments),0,'and nothing is saved');
update public.surface_switches set is_on=true where kind='comment';

-- Rights.
select is((select string_agg(r||':'||p,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p where has_table_privilege(r,'public.comments',p)),null,'nobody reads or writes the table');
select is((select relrowsecurity from pg_class where oid='public.comments'::regclass),true,'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('add_comment','change_audience','delete_comment','read_comments','read_post') and has_function_privilege(r,p.oid,'execute')),'authenticated add_comment, authenticated change_audience, authenticated delete_comment, authenticated read_comments, authenticated read_post','one role for each function');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');
select is((select hourly from public.write_allowances where action='comment'),120,'a hundred and twenty an hour');

-- Writing.
create temporary table s_said(what text primary key,id uuid);
create function pg_temp.c(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_said p where p.what=p_what $$;
create temporary table s_first as select pg_temp.add(8,41,pg_temp.say(pg_temp.post('everyone'),'First')) j;
insert into s_said select 'first',(j->>'commentId')::uuid from s_first;
select is((select j-'commentId' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(41),'replayed',false,'kind','add_comment','postId',pg_temp.post('everyone')),'the whole receipt');
select is(pg_temp.add(8,41,pg_temp.say(pg_temp.post('everyone'),'First')),(select j||'{"replayed":true}' from s_first),'the same key answers the same');
select is((select count(*)::integer from public.comments),1,'and writes nothing twice');
select is(pg_temp.said($$select pg_temp.add(8,41,pg_temp.say(pg_temp.post('everyone'),'Other'))$$),'23505 FEED_KEY_CONFLICT','another command under it is refused');
select is((select count(*)::integer from member_internal.requests r where r.kind='add_comment' and r.actor_id in (select m.actor from pg_temp.s_member m) and to_jsonb(r)::text like '%First%'),0,'no stored answer holds the words');
insert into s_said select 'second',(pg_temp.add(1,42,pg_temp.say(pg_temp.post('everyone'),'Second',pg_temp.c('first')))->>'commentId')::uuid;
insert into s_said select 'third',(pg_temp.add(2,43,pg_temp.say(pg_temp.post('everyone'),'Third',pg_temp.c('second')))->>'commentId')::uuid;
insert into s_said select 'members',(pg_temp.add(8,44,pg_temp.say(pg_temp.post('members'),'Below'))->>'commentId')::uuid;
select is(pg_temp.said(format('select pg_temp.add(%s,%s,%L)',who,500+row_number() over (),c)),want,w) from (values
 (2,pg_temp.say(pg_temp.post('followers'),'x'),'42501 FEED_NOT_FOUND','a post for followers, by who isn''t one'),
 (2,pg_temp.say(pg_temp.post('only_me'),'x'),'42501 FEED_NOT_FOUND','a private one'),
 (4,pg_temp.say(pg_temp.post('everyone'),'x'),'42501 FEED_NOT_FOUND','blocked by its author'),
 (2,pg_temp.say(pg_temp.key(999),'x'),'42501 FEED_NOT_FOUND','one there is not'),
 (5,pg_temp.say(pg_temp.post('everyone'),'x',pg_temp.c('first')),'42501 FEED_NOT_FOUND','an answer to somebody they blocked'),
 (2,pg_temp.say(pg_temp.post('members'),'x',pg_temp.c('first')),'42501 FEED_NOT_FOUND','an answer to a comment below another post'),
 (2,pg_temp.say(pg_temp.post('everyone'),'x',pg_temp.key(999)),'42501 FEED_NOT_FOUND','an answer to nothing'),
 (3,pg_temp.say(pg_temp.post('followers'),'x'),'ok','a follower may'),(1,pg_temp.say(pg_temp.post('only_me'),'x'),'ok','and its author, also below a private one'),
 (2,pg_temp.say(pg_temp.post('members'),'x'),'ok','a member below one for members'),
 (9,pg_temp.say(pg_temp.post('everyone'),'x'),'42501 PEOPLE_NOT_JOINED','whoever has not joined'),(6,pg_temp.say(pg_temp.post('everyone'),'x'),'42501 PEOPLE_AGE_NEEDED','an old age answer'),
 (6,pg_temp.say(pg_temp.post('only_me'),'x'),'42501 PEOPLE_AGE_NEEDED','and it learns nothing about the post')) v(who,c,want,w);
delete from public.comments where text='x';
select is(pg_temp.said($$select pg_temp.add(null,50,pg_temp.say(pg_temp.post('everyone'),'x'))$$),'42501 SETUP_AUTH_REQUIRED','nobody');
select is(pg_temp.after($$select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(51),false,'membership-test-1')$$,$$select pg_temp.said('select pg_temp.add(8,50,pg_temp.say(pg_temp.post(''everyone''),''x''))')$$),'42501 PEOPLE_CONSENT_NEEDED','consent withdrawn');
select is(pg_temp.after($$insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(8),'comment' from generate_series(1,120)$$,$$select pg_temp.said('select pg_temp.add(8,50,pg_temp.say(pg_temp.post(''everyone''),''x''))')$$),'54000 SAFETY_SLOW_DOWN','all used in this hour');
select is(pg_temp.said(format('select pg_temp.add(2,52,%L)',c)),'22023 FEED_REQUEST_INVALID',w) from (select pg_temp.say(pg_temp.post('everyone'),'x') g) y,lateral (values
 (g||'{"text":"  "}','only spaces'),(g||jsonb_build_object('text',repeat('x',1001)),'too long'),(g||'{"text":null}','no words'),(g||'{"text":5}','a number for words'),(g||jsonb_build_object('text','a'||chr(7)),'a control character'),
 (g||'{"audience":"everyone"}','an audience'),(g-'replyTo','nothing said about an answer'),(g||'{"replyTo":"x"}','an answer to no id'),(g||'{"postId":null}','no post'),(g||'{"more":1}','one field too many'),
 (g||'{"kind":"delete_comment"}','another kind'),('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said($$select public.add_comment(null,pg_temp.say(pg_temp.post('everyone'),'x'))$$),'22023 FEED_REQUEST_INVALID','no key');

-- Reading.
select is(pg_temp.talk(2,pg_temp.post('everyone'))->'rows'->1,(select jsonb_build_object('state','shown','commentId',c.comment_id,'author',jsonb_build_object('state','member','memberId',pg_temp.member(1),'handle','ana_0214','displayName','Ana_0214'),
 'isMine',false,'text','Second','replyTo',pg_temp.c('first'),'at',member_internal.moment(c.written_at),'likes','{"count":0,"mine":false}'::jsonb) from public.comments c where c.comment_id=pg_temp.c('second')),'what a reader gets');
select is((select string_agg(r->>'isMine',' ') from jsonb_array_elements(pg_temp.talk(1,pg_temp.post('everyone'))->'rows') r),'false true false','and whoever wrote it learns that it is theirs');
select is((select j-'body' from (select public.read_comments(pg_temp.post('everyone'),null) j from pg_temp.as_user(2)) x),jsonb_build_object('version',1,'view','comments','accountId',pg_temp.account(2)),'made for one account');
select is(pg_temp.words(who,pg_temp.post('everyone'))||' / '||coalesce(pg_temp.opened(who,pg_temp.post('everyone'))#>>'{post,comments}','?'),want,w) from (values(2,'First Second Third / 3','oldest first, and the post counts them'),(5,'- Second Third / 2','one by somebody they blocked keeps its place while it is answered, and isn''t counted')) v(who,want,w);
select is(pg_temp.after(q,format('select pg_temp.words(%s,pg_temp.post(''everyone''))||'' / ''||(pg_temp.opened(%s,pg_temp.post(''everyone''))#>>''{post,comments}'')',who,who)),want,w) from (values
 ('select pg_temp.as_user(3);select public.set_member_contact(pg_temp.key(60),''mute'',pg_temp.member(2))',3,'First Second / 2','a muted person''s goes, without a place when nobody answers it'),
 ('select pg_temp.as_user(3);select public.set_member_contact(pg_temp.key(60),''mute'',pg_temp.member(8))',3,'- Second Third / 2','and with one when somebody does'),
 ('select pg_temp.del(8,61,pg_temp.c(''first''))',8,'- Second Third / 2','a deleted one that is answered, also for who wrote it'),
 ('select pg_temp.del(2,61,pg_temp.c(''third''))',2,'First Second / 2','a deleted one that isn''t'),
 ('select pg_temp.del(8,61,pg_temp.c(''first''));select pg_temp.del(1,62,pg_temp.c(''second''))',3,'- Third / 1','only what a shown one answers keeps its place'),
 ('select pg_temp.as_user(8);select public.set_member_contact(pg_temp.key(60),''block'',pg_temp.member(1))',2,'- Second Third / 2','a block between its writer and the author closes it to everyone')) v(q,who,want,w);
select is(pg_temp.said(format('select pg_temp.talk(%s,%L)',who,p)),want,w) from (values(4,pg_temp.post('everyone'),'42501 FEED_NOT_FOUND','blocked'),(2,pg_temp.post('followers'),'42501 FEED_NOT_FOUND','not theirs to read'),(2,pg_temp.key(999),'42501 FEED_NOT_FOUND','no such post'),
 (6,pg_temp.post('everyone'),'42501 PEOPLE_AGE_NEEDED','an old age answer'),(9,pg_temp.post('everyone'),'42501 PEOPLE_NOT_JOINED','not joined'),(2,null,'22023 FEED_REQUEST_INVALID','no post asked for')) v(who,p,want,w);
select is(pg_temp.said(format('select pg_temp.talk(2,pg_temp.post(''everyone''),%L)',p)),'22023 FEED_REQUEST_INVALID',w) from (values('x','a place that isn''t one'),(pg_temp.key(999)::text,'a comment there is not'),
 (pg_temp.c('members')::text,'one below another post'),('2026-01-01T00:00:00.000000Z_'||pg_temp.c('first'),'a time')) v(p,w);
select is(pg_temp.talk(3,pg_temp.post('followers')),jsonb_build_object('postId',pg_temp.post('followers'),'rows','[]'::jsonb,'next',null),'nothing said yet');
-- The place of a page tells nothing: an id that this reader doesn't find is answered like one that is not there.
create function pg_temp.from_there(p_first text,who integer,p_what text) returns text language sql as $$ select pg_temp.after(p_first,format('select pg_temp.said(%L)',format('select pg_temp.talk(%s,pg_temp.post(%L),%L)',who,'everyone',pg_temp.c(p_what)))) $$;
select is(pg_temp.from_there(q,who,c),want,'a page after '||w) from (values
 ('select 1',2,'third','ok','one that is shown'),
 ('select pg_temp.del(8,65,pg_temp.c(''first''))',2,'first','ok','one that keeps its place'),
 ('select pg_temp.del(2,65,pg_temp.c(''third''))',3,'third','22023 FEED_REQUEST_INVALID','a deleted one that nobody answered'),
 ('select pg_temp.as_user(3);select public.set_member_contact(pg_temp.key(65),''mute'',pg_temp.member(2))',3,'third','22023 FEED_REQUEST_INVALID','a muted person''s'),
 ('select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(65),''block'',pg_temp.member(3))',3,'third','22023 FEED_REQUEST_INVALID','one by who blocked them'),
 ('select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(65),false,''membership-test-1'')',3,'third','22023 FEED_REQUEST_INVALID','one whose writer withdrew consent'),
 ('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) values(''comment'',pg_temp.c(''third''),1,''hide'',''spam'',''x'',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(2))',3,'third','22023 FEED_REQUEST_INVALID','a hidden one')) v(q,who,c,want,w);
select is(pg_temp.after('select pg_temp.del(8,65,pg_temp.c(''first''))',$$select string_agg(r->>'text',' ' order by o) from jsonb_array_elements(pg_temp.talk(2,pg_temp.post('everyone'),pg_temp.c('first')::text)->'rows') with ordinality x(r,o)$$),'Second Third','and the page goes on from there, not from the top');
-- An author whose age answer is an old one: their own post opens, and nothing tells about the comments below it.
create function pg_temp.old_age(i integer) returns text language sql as $$ select format('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(%s),''age-0'',''US'',''local-synthetic'')',i) $$;
select is(pg_temp.after(pg_temp.old_age(1),$$select pg_temp.opened(1,pg_temp.post('everyone'))#>>'{post,comments}'$$),'0','an author with an old age answer gets no number');
select is(pg_temp.after(pg_temp.old_age(1)||';select pg_temp.unpost(1,64,pg_temp.post(''everyone''))',$$select pg_temp.said('select pg_temp.opened(1,pg_temp.post(''everyone''))')$$),'42501 PEOPLE_AGE_NEEDED','nor whether one is left below a deleted post');
insert into s_post values('long',pg_temp.post_it(1,63,'Long','members'));
insert into public.comments(post_id,author_member_id,text,written_at) select pg_temp.post('long'),pg_temp.member(2),'n'||n,now()-interval '1 day'+(n/2)*interval '1 second' from generate_series(1,120) n;
create temporary table s_page as with recursive p(n,j) as (select 1,pg_temp.talk(3,pg_temp.post('long')) union all select n+1,pg_temp.talk(3,pg_temp.post('long'),j->>'next') from p where j->>'next' is not null) select * from p;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n) from s_page),'50 50 20','fifty a page, and the last one says that it is the last');
select is((select array_agg((r->>'commentId')::uuid order by n,o) from s_page,jsonb_array_elements(j->'rows') with ordinality x(r,o)),(select array_agg(c.comment_id order by c.written_at,c.comment_id) from public.comments c where c.post_id=pg_temp.post('long')),'each once, oldest first, also those of one moment');
select is((select array_agg(j->>'next' order by n) from s_page),(select array_agg(l.id order by n) from (select n,(select r->>'commentId' from jsonb_array_elements(j->'rows') with ordinality x(r,o) order by o desc limit 1) id,j->>'next' m from s_page) k cross join lateral (select case when m is not null then k.id end id) l),'the next page starts after the last comment by its id, which tells no time');
delete from public.comments where post_id=pg_temp.post('long');

-- A smaller audience. The post is ana's; wes and max wrote below it.
insert into s_post select 'closing',pg_temp.post_it(1,600,'Closing','everyone');
insert into s_said select 'closing',(pg_temp.add(8,601,pg_temp.say(pg_temp.post('closing'),'Closing'))->>'commentId')::uuid;
create function pg_temp.narrow(who integer,k integer,p_version integer,p_audience text,p_post uuid default pg_temp.post('closing')) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.change_audience(pg_temp.key(k),jsonb_build_object('kind','change_audience','postId',p_post,'expectedVersion',p_version,'audience',p_audience));end $$;
select is(pg_temp.narrow(1,602,1,'everyone')->>'postVersion','1','the same audience is no write');
select is((select changed_at is null and version=1 from public.posts where post_id=pg_temp.post('closing')),true,'and the post stays as it was');
create temporary table s_narrow as select pg_temp.narrow(1,603,1,'followers') j;
select is((select j from s_narrow),jsonb_build_object('version',1,'operationKey',pg_temp.key(603),'replayed',false,'kind','change_audience','postId',pg_temp.post('closing'),'postVersion',2),'the whole receipt');
select is(pg_temp.narrow(1,603,1,'followers'),(select j||'{"replayed":true}' from s_narrow),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.narrow(1,603,1,'only_me')$$),'23505 FEED_KEY_CONFLICT','another command under it is refused');
select is((select array[audience,version::text,(changed_at is null)::text] from public.posts where post_id=pg_temp.post('closing')),array['followers','2','true'],'fewer readers and the next version, and it is no change of the words');
select is(pg_temp.said($$select pg_temp.opened(2,pg_temp.post('closing'))$$),'42501 FEED_NOT_FOUND','a member who isn''t a follower can''t open it any more');
select is(pg_temp.said($$select pg_temp.talk(8,pg_temp.post('closing'))$$),'42501 FEED_NOT_FOUND','nor can the one who wrote below it');
select is(pg_temp.words(3,pg_temp.post('closing')),'Closing','a follower still reads what is below');
select is(pg_temp.said($$select pg_temp.del(8,604,pg_temp.c('closing'))$$),'ok','and its writer can still take the words back');
select is(pg_temp.said(format('select pg_temp.narrow(%s,%s,%s,%L)',who,k,v,a)),want,w) from (values
 (1,610,2,'everyone','PT409 FEED_AUDIENCE_FIXED','more readers'),(1,611,2,'members','PT409 FEED_AUDIENCE_FIXED','also a few more'),
 (1,612,1,'only_me','PT409 FEED_POST_CHANGED','an old version'),(1,613,3,'followers','PT409 FEED_POST_CHANGED','a version there is not yet'),
 (3,614,2,'only_me','42501 FEED_NOT_FOUND','a post of somebody else'),(3,615,1,'everyone','42501 FEED_NOT_FOUND','of which nothing is told'),
 (9,616,2,'only_me','42501 PEOPLE_NOT_JOINED','whoever has not joined')) v(who,k,v,a,want,w);
select is(pg_temp.said(format('select pg_temp.narrow(1,617,1,%L,%L)','only_me',pg_temp.key(999))),'42501 FEED_NOT_FOUND','one there is not');
select is(pg_temp.said(format('select public.change_audience(pg_temp.key(618),%L)',c)),'22023 FEED_REQUEST_INVALID',w) from (select jsonb_build_object('kind','change_audience','postId',pg_temp.post('closing'),'expectedVersion',2,'audience','only_me') g) y,lateral (values
 (g||'{"audience":"friends"}','an audience there is not'),(g||'{"audience":null}','none'),(g-'audience','nothing said about it'),(g||'{"expectedVersion":0}','version 0'),(g||'{"expectedVersion":"2"}','a version in words'),
 (g||'{"expectedVersion":1.5}','half a version'),(g||'{"expectedVersion":9007199254740992}','one too large'),(g||'{"postId":"x"}','no id'),(g||'{"more":1}','one field too many'),(g||'{"kind":"delete_post"}','another kind'),('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said($$select public.change_audience(null,'{}')$$),'22023 FEED_REQUEST_INVALID','no key');
-- Taking something back needs no switch, no current age answer and no consent.
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind in ('post','comment')$$,$$select pg_temp.said('select pg_temp.narrow(1,620,2,''only_me'')')$$),'ok','while the feed is off');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(621),false,'membership-test-1')$$,$$select pg_temp.said('select pg_temp.narrow(1,622,2,''only_me'')')$$),'ok','with consent withdrawn');
select is(pg_temp.narrow(1,623,2,'only_me')->>'postVersion','3','and to nobody at all');
select is(pg_temp.said($$select pg_temp.opened(3,pg_temp.post('closing'))$$),'42501 FEED_NOT_FOUND','then a follower can''t open it either');
select is(pg_temp.opened(1,pg_temp.post('closing'))#>>'{post,postVersion}','3','and the author has the version for the next change');
select pg_temp.unpost(1,624,pg_temp.post('closing'));
select is(pg_temp.said($$select pg_temp.narrow(1,625,3,'only_me')$$),'42501 FEED_NOT_FOUND','a deleted post can''t be changed');
select is((select p.prosrc ~ 'writer_profile.*replay.*lock_item..post.*now_is.*FEED_POST_CHANGED.*FEED_AUDIENCE_FIXED.*update public.posts' from pg_proc p where p.oid='public.change_audience(uuid,jsonb)'::regprocedure),true,'a change of audience reads the post under its lock');

-- Who sees what: a comment by wes below ana's posts to everyone, members, followers and only me: y or n. `reports` looks past what the two can cause.
create temporary table s_matrix(reader text,state text,sees text,reports text,primary key(reader,state));
create temporary table s_below(audience text primary key,id uuid);
-- Written by hand, because wes can't open two of the four.
with made as (insert into public.comments(post_id,author_member_id,text) select pg_temp.post(a),pg_temp.member(8),'Matrix' from unnest(array['everyone','members','followers','only_me']) a returning comment_id,post_id)
 insert into s_below select p.what,m.comment_id from made m join s_post p on p.id=m.post_id;
insert into s_matrix values
 -- matrix
 ('writer','plain','yynn','nnnn'),
 ('writer','comment_hidden','nnnn','nnnn'),
 ('writer','comment_deleted','nnnn','nnnn'),
 ('writer','writer_withdrawn','yynn','nnnn'),
 ('writer','writer_off','nnnn','nnnn'),
 ('writer','apart','nnnn','nnnn'),
 ('writer','post_hidden','nnnn','nnnn'),
 ('writer','post_deleted','yynn','nnnn'),
 ('writer','post_withdrawn','nnnn','nnnn'),
 ('writer','post_off','nnnn','nnnn'),
 ('author','plain','yyyy','yyyy'),
 ('author','comment_hidden','nnnn','nnnn'),
 ('author','comment_deleted','nnnn','nnnn'),
 ('author','writer_withdrawn','nnnn','yyyy'),
 ('author','writer_off','nnnn','yyyy'),
 ('author','apart','nnnn','yyyy'),
 ('author','post_hidden','nnnn','nnnn'),
 ('author','post_deleted','yyyy','yyyy'),
 ('author','post_withdrawn','yyyy','yyyy'),
 ('author','post_off','nnnn','nnnn'),
 ('member','plain','yynn','yyyn'),
 ('member','comment_hidden','nnnn','nnnn'),
 ('member','comment_deleted','nnnn','nnnn'),
 ('member','writer_withdrawn','nnnn','yyyn'),
 ('member','writer_off','nnnn','yyyn'),
 ('member','apart','nnnn','yyyn'),
 ('member','post_hidden','nnnn','nnnn'),
 ('member','post_deleted','yynn','yyyn'),
 ('member','post_withdrawn','nnnn','yyyn'),
 ('member','post_off','nnnn','yyyn'),
 ('follower','plain','yyyn','yyyn'),
 ('follower','comment_hidden','nnnn','nnnn'),
 ('follower','comment_deleted','nnnn','nnnn'),
 ('follower','writer_withdrawn','nnnn','yyyn'),
 ('follower','writer_off','nnnn','yyyn'),
 ('follower','apart','nnnn','yyyn'),
 ('follower','post_hidden','nnnn','nnnn'),
 ('follower','post_deleted','yyyn','yyyn'),
 ('follower','post_withdrawn','nnnn','yyyn'),
 ('follower','post_off','nnnn','yyyn'),
 ('blocked_by_author','plain','nnnn','yyyn'),
 ('blocked_by_author','comment_hidden','nnnn','nnnn'),
 ('blocked_by_author','comment_deleted','nnnn','nnnn'),
 ('blocked_by_author','writer_withdrawn','nnnn','yyyn'),
 ('blocked_by_author','writer_off','nnnn','yyyn'),
 ('blocked_by_author','apart','nnnn','yyyn'),
 ('blocked_by_author','post_hidden','nnnn','nnnn'),
 ('blocked_by_author','post_deleted','nnnn','yyyn'),
 ('blocked_by_author','post_withdrawn','nnnn','yyyn'),
 ('blocked_by_author','post_off','nnnn','yyyn'),
 ('blocked_writer','plain','nnnn','yyyn'),
 ('blocked_writer','comment_hidden','nnnn','nnnn'),
 ('blocked_writer','comment_deleted','nnnn','nnnn'),
 ('blocked_writer','writer_withdrawn','nnnn','yyyn'),
 ('blocked_writer','writer_off','nnnn','yyyn'),
 ('blocked_writer','apart','nnnn','yyyn'),
 ('blocked_writer','post_hidden','nnnn','nnnn'),
 ('blocked_writer','post_deleted','nnnn','yyyn'),
 ('blocked_writer','post_withdrawn','nnnn','yyyn'),
 ('blocked_writer','post_off','nnnn','yyyn'),
 ('old_age','plain','ynnn','nnnn'),
 ('old_age','comment_hidden','nnnn','nnnn'),
 ('old_age','comment_deleted','nnnn','nnnn'),
 ('old_age','writer_withdrawn','nnnn','nnnn'),
 ('old_age','writer_off','nnnn','nnnn'),
 ('old_age','apart','nnnn','nnnn'),
 ('old_age','post_hidden','nnnn','nnnn'),
 ('old_age','post_deleted','ynnn','nnnn'),
 ('old_age','post_withdrawn','nnnn','nnnn'),
 ('old_age','post_off','nnnn','nnnn'),
 ('not_joined','plain','ynnn','nnnn'),
 ('not_joined','comment_hidden','nnnn','nnnn'),
 ('not_joined','comment_deleted','nnnn','nnnn'),
 ('not_joined','writer_withdrawn','nnnn','nnnn'),
 ('not_joined','writer_off','nnnn','nnnn'),
 ('not_joined','apart','nnnn','nnnn'),
 ('not_joined','post_hidden','nnnn','nnnn'),
 ('not_joined','post_deleted','ynnn','nnnn'),
 ('not_joined','post_withdrawn','nnnn','nnnn'),
 ('not_joined','post_off','nnnn','nnnn'),
 ('visitor','plain','ynnn','nnnn'),
 ('visitor','comment_hidden','nnnn','nnnn'),
 ('visitor','comment_deleted','nnnn','nnnn'),
 ('visitor','writer_withdrawn','nnnn','nnnn'),
 ('visitor','writer_off','nnnn','nnnn'),
 ('visitor','apart','nnnn','nnnn'),
 ('visitor','post_hidden','nnnn','nnnn'),
 ('visitor','post_deleted','ynnn','nnnn'),
 ('visitor','post_withdrawn','nnnn','nnnn'),
 ('visitor','post_off','nnnn','nnnn');
 -- end of matrix
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'writer' then 8 when 'author' then 1 when 'member' then 2 when 'follower' then 3 when 'blocked_by_author' then 4 when 'blocked_writer' then 5 when 'old_age' then 6 when 'not_joined' then 9 end $$;
create function pg_temp.four(p_reader text,p_report boolean) returns text language plpgsql as $$
declare answer text:='';a text;yes boolean;k integer:=0;it uuid;
begin
 foreach a in array array['everyone','members','followers','only_me'] loop
  k:=k+1;select b.id into it from pg_temp.s_below b where b.audience=a;
  if not p_report then yes:=member_internal.can_see(pg_temp.actor(pg_temp.reader(p_reader)),'comment',it);
  else yes:=pg_temp.said(format('select pg_temp.report(%s,%s,%L)',coalesce(pg_temp.reader(p_reader)::text,'null'),900+k,it))='ok';end if;
  answer:=answer||case when yes then 'y' else 'n' end;
 end loop;
 return answer;
end $$;
create function pg_temp.hide(p_kind text,p_items text,p_author integer) returns text language sql as $$
 select format('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) select %L,s.id,1,''hide'',''spam'',''x'',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(%s) from pg_temp.%I s',p_kind,p_author,p_items) $$;
create function pg_temp.state(p text) returns text language sql as $$ select case p when 'plain' then 'select 1' when 'comment_hidden' then pg_temp.hide('comment','s_below',8) when 'post_hidden' then pg_temp.hide('post','s_post',1)
 when 'comment_deleted' then 'update public.comments set text=null,deleted_at=now()' when 'post_deleted' then 'update public.posts set text=null,deleted_at=now()'
 when 'writer_withdrawn' then 'select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(70),false,''membership-test-1'')' when 'post_withdrawn' then 'select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(70),false,''membership-test-1'')'
 when 'writer_off' then 'update public.actors set disabled_at=now() where id=pg_temp.actor(8)' when 'post_off' then 'update public.actors set disabled_at=now() where id=pg_temp.actor(1)'
 when 'apart' then 'select pg_temp.as_user(8);select public.set_member_contact(pg_temp.key(70),''block'',pg_temp.member(1))' end $$;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.four(%L,false)',m.reader)),m.sees,'sees: '||m.reader||', '||m.state) from s_matrix m;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.four(%L,true)',m.reader)),m.reports,'reports: '||m.reader||', '||m.state) from s_matrix m;
-- Whoever closed their profile and joined again has a new one, and nothing of the old: below their old posts they are a member like others.
create function pg_temp.again(i integer) returns text language sql as $$ select format('select pg_temp.as_user(%s);select public.close_membership(pg_temp.key(71));update s_member set id=pg_temp.join_as(%s,72,''again_0214'') where i=%s',i,i,i) $$;
select is(pg_temp.after(pg_temp.again(1),'select pg_temp.four(''author'',false)||'' ''||pg_temp.four(''author'',true)'),(select m.sees||' '||m.reports from s_matrix m where m.reader='member' and m.state='post_deleted'),'an author who joined again reads as any member does');
select is(pg_temp.after(pg_temp.again(8),'select pg_temp.four(''writer'',false)||'' ''||pg_temp.words(8,pg_temp.post(''everyone''))'),'nnnn - Second Third','a writer who joined again finds nothing of their own');
select is(pg_temp.after('create temporary table s_was on commit drop as select id from s_member where i=8;select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(70),false,''membership-test-1'');'||pg_temp.again(8),'select member_internal.writer_opens(pg_temp.actor(8),(select id from s_was),pg_temp.post(''everyone''))::text'),'false','nor does the old name open anything for them');
-- The page of comments agrees with it, for whoever may ask.
create function pg_temp.pages(p_reader text) returns text language sql as $$ select string_agg(case when pg_temp.said(format('select pg_temp.talk(pg_temp.reader(%L),pg_temp.post(%L))',p_reader,a))='ok'
 and pg_temp.words(pg_temp.reader(p_reader),pg_temp.post(a)) like '%Matrix%' then 'y' else 'n' end,'' order by o) from unnest(array['everyone','members','followers','only_me']) with ordinality x(a,o) $$;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.pages(%L)',m.reader)),m.sees,'page: '||m.reader||', '||m.state) from s_matrix m
 where m.reader in ('writer','author','member','follower','blocked_by_author','blocked_writer') and (m.reader,m.state) not in (('author','post_off'),('writer','writer_off'));
delete from public.comments where text='Matrix';

-- A post that was deleted says so while a comment is left for this reader.
create function pg_temp.after_unpost(p_more text,p_who integer) returns text language sql as $$ select pg_temp.after('select pg_temp.unpost(1,80,pg_temp.post(''everyone''));'||p_more,format('select pg_temp.said(''select pg_temp.opened(%s,pg_temp.post(''''everyone''''))'')||'' / ''||pg_temp.said(''select pg_temp.talk(%s,pg_temp.post(''''everyone''''))'')',p_who,p_who)) $$;
select is(pg_temp.after('select pg_temp.unpost(1,80,pg_temp.post(''everyone''))','select pg_temp.opened(2,pg_temp.post(''everyone''))::text'),jsonb_build_object('state','deleted','postId',pg_temp.post('everyone'))::text,'the whole answer');
select is(pg_temp.after('select pg_temp.unpost(1,80,pg_temp.post(''everyone''))','select pg_temp.words(2,pg_temp.post(''everyone''))'),'First Second Third','the talk below it stays');
select is(pg_temp.after_unpost(m,who),want,w) from (values('select 1',2,'ok / ok','a member'),('select 1',4,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','not who is blocked by its author'),
 ('update public.comments set text=null,deleted_at=now()',2,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','no comment is left'),
 ('select pg_temp.as_user(3);select public.set_member_contact(pg_temp.key(810+x),''mute'',pg_temp.member(x)) from unnest(array[1,2,8]) x',3,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','only by people they muted')) v(m,who,want,w);
select is(pg_temp.after('select pg_temp.unpost(1,80,pg_temp.post(''everyone''))',$$select pg_temp.said('select pg_temp.add(2,82,pg_temp.say(pg_temp.post(''everyone''),''x'',pg_temp.c(''first'')))')$$),'42501 FEED_NOT_FOUND','and nobody goes on writing below it');

-- A report, a hide and a restore.
select is(pg_temp.report(1,90,pg_temp.c('first')),'done','a report');
select is((select concat_ws(' / ',item_text,photo_ids::text,shared,author_actor_id=pg_temp.actor(8)) from public.content_reports where kind='comment' and item_id=pg_temp.c('first')),'First / {} / f / t','keeps the words and names their writer');
create function pg_temp.decide(k integer,p_action text) returns text language plpgsql as $$
begin perform pg_temp.as_user(7);
 return (select public.decide_case(pg_temp.key(k),'comment',pg_temp.c('first'),p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts('comment',pg_temp.c('first')) c);end $$;
select is(pg_temp.decide(91,'hide'),'hide','a moderator hides it');
select is(string_agg(pg_temp.words(i,pg_temp.post('everyone')),', ' order by i),'- Second Third, - Second Third, - Second Third','hidden from everyone, its writer too') from unnest(array[1,2,8]) i;
select is(pg_temp.said($$select pg_temp.add(2,92,pg_temp.say(pg_temp.post('everyone'),'x',pg_temp.c('first')))$$),'42501 FEED_NOT_FOUND','nobody answers it');
select is(pg_temp.after($$select pg_temp.del(8,93,pg_temp.c('first'))$$,$$select (c.text is null)::text from public.comments c where c.comment_id=pg_temp.c('first')$$),'true','its writer can still delete it');
select is(pg_temp.decide(94,'restore'),'restore','and it comes back');
select is(pg_temp.words(2,pg_temp.post('everyone')),'First Second Third','to its readers');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(8)),(pg_temp.actor(4)),(pg_temp.actor(5));
select is((select string_agg(member_internal.is_party(pg_temp.actor(i),'comment',pg_temp.c('first'))::text,' ' order by i) from unnest(array[1,7,8]) i),'false false true','only its writer is a party');
-- Moderators that a block with one of the two shuts out: their own report opens nothing, somebody else's does.
set local session_replication_role=replica;
select is(pg_temp.after(format($$delete from public.content_reports where kind='comment';select pg_temp.report(%s,95,pg_temp.c('first'));%s$$,who,more),format('select coalesce(member_internal.review_refusal(pg_temp.actor(%s),''comment'',pg_temp.c(''first'')),''may'')',who)),want,w) from (values
 (4,'','SAFETY_NOT_FOUND','blocked by the author of the post'),(5,'','SAFETY_NOT_FOUND','blocked the writer of the comment'),(7,'','may','neither'),(4,'select pg_temp.report(2,96,pg_temp.c(''first''))','may','a second report opens it')) v(who,more,want,w);
set local session_replication_role=origin;

-- Deleting. Never refused for a switch, an age answer or consent, nor for a post that closed.
select is(pg_temp.said(format('select pg_temp.del(%s,100,%L)',i,p)),'42501 FEED_NOT_FOUND',w) from (values(2,pg_temp.c('first'),'not somebody else''s'),(1,pg_temp.c('first'),'nor what others wrote below one''s own post'),(1,pg_temp.key(999),'nor one that is not there')) v(i,p,w);
select is(pg_temp.said(format('select public.delete_comment(pg_temp.key(101),%L)',c)),'22023 FEED_REQUEST_INVALID','deleting: '||coalesce(c,'nothing')) from (values('{"kind":"delete_comment"}'),('{"kind":"delete_comment","commentId":null}'),('{"kind":"delete_comment","commentId":"x"}'),
 ('{"kind":"delete_comment","commentId":"f2144000-0000-4000-8000-000000000001","more":1}'),('{"kind":"delete_post","commentId":"f2144000-0000-4000-8000-000000000001"}'),(null)) v(c);
update public.surface_switches set is_on=false where kind='comment';
select public.set_member_consent(pg_temp.key(102),false,'membership-test-1') from pg_temp.as_user(8);
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(8),'age-0','US','local-synthetic');
select public.set_member_contact(pg_temp.key(103),'block',pg_temp.member(8)) from pg_temp.as_user(1);
create temporary table s_gone as select pg_temp.del(8,104,pg_temp.c('members')) j;
select is((select j from s_gone),jsonb_build_object('version',1,'operationKey',pg_temp.key(104),'replayed',false,'kind','delete_comment','commentId',pg_temp.c('members')),'the whole receipt');
select is(pg_temp.del(8,104,pg_temp.c('members')),(select j||'{"replayed":true}' from s_gone),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.del(8,105,pg_temp.c('members'))$$),'42501 FEED_NOT_FOUND','a second time under another key finds nothing');
select is((select concat_ws(' ',coalesce(c.text,'-'),c.post_id=pg_temp.post('members'),c.author_member_id=pg_temp.member(8)) from public.comments c where c.comment_id=pg_temp.c('members')),'- t t','the row stays with its post and writer; the words go');

-- A profile that closes, by whichever path, takes its comments along.
select is(pg_temp.after(q,$$select (select count(*) from public.comments c where c.author_member_id=pg_temp.member(2) and c.text is not null)||' '||(select count(*) from public.comments c where c.text is not null)$$),'0 2',w) from (values
 ('select pg_temp.as_user(2);select public.close_membership(pg_temp.key(110))','leaving deletes all of them'),('update auth.users set deleted_at=now() where id=pg_temp.account(2)','so does an account that is deleted')) v(q,w);
select is(pg_temp.after($$select pg_temp.as_user(1);select public.close_membership(pg_temp.key(110))$$,$$select pg_temp.words(2,pg_temp.post('everyone'))$$),'- Third','the author of the post leaves: what others said below it stays');

-- An account that is really removed takes the same way out.
select is(pg_temp.after('delete from auth.users where id=pg_temp.account(2)',$$select (select count(*) from public.comments c where c.author_member_id=pg_temp.member(2) and c.text is not null)||' '||(select count(*) from public.comments c where c.text is not null)$$),'0 2','and an account that is removed');

-- Who is held until the end: every pair, also the two others. The three have met nowhere before, so nothing held them.
create function pg_temp.held(a integer,b integer) returns boolean language sql as $$ select exists(select 1 from pg_locks l,hashtextextended('member_pair:'||least(pg_temp.actor(a),pg_temp.actor(b))||':'||greatest(pg_temp.actor(a),pg_temp.actor(b)),200) h
 where l.pid=pg_backend_pid() and l.locktype='advisory' and l.objsubid=1 and l.granted and (l.classid::bigint<<32|l.objid::bigint)=h) $$;
insert into s_post values('held',pg_temp.post_it(11,120,'Held','members'));
with made as (insert into public.comments(post_id,author_member_id,text) values(pg_temp.post('held'),pg_temp.member(12),'Held') returning comment_id) insert into s_said select 'held',comment_id from made;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('comment',pg_temp.c('held'),1,pg_temp.actor(2),pg_temp.actor(12),pg_temp.member(12),false,'spam','Held','[]','{}',repeat('0',64));
update public.surface_switches set is_on=true where kind='comment';
create function pg_temp.three(i integer) returns text language sql as $$ select pg_temp.held(i,11)||' '||pg_temp.held(i,12)||' '||pg_temp.held(11,12) $$;
select is(pg_temp.three(10)||' '||pg_temp.three(7),'false false false false false false','nobody holds them yet');
select is(pg_temp.after(q,format('select pg_temp.three(%s)',i)),'true true true',w) from (values
 (10,$$select pg_temp.add(10,121,pg_temp.say(pg_temp.post('held'),'x',pg_temp.c('held')))$$,'an answer holds its writer, the one it answers and the author of the post, each pair'),
 (10,$$select pg_temp.report(10,122,pg_temp.c('held'))$$,'so does a report'),
 (7,$$select pg_temp.as_user(7);select public.decide_case(pg_temp.key(123),'comment',pg_temp.c('held'),'hide','spam',null,'Judged',c.reports,c.decisions,c.suspensions) from member_internal.case_facts('comment',pg_temp.c('held')) c$$,'and a decision')) v(i,q,w);
select is(pg_temp.three(10)||' '||pg_temp.three(7),'false false false false false false','and each case began with none of them held');

-- Order of the locks and checks, which one session can't show.
select is((select p.prosrc ~ 'writer_profile.*replay.*assert_standing.*can_see.*closed_at is null for share.*lock_people.*lock_item..post.*lock_item..comment.*assert_can_act.*can_see.*insert into public.comments' from pg_proc p where p.oid='public.add_comment(uuid,jsonb)'::regprocedure),true,'a comment asks before it waits and again under the locks');

-- The down file. First nothing is there, then each reason alone.
set local session_replication_role=replica;
delete from public.moderation_actions where kind='comment';
delete from public.content_reports where kind='comment';
delete from public.comments;
select lives_ok($down$do $$begin
 if exists(select 1 from public.comments) or exists(select 1 from public.content_reports where kind='comment') then raise exception using errcode='55000',message='COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
insert into public.comments(post_id,author_member_id,text) values(pg_temp.post('held'),pg_temp.member(10),'Only');
select throws_ok($down$do $$begin
 if exists(select 1 from public.comments) or exists(select 1 from public.content_reports where kind='comment') then raise exception using errcode='55000',message='COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS','only one with its words');
delete from public.comments;
insert into public.comments(post_id,author_member_id,deleted_at) values(pg_temp.post('held'),pg_temp.member(10),now());
select throws_ok($down$do $$begin
 if exists(select 1 from public.comments) or exists(select 1 from public.content_reports where kind='comment') then raise exception using errcode='55000',message='COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS','only a deleted one');
delete from public.comments;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('comment',pg_temp.key(998),1,pg_temp.actor(10),pg_temp.actor(12),pg_temp.member(12),false,'spam','x','[]','{}',repeat('0',64));
select throws_ok($down$do $$begin
 if exists(select 1 from public.comments) or exists(select 1 from public.content_reports where kind='comment') then raise exception using errcode='55000',message='COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS','only a report of one');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('add_comment','delete_comment','change_audience') and r.actor_id in (select m.actor from pg_temp.s_member m)),3,'an answer of each kind is there');
delete from member_internal.requests where kind in ('add_comment','delete_comment','change_audience');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('add_comment','delete_comment','change_audience')),0,'and none after the down file');
select * from finish();
