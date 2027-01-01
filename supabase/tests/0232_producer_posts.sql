-- 0232: posts by a producer's page. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows between "acts" and "end of acts", and those between "parts" and "end of parts", are read by
-- src/test/contracts/pilot-page-post-matrix.test.ts too, which holds them against the rules of the producers' port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
set local session_replication_role=replica;delete from public.post_items;delete from public.producer_history where item_id is not null;delete from public.posts where page_id is not null;update public.posts set audience='only_me' where audience<>'only_me';delete from public.notices;set local session_replication_role=origin;

-- 1 mia manages the page, 2 wes writes for it, 3 ben is blocked by wes, 4 ada has an old age answer, 5 eve is anybody, 6 ned moderates, 7 has not joined,
-- 8 tom writes for it too, 9 pat moderates and is blocked by wes, 10 kim moderates and once claimed the page, 11 lou manages another page, 12 sue manages
-- the page and is suspended, 13 rob, 14 ivy and 15 max meet nobody before the locks are looked at.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2321000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2322000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary sequence s_key start 1000;
create function pg_temp.key() returns uuid language sql as $$ select pg_temp.key(nextval('pg_temp.s_key')::integer) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.contact(who integer,p_kind text,whom integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(),p_kind,pg_temp.member(whom));end $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- The same, and nothing of it stays.
create function pg_temp.tried(q text) returns text language plpgsql as $$ begin execute q;raise exception using errcode='P0001',message='ok';exception when others then return case when sqlerrm='ok' then 'ok' else sqlstate||' '||sqlerrm end;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text,p_number integer default 1) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  values(p_kind,p_item,p_number,p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,15) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0232-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,15) i;
insert into s_member select i,pg_temp.join_as(i::integer,i::integer,h||'_0232'),null from unnest(array['mia','wes','ben','ada','eve','ned',null,'tom','pat','kim','lou','sue','rob','ivy','max']) with ordinality v(h,i) where i<>7;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) select pg_temp.actor(i) from unnest(array[6,9,10]) i;
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
update public.surface_switches set is_on=true where kind in ('post','comment','producer_page');
update public.write_allowances set hourly=10000 where action in ('post','comment','report');
select pg_temp.contact(2,'block',3),pg_temp.contact(2,'block',9);
select pg_temp.moderate('member_profile',pg_temp.member(12),'suspend');

-- The page `estate`, and `rival` of somebody else. A claim has the id of its page with another first digit.
create function pg_temp.page(n text) returns uuid language sql immutable as $$ select ('e2320000-0000-4000-8000-'||lpad(case n when 'estate' then '1' when 'rival' then '2' when 'quiet' then '3' else '9' end,12,'0'))::uuid $$;
create function pg_temp.team(n text) returns uuid language sql immutable as $$ select ('c'||substr(pg_temp.page(n)::text,2))::uuid $$;
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.page(n),initcap(n)||' 0232','FR',pg_temp.member(5) from unnest(array['estate','rival','quiet']) n;
insert into public.producer_saves(page_id,part,value,saved_by) select page_id,'name',name,added_by from public.producer_pages where name like '% 0232';
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.team('estate'),pg_temp.page('estate'),pg_temp.member(1),'x','accepted'),
 (pg_temp.team('rival'),pg_temp.page('rival'),pg_temp.member(11),'x','accepted'),(pg_temp.team('quiet'),pg_temp.page('quiet'),pg_temp.member(13),'x','accepted'),(gen_random_uuid(),pg_temp.page('estate'),pg_temp.member(10),'x','declined');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('estate'),pg_temp.member(1),'manager'),(pg_temp.team('estate'),pg_temp.member(2),'writer'),(pg_temp.team('estate'),pg_temp.member(8),'writer'),
 (pg_temp.team('estate'),pg_temp.member(12),'manager'),(pg_temp.team('rival'),pg_temp.member(11),'manager'),(pg_temp.team('quiet'),pg_temp.member(13),'manager'),(pg_temp.team('quiet'),pg_temp.member(14),'writer');
-- Whoever is taken off the team, as the page's own command does it, and a team that ends.
create function pg_temp.off(i integer,p_act text default 'removed') returns void language sql as $$ select member_internal.end_page_place(pg_temp.page('estate'),pg_temp.member(i),p_act,pg_temp.member(1)) $$;
create function pg_temp.over(p_state text) returns void language sql as $$ select member_internal.end_page_team(pg_temp.team('estate'),p_state) $$;
insert into public.wine_pages(wine_id,added_by,producer,name,style) values(pg_temp.key(900),pg_temp.member(5),'Estate 0232','Hill','red');

create function pg_temp.command(p_text text,p_page text,p_audience text default 'everyone',p_more jsonb default '{}') returns jsonb language sql as $$
 select jsonb_build_object('kind','create_post','asPage',pg_temp.page(p_page),'audience',p_audience,'text',p_text,'wines',jsonb_build_array(jsonb_build_object('wineId',pg_temp.key(900),'editionId',null)),'photos',null)||p_more $$;
create function pg_temp.write(who integer,p jsonb,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.create_post(k,p);end $$;
create temporary table s_post(name text primary key,id uuid);
create function pg_temp.p(n text) returns uuid language sql as $$ select x.id from pg_temp.s_post x where x.name=n $$;
create function pg_temp.post(who integer,n text,p_page text,p_audience text default 'everyone') returns void language sql as $$ insert into pg_temp.s_post select n,(pg_temp.write(who,pg_temp.command(n,p_page,p_audience))->>'postId')::uuid $$;
create function pg_temp.del(who integer,n text,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.delete_post(k,jsonb_build_object('kind','delete_post','postId',pg_temp.p(n)));end $$;
create function pg_temp.widen(who integer,n text,p_audience text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);
 return public.change_audience(pg_temp.key(),jsonb_build_object('kind','change_audience','postId',pg_temp.p(n),'expectedVersion',1,'audience',p_audience));end $$;
create function pg_temp.say(who integer,n text,p_text text,p_to uuid default null) returns uuid language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (public.add_comment(pg_temp.key(),jsonb_build_object('kind','add_comment','postId',pg_temp.p(n),'replyTo',p_to,'text',p_text))->>'commentId')::uuid;end $$;
create function pg_temp.report(who integer,p_kind text,p_item uuid) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(),p_kind,p_item,'spam',null)->>'outcome';end $$;
create function pg_temp.decide(who integer,p_kind text,p_item uuid,p_action text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select public.decide_case(pg_temp.key(),p_kind,p_item,p_action,case when p_action in ('hide','suspend','warn') then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts(p_kind,p_item) c);end $$;
-- Each reader, and null for a visitor.
create function pg_temp.feed(who integer,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_feed(q) else public.read_feed(q) end;end $$;
create function pg_temp.opened(who integer,n text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_post(pg_temp.p(n)) else public.read_post(pg_temp.p(n)) end;end $$;
create function pg_temp.talk(who integer,n text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when who is null then public.public_comments(pg_temp.p(n),null) else public.read_comments(pg_temp.p(n),null) end;end $$;
create function pg_temp.q(p_page text,p_after text default null) returns jsonb language sql as $$ select jsonb_strip_nulls(jsonb_build_object('view','producer','id',pg_temp.page(p_page),'after',p_after)) $$;
create function pg_temp.lists() returns setof jsonb language sql as $$ select '{"view":"latest"}'::jsonb union all select pg_temp.q('estate') union all select jsonb_build_object('view','wine','id',pg_temp.key(900)) $$;
-- Where somebody finds a post: y or n for the newest posts, the page's, those with the wine, and by its id.
create function pg_temp.holds(who integer,q jsonb,n text) returns boolean language plpgsql as $$ begin return exists(select 1 from jsonb_array_elements(pg_temp.feed(who,q)#>'{body,rows}') r where r->>'postId'=pg_temp.p(n)::text);exception when insufficient_privilege then return false;end $$;
create function pg_temp.opens(who integer,n text) returns boolean language plpgsql as $$ begin return pg_temp.opened(who,n)#>>'{body,state}'='shown';exception when insufficient_privilege then return false;end $$;
create function pg_temp.finds(who integer,n text) returns text language sql as $$ select (select string_agg(case when pg_temp.holds(who,q,n) then 'y' else 'n' end,'' order by o) from pg_temp.lists() with ordinality l(q,o))||case when pg_temp.opens(who,n) then 'y' else 'n' end $$;
create function pg_temp.grid(n text) returns text language sql as $$ select string_agg(coalesce(m.i::text,'-')||':'||pg_temp.finds(m.i,n),' ' order by m.o) from unnest(array[1,2,8,12,3,5,4,null]) with ordinality m(i,o) $$;
-- All that somebody can read here, to the letter.
create function pg_temp.letter(who integer) returns text language sql as $$ select string_agg(pg_temp.feed(who,q)::text,E'\n' order by o) from pg_temp.lists() with ordinality l(q,o) $$;
create function pg_temp.letters(variadic n text[]) returns text language sql as $$ select string_agg(coalesce(who::text,'-')||pg_temp.letter(who)||(select string_agg(pg_temp.opened(who,x)::text||pg_temp.talk(who,x)::text,E'\n') from unnest(n) x),E'\n' order by o) from unnest(array[1,3,5,8,null]) with ordinality l(who,o) $$;

-- Who may call what.
create temporary table s_inner as select p.oid,p.proname,p.proconfig,p.prosecdef,p.provolatile from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proname in ('page_act_refusal','assert_page_act','page_shows','note_page_act','post_part','assert_may_delete',
 'post_opens','writer_opens','end_posts','feed_query_ok','first_shown','feed_rows','feed_view','post_view','item_facts_but_pages','is_party','review_refusal','lock_case','report_outcome');
select is((select count(*)::integer from s_inner),19,'all the inner ones are looked at');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'nobody calls them');
select is((select string_agg(proname,' ') from s_inner where not (prosecdef or proname='feed_query_ok') or proconfig is distinct from array['search_path=""']),null,'each as its owner, and with no path');
select is((select string_agg(proname,' ' order by proname) from s_inner where provolatile='v'),'assert_page_act end_posts lock_case note_page_act','the others only read');
select is((select string_agg(p.proname||':'||r,' ' order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('create_post','delete_post','change_audience','read_post','add_comment','read_producers') and has_function_privilege(r,p.oid,'execute')),
 'add_comment:authenticated change_audience:authenticated create_post:authenticated delete_post:authenticated read_post:authenticated read_producers:authenticated','and the commands stay with members');

-- Writing.
select pg_temp.post(2,'open','estate'),pg_temp.post(2,'inner','estate','members'),pg_temp.post(1,'mias','estate');
select is((select string_agg(concat_ws(' ',p.text,p.page_id=pg_temp.page('estate'),p.team_id=pg_temp.team('estate'),p.author_member_id=pg_temp.member(2),p.audience),', ' order by p.posted_at) from public.posts p join s_post s on s.id=p.post_id),
 'open t t t everyone, inner t t t members, mias t t f everyone','the post has the page, its team, and who wrote it');
select is((select string_agg(concat_ws(' ',h.act,h.by_member=pg_temp.member(2),h.item_id=pg_temp.p('open'),h.about_member is null,h.role is null),', ' order by h.at) from public.producer_history h where h.team_id=pg_temp.team('estate')),
 'post_written t t t t, post_written t f t t, post_written f f t t','each leaves a row in the history of the team');
select is(pg_temp.tried(format('select pg_temp.write(%s,pg_temp.command(''x'',%L,%L,%L))',who,pg,a,more)),want,w) from (values
 (8,'estate','everyone','{}','ok','another writer'),(5,'estate','everyone','{}','42501 FEED_NOT_FOUND','somebody who isn''t on the team'),(11,'estate','everyone','{}','42501 FEED_NOT_FOUND','a manager of another page'),
 (10,'estate','everyone','{}','42501 FEED_NOT_FOUND','somebody whose claim was declined'),(2,'unknown','everyone','{}','42501 FEED_NOT_FOUND','a page that isn''t there'),(12,'estate','everyone','{}','42501 SAFETY_SUSPENDED','a manager who is suspended'),
 (2,'estate','followers','{}','42501 SAFETY_NOT_OPEN','for followers'),(2,'estate','everyone','{"photos":{"photos":[],"shown":[]}}','42501 SAFETY_NOT_OPEN','with photos'),(5,'estate','followers','{}','42501 FEED_NOT_FOUND','who may not isn''t told what isn''t open yet'),
 (2,'estate','only_me','{}','22023 FEED_REQUEST_INVALID','for nobody else'),(2,'estate','everyone','{"text":null,"wines":[]}','PT422 FEED_POST_EMPTY','with nothing in it'),(2,'estate','everyone','{"text":null}','ok','with a wine alone')) v(who,pg,a,more,want,w);
select is(pg_temp.after(f,format('select pg_temp.said(%L)||'' / ''||pg_temp.said(%L)||'' ''||(select count(*) from public.producer_history h where h.act=''post_written'')','select pg_temp.write(2,pg_temp.command(''x'',''estate''))','select pg_temp.write(5,pg_temp.command(''x'',''estate''))')),want||' 3',w) from (values
 ($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','a page that a moderator hid'),
 ($$update public.surface_switches set is_on=false where kind='producer_page'$$,'42501 SAFETY_NOT_OPEN / 42501 FEED_NOT_FOUND','pages are switched off'),
 ($$update public.surface_switches set is_on=false where kind='post'$$,'42501 SAFETY_NOT_OPEN / 42501 FEED_NOT_FOUND','posts are switched off'),
 ($$select pg_temp.off(2)$$,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','they were taken off the team'),
 ($$select pg_temp.over('ended')$$,'42501 FEED_NOT_FOUND / 42501 FEED_NOT_FOUND','the team ended'),
 ($$select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'42501 PEOPLE_CONSENT_NEEDED / 42501 FEED_NOT_FOUND','they withdrew their consent')) v(f,want,w);
create temporary table s_receipt as select pg_temp.write(2,pg_temp.command('kept','estate'),pg_temp.key(40)) j;
insert into s_post select 'kept',(j->>'postId')::uuid from s_receipt;
select is((select j from s_receipt),jsonb_build_object('version',1,'operationKey',pg_temp.key(40),'replayed',false,'kind','create_post','postId',pg_temp.p('kept'),'postVersion',1),'the whole receipt');
select is(pg_temp.after('select pg_temp.off(2)',$$select (pg_temp.write(2,pg_temp.command('kept','estate'),pg_temp.key(40))=(select j||'{"replayed":true}' from pg_temp.s_receipt))::text||(select count(*) from public.posts p where p.text='kept')$$),'true1','the same key answers the same, also once they left');
select pg_temp.del(2,'kept');
select is(pg_temp.said(q),want,w) from (values
 ($$insert into public.posts(author_member_id,audience,page_id) values(pg_temp.member(2),'everyone',pg_temp.page('estate'))$$,'23514 new row for relation "posts" violates check constraint "posts_page_check"','a page without its team'),
 ($$insert into public.posts(author_member_id,audience,team_id) values(pg_temp.member(2),'everyone',pg_temp.team('estate'))$$,'23514 new row for relation "posts" violates check constraint "posts_page_check"','a team without its page'),
 ($$insert into public.posts(author_member_id,audience,page_id,team_id) values(pg_temp.member(2),'only_me',pg_temp.page('estate'),pg_temp.team('estate'))$$,'23514 new row for relation "posts" violates check constraint "posts_page_check"','a page''s post for nobody'),
 ($$insert into public.producer_history(team_id,act,by_member) values(pg_temp.team('estate'),'post_written',pg_temp.member(2))$$,'23514 new row for relation "producer_history" violates check constraint "producer_history_act_check"','a row about a post that isn''t named'),
 ($$insert into public.producer_history(team_id,act,by_member,item_id) values(pg_temp.team('estate'),'left',pg_temp.member(2),pg_temp.key(1))$$,'23514 new row for relation "producer_history" violates check constraint "producer_history_act_check"','another act with a post')) v(q,want,w);

-- Who sees it: 1 mia, 2 wes, 8 tom and 12 sue are on the team, 3 ben is blocked by wes, 5 eve, 4 ada has an old age answer, and a visitor.
select is(pg_temp.grid('open'),'1:yyyy 2:yyyy 8:yyyy 12:yyyy 3:yyyy 5:yyyy 4:nnnn -:yyyy','for everyone: also somebody whom its writer blocked');
select is(pg_temp.grid('inner'),'1:yyyy 2:yyyy 8:yyyy 12:yyyy 3:yyyy 5:yyyy 4:nnnn -:nnnn','for members');
select is(pg_temp.after(f,$$select pg_temp.grid('open')||' / '||pg_temp.grid('inner')$$),want||' / '||regexp_replace(want,'-:yyyy$','-:nnnn'),w) from (values
 ($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,'1:yyyy 2:yyyy 8:yyyy 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn','a page that is hidden takes them along for all but its team, and for who is suspended'),
 ($$select pg_temp.over('ended')$$,'1:yyyy 2:yyyy 8:yyyy 12:yyyy 3:yyyy 5:yyyy 4:nnnn -:yyyy','a team that ends leaves them'),
 ($$select pg_temp.over('taken_away')$$,'1:nnnn 2:nnnn 8:nnnn 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn','one that lost the page over a false claim takes them along for everybody'),
 ($$select pg_temp.over('taken_away');insert into public.producer_claims(page_id,member_id,statement,state) values(pg_temp.page('estate'),pg_temp.member(5),'x','accepted')$$,'1:nnnn 2:nnnn 8:nnnn 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn','also once another team runs the page')) v(f,want,w);
select is(pg_temp.after($$select pg_temp.moderate('post',pg_temp.p('open'),'hide')$$,$$select pg_temp.grid('open')$$),'1:nnnn 2:nnnn 8:nnnn 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn','one that is hidden itself, for everybody');
-- No command writes one for followers yet. If there were one, only its writer would find it.
select is(pg_temp.after(f||$$;update public.posts set audience='followers' where post_id=pg_temp.p('open');insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(5),pg_temp.member(2),'yes')$$,$$select pg_temp.grid('open')$$),
 '1:nnnn 2:'||want||' 8:nnnn 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn',w) from (values('select 1','yyyy','for followers: not for those of its writer'),('select pg_temp.off(2)','nnnn','and not for its writer once they left')) v(f,want,w);
select is(pg_temp.after($$select pg_temp.del(2,'open')$$,$$select pg_temp.grid('open')$$),'1:nnnn 2:nnnn 8:nnnn 12:nnnn 3:nnnn 5:nnnn 4:nnnn -:nnnn','and one that is deleted');

-- Nothing about the person who wrote it changes one letter of what anybody else reads. Ben is blocked by wes and comments, and eve answers him.
create temporary table s_said(name text primary key,id uuid);
create function pg_temp.c(n text) returns uuid language sql as $$ select s.id from pg_temp.s_said s where s.name=n $$;
insert into s_said values('ben',pg_temp.say(3,'open','From ben'));
insert into s_said values('eve',pg_temp.say(5,'open','To ben',pg_temp.c('ben')));
create temporary table s_letters as select pg_temp.letters('open','mias') t;
select is((select count(*)::integer from s_letters,regexp_matches(t,'"text": "(open|inner|mias|From ben|To ben)"','g')),62,'five readers read all of it');
select is(pg_temp.after(f,$$select (pg_temp.letters('open','mias')=(select t from pg_temp.s_letters))::text$$),'true',w) from (values
 ($$select pg_temp.contact(5,'block',2)$$,'somebody blocks them'),($$select pg_temp.contact(2,'block',8)$$,'they block a colleague'),($$select pg_temp.contact(5,'mute',2),pg_temp.contact(1,'mute',2)$$,'somebody mutes them'),
 ($$select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'they withdraw their consent'),($$update public.actors set disabled_at=now() where id=pg_temp.actor(2)$$,'their account is turned off'),
 ($$select pg_temp.moderate('member_profile',pg_temp.member(2),'suspend')$$,'they are suspended'),($$select pg_temp.moderate('member_profile',pg_temp.member(2),'hide')$$,'their profile is hidden'),
 ($$select pg_temp.off(2)$$,'they are taken off the team'),($$select pg_temp.as_user(2);select public.close_membership(pg_temp.key())$$,'they leave Terroir'),($$delete from auth.users where id=pg_temp.account(2)$$,'their account is removed')) v(f,w);
select is((select t ~* ('wes|'||pg_temp.member(2)||'|'||pg_temp.member(1)||'|'||pg_temp.actor(2)||'|_0232"[^}]*"postId": "'||pg_temp.p('mias')) from s_letters),false,'and no answer names who wrote for the page');
select is((select string_agg(distinct (pg_temp.opened(who,'open')#>'{body,post,author}')::text,' ') from unnest(array[1,2,3,5,null]) who),jsonb_build_object('state','page','pageId',pg_temp.page('estate'),'name','Estate 0232')::text,'its author is the page, also to the team');
select is((select string_agg(concat_ws(' ',coalesce(who::text,'-'),x->>'canChange',x->>'canDelete',coalesce(x->>'postVersion','none')),', ' order by o) from unnest(array[1,2,8,12,3,5,null]) with ordinality v(who,o) cross join lateral (select pg_temp.opened(who,'open')#>'{body,post}' x) z),
 '1 false true none, 2 false true none, 8 false false none, 12 false false none, 3 false false none, 5 false false none, - false false none','its writer and a manager who isn''t suspended may delete it, and nobody changes it yet');
select is(pg_temp.after(f,$$select concat_ws(' ',pg_temp.opened(1,'open')#>>'{body,post,canDelete}',pg_temp.opened(2,'open')#>>'{body,post,canDelete}',pg_temp.opened(8,'open')#>>'{body,post,canDelete}')$$),want,w) from (values
 ('select pg_temp.off(2)','true false false','not a writer who left'),($$select pg_temp.moderate('member_profile',pg_temp.member(2),'suspend')$$,'true true false','a writer who is suspended still may'),
 ($$select pg_temp.over('ended')$$,'false false false','nobody of a team that ended'),($$select pg_temp.over('ended');insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.key(50),pg_temp.page('estate'),pg_temp.member(2),'x','accepted');
  insert into public.producer_places(team_id,member_id,role) values(pg_temp.key(50),pg_temp.member(2),'manager'),(pg_temp.key(50),pg_temp.member(1),'manager')$$,'false false false','nobody of the next team, also when it is the same person')) v(f,want,w);
select is(pg_temp.after($$select pg_temp.as_user(15);select public.close_membership(pg_temp.key());insert into public.producer_places(team_id,member_id,role) select pg_temp.team('estate'),pg_temp.join_as(15,41,'max_again_0232'),'manager'$$,$$select pg_temp.opened(15,'open')#>>'{body,post,canDelete}'$$),'true','a manager who left Terroir once and joined again');

-- The page's own list.
select is(pg_temp.said(format('select pg_temp.feed(5,%L)',q)),want,w) from (values
 ('{"view":"producer"}'::jsonb,'22023 FEED_REQUEST_INVALID','no page'),('{"view":"producer","id":"x"}','22023 FEED_REQUEST_INVALID','no id'),('{"view":"producer","id":null}','22023 FEED_REQUEST_INVALID','null'),
 (pg_temp.q('estate')||'{"fromYear":2020}','22023 FEED_REQUEST_INVALID','with a year'),(pg_temp.q('estate')||jsonb_build_object('editionId',pg_temp.key(1)),'22023 FEED_REQUEST_INVALID','with a vintage'),
 (pg_temp.q('estate')||'{"more":1}','22023 FEED_REQUEST_INVALID','with something else'),(pg_temp.q('estate','x'),'22023 FEED_REQUEST_INVALID','a place that isn''t one'),(pg_temp.q('unknown'),'ok','a page that isn''t there'),
 ('{"view":"person","id":"f2322000-0000-4000-8000-000000000001"}','42501 SAFETY_NOT_OPEN','one person''s posts still wait'),('{"view":"following"}','42501 SAFETY_NOT_OPEN','and those of whom they follow')) v(q,want,w);
select is((select string_agg(j#>>'{body,rows}'||coalesce(j#>>'{body,next}','-'),' ') from (values(pg_temp.feed(5,pg_temp.q('unknown'))),(pg_temp.feed(null,pg_temp.q('unknown'))),(pg_temp.feed(5,pg_temp.q('rival')))) v(j)),'[]- []- []-','a page that isn''t there or wrote nothing has an empty list');
insert into public.posts(author_member_id,page_id,team_id,audience,text,posted_at) select pg_temp.member(case n%2 when 0 then 11 else 2 end),pg_temp.page('rival'),pg_temp.team('rival'),case when n%5=0 then 'members' else 'everyone' end,'Rival '||n,now()-interval '1 day'-(n/2)*interval '1 minute' from generate_series(1,50) n;
create function pg_temp.walk(who integer) returns table(n integer,j jsonb) language sql as $$ with recursive p(n,j) as (select 1,pg_temp.feed(who,pg_temp.q('rival')) union all select n+1,pg_temp.feed(who,pg_temp.q('rival',p.j#>>'{body,next}')) from p where p.j#>>'{body,next}' is not null and n<9) select * from p $$;
create temporary table s_page as select v.who,w.n,w.j from (values(5),(null::integer)) v(who) cross join lateral pg_temp.walk(v.who) w;
select is((select string_agg(jsonb_array_length(j#>'{body,rows}')::text,' ' order by who,n) from s_page),'20 20 10 20 20','twenty a page, for a visitor those for everyone alone');
select is((select array_agg((r->>'postId')::uuid order by s.n,o) from s_page s,jsonb_array_elements(s.j#>'{body,rows}') with ordinality x(r,o) where s.who is null),(select array_agg(p.post_id order by p.posted_at desc,p.post_id desc) from public.posts p where p.page_id=pg_temp.page('rival') and p.audience='everyone'),'newest first, each once');
select is(pg_temp.feed(5,pg_temp.q('rival'))->>'view'||(pg_temp.feed(null,pg_temp.q('rival'))->'accountId')::text,'producernull','the answer says which list it is');
-- All posts of one moment: the id decides, on every page, also where no index gives that order by itself.
create function pg_temp.walked(who integer,q jsonb) returns text language sql as $$ with recursive p(n,j) as (select 1,pg_temp.feed(who,q) union all select n+1,pg_temp.feed(who,q||jsonb_build_object('after',p.j#>>'{body,next}')) from p where p.j#>>'{body,next}' is not null and n<30)
 select md5(string_agg(r->>'postId',' ' order by n,o))||count(*) from p,jsonb_array_elements(p.j#>'{body,rows}') with ordinality x(r,o) $$;
select is(pg_temp.after($$set local enable_indexscan=off;set local enable_bitmapscan=off;discard plans;update public.posts set posted_at='2026-05-01',audience=case when page_id is null and author_member_id=pg_temp.member(5) then 'only_me' else audience end$$,format('select pg_temp.walked(%s,%L)',coalesce(who::text,'null'),q)),
 (select md5(string_agg(p.post_id::text,' ' order by p.post_id desc))||count(*) from public.posts p where p.deleted_at is null and member_internal.can_see(pg_temp.actor(who),'post',p.post_id) and (q->>'id' is null or p.page_id=(q->>'id')::uuid)),w)
 from (values(null::integer,pg_temp.q('rival'),'a page''s list for a visitor'),(5,pg_temp.q('rival'),'for a member'),(null,'{"view":"latest"}','the latest for a visitor'),(5,'{"view":"latest"}','for a member')) v(who,q,w);

-- A page or a person that is shut costs one question, however much was written, and neither takes the other along. Lou's page has the newest sixty.
set local track_functions='all';
create function pg_temp.asks(q text) returns text language plpgsql as $$ declare o constant oid:='member_internal.can_see(uuid,text,uuid)'::regprocedure;before bigint:=coalesce(pg_stat_get_xact_function_calls(o),0);answer text;
begin execute q into answer;return answer||case when pg_stat_get_xact_function_calls(o)-before between 0 and 70 then '' else ' many' end;end $$;
create function pg_temp.top(who integer,q jsonb) returns text language sql as $$ select pg_temp.asks(format($q$select coalesce(split_part(j#>>'{body,rows,0,text}',' ',1),'none') from pg_temp.feed(%s,%L) j$q$,coalesce(who::text,'null'),q)) $$;
create function pg_temp.bulk(p_page text,p_audience text default 'everyone') returns void language sql as $$
 insert into public.posts(author_member_id,page_id,team_id,audience,text,posted_at) select pg_temp.member(11),case when p_page is not null then pg_temp.page(p_page) end,case when p_page is not null then pg_temp.team(p_page) end,p_audience,coalesce(p_page,'lou')||' '||n,now()+n*interval '1 second'+case when p_page is null then interval '1 hour' else interval '0' end from generate_series(1,90) n $$;
select is(pg_temp.after(f,$$select concat_ws(', ',pg_temp.top(5,'{"view":"latest"}'),pg_temp.top(null,'{"view":"latest"}'),pg_temp.top(5,pg_temp.q('rival')),pg_temp.top(null,pg_temp.q('rival')))$$),want,w) from (values
 ($$select pg_temp.bulk('rival')$$,'rival, rival, rival, rival','all of it shows'),
 ($$select pg_temp.bulk('rival');select pg_temp.moderate('producer_page',pg_temp.page('rival'),'hide')$$,'mias, mias, none, none','the page is hidden'),
 ($$select pg_temp.bulk('rival');select member_internal.end_page_team(pg_temp.team('rival'),'taken_away')$$,'mias, mias, none, none','its team lost it'),
 ($$select pg_temp.bulk('rival');select pg_temp.bulk(null)$$,'lou, lou, rival, rival','he writes more as himself'),
 ($$select pg_temp.bulk('rival');select pg_temp.bulk(null);select pg_temp.as_user(11);select public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'rival, rival, rival, rival','and withdraws his consent: the page''s stay'),
 ($$select pg_temp.bulk('rival');select pg_temp.bulk(null);select pg_temp.contact(11,'block',5)$$,'rival, lou, rival, rival','or blocks the reader'),
 ($$select pg_temp.bulk('rival');select pg_temp.bulk(null);update public.posts set posted_at=posted_at-interval '2 hours' where text like 'lou %';select pg_temp.moderate('producer_page',pg_temp.page('rival'),'hide')$$,'mias, mias, none, none','older ones of his own'),
 ($$select pg_temp.bulk('rival','members')$$,'rival, mias, rival, Rival','those for members cost a visitor nothing')) v(f,want,w);
select is(pg_temp.after($$select pg_temp.bulk('rival');select pg_temp.bulk(null);update public.posts set posted_at=posted_at-interval '61 minutes' where text like 'lou %';select pg_temp.moderate('producer_page',pg_temp.page('rival'),'hide');
 update public.posts set audience='only_me' where page_id is null and text in ('wess');update public.posts set posted_at=now()-interval '3 hours' where page_id=pg_temp.page('estate')$$,$$select pg_temp.top(5,'{"view":"latest"}')||', '||pg_temp.top(null,'{"view":"latest"}')$$),'lou, lou','a page that is hidden doesn''t take along what its writer wrote as himself');

-- What is their own is read without an age. Ada wrote for the page before her answer grew old.
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('estate'),pg_temp.member(4),'writer');
with made as (insert into public.posts(author_member_id,page_id,team_id,audience,text) values(pg_temp.member(4),pg_temp.page('estate'),pg_temp.team('estate'),'members','adas') returning post_id) insert into s_post select 'adas',post_id from made;
select is(pg_temp.finds(4,'adas')||' '||pg_temp.said($$select pg_temp.opened(4,'inner')$$),'nnny 42501 PEOPLE_AGE_NEEDED','only by its id, and only her own');
select is(pg_temp.after('select pg_temp.off(4)',$$select pg_temp.said('select pg_temp.opened(4,''adas'')')$$),'42501 PEOPLE_AGE_NEEDED','once she left the team it is no longer that');
select pg_temp.del(4,'adas');
select is(pg_temp.said($$select pg_temp.opened(4,'adas')$$),'42501 PEOPLE_AGE_NEEDED','nor once it is deleted');

-- Below it. In this suite eve, ben and wes read what the block of wes and ben would close below a post of wes's own.
insert into s_post select 'wess',(pg_temp.write(2,pg_temp.command('wess','estate','everyone','{"asPage":null}'))->>'postId')::uuid;
insert into public.comments(comment_id,post_id,author_member_id,text) values(pg_temp.key(60),pg_temp.p('wess'),pg_temp.member(3),'Below his own');
insert into s_said values('below',pg_temp.key(60));
create function pg_temp.words(who integer,n text) returns text language sql as $$ select coalesce(string_agg(coalesce(r->>'text','-'),', ' order by o),'none') from jsonb_array_elements(pg_temp.talk(who,n)#>'{body,rows}') with ordinality l(r,o) $$;
select is(pg_temp.words(5,'open')||' / '||(pg_temp.opened(5,'open')#>>'{body,post,comments}')||' / '||pg_temp.words(null,'open')||' / '||pg_temp.words(5,'wess'),'From ben, To ben / 2 / From ben, To ben / none','that they blocked each other closes a comment below his own post, and nothing below the page''s');
select is(pg_temp.words(2,'open')||' / '||pg_temp.words(3,'open'),'-, To ben / From ben, To ben','wes himself doesn''t read whom he blocked');
select is((select string_agg(n.kind||' '||m.i,', ' order by m.i) from public.notices n join s_member m on m.id=n.to_id),'comment_replied 3','who wrote the post hears of no comment, and ben of his answer');
select is(pg_temp.after($$select pg_temp.say(5,'wess','For wes')$$,$$select string_agg(n.kind||' '||m.i,', ' order by m.i) from public.notices n join pg_temp.s_member m on m.id=n.to_id$$),'post_commented 2, comment_replied 3','of one below his own he does');
insert into s_said values('wes',pg_temp.say(2,'open','Wes as himself'));
select is((select r#>>'{author,state}' from jsonb_array_elements(pg_temp.talk(5,'open')#>'{body,rows}') r where r->>'text' like 'Wes%'),'member','what he says below it has his own name');
select is(pg_temp.after($$select pg_temp.say(5,'open','To wes',pg_temp.c('wes'))$$,$$select string_agg(n.kind||' '||m.i,', ' order by m.i) from public.notices n join pg_temp.s_member m on m.id=n.to_id$$),'comment_replied 2, comment_replied 3','and an answer to that reaches him');

-- Deleting and changing.
select is(pg_temp.said(format('select pg_temp.del(%s,%L)',who,n)),want,w) from (values(5,'open','42501 FEED_NOT_FOUND','anybody'),(8,'open','42501 FEED_NOT_FOUND','another writer'),(11,'open','42501 FEED_NOT_FOUND','a manager of another page'),
 (6,'open','42501 FEED_NOT_FOUND','a moderator'),(12,'open','42501 SAFETY_SUSPENDED','a manager who is suspended'),(2,'mias','42501 FEED_NOT_FOUND','a writer deletes no manager''s'),(1,'kept','42501 FEED_NOT_FOUND','one that is deleted'),(12,'kept','42501 FEED_NOT_FOUND','and a suspended manager hears nothing else about that')) v(who,n,want,w);
select is(pg_temp.after(f,format('select pg_temp.said(%L)',format('select pg_temp.del(%s,''open'')',who))),want,w) from (values
 ('select pg_temp.off(2)',2,'42501 FEED_NOT_FOUND','its writer after they left'),($$select pg_temp.off(2);insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('estate'),pg_temp.member(2),'writer')$$,2,'ok','and when they are back'),
 ($$select pg_temp.moderate('member_profile',pg_temp.member(2),'suspend')$$,2,'ok','its writer while suspended'),($$select pg_temp.moderate('member_profile',pg_temp.member(1),'suspend')$$,1,'42501 SAFETY_SUSPENDED','not a manager while suspended'),
 ($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,1,'ok','on a page that is hidden'),($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,12,'42501 FEED_NOT_FOUND','where a manager who is suspended reads nothing'),($$select pg_temp.moderate('post',pg_temp.p('open'),'hide')$$,2,'ok','one that is hidden'),
 ($$update public.surface_switches set is_on=false$$,1,'ok','with everything switched off'),($$select pg_temp.over('ended')$$,1,'42501 FEED_NOT_FOUND','a manager of a team that ended')) v(f,who,want,w);
select is(pg_temp.after(format('select pg_temp.del(%s,''open'')',who),$$select concat_ws(' ',(select coalesce(p.text,'-')||(p.deleted_at is not null)::text||(select count(*) from public.post_items i where i.post_id=p.post_id) from public.posts p where p.post_id=pg_temp.p('open')),
  (select string_agg(h.act||m.i||(h.about_member is null)::text,' ') from public.producer_history h join pg_temp.s_member m on m.id=h.by_member where h.act='post_deleted' and h.item_id=pg_temp.p('open')),
  pg_temp.opened(5,'open')#>>'{body,state}',pg_temp.words(5,'open'))$$),'-true0 post_deleted'||who||'true deleted From ben, To ben, Wes as himself',w) from (values(1,'a manager deletes it: the words and wines go, the talk stays'),(2,'and so does its writer')) v(who,w);
select is(pg_temp.said(format('select pg_temp.widen(%s,%L,%L)',who,n,a)),want,w) from (values(2,'inner','followers','42501 SAFETY_NOT_OPEN','its writer can''t change who reads it yet'),(2,'inner','only_me','42501 SAFETY_NOT_OPEN','also not to nobody'),(1,'inner','members','42501 FEED_NOT_FOUND','a manager'),
 (5,'inner','members','42501 FEED_NOT_FOUND','anybody'),(2,'kept','members','42501 FEED_NOT_FOUND','one that is deleted'),(2,'wess','members','ok','a post of one''s own as before')) v(who,n,a,want,w);
select is(pg_temp.after('select pg_temp.off(2)',$$select pg_temp.said('select pg_temp.widen(2,''inner'',''members'')')$$),'42501 FEED_NOT_FOUND','its writer after they left finds nothing');
select is(pg_temp.after(f,$$select string_agg(s.name,' ' order by s.name) from pg_temp.s_post s join public.posts p on p.post_id=s.id where p.author_member_id=pg_temp.member(2) and p.deleted_at is null and p.text is not null and exists(select 1 from public.post_items i where i.post_id=p.post_id)$$),want,w) from (values
 ('select 1','inner open wess','what wes wrote'),('select pg_temp.as_user(2);select public.close_membership(pg_temp.key())','inner open','a profile that closes takes its own along and leaves the page''s'),('delete from auth.users where id=pg_temp.account(2)','inner open','also when the account is removed')) v(f,want,w);

-- The history of the team.
create function pg_temp.acts(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select string_agg(concat_ws(' ',r->>'act',r#>>'{by,state}',coalesce((select s.name from pg_temp.s_post s where s.id::text=r->>'itemId'),'-'),r->'about'),', ' order by o) from jsonb_array_elements(public.read_producers(jsonb_build_object('view','history','id',pg_temp.page('estate')))#>'{body,rows}') with ordinality l(r,o));end $$;
select is(pg_temp.acts(1),'post_deleted member adas null, post_deleted member kept null, post_written member kept null, post_written member mias null, post_written member inner null, post_written member open null','says who did what to which post');
select is(pg_temp.after($$select pg_temp.off(8,'left')$$,'select split_part(pg_temp.acts(1),'','',1)'),'left member - null','another act has none');

-- A report, and who judges it.
select is(pg_temp.said(format('select pg_temp.report(%s,''post'',pg_temp.p(''open''))',who)),want,w) from (values(2,'22023 SAFETY_SELF','its writer'),(8,'ok','a colleague'),(3,'ok','somebody whom its writer blocked'),(5,'ok','anybody'),(4,'42501 PEOPLE_AGE_NEEDED','an old age answer')) v(who,want,w);
select is((select string_agg(distinct r.item_text||' by '||m.i,' / ') from public.content_reports r join s_member m on m.id=r.author_member_id and m.actor=r.author_actor_id where r.kind='post'),E'open\nEstate 0232 Hill by 2','the copy holds only what was written');
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,$$select pg_temp.said('select pg_temp.report(5,''post'',pg_temp.p(''mias''))')||' '||pg_temp.said('select pg_temp.report(8,''post'',pg_temp.p(''mias''))')||' '||(select f.words from member_internal.item_facts('post',pg_temp.p('mias')) f)$$),
 E'42501 SAFETY_NOT_FOUND ok mias\nEstate 0232 Hill','on a hidden page only the team still finds it');
select is(pg_temp.after($$update public.producer_pages set name='ESTATE 0232',country='IT' where page_id=pg_temp.page('estate')$$,$$select pg_temp.report(5,'post',pg_temp.p('open'))$$),'unchanged','a new name of the page makes no second report of it');
-- The case says which page readers see on it.
create function pg_temp.names(who integer,p_kind text,p_item uuid) returns text language plpgsql as $$ declare j jsonb;begin perform pg_temp.as_user(who);j:=public.read_case(p_kind,p_item,null)->'body';
 return coalesce(replace(j#>>'{about,handle}','_0232',''),'-')||' '||case when j ? 'writtenAs' then coalesce((select string_agg(k||'='||v,' ' order by k) from jsonb_each_text(nullif(j->'writtenAs','null')) e(k,v)),'-') else 'missing' end;end $$;
select is(pg_temp.after(f,format('select replace(pg_temp.names(6,%L,%L),%L,%L)',k,i,pg_temp.page('estate'),'estate')),want,w) from (values
 ('select 1','post',pg_temp.p('open'),'wes name=Estate 0232 pageId=estate','a page''s post'),('select pg_temp.report(8,''post'',pg_temp.p(''wess''))','post',pg_temp.p('wess'),'wes -','his own has none'),
 ($$update public.posts set text=E'Written as Estate 0232, FR\nBuy it' where post_id=pg_temp.p('wess');select pg_temp.report(8,'post',pg_temp.p('wess'))$$,'post',pg_temp.p('wess'),'wes -','also if he types a page''s name'),
 ('select pg_temp.report(8,''comment'',pg_temp.c(''eve''))','comment',pg_temp.c('eve'),'eve -','nor has what stands below'),('select pg_temp.report(5,''producer_page'',pg_temp.page(''estate''))','producer_page',pg_temp.page('estate'),'- -','nor the page itself'),
 ($$update public.producer_pages set name='Manor 0232' where page_id=pg_temp.page('estate')$$,'post',pg_temp.p('open'),'wes name=Manor 0232 pageId=estate','by its name now'),
 ($$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide')$$,'post',pg_temp.p('open'),'wes name=Estate 0232 pageId=estate','also while the page is hidden'),
 ($$select pg_temp.del(1,'open')$$,'post',pg_temp.p('open'),'wes name=Estate 0232 pageId=estate','once the post is deleted'),
 ($$select pg_temp.as_user(2);select public.close_membership(pg_temp.key())$$,'post',pg_temp.p('open'),'- name=Estate 0232 pageId=estate','and once its writer closed their profile')) v(f,k,i,want,w);
select is((select string_agg(coalesce(m.i::text,'-')||case when member_internal.could_open(m.a,'post',pg_temp.p(n)) then 'y' else 'n' end,' ' order by o) from (values(1,5),(2,4),(3,null)) v(o,i) cross join lateral (select v.i,pg_temp.actor(v.i) a) m cross join (values('inner')) p(n)),'5y 4n -n','nobody reports what they couldn''t read');
create function pg_temp.case_for(who integer,p_kind text,p_item uuid) returns text language sql as $$ select coalesce(member_internal.review_refusal(pg_temp.actor(who),p_kind,p_item),'opens') $$;
select is((select string_agg(pg_temp.case_for(i,'post',pg_temp.p('open')),' ' order by i) from unnest(array[6,9,10]) i),'opens opens SAFETY_NOT_FOUND','a moderator, also one whom its writer blocked, and not one who once claimed the page');
select is(pg_temp.after(format('select pg_temp.report(9,%L,%L)',k,i),format('select pg_temp.case_for(9,%L,%L)||'' ''||pg_temp.case_for(6,%L,%L)',k,i,k,i)),want,w) from (values
 ('post',pg_temp.p('mias'),'opens opens','pat and mia have no block, so pat opens the case with a report of his own'),('post',pg_temp.p('inner'),'SAFETY_NOT_FOUND opens','with wes he has, so only another''s report opens it to him'),
 ('comment',pg_temp.c('eve'),'opens opens','but that says nothing below the page''s post, or it would tell him who wrote it')) v(k,i,want,w);
insert into public.comments(comment_id,post_id,author_member_id,text) values(pg_temp.key(61),pg_temp.p('wess'),pg_temp.member(5),'Eve below his own');
select is(pg_temp.after($$select pg_temp.report(9,'comment',pg_temp.key(61))$$,$$select pg_temp.case_for(9,'comment',pg_temp.key(61))$$),'SAFETY_NOT_FOUND','below his own post it does');
select is((select string_agg(i||case when member_internal.is_party(pg_temp.actor(i),'post',pg_temp.p('open')) then 'y' else 'n' end||case when member_internal.is_party(pg_temp.actor(i),'post',pg_temp.p('wess')) then 'y' else 'n' end||case when member_internal.is_party(pg_temp.actor(i),'comment',pg_temp.c('eve')) then 'y' else 'n' end,' ' order by i) from unnest(array[1,2,5,8,10,11]) i),
 '1ynn 2yyn 5nny 8ynn 10ynn 11nnn','party to it is everybody who is or was with the page');

-- What a reporter hears. Eve reports the page's post and what wes said below it under his own name; he is suspended for each, and it is lifted.
insert into s_said select 'r'||n,r.report_id from (select row_number() over(order by r.created_at) n,r.report_id from public.content_reports r where r.reporter_actor_id=pg_temp.actor(5)) r;
select is(pg_temp.report(5,'comment',pg_temp.c('wes')),'done','eve suspects somebody');
create function pg_temp.outcomes(who integer default 5) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return (select string_agg(r->>'kind'||' '||(r->>'outcome'),', ' order by r->>'kind',r->>'outcome') from jsonb_array_elements(public.read_my_reports(null)#>'{body,rows}') r);end $$;
select is(pg_temp.outcomes(),'comment waiting, post waiting','both wait');
select is(pg_temp.decide(6,'post',pg_temp.p('open'),'suspend')||pg_temp.decide(6,'comment',pg_temp.c('wes'),'suspend'),'suspendsuspend','a moderator suspends who wrote them');
select is(pg_temp.outcomes(),'comment acted, post acted','both were acted on');
select is(pg_temp.after(format('select pg_temp.decide(6,%L,%L,''lift'')',k,i),'select pg_temp.outcomes()'),'comment reversed, post acted',w) from (values('comment',pg_temp.c('wes'),'a lift is heard of for what has his name'),('post',pg_temp.p('open'),'in whatever case it was made')) v(k,i,w);
select is(pg_temp.after($$select pg_temp.report(8,'post',pg_temp.p('mias'));select pg_temp.decide(6,'post',pg_temp.p('mias'),'hide');select pg_temp.decide(6,'post',pg_temp.p('mias'),'restore')$$,
 'select pg_temp.outcomes(8)'),'post acted, post reversed','a page''s post that is restored is heard of as before');
select is(pg_temp.after($$select pg_temp.report(8,'post',pg_temp.p('wess'));select pg_temp.decide(6,'post',pg_temp.p('wess'),'suspend');select pg_temp.decide(6,'post',pg_temp.p('wess'),'lift')$$,
 'select pg_temp.outcomes(8)'),'post acted, post reversed','and a lift for a person''s own post');

-- Who waits for whom. 13 rob manages the page `quiet`, 14 ivy writes for it, and nobody met them before.
create function pg_temp.lock_of(p text,seed integer) returns boolean language sql as $$ select exists(select 1 from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' and l.objsubid=1 and l.granted and (l.classid::bigint<<32|l.objid::bigint)=hashtextextended(p,seed)) $$;
create function pg_temp.pair(a integer,b integer) returns boolean language sql as $$ select pg_temp.lock_of('member_pair:'||least(pg_temp.actor(a),pg_temp.actor(b))||':'||greatest(pg_temp.actor(a),pg_temp.actor(b)),200) $$;
create function pg_temp.held(who integer) returns text language sql as $$ select concat_ws(' ',case when pg_temp.pair(who,14) then 'pair' end,case when pg_temp.lock_of('safety_item:producer_page:'||pg_temp.page('quiet'),202) then 'page' end,
 (select string_agg(s.name,' ' order by s.name) from pg_temp.s_post s where s.name like 'quiet%' and pg_temp.lock_of('safety_item:post:'||s.id,202))) $$;
with made as (insert into public.posts(author_member_id,page_id,team_id,audience,text) values(pg_temp.member(14),pg_temp.page('quiet'),pg_temp.team('quiet'),'everyone','quiet') returning post_id) insert into s_post select 'quiet',post_id from made;
with made as (insert into public.posts(author_member_id,audience,text) values(pg_temp.member(14),'everyone','quiet own') returning post_id) insert into s_post select 'quiet own',post_id from made;
insert into public.comments(comment_id,post_id,author_member_id,text) select pg_temp.key(70+row_number() over(order by s.name)::integer),s.id,pg_temp.member(5),'x' from s_post s where s.name like 'quiet%';
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest) select k,i,1,pg_temp.actor(5),pg_temp.actor(a),pg_temp.member(a),false,'spam','x','[]','{}',repeat('0',64) from (values('post',pg_temp.p('quiet'),14),('comment',pg_temp.key(71),8)) v(k,i,a);
select is(pg_temp.held(15)||pg_temp.held(6)||pg_temp.held(9)||pg_temp.held(13)||pg_temp.held(14),'','nobody holds anything of it yet');
select is(pg_temp.after(f,format('select pg_temp.held(%s)',who)),want,w) from (values
 (15,$$select pg_temp.say(15,'quiet','x')$$,'quiet','a comment below the page''s post holds no writer'),(15,$$select pg_temp.say(15,'quiet own','x')$$,'pair quiet own','below their own it does'),
 (15,$$select pg_temp.report(15,'post',pg_temp.p('quiet'))$$,'quiet','so does a report of the page''s post not'),(15,$$select pg_temp.report(15,'post',pg_temp.p('quiet own'))$$,'pair quiet own','and one of their own does'),
 (15,$$select pg_temp.report(15,'comment',pg_temp.key(71))$$,'quiet','nor one of what stands below'),(15,$$select pg_temp.report(15,'comment',pg_temp.key(72))$$,'pair quiet own','below their own again'),
 (6,$$select pg_temp.decide(6,'post',pg_temp.p('quiet'),'hide')$$,'pair quiet','a moderator who may read the name holds them'),(6,$$select pg_temp.decide(6,'comment',pg_temp.key(71),'hide')$$,'quiet','but not for what stands below'),
 (14,$$select pg_temp.write(14,pg_temp.command('x','quiet'))$$,'page','writing for the page holds the page'),(13,$$select pg_temp.del(13,'quiet')$$,'page quiet','and so does deleting, with the post and without its writer'),
 (15,$$select pg_temp.said('select pg_temp.del(15,''quiet'')')$$,'','who may not waits for nothing'),(15,$$select pg_temp.said('select pg_temp.write(15,pg_temp.command(''x'',''quiet''))')$$,'','also not to write')) v(who,f,want,w);
with made as (insert into public.posts(author_member_id,page_id,team_id,audience,text) values(pg_temp.member(14),pg_temp.page('quiet'),pg_temp.team('quiet'),'everyone','quiet too') returning post_id) insert into s_post select 'quiet too',post_id from made;
select is(pg_temp.after('select pg_temp.report(6,''post'',pg_temp.p(''quiet too''))','select pg_temp.held(6)'),'quiet too','a moderator who is the first to report it holds no writer either');
-- Order of the locks and checks, which one session can't show.
select is((select p.prosrc ~ 'writer_profile.*replay.*closed_at is null for share.*assert_page_act.*assert_can_act.*SAFETY_NOT_OPEN.*insert into public.posts.*note_page_act' from pg_proc p where p.oid='public.create_post(uuid,jsonb)'::regprocedure),true,'a page is held after the own profile and before one''s own standing');
select is((select p.prosrc ~ 'page_act_refusal.*refusal is null.*lock_item..producer_page.*w.is_on for share.*page_act_refusal.*raise' from pg_proc p where p.oid='member_internal.assert_page_act(uuid,uuid,text)'::regprocedure),true,'who may write is asked before the wait, and again after it');
select is((select p.prosrc ~ 'replay.*assert_may_delete.*lock_item..post.*lock_item..producer_page.*assert_may_delete.*detach_media.*note_page_act' from pg_proc p where p.oid='public.delete_post(uuid,jsonb)'::regprocedure),true,'and so is who may delete, the post first, so that an account that is being removed never waits in a circle');

-- What each act needs: edit team invite announce message teach. A dot: they may. N not found, T not on the team, M managers only, H hidden, S switched off.
create temporary table s_acts(page text,switch text,role text,want text);
insert into s_acts values
-- acts
 ('visible','on','manager','......'),
 ('visible','on','writer','MMM...'),
 ('visible','on','none','TTTTTT'),
 ('visible','off','manager','SSSSSS'),
 ('visible','off','writer','MMMSSS'),
 ('visible','off','none','TTTTTT'),
 ('hidden','on','manager','..HHHH'),
 ('hidden','on','writer','MMMHHH'),
 ('hidden','on','none','NNNNNN'),
 ('hidden','off','manager','SSHHHH'),
 ('hidden','off','writer','MMMHHH'),
 ('hidden','off','none','NNNNNN'),
 ('missing','on','none','NNNNNN'),
 ('missing','off','none','NNNNNN');
-- end of acts
create function pg_temp.may(i integer,p_page text) returns text language sql as $$ select string_agg(case r when 'PRODUCER_NOT_FOUND' then 'N' when 'PRODUCER_NOT_ON_TEAM' then 'T' when 'PRODUCER_MANAGERS_ONLY' then 'M' when 'PRODUCER_HIDDEN' then 'H' when 'SAFETY_NOT_OPEN' then 'S' else coalesce(r,'.') end,'' order by o)
 from unnest(array['edit','team','invite','announce','message','teach']) with ordinality a(act,o) cross join lateral member_internal.page_act_refusal(pg_temp.member(i),pg_temp.page(p_page),act) r $$;
select is(pg_temp.after(case page when 'hidden' then $$select pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide');$$ else '' end||format('update public.surface_switches set is_on=%L where kind=''producer_page''',switch='on'),
 format('select pg_temp.may(%s,%L)',case role when 'manager' then 1 when 'writer' then 8 else 5 end,case page when 'missing' then 'unknown' else 'estate' end)),want,concat_ws(', ',page,switch,role)) from s_acts;
-- Who changes and who deletes, by `mayChange`: their role, whether they wrote it, and whether that team still runs the page.
create temporary table s_parts(role text,wrote text,team text,changes text,deletes text);
insert into s_parts values
-- parts
 ('manager','wrote','same','y','y'),
 ('manager','other','same','n','y'),
 ('writer','wrote','same','y','y'),
 ('writer','other','same','n','n'),
 ('none','wrote','same','n','n'),
 ('none','other','same','n','n'),
 ('manager','wrote','earlier','n','n'),
 ('manager','other','earlier','n','n'),
 ('writer','wrote','earlier','n','n'),
 ('writer','other','earlier','n','n'),
 ('none','wrote','earlier','n','n'),
 ('none','other','earlier','n','n');
-- end of parts
select is((select case when part='writer' then 'y' else 'n' end||case when part is not null then 'y' else 'n' end from (select member_internal.post_part(pg_temp.member(w.i),jsonb_populate_record(null::public.posts,jsonb_build_object('page_id',pg_temp.page('estate'),
  'team_id',case s.team when 'same' then pg_temp.team('estate') else pg_temp.key(99) end,'author_member_id',pg_temp.member(case s.wrote when 'wrote' then w.i else 3 end)))) part from (select case s.role when 'manager' then 1 when 'writer' then 8 else 5 end i) w) x),s.changes||s.deletes,concat_ws(', ',s.role,s.wrote,s.team)) from s_parts s;
select is(member_internal.post_part(null,p)||'x',null,'a visitor is nothing to it') from public.posts p where p.post_id=pg_temp.p('open');

-- Going down stops while there is one. Word for word the check of the down file.
set local session_replication_role=replica;
create temporary table s_kept as select * from public.posts where page_id is not null;
delete from public.posts where page_id is not null;
select throws_ok($down$do $$begin
 if exists(select 1 from public.posts where page_id is not null) or exists(select 1 from public.producer_history where item_id is not null) then
  raise exception using errcode='55000',message='PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS','only the history of one');
insert into public.posts select * from s_kept where deleted_at is not null;delete from public.producer_history where item_id is not null;
select throws_ok($down$do $$begin
 if exists(select 1 from public.posts where page_id is not null) or exists(select 1 from public.producer_history where item_id is not null) then
  raise exception using errcode='55000',message='PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS','only a deleted one');
set local session_replication_role=origin;
select * from finish();
