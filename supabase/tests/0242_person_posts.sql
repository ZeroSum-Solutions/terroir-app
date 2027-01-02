-- 0242: one person's posts, one person's comments for a moderator, a moderator's reports, and comments that aren't shown. Run as postgres; rollback-only,
-- synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- 1 olga writes, 2 max reads, 3 fay follows olga, 4 mia moderates, 5 ben posts too, 6 is nobody. Null is a visitor.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2421000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2422000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select coalesce((select m.id from pg_temp.s_member m where m.i=$1),pg_temp.account(99)) $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary table s_id(name text primary key,id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select s.id from pg_temp.s_id s where s.name=p $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,5) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0242-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0242'),null from unnest(array['olga','max','fay','mia','ben']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
update public.surface_switches set is_on=true where kind in ('post','comment');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(3),pg_temp.member(1),'yes');

-- Olga's posts, oldest first: one for each audience, one by a producer's page, one that a moderator hid and one that she deleted. Ben's one.
create function pg_temp.minute(n integer) returns timestamptz language sql immutable as $$ select '2026-12-30 10:00:00+00'::timestamptz+n*interval '1 minute' $$;
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.key(),'Estate 0242','FR',pg_temp.member(5));
insert into s_id select 'page',g.page_id from public.producer_pages g where g.name='Estate 0242';
insert into s_id values('team',pg_temp.key());
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.id('team'),pg_temp.id('page'),pg_temp.member(1),'x','accepted');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.id('team'),pg_temp.member(1),'manager');
create function pg_temp.post(p_name text,n integer,p_audience text,who integer default 1,p_page boolean default false) returns void language sql as $$
 insert into pg_temp.s_id values(p_name,pg_temp.key());
 insert into public.posts(post_id,author_member_id,page_id,team_id,audience,text,posted_at)
  values(pg_temp.id(p_name),pg_temp.member(who),case when p_page then pg_temp.id('page') end,case when p_page then pg_temp.id('team') end,p_audience,p_name,pg_temp.minute(n)) $$;
select pg_temp.post('open',1,'everyone'),pg_temp.post('members',2,'members'),pg_temp.post('followers',3,'followers'),pg_temp.post('mine',4,'only_me'),pg_temp.post('estate',5,'everyone',1,true),
 pg_temp.post('hidden',6,'everyone'),pg_temp.post('deleted',7,'everyone'),pg_temp.post('newest',8,'everyone'),pg_temp.post('ben',9,'everyone',5),pg_temp.post('ben followers',10,'followers',5);
create function pg_temp.hide(p_kind text,p_name text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(p_kind,pg_temp.id(p_name),1,'hide','spam','x',1,pg_temp.actor(4),pg_temp.member(4)) $$;
select pg_temp.hide('post','hidden');
update public.posts set deleted_at=now(),text=null where post_id=pg_temp.id('deleted');

create function pg_temp.block(a integer,b integer) returns void language sql as $$ insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id) values(pg_temp.actor(a),pg_temp.member(b),pg_temp.actor(b)) $$;
create function pg_temp.mute(a integer,b integer) returns void language sql as $$ insert into public.member_mutes(muter_actor_id,member_id,muted_actor_id) values(pg_temp.actor(a),pg_temp.member(b),pg_temp.actor(b)) $$;

-- One person's posts.
create function pg_temp.feed(who integer,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_feed(q) else public.read_feed(q) end;end $$;
create function pg_temp.person(who integer,whose integer default 1,p_after text default null) returns jsonb language sql as $$
 select pg_temp.feed(who,jsonb_strip_nulls(jsonb_build_object('view','person','id',pg_temp.member(whose),'after',p_after))) $$;
create function pg_temp.texts(j jsonb) returns text language sql as $$ select coalesce((select string_agg(r->>'text',', ' order by o) from jsonb_array_elements(j#>'{body,rows}') with ordinality x(r,o)),'none') $$;
select is(pg_temp.texts(pg_temp.person(w.i)),w.listed,w.name||' finds the posts of olga that they can open, newest first') from (values(1,'olga','newest, mine, followers, members, open'),(2,'max','newest, members, open'),(3,'fay','newest, followers, members, open'),
 (4,'a moderator','newest, members, open'),(null,'a visitor','newest, open')) w(i,name,listed);
select ok(not exists(select 1 from unnest(array[1,2,4,null]) i,jsonb_array_elements(pg_temp.person(i)#>'{body,rows}') r where r->>'postId'=pg_temp.id('estate')::text),'nobody finds what she wrote for a page there, she and a moderator neither');
select is(pg_temp.texts(pg_temp.feed(2,jsonb_build_object('view','producer','id',pg_temp.id('page')))),'estate','it stands on the list of the page');
select is((select p.audience from public.member_profiles p where p.member_id=pg_temp.member(1)),'followers','her profile is for followers only');
select is(pg_temp.feed(2,'{"view":"latest"}')#>'{body,rows}' @> (pg_temp.person(2)#>'{body,rows}'),true,'each of them stands in the newest posts too, word for word');
select is((select string_agg(k,' ' order by k) from jsonb_object_keys(pg_temp.person(2)) k),(select string_agg(k,' ' order by k) from jsonb_object_keys(pg_temp.feed(2,'{"view":"latest"}')) k),'the answer has the same parts as the other lists');
select is(pg_temp.person(2)->>'view'||' '||(pg_temp.person(null)->>'view'),'person person','under its own name');
select is(pg_temp.person(null)->'accountId','null'::jsonb,'a visitor''s names no account');
select is(pg_temp.texts(pg_temp.person(2,6))||' '||(pg_temp.person(2,6)#>>'{body,next}' is null)::text,'none true','an id that nobody has answers like one with nothing to see');
select is(pg_temp.texts(pg_temp.person(2,2)),'none','as somebody who posted nothing does');
select pg_temp.mute(2,1);
select is(pg_temp.texts(pg_temp.person(2)),'newest, members, open','a mute leaves the list of one person alone');
select is(pg_temp.texts(pg_temp.feed(2,'{"view":"latest"}')),'ben, estate','and takes her posts from the newest');
select is(pg_temp.after(format('select pg_temp.block(%s,%s)',a,b),format('select pg_temp.texts(pg_temp.person(%s))||'' | ''||pg_temp.texts(pg_temp.person(null))',greatest(a,b))),'none | newest, open','a block empties it, whoever made it: '||n)
 from (values(1,2,'she blocked max'),(2,1,'max blocked her'),(1,4,'she blocked the moderator')) v(a,b,n);
select is(pg_temp.after('select pg_temp.as_user(1),public.set_member_consent(pg_temp.key(),false,''membership-test-1'')','select pg_temp.texts(pg_temp.person(2))||'' | ''||pg_temp.texts(pg_temp.person(4))||'' | ''||pg_temp.texts(pg_temp.person(1))'),'none | none | newest, mine, followers, members, open','so does a withdrawn consent, but not for herself');
select is(pg_temp.after('update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=pg_temp.member(1)','select pg_temp.texts(pg_temp.person(2))'),'none','nobody finds anything of a profile that closed');
create function pg_temp.old_age(i integer) returns void language sql as $$ insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(i),'age-0','US','local-synthetic') $$;
select is(pg_temp.after('select pg_temp.old_age(1)','select pg_temp.texts(pg_temp.person(1))||'' | ''||pg_temp.said(''select pg_temp.person(1,5)'')'),'newest, mine, followers, members, open | 42501 PEOPLE_AGE_NEEDED','with an old age answer only the own list opens');
select is(pg_temp.said('select pg_temp.person(6)'),'42501 SETUP_AUTH_REQUIRED','an account that isn''t there gets nothing');
select is(pg_temp.said(format('select pg_temp.feed(2,%L)',q)),c,n) from (values('{"view":"person"}','22023 FEED_REQUEST_INVALID','without an id'),('{"view":"person","id":null}','22023 FEED_REQUEST_INVALID','with none'),('{"view":"person","id":"x"}','22023 FEED_REQUEST_INVALID','with a word'),
 ('{"view":"person","id":"f2421000-0000-4000-8000-000000000001","fromYear":2000}','22023 FEED_REQUEST_INVALID','with a year'),('{"view":"person","id":"f2421000-0000-4000-8000-000000000001","after":"x"}','22023 FEED_REQUEST_INVALID','with a wrong place'),
 ('{"view":"following"}','42501 SAFETY_NOT_OPEN','the list of whom one follows comes later')) v(q,c,n);
-- 45 more posts at two moments: three pages, each post once.
insert into public.posts(post_id,author_member_id,audience,text,posted_at) select pg_temp.key(),pg_temp.member(5),'everyone','many',pg_temp.minute(20+n%2) from generate_series(1,45) n;
create function pg_temp.pages(q text) returns text language plpgsql as $$
declare j jsonb;mark text;sizes text[]:='{}';ids text[]:='{}';
begin loop execute q into j using mark;sizes:=sizes||jsonb_array_length(j#>'{body,rows}')::text;ids:=ids||array(select coalesce(r->>'commentId',r->>'postId') from jsonb_array_elements(j#>'{body,rows}') r);mark:=j#>>'{body,next}';exit when mark is null or cardinality(sizes)>9;end loop;
 return array_to_string(sizes,' ')||', '||(select count(distinct x) from unnest(ids) x);end $$;
select is(pg_temp.pages('select pg_temp.person(2,5,$1)'),'20 20 6, 46','twenty a page, each once, also of one moment');

-- One person's comments.
create function pg_temp.comment(p_name text,n integer,p_post text,who integer default 1,p_answers text default null) returns void language sql as $$
 insert into pg_temp.s_id values(p_name,pg_temp.key());
 insert into public.comments(comment_id,post_id,author_member_id,reply_to,text,written_at) values(pg_temp.id(p_name),pg_temp.id(p_post),pg_temp.member(who),pg_temp.id(p_answers),p_name,pg_temp.minute(n)) $$;
select pg_temp.comment('c own',1,'open'),pg_temp.comment('c ben',2,'ben'),pg_temp.comment('c estate',3,'estate'),pg_temp.comment('c followers',4,'ben followers'),pg_temp.comment('c hidden',5,'ben'),pg_temp.comment('c deleted',6,'ben'),pg_temp.comment('c last',7,'ben'),pg_temp.comment('max says',8,'ben',2);
select pg_temp.hide('comment','c hidden');
update public.comments set deleted_at=now(),text=null where comment_id=pg_temp.id('c deleted');
create function pg_temp.comments(who integer,whose integer default 1,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_person_comments(pg_temp.member(whose),p_after);end $$;
select is(pg_temp.texts(pg_temp.comments(4)),'c last, c estate, c ben, c own','a moderator finds the comments of olga that they can open, newest first, also below a page''s post');
select is(pg_temp.comments(4)#>'{body,rows,0}',jsonb_build_object('commentId',pg_temp.id('c last'),'postId',pg_temp.id('ben'),'text','c last','at','2026-12-30T10:07:00.000000Z'),'a row names the comment, its post, its words and its moment');
select is(pg_temp.comments(4)-'body'||jsonb_build_object('body',(pg_temp.comments(4)->'body')-'rows'),jsonb_build_object('version',1,'view','person_comments','accountId',pg_temp.account(4),'body',jsonb_build_object('memberId',pg_temp.member(1),'next',null)),'the answer says whose they are');
select is(pg_temp.texts(pg_temp.comments(4,6)),'none','an id that nobody has gives an empty list');
select is(pg_temp.said(format('select pg_temp.comments(%s,%s)',i,w)),'42501 FEED_NOT_FOUND',n) from (values(2,1,'a member gets nothing'),(2,6,'for no id'),(2,2,'for their own neither'),(1,1,'she neither')) v(i,w,n);
select is(pg_temp.said('select pg_temp.as_user(null),public.read_person_comments(pg_temp.member(1),null)'),'42501 SETUP_AUTH_REQUIRED','a visitor is sent to sign in');
select is(pg_temp.after(q,'select pg_temp.said(''select pg_temp.comments(4)'')'),e,n) from (values('update public.moderator_grants set revoked_at=clock_timestamp()','42501 FEED_NOT_FOUND','whoever was a moderator gets nothing'),('select pg_temp.old_age(4)','42501 PEOPLE_AGE_NEEDED','one with an old age answer confirms it first'),
 ('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) select ''member_profile'',pg_temp.member(4),1,''suspend'',''spam'',''x'',1,pg_temp.actor(5),pg_temp.member(5),pg_temp.actor(4)','42501 FEED_NOT_FOUND','one who is suspended gets nothing')) v(q,e,n);
select is(pg_temp.after('select pg_temp.old_age(2)','select pg_temp.said(''select pg_temp.comments(2)'')'),'42501 PEOPLE_AGE_NEEDED','so does a member, as everywhere');
select is(pg_temp.said(format('select pg_temp.as_user(4),public.read_person_comments(%s)',a)),'22023 FEED_REQUEST_INVALID',n) from (values('null,null','without an id'),('pg_temp.member(1),''x''','with a wrong place')) v(a,n);
select is(pg_temp.after(format('select pg_temp.block(%s,%s)',a,b),'select pg_temp.texts(pg_temp.comments(4))'),t,n) from (values(1,4,'none','a block between the two empties it'),(4,1,'none','whoever made it'),
 (5,1,'c estate, c own','one between her and who wrote the post takes what is below that post'),(4,5,'c estate, c own','so does one between the moderator and that person')) v(a,b,t,n);
select is(pg_temp.after('update public.posts set deleted_at=now(),text=null where post_id=pg_temp.id(''ben'');select pg_temp.hide(''comment'',''c last'')','select pg_temp.texts(pg_temp.comments(4))'),'c estate, c ben, c own','below a deleted post they stay, also when a newer one there is hidden');
select is(pg_temp.after('select pg_temp.mute(4,1)','select pg_temp.texts(pg_temp.comments(4))'),'c last, c estate, c ben, c own','a mute changes nothing');
select is(pg_temp.after('select pg_temp.as_user(1),public.set_member_consent(pg_temp.key(),false,''membership-test-1'')','select pg_temp.texts(pg_temp.comments(4))'),'none','a withdrawn consent empties it');
insert into public.comments(comment_id,post_id,author_member_id,text,written_at) select pg_temp.key(),pg_temp.id(case when n%4=0 then 'ben followers' else 'ben' end),pg_temp.member(3),'many',pg_temp.minute(30+n%2) from generate_series(1,160) n;
select is(pg_temp.pages('select pg_temp.comments(4,3,$1)'),'50 50 20, 120','fifty a page, each once, without those below a post that stays closed');

-- A comment that isn't shown has no id. Ben blocks olga, and fay had answered her.
select pg_temp.comment('fay answers',40,'ben',3,'c last');
create function pg_temp.below(who integer,p_post text,p_after uuid default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return case when who is null then public.public_comments(pg_temp.id(p_post),p_after::text) else public.read_comments(pg_temp.id(p_post),p_after::text) end;end $$;
delete from public.member_mutes;
delete from public.comments where text='many';
create function pg_temp.lines(who integer,p_post text default 'ben') returns text language sql as $$
 select string_agg(coalesce(r->>'text',r->>'state')||case when r->>'replyTo' is null then '' when r->>'replyTo'=pg_temp.id('c last')::text then ' to her' when exists(select 1 from jsonb_array_elements(j#>'{body,rows}') g where g->>'commentId'=r->>'replyTo') then ' to a row' else ' to nothing' end,', ' order by o)
  from (select pg_temp.below(who,p_post) j) b,jsonb_array_elements(j#>'{body,rows}') with ordinality x(r,o) $$;
select is(pg_temp.lines(i),'c ben, c last, max says, fay answers to her','while it is open '||n||' reads it with its own id') from (values(2,'max'),(null,'a visitor')) v(i,n);
select pg_temp.block(5,1);
select is(pg_temp.lines(i),'gone, max says, fay answers to a row','then '||n||' finds a row that is gone, and the answer points at it') from (values(2,'max'),(null,'a visitor')) v(i,n);
create function pg_temp.gone(who integer) returns uuid language sql as $$ select (r->>'commentId')::uuid from jsonb_array_elements(pg_temp.below(who,'ben')#>'{body,rows}') r where r->>'state'='gone' $$;
select is(pg_temp.gone(2)=pg_temp.id('c last'),false,'not with the real id');
select is(pg_temp.gone(2),pg_temp.gone(null),'the same one for everybody, at every read');
select ok(pg_temp.gone(2)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$','it looks like any id');
select is(position(pg_temp.id('c last')::text in pg_temp.below(2,'ben')::text),0,'the real one stands nowhere in the answer');
create function pg_temp.report(who integer,p_kind text,p_item uuid) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(),p_kind,p_item,'spam',null)->>'outcome';exception when others then return sqlerrm;end $$;
select is(pg_temp.report(2,'comment',pg_temp.gone(2)),'SAFETY_NOT_FOUND','it can''t be reported');
select is(pg_temp.said(format('select pg_temp.as_user(2),public.add_comment(pg_temp.key(),jsonb_build_object(''kind'',''add_comment'',''postId'',pg_temp.id(''ben''),''replyTo'',%L::uuid,''text'',''x''))',pg_temp.gone(2))),'42501 FEED_NOT_FOUND','nor answered');
select is(pg_temp.report(2,'comment',pg_temp.id('c last')),'done','whoever saw it before still reports it by its own id');
select is(pg_temp.after('delete from public.member_blocks','select pg_temp.lines(2)'),'c ben, c last, max says, fay answers to her','once the block is gone it is back with its own');
-- 48 more below, so that the first page ends on the row that is gone.
insert into public.comments(comment_id,post_id,author_member_id,text,written_at) select pg_temp.key(),pg_temp.id('ben'),pg_temp.member(3),'before',pg_temp.minute(-n) from generate_series(1,49) n;
select is(pg_temp.below(2,'ben')#>>'{body,next}',pg_temp.gone(2)::text,'when a page ends on that row, the place for the next page is its stand-in too') from (select 1) o where (pg_temp.below(2,'ben')#>>'{body,rows,49,state}')='gone';
select is(pg_temp.below(2,'ben')#>>'{body,rows,49,state}','gone','and this page does end on it');
select is(pg_temp.texts(pg_temp.below(2,'ben',pg_temp.gone(2))),'max says, fay answers','the next page goes on from there');
select is(pg_temp.texts(pg_temp.below(2,'ben',pg_temp.id('c last'))),'max says, fay answers','also from its own id, for whoever read the page before the block');
select is(pg_temp.after('delete from public.member_blocks',format('select pg_temp.texts(pg_temp.below(2,''ben'',%L))',pg_temp.gone(2))),'max says, fay answers','and from the stand-in when the block went meanwhile');
select is(pg_temp.said('select pg_temp.below(2,''ben'',pg_temp.key())'),'22023 FEED_REQUEST_INVALID','a place that is nowhere stays refused');

-- What a moderator reports counts for itself.
insert into public.posts(post_id,author_member_id,audience,text,posted_at) select ('f2423000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,pg_temp.member(5),'everyone','bad',pg_temp.minute(100) from generate_series(1,130) n;
create function pg_temp.sweep(who integer,p_most integer) returns text language sql as $$
 select string_agg(t.said||' '||t.times,', ' order by t.said collate "C" desc) from (select o.said,count(*) times from (select pg_temp.report(who,'post',('f2423000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid) said from generate_series(1,p_most) n) o group by o.said) t $$;
select is(pg_temp.sweep(2,21),'done 19, SAFETY_SLOW_DOWN 2','a member reports twenty times an hour');
select is(pg_temp.after('select null','select pg_temp.sweep(4,125)'),'done 120, SAFETY_SLOW_DOWN 5','a moderator 120 times');
select is(pg_temp.after('select pg_temp.sweep(4,25);update public.moderator_grants set revoked_at=clock_timestamp()','select pg_temp.sweep(4,50)'),'unchanged 25, done 20, SAFETY_SLOW_DOWN 5','and twenty again once they are none');
select is((select string_agg(u.action||' '||u.times,', ' order by u.action) from (select u.action,count(*) times from member_internal.allowance_uses u where u.actor_id=pg_temp.actor(2) group by u.action) u where u.action in ('report','moderate')),'report 20','a member''s count as before');

-- Who may call what.
select is((select string_agg(f||' '||r,', ' order by f,r) from unnest(array['public.read_person_comments(uuid,text)','public.read_feed(jsonb)','public.public_feed(jsonb)','member_internal.stand_in(uuid)','member_internal.comments_answer(public.member_profiles,uuid,text)']) f,unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,f,'execute')),
 'public.public_feed(jsonb) service_role, public.read_feed(jsonb) authenticated, public.read_person_comments(uuid,text) authenticated','a list of comments is for an account, and the rest is as before');
select * from finish();
