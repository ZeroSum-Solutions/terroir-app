-- 0202: who follows whom. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs)
-- wraps this file in BEGIN ... ROLLBACK. A follow and a block at the same moment need two sessions: here only the lock they
-- both wait for is checked.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana is open to everyone, 2 ben to followers, 3 cleo to members, 4 dov to nobody, 5 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2011000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2012000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
grant all on s_member to authenticated,service_role;
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text,name text) returns uuid language plpgsql as $$
begin
 perform pg_temp.as_user(who);
 return (public.join_terroir(pg_temp.key(k),handle,name,true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
end $$;
create function pg_temp.show(who integer,k integer,to_whom text) returns void language plpgsql as $$
declare me jsonb;begin perform pg_temp.as_user(who);me:=public.read_my_membership()->'profile';
 perform public.save_member_profile(pg_temp.key(k),(me->>'profileVersion')::bigint,me->>'displayName',to_whom);end $$;
-- "iFollow followsMe" after the command.
create function pg_temp.does(who integer,k integer,command text,target uuid) returns text language plpgsql as $$
declare j jsonb;
begin
 perform pg_temp.as_user(who);
 j:=case command when 'follow' then public.follow_member(pg_temp.key(k),target) when 'unfollow' then public.unfollow_member(pg_temp.key(k),target)
  when 'yes' then public.answer_follow(pg_temp.key(k),target,true) when 'no' then public.answer_follow(pg_temp.key(k),target,false)
  when 'remove' then public.remove_follower(pg_temp.key(k),target) end;
 return concat(j->'relation'->>'iFollow',' ',j->'relation'->>'followsMe');
end $$;
create function pg_temp.page(who integer,target integer) returns text language plpgsql as $$
declare j jsonb;
begin
 perform pg_temp.as_user(who);j:=public.read_member_profile(pg_temp.member(target));
 return concat(j->>'detail',' ',j->'relation'->>'iFollow',' ',j->'relation'->>'followsMe');
exception when insufficient_privilege then return sqlerrm;end $$;
create function pg_temp.list(who integer,which text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select string_agg(coalesce(x->'person'->>'handle',x->'person'->>'state'),' ' order by n) from jsonb_array_elements(public.read_my_follows(which,null)->'people') with ordinality r(x,n));end $$;

-- Whether this transaction holds the lock on two people.
create function pg_temp.holds_pair(a integer,b integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l join s_member x on x.i=a join s_member y on y.i=b where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and l.objsubid=1
  and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended('member_pair:'||least(x.actor,y.actor)||':'||greatest(x.actor,y.actor),200)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,4) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-202-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
set local role authenticated;
insert into s_member(i,id) values(1,pg_temp.join_as(1,1,'ana','Ana Test')),(2,pg_temp.join_as(2,2,'ben','Ben Test')),(3,pg_temp.join_as(3,3,'cleo','Cleo Test')),(4,pg_temp.join_as(4,4,'dov','Dov Test'));
select pg_temp.show(1,11,'everyone'),pg_temp.show(3,13,'members'),pg_temp.show(4,14,'only_me');
reset role;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;

-- Who may call what, and what cannot be reached.
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('follow_member','unfollow_member','answer_follow','remove_follower','read_my_follows') and has_function_privilege(r,p.oid,'execute')),
 array['answer_follow authenticated','follow_member authenticated','read_my_follows authenticated','remove_follower authenticated','unfollow_member authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r,'public.member_follows','select,insert,update,delete,truncate')
 or exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))),0,'no API role reaches the table or a private helper');
select is((select relrowsecurity from pg_class where oid='public.member_follows'::regclass),true,'row security is on');

set local role authenticated;
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.follow_member(pg_temp.key(90),pg_temp.member(1))$$,'42501','SETUP_AUTH_REQUIRED','signed out: no follow');
select throws_ok($$select public.read_my_follows('followers',null)$$,'42501','SETUP_AUTH_REQUIRED','signed out: no list');
select throws_ok(format('select pg_temp.does(5,90,%L,pg_temp.member(1))',c),'42501','PEOPLE_NOT_JOINED','not joined: no '||c) from unnest(array['follow','unfollow','yes','no','remove']) c;
select throws_ok($$select pg_temp.list(5,'followers')$$,'42501','PEOPLE_NOT_JOINED','not joined: no list');
select throws_ok($$select pg_temp.does(1,90,'follow',pg_temp.member(1))$$,'22023','PEOPLE_SELF','nobody follows themselves');
select is(pg_temp.does(1,91,'unfollow',pg_temp.member(1)),'no no','unfollowing oneself changes nothing');
select pg_temp.as_user(1);
select throws_ok(q,'22023','PEOPLE_REQUEST_INVALID',q) from unnest(array['select public.follow_member(null,pg_temp.member(2))','select public.follow_member(pg_temp.key(90),null)',
 'select public.answer_follow(pg_temp.key(90),pg_temp.member(2),null)','select public.read_my_follows(null,null)','select public.read_my_follows(''blocks'',null)',
 'select public.read_my_follows(''followers'',''x'')']) q;

-- An open profile is followed at once, one for followers gets a request, and one for nobody can't be found.
select is(pg_temp.holds_pair(2,1),false,'no lock on this pair yet');
select is(pg_temp.does(2,20,'follow',pg_temp.member(1)),'yes no','open to everyone: at once');
select is(pg_temp.holds_pair(2,1),true,'a follow holds the pair, so it can''t land after a block that should have ended it');
select is(pg_temp.does(2,21,'follow',pg_temp.member(3)),'yes no','open to members: at once');
reset role;
update public.member_follows set since=now()-interval '9 days' where follower_id=pg_temp.member(2) and followed_id=pg_temp.member(3);
set local role authenticated;
select is(pg_temp.does(2,97,'follow',pg_temp.member(3)),'yes no','following once more');
reset role;
select is((select since=now()-interval '9 days' from public.member_follows where follower_id=pg_temp.member(2) and followed_id=pg_temp.member(3)),true,'keeps the day it began');
set local role authenticated;
select throws_ok(format('select pg_temp.does(2,22,%L,%L)','follow',t),'42501','PEOPLE_NOT_FOUND','one answer for an id that '||w) from (values(pg_temp.member(4),'shows nobody anything'),(pg_temp.key(99),'does not exist')) v(t,w);
select is(pg_temp.page(1,2),'name_only no yes','before asking, the page of a followers profile is a name');
select is(pg_temp.does(1,23,'follow',pg_temp.member(2)),'requested yes','a followers profile gets a request');
select is(pg_temp.page(1,2),'name_only requested yes','a request that waits opens nothing');
select is(pg_temp.list(2,'requests')||'/'||coalesce(pg_temp.list(2,'followers'),'none')||'/'||coalesce(pg_temp.list(1,'following'),'none'),'ana/none/none','it waits in the other person''s list only');
select is(pg_temp.does(1,24,'follow',pg_temp.member(2)),'requested yes','asking twice is asking once');
select throws_ok($$select pg_temp.does(3,25,'yes',pg_temp.member(1))$$,'PT409','PEOPLE_REQUEST_GONE','only the person who was asked can answer');
select throws_ok($$select pg_temp.does(1,25,'yes',pg_temp.member(2))$$,'PT409','PEOPLE_REQUEST_GONE','the person who asked can''t say yes for the other');
reset role;
update public.member_follows set since=now()-interval '9 days' where follower_id=pg_temp.member(1) and followed_id=pg_temp.member(2);
set local role authenticated;
select is(pg_temp.does(2,26,'yes',pg_temp.member(1)),'yes yes','the person who was asked says yes');
select is((public.read_my_follows('followers',null)->'people'->0->>'since')::timestamptz>=now(),true,'and the follow counts from the yes, not from the question');
select is(pg_temp.page(1,2),'full yes yes','and the page opens');
select is(public.answer_follow(pg_temp.key(26),pg_temp.member(1),true),jsonb_build_object('version',1,'kind','answer_follow','memberId',pg_temp.member(1),'relation','{"iFollow":"yes","followsMe":"yes"}'::jsonb,'replayed',true),
 'the same key gives the first answer, whole') from pg_temp.as_user(2);
select throws_ok($$select public.answer_follow(pg_temp.key(26),pg_temp.member(3),true)$$,'23505','PEOPLE_KEY_CONFLICT','the same key about somebody else');
select throws_ok($$select public.answer_follow(pg_temp.key(26),pg_temp.member(1),false)$$,'23505','PEOPLE_KEY_CONFLICT','the same key with another answer');
select throws_ok($$select public.unfollow_member(pg_temp.key(23),pg_temp.member(2))$$,'23505','PEOPLE_KEY_CONFLICT','the key of a follow unfollows nobody') from pg_temp.as_user(1);
select pg_temp.as_user(2);
select throws_ok(format('select pg_temp.does(2,27,%L,%L)',a,t),'PT409','PEOPLE_REQUEST_GONE',a||' to '||w) from unnest(array['yes','no']) a
 cross join (values(pg_temp.member(1),'one already answered'),(pg_temp.key(99),'an id that does not exist')) v(t,w);
select is(concat_ws('/',pg_temp.list(2,'followers'),pg_temp.list(1,'following'),pg_temp.list(1,'followers')),'ana/ben/ben','both see it in their own lists');
select is(pg_temp.page(3,2),'name_only no yes','somebody else still sees the name only');

-- A no, a removal and an unfollow go by the row alone, and a change of audience ends nothing.
select is(pg_temp.does(3,30,'follow',pg_temp.member(2)),'requested yes','cleo asks');
select is(pg_temp.does(2,31,'no',pg_temp.member(3)),'yes no','ben says no');
select is(pg_temp.does(3,32,'follow',pg_temp.member(2)),'requested yes','cleo may ask again');
select pg_temp.show(2,33,'members');
select is(pg_temp.page(3,2),'full requested yes','a wider audience does not answer the request');
reset role;
update public.member_follows set since=now()-interval '9 days' where follower_id=pg_temp.member(3) and followed_id=pg_temp.member(2);
set local role authenticated;
select is(pg_temp.does(3,34,'follow',pg_temp.member(2)),'yes yes','following again now needs no answer');
select is((public.read_my_follows('following',null)->'people'->0->>'since')::timestamptz>=now(),true,'and counts from now');
select pg_temp.show(2,35,'followers');
select is(pg_temp.page(3,2),'full yes yes','a narrower audience keeps the followers');
select pg_temp.show(2,36,'only_me');
select is(pg_temp.page(3,2),'PEOPLE_NOT_FOUND','only_me hides the page from a follower too');
select is(pg_temp.does(3,37,'unfollow',pg_temp.member(2)),'no yes','who can still unfollow');
select pg_temp.show(2,38,'followers');
select is(pg_temp.does(2,39,'remove',pg_temp.member(1)),'yes no','ben removes ana');
select is(pg_temp.page(1,2),'name_only no yes','and the page closes');
select is(pg_temp.does(2,40+n,c,pg_temp.key(99)),'no no',c||' for an id that does not exist') from (values(0,'unfollow'),(1,'remove')) v(n,c);

-- Without consent a person can take back but not add. The other side finds no page.
select pg_temp.as_user(3);
select public.set_member_consent(pg_temp.key(50),false,'membership-test-1');
select throws_ok($$select pg_temp.does(3,51,'follow',pg_temp.member(1))$$,'42501','PEOPLE_CONSENT_NEEDED','no consent: no follow');
select throws_ok($$select pg_temp.does(3,51,'follow',pg_temp.member(3))$$,'42501','PEOPLE_CONSENT_NEEDED','which is said first, also to somebody who follows themselves');
select throws_ok($$select pg_temp.does(1,52,'follow',pg_temp.member(3))$$,'42501','PEOPLE_NOT_FOUND','and nobody follows them');
select is(pg_temp.list(2,'following'),'ana hidden','a list does not name somebody who withdrew consent');
select is(pg_temp.does(3,53,'remove',pg_temp.member(2)),'no no','but they can remove a follower');
select pg_temp.as_user(3);
select public.set_member_consent(pg_temp.key(54),true,'membership-test-1');

-- A block ends both follows and a waiting request, and an unblock brings nothing back.
select is(pg_temp.does(1,60,'follow',pg_temp.member(3))||', '||pg_temp.does(3,61,'follow',pg_temp.member(1))||', '||pg_temp.does(1,62,'follow',pg_temp.member(2)),'yes no, yes yes, requested yes','before the block');
select pg_temp.as_user(3);
select public.set_member_contact(pg_temp.key(63),'block',pg_temp.member(1));
select pg_temp.as_user(2);
select public.set_member_contact(pg_temp.key(64),'block',pg_temp.member(1));
reset role;
select is((select count(*)::integer from public.member_follows where pg_temp.member(1) in (follower_id,followed_id)),0,'ana follows nobody and nobody follows ana');
-- What two sessions would show: the order in which these two ask and wait.
select is((select count(*)::integer from pg_proc p where p.pronamespace='member_internal'::regnamespace and (p.proname='lock_pair' and p.prosrc ~ 'public[.]actors .* for key share;.*public[.]member_profiles .* for share;'
 or p.proname='change_follow' and p.prosrc ~ 'lock_pair[(].*assert_can_act[(]')),2,'the actor before the profile, and both before the question whether the caller may write');
set local role authenticated;
select throws_ok(format('select pg_temp.does(%s,65,%L,pg_temp.member(%s))',a,'follow',b),'42501','PEOPLE_NOT_FOUND',a||' can''t follow '||b) from (values(1,3),(3,1)) v(a,b);
select pg_temp.as_user(3);
select public.set_member_contact(pg_temp.key(66),'unblock',pg_temp.member(1));
select is(pg_temp.page(1,3),'full no no','after the unblock nobody follows');

-- Closing ends the follows of that profile, and joining again starts with none.
select is(pg_temp.does(1,70,'follow',pg_temp.member(3))||', '||pg_temp.does(3,71,'follow',pg_temp.member(1)),'yes no, yes yes','before closing');
select pg_temp.as_user(3);
select public.close_membership(pg_temp.key(72));
select is(coalesce(pg_temp.list(1,'followers'),'none')||'/'||coalesce(pg_temp.list(1,'following'),'none'),'none/none','a closed profile leaves both lists');
select is(pg_temp.page(1,3),'PEOPLE_NOT_FOUND','and nobody opens it');
select throws_ok($$select pg_temp.does(1,74,'follow',pg_temp.member(3))$$,'42501','PEOPLE_NOT_FOUND','nor follows it');
reset role;
select is((select count(*)::integer from public.member_follows where pg_temp.member(3) in (follower_id,followed_id)),0,'no follow of the closed profile is left, either way');
set local role authenticated;
update s_member set id=pg_temp.join_as(3,73,'cleo_two','Cleo Again') where i=3;
select is(pg_temp.page(3,1),'full no no','the new profile follows nobody');
reset role;
select is((select array_agg(p.version order by p.joined_at) from public.member_profiles p join public.actors a on a.id=p.actor_id where a.auth_user_id=pg_temp.account(3)),array[3,4]::bigint[],
 'and its version goes on from the closed one''s');
set local role authenticated;
select pg_temp.as_user(3);
select throws_ok(format('select public.save_member_profile(pg_temp.key(75),%s,''Old Page'',''members'')',v),'PT409','PEOPLE_PROFILE_STALE','a page opened on the closed profile can''t save over it: '||v) from generate_series(1,3) v;

-- 60 an hour, counted per use, and a refused follow uses none.
reset role;
delete from member_internal.allowance_uses;
insert into member_internal.allowance_uses(actor_id,action,used_at) select (select actor from s_member where i=1),'follow',clock_timestamp()-interval '10 minutes' from generate_series(1,59);
set local role authenticated;
select throws_ok($$select pg_temp.does(1,80,'follow',pg_temp.member(4))$$,'42501','PEOPLE_NOT_FOUND','a refused follow');
select is(pg_temp.does(1,81,'follow',pg_temp.member(3)),'requested no','the sixtieth in an hour');
select throws_ok($$select pg_temp.does(1,82,'follow',pg_temp.member(3))$$,'54000','SAFETY_SLOW_DOWN','the next one');
select is(pg_temp.does(1,83,'unfollow',pg_temp.member(3)),'no no','taking back is never slowed down');
-- A yes has its own 120 an hour, so a busy hour of following doesn't stop anybody from answering.
reset role;
delete from member_internal.allowance_uses;
insert into member_internal.allowance_uses(actor_id,action) select (select actor from s_member where i=2),a from (values('follow',60),('answer_follow',119)) v(a,most) cross join lateral generate_series(1,most);
delete from public.member_follows;
delete from public.member_blocks;
update public.member_profiles set audience='followers' where member_id=pg_temp.member(2);
set local role authenticated;
select is(pg_temp.does(1,84,'follow',pg_temp.member(2))||', '||pg_temp.does(3,85,'follow',pg_temp.member(2)),'requested no, requested no','two ask ben');
select is(pg_temp.does(2,86,'yes',pg_temp.member(1)),'no yes','the 120th yes in an hour, after 60 follows');
select throws_ok($$select pg_temp.does(2,87,'yes',pg_temp.member(3))$$,'54000','SAFETY_SLOW_DOWN','the next yes');
select is(pg_temp.does(2,88,'no',pg_temp.member(3)),'no no','a no is never slowed down');

-- Pages of 50, newest first and then by id, that repeat and lose nobody.
reset role;
insert into member_internal.accounts(account_id) select pg_temp.account(1000+i) from generate_series(1,60) i;
insert into auth.users(id,aud,role,email,created_at,updated_at) select pg_temp.account(1000+i),'authenticated','authenticated','fan-202-'||i||'@example.test',now(),now() from generate_series(1,60) i;
insert into public.actors(id,auth_user_id) select pg_temp.key(1000+i),pg_temp.account(1000+i) from generate_series(1,60) i;
insert into public.tenants(id,kind,name) select pg_temp.key(2000+i),'personal','Cellar' from generate_series(1,60) i;
insert into public.personal_contexts(id,owner_actor_id) select pg_temp.key(2000+i),pg_temp.key(1000+i) from generate_series(1,60) i;
-- A row that is written with its version, as a restore does: a closed one keeps it, and an open one is above every closed one.
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,version,joined_at,closed_at)
 select pg_temp.key(4000+i*10+v),pg_temp.key(1000+i),pg_temp.key(2000+i),'old'||i||'_'||v,v,now()-interval '2 days',now()-interval '1 day' from generate_series(1,3) i,unnest(array[5,2]) v;
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,display_name,version)
 select pg_temp.key(3000+i),pg_temp.key(1000+i),pg_temp.key(2000+i),'fan'||i,'Fan '||i,v from (values(1,1),(2,4),(3,9)) x(i,v);
select is((select string_agg(v,', ' order by v) from (select string_agg(p.version::text,' ' order by p.closed_at,p.version) v from public.member_profiles p where p.actor_id in (select pg_temp.key(1000+i) from generate_series(1,3) i) group by p.actor_id) x),
 '2 5 6, 2 5 6, 2 5 9','2 and 5 stay as they were written, 1 and 4 become 6, and 9 stays');
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,display_name) select pg_temp.key(3000+i),pg_temp.key(1000+i),pg_temp.key(2000+i),'fan'||i,'Fan '||i from generate_series(4,60) i;
insert into public.member_follows(follower_id,followed_id,state,since) select pg_temp.key(3000+i),pg_temp.member(1),'yes','2026-01-01Z'::timestamptz+(i/2)*interval '1 second' from generate_series(1,52) i;
set local role authenticated;
select pg_temp.as_user(1);
create temporary table s_page as select public.read_my_follows('followers',null) j;
select is((select jsonb_array_length(j->'people')||' '||(j->>'accountId'=pg_temp.account(1)::text)||' '||(select count(*) from jsonb_object_keys(j)) from s_page),'50 true 5','a first page of 50');
select is((select string_agg(x->>'since',' ') from s_page,jsonb_array_elements(public.read_my_follows('followers',j->>'nextCursor')->'people') x),
 '2026-01-01T00:00:01.000000Z 2026-01-01T00:00:00.000000Z','the last two');
select is((select public.read_my_follows('followers',j->>'nextCursor')->'nextCursor' from s_page),'null'::jsonb,'and then no more');
reset role;
-- All three lists, read to the end, hold what the table holds in the same order.
insert into public.member_follows(follower_id,followed_id,state,since) select pg_temp.member(1),pg_temp.key(3000+i),'yes','2026-01-02Z'::timestamptz+(i/3)*interval '1 second' from generate_series(1,60) i;
insert into public.member_follows(follower_id,followed_id,state,since) select pg_temp.key(3000+i),pg_temp.member(3),'requested','2026-01-03Z'::timestamptz+(i/4)*interval '1 second' from generate_series(1,52) i;
create function pg_temp.walk(which text) returns uuid[] language plpgsql as $$
declare j jsonb;ids uuid[]:='{}';
begin
 loop
  j:=public.read_my_follows(which,j->>'nextCursor');
  if j->>'view' is distinct from which then raise exception 'the list says that it is %',j->>'view';end if;
  ids:=ids||array(select (x->'person'->>'memberId')::uuid from jsonb_array_elements(j->'people') with ordinality y(x,n) order by n);
  exit when j->>'nextCursor' is null;
 end loop;return ids;end $$;
select pg_temp.as_user(1);
select is(pg_temp.walk('followers'),array(select f.follower_id from public.member_follows f where f.followed_id=pg_temp.member(1) and f.state='yes' order by f.since desc,f.follower_id),'every follower');
select is(pg_temp.walk('following'),array(select f.followed_id from public.member_follows f where f.follower_id=pg_temp.member(1) and f.state='yes' order by f.since desc,f.followed_id),'everybody they follow');
select pg_temp.as_user(3);
select is(pg_temp.walk('requests'),array(select f.follower_id from public.member_follows f where f.followed_id=pg_temp.member(3) and f.state='requested' order by f.since desc,f.follower_id),'everybody who waits');
select is(cardinality(pg_temp.walk('requests'))>50,true,'on more than one page');
select pg_temp.as_user(1);
create temporary table s_gone as select split_part(j->>'nextCursor','_',2)::uuid id from s_page;
update auth.users u set deleted_at=now() from public.member_profiles p join public.actors a on a.id=p.actor_id where p.member_id=(select id from s_gone) and u.id=a.auth_user_id;
update public.actors set disabled_at=now() where id=pg_temp.key(1001);
select is((select concat_ws(' ',jsonb_array_length(j->'people'),j->'nextCursor',j::text ~ (select id::text from s_gone),j::text ~ pg_temp.key(3001)::text) from public.read_my_follows('followers',null) j),
 '50 null f f','a deleted account and one that is turned off are not in the list, nor their ids in the place to go on from');
select is((select count(*)||' '||count(*) filter(where x in (pg_temp.key(3001),(select id from s_gone))) from unnest(pg_temp.walk('following')) x),'59 0','nor in the list of whom they follow');
create temporary table s_mark as select split_part(public.read_my_follows('following',null)->>'nextCursor','_',2)::uuid id;
update public.actors set disabled_at=now() where id=(select p.actor_id from public.member_profiles p join s_mark m on m.id=p.member_id);
select is((select concat_ws(' ',jsonb_array_length(j->'people'),split_part(j->>'nextCursor','_',2)=j->'people'->49->'person'->>'memberId',j::text ~ (select id::text from s_mark),cardinality(pg_temp.walk('following')))
 from public.read_my_follows('following',null) j),'50 t f 58','whoever stood at the end of a page and is turned off is not in the place to go on from: that is somebody on the page');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.member_follows) then raise exception using errcode='55000',message='MEMBER_FOLLOWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_FOLLOWS_DOWN_REQUIRES_NO_ROWS','the down file refuses');
-- The down file deletes the answers that these commands stored.
reset role;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('follow','unfollow','answer_follow','remove_follower')),4,'an answer of each kind is there');
delete from member_internal.requests where kind in ('follow','unfollow','answer_follow','remove_follower');
select is((select array_agg(distinct r.kind order by r.kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id::text like 'f2011000-%'),array['block','delete_account','join','save_profile'],'after the down file only older commands have answers');
select * from finish();
