-- 0241: a photo on a post rests while its owner is suspended. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- 1 olga owns every photo, 2 max reads and has a chat with her, 3 fay follows her, 4 mia moderates, 5 ben is a stranger. Null is a visitor.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2411000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2412000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.photo(n integer) returns uuid language sql immutable as $$ select ('f2413000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,5) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0241-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0241'),null from unnest(array['olga','max','fay','mia','ben']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
update public.surface_switches set is_on=true where kind in ('post','message','club');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(3),pg_temp.member(1),'yes');
-- p_until null: until somebody lifts it.
create function pg_temp.decide(p_action text,p_until timestamptz default null,p_kind text default 'member_profile',p_item uuid default pg_temp.member(1)) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,p_item,1+(select count(*) from public.moderation_actions x where x.kind=p_kind and x.item_id=p_item),p_action,case when p_action='suspend' then 'spam' end,p_until,'x',1,
   pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(1) $$;

-- Photo 1 is on a post for everyone with words and a wine, 2 on one for members, 3 on one for followers, 4 on one without words, 5 in the chat with max,
-- 6 on a club, 7 on a post that a producer's page wrote, 8 on a producer's page, 9 on a post and in the chat. The last three come from no command yet.
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(n),pg_temp.actor(1),pg_temp.key(),repeat('a',64),9,'took_it','media-rights-test-1',clock_timestamp(),repeat('b',64),9,40,30 from generate_series(1,9) n;
create function pg_temp.pictures(n integer) returns jsonb language sql as $$ select jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(n),'description','Glass '||n)) $$;
create temporary table s_id(name text primary key,id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select s.id from pg_temp.s_id s where s.name=p $$;
insert into public.wine_pages(wine_id,added_by,producer,name,style) values(pg_temp.key(),pg_temp.member(5),'Estate 0241','Hill','red');
insert into s_id select 'wine',w.wine_id from public.wine_pages w where w.producer='Estate 0241';
create function pg_temp.post(n integer,p_audience text,p_text text,p_wines jsonb default '[]') returns uuid language plpgsql as $$
begin perform pg_temp.as_user(1);return (public.create_post(pg_temp.key(),jsonb_build_object('kind','create_post','asPage',null,'audience',p_audience,'text',p_text,'wines',p_wines,
 'photos',jsonb_build_object('shown','[]'::jsonb,'photos',pg_temp.pictures(n))))->>'postId')::uuid;end $$;
insert into s_id select 'open',pg_temp.post(1,'everyone','Open words',jsonb_build_array(jsonb_build_object('wineId',pg_temp.id('wine'),'editionId',null))) union all select 'members',pg_temp.post(2,'members','Words for members')
 union all select 'followers',pg_temp.post(3,'followers','Words for followers') union all select 'bare',pg_temp.post(4,'everyone',null) union all select 'both',pg_temp.post(9,'everyone','Here and in the chat');
create function pg_temp.send(who integer,p_to jsonb,p_photos jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.send_message(pg_temp.key(),jsonb_build_object('kind','send','to',p_to,'text','Hello','wine',null,'photos',p_photos));end $$;
insert into s_id select 'chat',(pg_temp.send(2,jsonb_build_object('kind','member','memberId',pg_temp.member(1),'from',pg_temp.member(2)),'[]')->>'chatId')::uuid;
select pg_temp.as_user(1);
select public.accept_chat(pg_temp.key(),jsonb_build_object('kind','accept','chatId',pg_temp.id('chat')))->>'outcome';
insert into s_id select 'letter '||n,(pg_temp.send(1,jsonb_build_object('kind','chat','chatId',pg_temp.id('chat')),pg_temp.pictures(n))->>'messageId')::uuid from unnest(array[5]) n;
insert into public.member_media_uses(kind,item_id,media_id,position) values('message',pg_temp.id('letter 5'),pg_temp.photo(9),2);
insert into s_id select 'club',(public.write_club(pg_temp.key(),jsonb_build_object('kind','start_club','name','Club 0241','about',null,'area',null,'access','public','photos',jsonb_build_object('shown','[]'::jsonb,'photos',pg_temp.pictures(6))))->>'clubId')::uuid;
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.key(),'Estate 0241','FR',pg_temp.member(5));
insert into s_id select 'page',g.page_id from public.producer_pages g where g.name='Estate 0241';
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.key(),pg_temp.id('page'),pg_temp.member(1),'x','accepted');
insert into public.posts(author_member_id,page_id,team_id,audience,text) select pg_temp.member(1),c.page_id,c.claim_id,'everyone','By the estate' from public.producer_claims c where c.page_id=pg_temp.id('page');
insert into s_id select 'estate',p.post_id from public.posts p where p.page_id=pg_temp.id('page');
insert into public.member_media_uses(kind,item_id,media_id,position) values('post',pg_temp.id('estate'),pg_temp.photo(7),1),('producer_page',pg_temp.id('page'),pg_temp.photo(8),1);

-- What one reader may load of photos 1 to 9, each by its number or a dash.
create function pg_temp.loads(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select string_agg(case when case when who is null then public.public_read_media(pg_temp.photo(n)) else public.read_media(pg_temp.photo(n)) end then n::text else '-' end,' ' order by n) from generate_series(1,9) n);end $$;
create function pg_temp.everybody() returns text language sql as $$ select string_agg(coalesce(w.name,'visitor')||': '||pg_temp.loads(w.i),', ' order by w.o) from (values('olga',1,1),('max',2,2),('fay',3,3),('mia',4,4),(null,null,5)) w(name,i,o) $$;
create function pg_temp.words(p jsonb) returns text language sql as $$ select coalesce(p->>'text','-')||' ['||coalesce((select string_agg(x->>'description',', ') from jsonb_array_elements(p->'photos') x),'')||']' $$;
-- What is listed: in the feed, alone, in the story of the wine, in the chat and on the club.
create function pg_temp.feed(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select string_agg(pg_temp.words(r),', ' order by r->>'text' nulls last) from jsonb_array_elements((case when who is null then public.public_feed('{"view":"latest"}') else public.read_feed('{"view":"latest"}') end)#>'{body,rows}') r
  where (r->>'postId')::uuid in (select s.id from pg_temp.s_id s));end $$;
create function pg_temp.elsewhere(who integer) returns text language plpgsql as $$
declare story jsonb;
begin perform pg_temp.as_user(who);
 story:=case when who is null then public.public_wine_story(pg_temp.id('wine'),null,null) else public.read_wine_story(pg_temp.id('wine'),null,null,null) end;
 return concat_ws(', ','alone '||pg_temp.words((case when who is null then public.public_post(pg_temp.id('open')) else public.read_post(pg_temp.id('open')) end)#>'{body,post}'),
  'in the story '||(select (r->>'text')||' ['||coalesce(r#>>'{photo,description}','')||']' from jsonb_array_elements(story#>'{body,rows}') r where r->>'kind'='post'),
  case when who in (1,2) then 'in the chat ['||(select string_agg(coalesce(x->>'description','without words'),', ' order by x->>'mediaId') from jsonb_array_elements(public.read_chat(pg_temp.id('chat'),null)->'messages') m,jsonb_array_elements(m->'photos') x)||']' end,
  case when who is not null then 'on the club ['||(select string_agg(x->>'description',', ') from jsonb_array_elements(public.read_clubs(jsonb_build_object('view','club','clubId',pg_temp.id('club')))#>'{body,photos}') x)||']' end);end $$;

-- Before, and what comes back.
create temporary table s_before as select pg_temp.everybody() loads,(select string_agg(coalesce(i::text,'visitor')||': '||pg_temp.feed(i)||'; '||pg_temp.elsewhere(i),E'\n') from unnest(array[1,2,3,null]) i) lists;
select is(loads,'olga: 1 2 3 4 5 6 7 8 9, max: 1 2 - 4 5 6 7 8 9, fay: 1 2 3 4 - 6 7 8 9, mia: 1 2 - 4 - 6 7 8 9, visitor: 1 - - 4 - 6 7 8 9','each photo loads for whoever sees an item with it') from s_before;
select is(pg_temp.feed(2),'By the estate [], Here and in the chat [Glass 9], Open words [Glass 1], Words for members [Glass 2], - [Glass 4]','the feed lists them');
create function pg_temp.as_before() returns text language sql as $$
 select case when b.loads=pg_temp.everybody() and b.lists=(select string_agg(coalesce(i::text,'visitor')||': '||pg_temp.feed(i)||'; '||pg_temp.elsewhere(i),E'\n') from unnest(array[1,2,3,null]) i) then 'as before' else 'not as before' end from pg_temp.s_before b $$;
select is(pg_temp.as_before(),'as before','a look changes nothing');

-- Suspended.
select is(pg_temp.after($$select pg_temp.decide('suspend')$$,'select pg_temp.everybody()'),'olga: 1 2 3 4 5 6 7 8 9, max: - - - - 5 6 7 8 9, fay: - - - - - 6 7 8 -, mia: - - - - - 6 7 8 -, visitor: - - - - - 6 7 8 -',
 'the photos on her own posts load for her alone; those in a chat, on a club and by a page stay');
select is(pg_temp.after($$select pg_temp.decide('suspend',now()+interval '7 days')$$,'select pg_temp.loads(2)'),'- - - - 5 6 7 8 9','also when it ends by itself later');
select pg_temp.decide('suspend');
select is(pg_temp.feed(w.i),w.listed,'the feed of '||w.name||' keeps the words') from (values(2,'max','By the estate [], Here and in the chat [], Open words [], Words for members [], - []'),
 (3,'fay','By the estate [], Here and in the chat [], Open words [], Words for followers [], Words for members [], - []'),(null,'a visitor','By the estate [], Here and in the chat [], Open words [], - []')) w(i,name,listed);
select is(pg_temp.feed(1),split_part(split_part((select lists from s_before),'1: ',2),';',1),'her own feed is as it was');
select is(pg_temp.elsewhere(2),'alone Open words [], in the story Open words [], in the chat [Glass 5, without words], on the club [Glass 6]','so do the post alone and the story, and the chat and the club keep their photos');
select is(pg_temp.elsewhere(null),'alone Open words [], in the story Open words []','the same for a visitor');
select is(pg_temp.elsewhere(1),'alone Open words [Glass 1], in the story Open words [Glass 1], in the chat [Glass 5, without words], on the club [Glass 6]','she sees all of it');
select pg_temp.as_user(1);
select is(jsonb_array_length(public.read_my_media(null)->'photos'),9,'and her own list has every photo');

-- A report copies what rests, and whoever judges it sees it.
select pg_temp.as_user(2);
select is(public.report_content(pg_temp.key(),'post',pg_temp.id('bare'),'spam',null)->>'outcome','done','a post can be reported then');
select is((select r.photo_ids from public.content_reports r where r.kind='post' and r.item_id=pg_temp.id('bare')),array[pg_temp.photo(4)],'with its photo');
select is(pg_temp.loads(4),'- - - 4 - 6 7 8 -','the moderator sees that one');
select is(pg_temp.loads(2),'- - - - 5 6 7 8 9','and whoever reported it doesn''t');

-- Lifted, or over.
select is(pg_temp.after($$select pg_temp.decide('lift')$$,$$select pg_temp.loads(2)||' '||pg_temp.feed(2)$$),'1 2 - 4 5 6 7 8 9 By the estate [], Here and in the chat [Glass 9], Open words [Glass 1], Words for members [Glass 2], - [Glass 4]','a lift brings them back');
select is(pg_temp.after($$select pg_temp.decide('lift'),pg_temp.decide('suspend')$$,'select pg_temp.loads(2)'),'- - - - 5 6 7 8 9','a new one hides them again');
select pg_temp.decide('lift');
select is(pg_temp.as_before(),'as before','once it is lifted everything is as it was, for everybody');
select is(pg_temp.after($$select pg_temp.decide('suspend',clock_timestamp()+interval '200 milliseconds'),pg_sleep(0.25)$$,'select pg_temp.as_before()'),'as before','and once it is over');
select is(pg_temp.after($$insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) select 'member_profile',pg_temp.member(2),1,'suspend','spam','x',1,pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(2)$$,
 'select pg_temp.loads(2)'),'1 2 - 4 5 6 7 8 9','whoever is suspended themselves reads what they read before');

-- Decided on something that readers see without her name: every photo stays, and its lift turns no report. A price, a page's post, and then one that
-- carries her name.
insert into s_id select 'price',gen_random_uuid();
insert into public.wine_prices(price_id,member_id,wine_id,amount_minor,currency,shop,seen_on) values(pg_temp.id('price'),pg_temp.member(1),pg_temp.id('wine'),1000,'EUR','A shop','2026-12-01');
create function pg_temp.reports(p_kind text,p_item text) returns void language plpgsql as $$ begin perform pg_temp.as_user(2);perform public.report_content(pg_temp.key(),p_kind,pg_temp.id(p_item),'spam',null);end $$;
create function pg_temp.told(p_item text) returns text language sql as $$ select (member_internal.report_outcome(r)).outcome from public.content_reports r where r.item_id=pg_temp.id(p_item) and r.reporter_actor_id=pg_temp.actor(2) $$;
create function pg_temp.over(p_kind text,p_item text,p_more text default '') returns text language sql as $$
 select pg_temp.after(format('select pg_temp.reports(%L,%L),pg_temp.decide(''suspend'',null,%L,pg_temp.id(%L))',p_kind,p_item,p_kind,p_item)||p_more,format('select pg_temp.as_before()||'', ''||pg_temp.loads(2)||'', ''||pg_temp.told(%L)',p_item)) $$;
select is(pg_temp.over(v.kind,v.item,l.more),v.answer||case when l.more<>'' then v.lifted else ', acted' end,'suspended over '||v.name||l.name) from (values('wine_price','price','a price','as before, 1 2 - 4 5 6 7 8 9',', acted'),
  ('post','estate','a page''s post','as before, 1 2 - 4 5 6 7 8 9',', acted'),('post','open','her own post','not as before, - - - - 5 6 7 8 9','x')) v(kind,item,name,answer,lifted),
 (values(1,'',''),(2,',pg_temp.decide(''lift'')',', and lifted')) l(o,more,name) where v.item<>'open' or l.o=1;
select is(pg_temp.over('post','open',',pg_temp.decide(''lift'')'),'as before, 1 2 - 4 5 6 7 8 9, reversed','a lift of that one turns both');
select is(pg_temp.after(format('select %s',q),'select pg_temp.loads(2)'),'- - - - 5 6 7 8 9','one of each, '||n) from (values('the price first',$$pg_temp.decide('suspend',null,'wine_price',pg_temp.id('price')),pg_temp.decide('suspend')$$),('the price last',$$pg_temp.decide('suspend'),pg_temp.decide('suspend',null,'wine_price',pg_temp.id('price'))$$)) v(n,q);
select is(pg_temp.after($$select pg_temp.decide('suspend',null,'post',pg_temp.id('estate')),pg_temp.as_user(1);update public.posts set deleted_at=now(),text=null where post_id=pg_temp.id('estate')$$,'select pg_temp.loads(2)'),'1 2 - 4 5 6 - 8 9','also once the page''s post is deleted');

-- Consent goes before all of it, as 0206 has it: those photos rest everywhere.
select is(pg_temp.after($$select pg_temp.as_user(1),public.set_member_consent(pg_temp.key(),false,'membership-test-1')$$,'select pg_temp.loads(2)||'' | ''||pg_temp.loads(1)'),'- - - - - - - - - | 1 2 3 4 5 6 7 8 9','a withdrawn consent also takes those in the chat and on the club');
select is(pg_temp.after($$select pg_temp.as_user(1),public.set_member_consent(pg_temp.key(),false,'membership-test-1'),pg_temp.decide('suspend')$$,'select pg_temp.loads(2)'),'- - - - - - - - -','so does both at once');

-- Nobody asks the rule from outside.
select is((select string_agg(r||' '||p.proname,', ') from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and p.proname in ('is_unsigned','photo_rests','can_read_media','item_photos','report_outcome')
 and has_function_privilege(r,p.oid,'execute')),null,'these functions are for the database alone');
select * from finish();
