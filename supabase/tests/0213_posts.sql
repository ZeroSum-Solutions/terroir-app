-- 0213: posts. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows of s_matrix are read by src/test/contracts/pilot-post-matrix.test.ts too, which holds them against
-- `canSee` and `canReport`: so the database and the rules in the port can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
delete from public.comments;
delete from public.post_items;
delete from public.posts;

-- 1 ana writes, 2 max is a member, 3 fay follows her, 4 ben is blocked by her, 5 cleo blocked her, 6 ada has an old age answer,
-- 7 mia moderates, 8 dan is a second writer, 9 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2131000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2132000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select ('f2133000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.command(p_text text,p_audience text,p_more jsonb default '{}') returns jsonb language sql as $$
 select jsonb_build_object('kind','create_post','asPage',null,'audience',p_audience,'text',p_text,'wines','[]'::jsonb,'photos',null)||p_more $$;
create function pg_temp.with_photo(n integer) returns jsonb language sql as $$
 select jsonb_build_object('photos',jsonb_build_object('shown','[]'::jsonb,'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(n),'description','A glass')))) $$;
create function pg_temp.write(who integer,k integer,p_command jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.create_post(pg_temp.key(k),p_command);end $$;
create function pg_temp.del(who integer,k integer,p_post uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.delete_post(pg_temp.key(k),jsonb_build_object('kind','delete_post','postId',p_post));end $$;
create function pg_temp.opened(who integer,p_post uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_post(p_post)#>'{body,post}';end $$;
create function pg_temp.latest(who integer,p_after text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.read_feed(jsonb_strip_nulls(jsonb_build_object('view','latest','after',p_after)))->'body';end $$;
create function pg_temp.report(who integer,k integer,p_post uuid) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'post',p_post,'spam',null)->>'outcome';end $$;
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

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,8) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0213-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,9) i;
insert into s_member select i,pg_temp.join_as(i::integer,i::integer,h),null from unnest(array['ana_0213','max_0213','fay_0213','ben_0213','cleo_0213','ada_0213','mia_0213','dan_0213']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.actors(auth_user_id) values(pg_temp.account(9)) on conflict do nothing;
insert into s_member select 9,null,a.id from public.actors a where a.auth_user_id=pg_temp.account(9);
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7));
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(3),pg_temp.member(1),'yes'),(pg_temp.member(2),pg_temp.member(1),'requested');
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(4));
select pg_temp.as_user(5);select public.set_member_contact(pg_temp.key(21),'block',pg_temp.member(1));
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(6),'age-0','US','local-synthetic');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(n),pg_temp.actor(case when n=9 then 2 else 1 end),pg_temp.key(1000+n),repeat('a',64),9,'took_it','media-rights-test-1',now(),repeat('b',64),9,640,480 from generate_series(1,9) n;

-- Off until somebody turns it on.
select is((select is_on from public.surface_switches where kind='post'),false,'posts land switched off');
select is(pg_temp.said($$select pg_temp.write(1,30,pg_temp.command('Hello','everyone'))$$),'42501 SAFETY_NOT_OPEN','so a direct call is refused');
select is((select count(*)::integer from public.posts),0,'and nothing is saved');
update public.surface_switches set is_on=true where kind='post';

-- Rights.
select is((select string_agg(r||':'||p,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p where has_table_privilege(r,'public.posts',p)),null,'nobody reads or writes the table');
select is((select relrowsecurity from pg_class where oid='public.posts'::regclass),true,'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('create_post','delete_post','read_feed','read_post') and has_function_privilege(r,p.oid,'execute')),'authenticated create_post, authenticated delete_post, authenticated read_feed, authenticated read_post','one role for each function');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');
select is((select hourly from public.write_allowances where action='post'),30,'thirty an hour');

-- Writing.
create temporary table s_post(what text primary key,id uuid);
create function pg_temp.post(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_post p where p.what=p_what $$;
create temporary table s_first as select pg_temp.write(1,40,pg_temp.command(E'A long evening.\nTwo bottles.','everyone',pg_temp.with_photo(1))) j;
insert into s_post select 'everyone',(j->>'postId')::uuid from s_first;
select is((select j-'postId' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(40),'replayed',false,'kind','create_post','postVersion',1),'the whole receipt');
select is(pg_temp.write(1,40,pg_temp.command(E'A long evening.\nTwo bottles.','everyone',pg_temp.with_photo(1))),(select j||'{"replayed":true}' from s_first),'the same key answers the same');
select is((select count(*)::integer from public.posts),1,'and writes nothing twice');
select is(pg_temp.said($$select pg_temp.write(1,40,pg_temp.command('Other','everyone'))$$),'23505 FEED_KEY_CONFLICT','another command under it is refused');
select is((select count(*)::integer from member_internal.requests r where r.kind='create_post' and r.actor_id in (select m.actor from pg_temp.s_member m) and to_jsonb(r)::text like '%evening%'),0,'no stored answer holds the words');
insert into s_post select a,(pg_temp.write(1,40+n::integer,pg_temp.command('For '||a,a,pg_temp.with_photo(n::integer+1)))->>'postId')::uuid from unnest(array['members','followers','only_me']) with ordinality x(a,n);
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command(null,'everyone'))$$),'PT422 FEED_POST_EMPTY','neither words nor a photo');
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command(null,'everyone','{"photos":{"photos":[],"shown":[]}}'))$$),'PT422 FEED_POST_EMPTY','an empty list of photos is none');
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command('Mine','everyone','{"wines":[{"wineId":"f2134000-0000-4000-8000-000000000001","editionId":null}]}'))$$),'PT409 FEED_WINE_NOT_FOUND','a post with a wine that isn''t there is not saved without it');
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command('Ours','everyone','{"asPage":"f2134000-0000-4000-8000-000000000001"}'))$$),'42501 FEED_NOT_FOUND','a page that isn''t there writes none');
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command('Not mine','everyone',pg_temp.with_photo(9)))$$),'42501 MEDIA_NOT_FOUND','somebody else''s photo');
select is(pg_temp.said($$select pg_temp.write(1,50,pg_temp.command('Not there','everyone',pg_temp.with_photo(99)))$$),'42501 MEDIA_NOT_FOUND','reads like one that is not there');
select is(pg_temp.said(format('select pg_temp.write(1,51,%L)',c)),'22023 FEED_REQUEST_INVALID',w) from (values
 (pg_temp.command('x','friends'),'an audience there is not'),(pg_temp.command('x','everyone')-'audience','no audience: nothing fills it in'),(pg_temp.command('x',null),'a null one'),
 (pg_temp.command('  ','everyone'),'only spaces'),(pg_temp.command(repeat('x',5001),'everyone'),'too long'),(pg_temp.command('a'||chr(7),'everyone'),'a control character'),
 (pg_temp.command('x','everyone','{"text":5}'),'a number for words'),(pg_temp.command('x','everyone','{"more":1}'),'one field too many'),(pg_temp.command('x','everyone','{"wines":null}'),'no list of wines'),
 (pg_temp.command('x','everyone','{"photos":[]}'),'photos in another shape'),(pg_temp.command('x','everyone','{"photos":{"photos":[],"shown":["f2134000-0000-4000-8000-000000000001"]}}'),'a photo that a new post showed before'),(pg_temp.command('x','only_me','{"asPage":"f2134000-0000-4000-8000-000000000001"}'),'a page for only me'),
 (pg_temp.command('x','everyone','{"photos":{"photos":[]}}'),'photos without what was shown'),(pg_temp.command('x','everyone','{"photos":{"shown":[]}}'),'and without photos'),
 (pg_temp.command(null,'everyone','{"photos":{"photos":[],"shown":[],"more":1}}'),'one part too many'),(pg_temp.command('x','everyone','{"photos":{"photos":[{"mediaId":"x","description":null}],"shown":[]}}'),'a photo with no id'),
 (pg_temp.command('x','everyone','{"kind":"delete_post"}'),'another kind'),('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said($$select public.create_post(null,pg_temp.command('x','everyone'))$$),'22023 FEED_REQUEST_INVALID','no key');
select is(pg_temp.said($$select pg_temp.write(9,52,pg_temp.command('x','everyone'))$$),'42501 PEOPLE_NOT_JOINED','whoever has not joined');
select is(pg_temp.said($$select pg_temp.write(6,52,pg_temp.command('x','everyone'))$$),'42501 PEOPLE_AGE_NEEDED','an old age answer');
select is(pg_temp.said($$select pg_temp.write(null,52,pg_temp.command('x','everyone'))$$),'42501 SETUP_AUTH_REQUIRED','nobody');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(53),false,'membership-test-1')$$,$$select pg_temp.said('select pg_temp.write(1,52,pg_temp.command(''x'',''everyone''))')$$),'42501 PEOPLE_CONSENT_NEEDED','consent withdrawn');
select is(pg_temp.after($$insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(8),'post' from generate_series(1,30)$$,$$select pg_temp.said('select pg_temp.write(8,52,pg_temp.command(''x'',''everyone''))')$$),'54000 SAFETY_SLOW_DOWN','thirty in this hour');

-- Who sees what. Readers by posts of ana's to everyone, members, followers and only me: y or n. `reports` looks past what she can cause.
create temporary table s_matrix(reader text,state text,sees text,reports text,primary key(reader,state));
insert into s_matrix values
 -- matrix
 ('own','plain','yyyy','nnnn'),
 ('own','hidden','nnnn','nnnn'),
 ('own','deleted','nnnn','nnnn'),
 ('own','withdrawn','yyyy','nnnn'),
 ('own','off','nnnn','nnnn'),
 ('member','plain','yynn','yyyn'),
 ('member','hidden','nnnn','nnnn'),
 ('member','deleted','nnnn','nnnn'),
 ('member','withdrawn','nnnn','yyyn'),
 ('member','off','nnnn','yyyn'),
 ('follower','plain','yyyn','yyyn'),
 ('follower','hidden','nnnn','nnnn'),
 ('follower','deleted','nnnn','nnnn'),
 ('follower','withdrawn','nnnn','yyyn'),
 ('follower','off','nnnn','yyyn'),
 ('blocked','plain','nnnn','yyyn'),
 ('blocked','hidden','nnnn','nnnn'),
 ('blocked','deleted','nnnn','nnnn'),
 ('blocked','withdrawn','nnnn','yyyn'),
 ('blocked','off','nnnn','yyyn'),
 ('blocker','plain','nnnn','yyyn'),
 ('blocker','hidden','nnnn','nnnn'),
 ('blocker','deleted','nnnn','nnnn'),
 ('blocker','withdrawn','nnnn','yyyn'),
 ('blocker','off','nnnn','yyyn'),
 ('old_age','plain','ynnn','nnnn'),
 ('old_age','hidden','nnnn','nnnn'),
 ('old_age','deleted','nnnn','nnnn'),
 ('old_age','withdrawn','nnnn','nnnn'),
 ('old_age','off','nnnn','nnnn'),
 ('not_joined','plain','ynnn','nnnn'),
 ('not_joined','hidden','nnnn','nnnn'),
 ('not_joined','deleted','nnnn','nnnn'),
 ('not_joined','withdrawn','nnnn','nnnn'),
 ('not_joined','off','nnnn','nnnn'),
 ('visitor','plain','ynnn','nnnn'),
 ('visitor','hidden','nnnn','nnnn'),
 ('visitor','deleted','nnnn','nnnn'),
 ('visitor','withdrawn','nnnn','nnnn'),
 ('visitor','off','nnnn','nnnn');
 -- end of matrix
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'own' then 1 when 'member' then 2 when 'follower' then 3 when 'blocked' then 4 when 'blocker' then 5 when 'old_age' then 6 when 'not_joined' then 9 end $$;
create function pg_temp.four(p_reader text,p_report boolean) returns text language plpgsql as $$
declare answer text:='';a text;yes boolean;k integer:=0;
begin
 foreach a in array array['everyone','members','followers','only_me'] loop
  k:=k+1;
  if not p_report then yes:=member_internal.can_see(pg_temp.actor(pg_temp.reader(p_reader)),'post',pg_temp.post(a));
  elsif p_reader='visitor' then yes:=pg_temp.said(format('select pg_temp.report(null,%s,%L)',900+k,pg_temp.post(a)))='ok';
  else yes:=pg_temp.said(format('select pg_temp.report(%s,%s,%L)',pg_temp.reader(p_reader),900+k,pg_temp.post(a)))='ok';end if;
  answer:=answer||case when yes then 'y' else 'n' end;
 end loop;
 return answer;
end $$;
create function pg_temp.state(p text) returns text language sql immutable as $$ select case p when 'plain' then 'select 1'
 when 'hidden' then 'insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) select ''post'',s.id,1,''hide'',''spam'',''x'',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(1) from pg_temp.s_post s'
 when 'deleted' then 'update public.posts set text=null,deleted_at=now()'
 when 'withdrawn' then 'select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(60),false,''membership-test-1'')'
 when 'off' then 'update public.actors set disabled_at=now() where id=pg_temp.actor(1)' end $$;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.four(%L,false)',m.reader)),m.sees,'sees: '||m.reader||', '||m.state) from s_matrix m;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.four(%L,true)',m.reader)),m.reports,'reports: '||m.reader||', '||m.state) from s_matrix m;
-- The photo goes with the post, at every read.
create function pg_temp.photos(p_reader text) returns text language sql as $$ select string_agg(case when member_internal.can_read_media(pg_temp.actor(pg_temp.reader(p_reader)),pg_temp.photo(n)) then 'y' else 'n' end,'' order by n) from generate_series(1,4) n $$;
select is(pg_temp.after(pg_temp.state(m.state),format('select pg_temp.photos(%L)',m.reader)),m.sees,'photos: '||m.reader||', '||m.state) from s_matrix m where m.reader<>'own' and m.state<>'deleted';
-- Lists and the opened post agree with it.
create function pg_temp.listed(who integer) returns text language sql as $$ select coalesce(string_agg(r->>'audience',' ' order by o),'none') from jsonb_array_elements(pg_temp.latest(who)->'rows') with ordinality x(r,o) $$;
select is(pg_temp.listed(who),want,'the list of '||w) from (values(1,'only_me followers members everyone','her own'),(2,'members everyone','a member'),(3,'followers members everyone','a follower'),(4,'none','who is blocked'),(5,'none','who blocked')) v(who,want,w);
select is(pg_temp.said(format('select pg_temp.opened(%s,%L)',who,pg_temp.post(a))),want,w) from (values
 (2,'members','ok','a member opens it'),(2,'followers','42501 FEED_NOT_FOUND','not what is for followers'),(2,'only_me','42501 FEED_NOT_FOUND','nor what is private'),
 (4,'everyone','42501 FEED_NOT_FOUND','blocked reads as missing'),(5,'everyone','42501 FEED_NOT_FOUND','and so does having blocked'),
 (6,'everyone','42501 PEOPLE_AGE_NEEDED','the age comes first'),(6,'only_me','42501 PEOPLE_AGE_NEEDED','also for what can''t be opened'),(9,'everyone','42501 PEOPLE_NOT_JOINED','only for who joined')) v(who,a,want,w);
select is(pg_temp.said('select pg_temp.opened(2,pg_temp.key(999))'),'42501 FEED_NOT_FOUND','a post there is not');
select is(pg_temp.said('select pg_temp.opened(6,pg_temp.key(999))'),'42501 PEOPLE_AGE_NEEDED','an old answer learns nothing about it');
select is(pg_temp.said('select pg_temp.opened(2,null)'),'22023 FEED_REQUEST_INVALID','no post is asked for');
select is(pg_temp.after($$insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic')$$,$$select pg_temp.said('select pg_temp.opened(1,pg_temp.post(''only_me''))')||', '||pg_temp.said('select pg_temp.latest(1)')$$),'ok, 42501 PEOPLE_AGE_NEEDED','one''s own post opens without a current age answer, a list doesn''t');

-- The whole answer.
select is(pg_temp.opened(2,pg_temp.post('everyone')),(select jsonb_build_object('postId',p.post_id,'author',jsonb_build_object('state','member','memberId',pg_temp.member(1),'handle','ana_0213','displayName','Ana_0213'),
 'canChange',false,'canDelete',false,'postVersion',null,'audience','everyone','text',E'A long evening.\nTwo bottles.','photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(1),'width',640,'height',480,'description','A glass')),
 'wines','[]'::jsonb,'postedAt',member_internal.moment(p.posted_at),'changedAt',null,'likes','{"count":0,"mine":false}'::jsonb,'comments',0) from public.posts p where p.post_id=pg_temp.post('everyone')),'what a reader gets');
select is((select concat_ws(' ',j->>'canChange',j->>'canDelete',j->>'postVersion') from pg_temp.opened(1,pg_temp.post('everyone')) j),'true true 1','and what the author gets more');
select is((select j-'body' from (select public.read_post(pg_temp.post('everyone')) j from pg_temp.as_user(2)) x),jsonb_build_object('version',1,'view','post','accountId',pg_temp.account(2)),'made for one account');

-- Lists.
select is(pg_temp.said(format('select public.read_feed(%L)',q)),want,q) from pg_temp.as_user(2),(values('{"view":"following"}','42501 SAFETY_NOT_OPEN'),('{"view":"person","id":"f2134000-0000-4000-8000-000000000001"}','42501 SAFETY_NOT_OPEN'),
 ('{"view":"latest","fromYear":2010}','42501 SAFETY_NOT_OPEN'),('{"view":"no_such"}','22023 FEED_REQUEST_INVALID'),('{"view":"latest","more":1}','22023 FEED_REQUEST_INVALID'),('{"view":"latest","after":5}','22023 FEED_REQUEST_INVALID'),
 ('{"view":"latest","after":"x"}','22023 FEED_REQUEST_INVALID'),('{}','22023 FEED_REQUEST_INVALID'),('[]','22023 FEED_REQUEST_INVALID')) v(q,want);
select is(pg_temp.said('select public.read_feed(null)'),'22023 FEED_REQUEST_INVALID','no question');
select is(pg_temp.after($$select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(61),'mute',pg_temp.member(1))$$,$$select pg_temp.listed(2)||', '||pg_temp.said('select pg_temp.opened(2,pg_temp.post(''members''))')$$),'none, ok','a list leaves out who is muted; the post still opens');
insert into public.posts(author_member_id,audience,text,posted_at) select pg_temp.member(8),'members','Dan '||n,now()-interval '1 day'-(n/2)*interval '1 minute' from generate_series(1,43) n;
create temporary table s_page as with recursive p(n,j) as (select 1,pg_temp.latest(2) union all select n+1,pg_temp.latest(2,j->>'next') from p where j->>'next' is not null) select * from p;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n) from s_page),'20 20 5','twenty a page, and the last one says that it is the last');
select is((select count(distinct r->>'postId')::integer from s_page,jsonb_array_elements(j->'rows') r),45,'each post once, also those of one moment');
select is((select array_agg((r->>'postId')::uuid order by n,o) from s_page,jsonb_array_elements(j->'rows') with ordinality x(r,o)),(select array_agg(p.post_id order by p.posted_at desc,p.post_id desc) from public.posts p where p.audience in ('everyone','members')),'newest first');
delete from public.posts where author_member_id=pg_temp.member(8);

-- A report, a hide and a restore.
select is(pg_temp.said($$select pg_temp.report(1,70,pg_temp.post('everyone'))$$),'22023 SAFETY_SELF','nobody reports their own');
select is(pg_temp.report(4,71,pg_temp.post('everyone')),'done','who is blocked still reports it');
select is((select item_text||' / '||array_to_string(photo_ids,' ') from public.content_reports where kind='post' and item_id=pg_temp.post('everyone')),E'A long evening.\nTwo bottles. / '||pg_temp.photo(1),'the report keeps the words and names the photo');
select is(pg_temp.after($$select pg_temp.write(1,72,pg_temp.command(null,'everyone',pg_temp.with_photo(5)))$$,$$select pg_temp.report(2,73,(select p.post_id from public.posts p where p.text is null))$$),'done','a post without words can be reported');
create function pg_temp.decide(k integer,p_action text) returns text language plpgsql as $$
begin perform pg_temp.as_user(7);
 return (select public.decide_case(pg_temp.key(k),'post',pg_temp.post('everyone'),p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts('post',pg_temp.post('everyone')) c);end $$;
select is(pg_temp.decide(74,'hide'),'hide','a moderator hides it');
select is(pg_temp.said(format('select pg_temp.opened(%s,pg_temp.post(''everyone''))',i)),'42501 FEED_NOT_FOUND','hidden from '||i) from unnest(array[1,2,3]) i;
select is(member_internal.can_read_media(pg_temp.actor(2),pg_temp.photo(1)),false,'its photo is closed to readers');
select is(pg_temp.after($$select pg_temp.del(1,75,pg_temp.post('everyone'))$$,$$select (p.text is null and p.deleted_at is not null)::text from public.posts p where p.post_id=pg_temp.post('everyone')$$),'true','its author can still delete it');
select is(pg_temp.decide(76,'restore'),'restore','and it comes back');
select is(pg_temp.said($$select pg_temp.opened(2,pg_temp.post('everyone'))$$),'ok','to its readers');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(1));
select is(member_internal.is_party(pg_temp.actor(1),'post',pg_temp.post('everyone'))||' '||member_internal.is_party(pg_temp.actor(7),'post',pg_temp.post('everyone')),'true false','its author does not judge it');

-- Deleting. Never refused for a switch, an age answer or consent.
select is(pg_temp.said(format('select pg_temp.del(%s,80,%L)',i,p)),'42501 FEED_NOT_FOUND',w) from (values(2,pg_temp.post('everyone'),'not somebody else''s'),(1,pg_temp.key(999),'nor one that is not there')) v(i,p,w);
select is(pg_temp.said(format('select public.delete_post(pg_temp.key(81),%L)',c)),'22023 FEED_REQUEST_INVALID','deleting: '||coalesce(c,'nothing')) from (values('{"kind":"delete_post"}'),('{"kind":"delete_post","postId":null}'),('{"kind":"delete_post","postId":"x"}'),
 ('{"kind":"delete_post","postId":"f2134000-0000-4000-8000-000000000001","more":1}'),('{"kind":"create_post","postId":"f2134000-0000-4000-8000-000000000001"}'),(null)) v(c);
update public.surface_switches set is_on=false where kind='post';
select public.set_member_consent(pg_temp.key(82),false,'membership-test-1') from pg_temp.as_user(1);
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic');
create temporary table s_gone as select pg_temp.del(1,83,pg_temp.post('members')) j;
select is((select j from s_gone),jsonb_build_object('version',1,'operationKey',pg_temp.key(83),'replayed',false,'kind','delete_post','postId',pg_temp.post('members')),'the whole receipt');
select is(pg_temp.del(1,83,pg_temp.post('members')),(select j||'{"replayed":true}' from s_gone),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.del(1,84,pg_temp.post('members'))$$),'42501 FEED_NOT_FOUND','a second time under another key finds nothing');
select is((select concat_ws(' ',coalesce(p.text,'-'),p.audience,p.author_member_id=pg_temp.member(1),(select count(*) from public.member_media_uses u where u.kind='post' and u.item_id=p.post_id)) from public.posts p where p.post_id=pg_temp.post('members')),'- members t 0','the row stays with its author, audience and time; words and photos go');
select is((select deleted_at is not null from public.member_media where media_id=pg_temp.photo(2)),true,'a photo that nothing else uses is deleted');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-1','US','local-synthetic');
select public.set_member_consent(pg_temp.key(85),true,'membership-test-1') from pg_temp.as_user(1);
update public.surface_switches set is_on=true where kind='post';
select is(pg_temp.said(format('select pg_temp.opened(%s,pg_temp.post(''members''))',i)),'42501 FEED_NOT_FOUND','deleted for '||i) from unnest(array[1,2]) i;

-- A profile that closes, by whichever path, takes its posts along.
select is(pg_temp.after(q,$$select (select count(*) from public.posts p where p.author_member_id=pg_temp.member(1) and (p.deleted_at is null or p.text is not null))||' '||(select count(*) from public.member_media_uses u where u.kind='post' and u.item_id in (select s.id from pg_temp.s_post s))
 ||' '||(select count(*) from public.posts p where p.author_member_id=pg_temp.member(1))$$),'0 0 4',w) from (values
 ('select pg_temp.as_user(1);select public.close_membership(pg_temp.key(90))','leaving deletes all of them'),('update auth.users set deleted_at=now() where id=pg_temp.account(1)','so does an account that is deleted')) v(q,w);
select is(pg_temp.after($$update public.actors set disabled_at=now() where id=pg_temp.actor(1)$$,$$select count(*)::text from public.posts p where p.author_member_id=pg_temp.member(1) and p.deleted_at is null$$),'3','one that is turned off keeps them, closed to everyone');

-- Order of the locks and checks, which one session can't show.
select is((select p.prosrc ~ 'writer_profile.*replay.*closed_at is null for share.*assert_can_act.*SAFETY_NOT_OPEN.*insert into public.posts.*attach_media' from pg_proc p where p.oid='public.create_post(uuid,jsonb)'::regprocedure),true,'a post is written while its profile is held open');
select is((select p.prosrc ~ 'writer_profile.*replay.*assert_may_delete.*lock_item..post.*assert_may_delete.*detach_media.*deleted_at is null' from pg_proc p where p.oid='public.delete_post(uuid,jsonb)'::regprocedure),true,'whose it is comes before the wait');

select is((select p.prosrc ~ 'replay.*report_refusal.*lock_case.*report_refusal.*item_facts' from pg_proc p where p.oid='public.report_content(uuid,text,uuid,text,text)'::regprocedure),true,'a report asks before it waits, and again after');
select is((select p.prosrc ~ 'replay.*review_refusal.*lock_case.*safety_person.*review_refusal.*case_facts' from pg_proc p where p.oid='public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer)'::regprocedure),true,'and so does a decision');
select is((select p.prosrc ~ 'case_facts.*lock_pair.*lock_item' from pg_proc p where p.oid='member_internal.lock_case(uuid,text,uuid)'::regprocedure),true,'the writer before the item');
select is((select p.prosrc ~ 'profile.*for no key update.*safety_person.*assert_standing.*w.is_on for share.*use_allowance' from pg_proc p where p.oid='member_internal.assert_can_act(uuid,text,text)'::regprocedure),true,'whoever writes holds the switch and their standing');

-- Going down stops while a post is there. Word for word the check of the down file.
set local session_replication_role=replica;
create temporary table s_kept as select * from public.content_reports where kind='post';
select is((select count(*)>0 from s_kept k where k.author_actor_id in (select m.actor from pg_temp.s_member m)),true,'a report of a post is there to put back');
delete from public.content_reports where kind='post';
create temporary table s_aside as select * from public.posts where deleted_at is not null;
delete from public.posts where deleted_at is not null;
select is((select count(*)>0 from s_aside)||' '||(select count(*)>0 from public.posts),'true true','deleted posts are set aside, and others are left');
select throws_ok($down$do $$begin
 if exists(select 1 from public.posts) or exists(select 1 from public.content_reports where kind='post') then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','POSTS_DOWN_REQUIRES_NO_ROWS','only a post that is there');
delete from public.posts;
insert into public.posts select * from s_aside;
select is((select count(*)>0 from public.posts),true,'a deleted one is left');
select throws_ok($down$do $$begin
 if exists(select 1 from public.posts) or exists(select 1 from public.content_reports where kind='post') then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','POSTS_DOWN_REQUIRES_NO_ROWS','only a deleted one');
delete from public.posts;
insert into public.content_reports overriding system value select * from s_kept;
select throws_ok($down$do $$begin
 if exists(select 1 from public.posts) or exists(select 1 from public.content_reports where kind='post') then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','POSTS_DOWN_REQUIRES_NO_ROWS','only a report of one');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('create_post','delete_post') and r.actor_id in (select m.actor from pg_temp.s_member m)),2,'an answer of each kind is there');
delete from member_internal.requests where kind in ('create_post','delete_post');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('create_post','delete_post')),0,'and none after the down file');
select * from finish();
