-- 0234: reviews and posts in a wine's story. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this
-- file in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by src/test/contracts/pilot-story-sources-matrix.test.ts too,
-- which holds them against the fake of the port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 2 wes writes everything here, also for the page `estate`. 1 mia is anybody, 8 fay follows him, 5 max muted him, 3 ben blocks him, 4 bea is blocked by him.
-- 6 ned moderates, 7 pia writes too, 9 tom and 10 sue manage the page, and sue is suspended.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2341000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2342000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
create function pg_temp.key() returns uuid language sql as $$ select pg_temp.key(nextval('pg_temp.s_key')::integer) $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create function pg_temp.contact(who integer,p_kind text,whom integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(),p_kind,pg_temp.member(whom));end $$;
create function pg_temp.withdraw(who integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_consent(pg_temp.key(),false,'membership-test-1');end $$;
create function pg_temp.leave(who integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.close_membership(pg_temp.key());end $$;
create function pg_temp.off(who integer) returns void language sql as $$ update public.actors set disabled_at=now() where id=pg_temp.actor(who) $$;
-- Does the first, answers the second, and nothing of it stays.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text default 'hide',p_number integer default 1) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  values(p_kind,p_item,p_number,p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,10) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0234-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,10) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0234'),null from unnest(array['mia','wes','ben','bea','max','ned','pia','fay','tom','sue']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
update public.surface_switches set is_on=true where kind in ('post','wine_review');
select pg_temp.contact(5,'mute',2),pg_temp.contact(3,'block',2),pg_temp.contact(2,'block',4);
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(8),pg_temp.member(2),'yes'),(pg_temp.member(1),pg_temp.member(2),'requested');
select pg_temp.moderate('member_profile',pg_temp.member(10),'suspend');

-- The page `estate`. Its team took over from another one.
create function pg_temp.team(n text) returns uuid language sql immutable as $$ select pg_temp.key(case n when 'now' then 901 when 'earlier' then 902 end) $$;
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.key(900),'Estate 0234','FR',pg_temp.member(9));
insert into public.producer_saves(page_id,part,value,saved_by) values(pg_temp.key(900),'name','Estate 0234',pg_temp.member(9));
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.team('now'),pg_temp.key(900),pg_temp.member(9),'x','accepted'),(pg_temp.team('earlier'),pg_temp.key(900),pg_temp.member(7),'x','ended');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('now'),pg_temp.member(9),'manager'),(pg_temp.team('now'),pg_temp.member(10),'manager'),(pg_temp.team('now'),pg_temp.member(2),'writer');

-- Wines, each with a page of 2020. `hill/2016` is one vintage, `hill/nv` the wine without a year, `hill` the page alone.
create function pg_temp.wine(w text) returns uuid language sql immutable as $$ select md5('0234 '||split_part(w,'/',1))::uuid $$;
create function pg_temp.ed(w text) returns uuid language sql immutable as $$ select case when w like '%/%' then md5('0234 '||w)::uuid end $$;
insert into public.wine_pages(wine_id,added_by,producer,name,style,added_at) select pg_temp.wine(w),pg_temp.member(6),case w when 'side' then 'Other 0234' else 'Estate 0234' end,w,'red','2020-01-01' from unnest(array['hill','twin','side','many','full','cap']) w;
insert into public.wine_page_editions(edition_id,wine_id,year,added_at) select pg_temp.ed(w),pg_temp.wine(w),nullif(split_part(w,'/',2),'nv')::smallint,'2020-01-02' from unnest(array['hill/2016','hill/2018','hill/2021','hill/nv','twin/2016','twin/2021','side/2016']) w;

-- What was written, and when. Day 1 is 1 March 2026.
create function pg_temp.day(d numeric) returns timestamptz language sql immutable as $$ select timestamptz '2026-02-28 00:00:00+00'+d*interval '1 day' $$;
create temporary table s_item(name text primary key,kind text,id uuid);
create function pg_temp.id(n text) returns uuid language sql as $$ select s.id from pg_temp.s_item s where s.name=n $$;
create function pg_temp.review(n text,who integer,w text,d numeric,p_audience text default 'everyone',p_text text default 'Cherry.') returns void language sql as $$
 insert into pg_temp.s_item values(n,'wine_review',gen_random_uuid());
 insert into public.wine_reviews(review_id,member_id,wine_id,edition_id,audience,half_stars,text,written_at) values(pg_temp.id(n),pg_temp.member(who),pg_temp.wine(w),pg_temp.ed(w),p_audience,8,p_text,pg_temp.day(d)) $$;
create function pg_temp.names(n text,w text,d numeric) returns void language sql as $$
 insert into public.post_items(post_id,position,wine_id,edition_id,named_at) select pg_temp.id(n),(select count(*)+1 from public.post_items i where i.post_id=pg_temp.id(n)),pg_temp.wine(w),pg_temp.ed(w),pg_temp.day(d) $$;
create function pg_temp.post(n text,who integer,w text,d numeric,p_audience text default 'everyone',p_team text default null,p_text text default 'We drank it.') returns void language sql as $$
 insert into pg_temp.s_item values(n,'post',gen_random_uuid());
 insert into public.posts(post_id,author_member_id,audience,text,posted_at,page_id,team_id) values(pg_temp.id(n),pg_temp.member(who),p_audience,p_text,pg_temp.day(d),case when p_team is not null then pg_temp.key(900) end,pg_temp.team(p_team));
 select pg_temp.names(n,w,d) $$;
create function pg_temp.hide(n text) returns void language sql as $$ select pg_temp.moderate((select kind from pg_temp.s_item where name=n),pg_temp.id(n)) $$;

-- The whole story for a member, or for a visitor when who is null, all pages of it.
create function pg_temp.story(who integer,w text,p_only text default null,p_after text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);
 return case when who is null then public.public_wine_story(pg_temp.wine(w),pg_temp.ed(w),p_after) else public.read_wine_story(pg_temp.wine(w),pg_temp.ed(w),p_only,p_after) end->'body';end $$;
-- Its reviews and posts by name: a star before a new one, a plus before one's own.
create function pg_temp.short(p jsonb) returns text language sql as $$
 select coalesce(string_agg(case when (r->>'isNew')::boolean then '*' else '' end||case when r->>'own' is not null then '+' else '' end||coalesce(s.name,r->>'id'),' ' order by o),'none')
 from jsonb_array_elements(p->'rows') with ordinality x(r,o) left join pg_temp.s_item s on s.id=(r->>'id')::uuid where r->>'kind' in ('wine_review','post') $$;
create function pg_temp.reads(who integer,w text,p_only text default null) returns text language sql as $$ select pg_temp.short(pg_temp.story(who,w,p_only)) $$;
create function pg_temp.entry(who integer,w text,n text) returns jsonb language sql as $$ select r from jsonb_array_elements(pg_temp.story(who,w)->'rows') r where r->>'id'=pg_temp.id(n)::text $$;
create function pg_temp.watch(who integer,w text,d numeric) returns void language sql as $$ insert into public.wine_watches(member_id,wine_id,since,seen_until) values(pg_temp.member(who),pg_temp.wine(w),pg_temp.day(0),pg_temp.day(d)) $$;
-- How many are new, and the day up to which it is read. The same on the wine's page and in the list.
create function pg_temp.counts(who integer,w text) returns text language plpgsql as $$
declare one jsonb:=pg_temp.story(who,w)->'watch';two jsonb;
begin perform pg_temp.as_user(who);
 select r->'watch' into two from jsonb_array_elements(public.read_watched_wines()#>'{body,rows}') r where r->>'wineId'=(pg_temp.story(who,w)->>'wineId');
 return case when one=two then concat_ws(' to ',one->>'newCount',trim_scale((extract(epoch from (one->>'readTo')::timestamptz-pg_temp.day(0))/86400)::numeric(12,4))) else 'two answers' end;end $$;

-- Who may call what, and nothing new is open.
select is((select string_agg(p.proname||':'||r,' ') from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and p.proname like 'story_%' and has_function_privilege(r,p.oid,'execute')),null,'the inner functions, nobody');
select is((select string_agg(p.proname,' ' order by p.proname) from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proname in ('story_written','story_shows','story_view','watch_view') and p.prosecdef and p.provolatile='s' and p.proconfig @> array['search_path=""']),
 'story_shows story_view story_written watch_view','each has an empty search path and only reads');
select is((select string_agg(distinct m[1],' ' order by m[1]) from pg_proc p cross join lateral regexp_matches(p.prosrc,'public\.([a-z_]+)','g') m where p.proname in ('story_written','story_shows','story_view','watch_view')),
 'member_follows member_mutes member_profiles post_items posts producer_pages wine_page_editions wine_reviews wine_watches','they read these tables, and none of bottles, messages, comments or collections');

-- What an entry shows.
select pg_temp.review('long',2,'hill/2016',1,'everyone',repeat('é',401)),pg_temp.review('bare',2,'hill',2,'members',null),pg_temp.post('two',7,'hill/nv',3,'everyone',null,repeat('ß',400)),pg_temp.names('two','hill/2018',3),pg_temp.names('two','side/2016',3),
 pg_temp.post('page',2,'hill',4,'everyone','now',null);
update public.wine_reviews set changed_at=pg_temp.day(9) where review_id=pg_temp.id('long');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.key(n),pg_temp.actor(2),pg_temp.key(n+10),repeat('a',64),9,'took_it','photo-1',now(),repeat('b',64),9,800,600+n from generate_series(1,2) n;
insert into public.member_media_uses(kind,item_id,media_id,position,description) values('post',pg_temp.id('page'),pg_temp.key(1),2,'Later'),('post',pg_temp.id('page'),pg_temp.key(2),1,'First');
create function pg_temp.common(n text,d numeric,p_vintages jsonb) returns jsonb language sql as $$
 select jsonb_build_object('id',pg_temp.id(n),'kind',(select kind from pg_temp.s_item where name=n),'date',member_internal.moment(pg_temp.day(d)),'arrivedAt',member_internal.moment(pg_temp.day(d)),'isNew',false,'own',null,'vintages',p_vintages) $$;
create function pg_temp.v(w text,p jsonb) returns jsonb language sql as $$ select jsonb_build_object('editionId',pg_temp.ed(w),'vintage',p) $$;
select is(pg_temp.entry(null,'hill','long'),pg_temp.common('long',1,jsonb_build_array(pg_temp.v('hill/2016','2016')))||jsonb_build_object('source',jsonb_build_object('state','member','memberId',pg_temp.member(2),'handle','wes_0234','displayName','Wes_0234'),
 'halfStars',8,'text',repeat('é',400),'cut',true,'editedAt',member_internal.moment(pg_temp.day(9)),'byProducer',true),'a review: where it began, cut after 400 characters, and who works for the producer');
select is(pg_temp.entry(1,'hill','bare')-'source',pg_temp.common('bare',2,'[]')||'{"halfStars":8,"text":null,"cut":false,"editedAt":null,"byProducer":true}','one without a vintage and without words');
select is(pg_temp.entry(null,'hill','two'),pg_temp.common('two',3,jsonb_build_array(pg_temp.v('hill/2018','2018'),pg_temp.v('hill/nv','"non_vintage"')))||jsonb_build_object('source',jsonb_build_object('state','member','memberId',pg_temp.member(7),'handle','pia_0234','displayName','Pia_0234'),
 'text',repeat('ß',400),'cut',false,'photo',null),'a post: once, with each of its vintages of this wine from old to new, and 400 characters are not cut');
select is(pg_temp.entry(null,'hill','page'),pg_temp.common('page',4,'[]')||jsonb_build_object('source',jsonb_build_object('state','page','pageId',pg_temp.key(900),'name','Estate 0234'),
 'text',null,'cut',false,'photo',jsonb_build_object('mediaId',pg_temp.key(2),'description','First','width',800,'height',602)),'a page''s post: under the page''s name, with its first photo and nothing about who wrote it');
select is(pg_temp.entry(null,'side','two')->'vintages',jsonb_build_array(pg_temp.v('side/2016','2016')),'in the story of another wine it names that wine''s vintage alone');
select is(pg_temp.after('select pg_temp.withdraw(2)',$$select concat_ws(' ',pg_temp.entry(1,'hill','page')->'photo',pg_temp.entry(2,'hill','page')#>>'{photo,description}')$$),'null First','without their consent the photo is for its owner alone, and the page''s post stays');
select is(pg_temp.after($$select pg_temp.review('pia',7,'hill',5)$$,$$select pg_temp.entry(1,'hill','pia')->>'byProducer'$$),'false','somebody who never worked there');
select is(concat_ws(' / ',pg_temp.reads(1,'hill/2016'),pg_temp.reads(1,'hill/nv'),pg_temp.reads(1,'hill/2018'),pg_temp.reads(1,'hill'),pg_temp.reads(1,'side'),pg_temp.reads(1,'twin')),'long / two / two / page two bare long / two / none','each vintage, the whole wine, and the other wines');

-- Who finds what: for a visitor, anybody, a follower, the writer, who muted them, who blocks them, and whom they block. y: it is there. o: as one's own. x: refused.
delete from public.post_items where wine_id=pg_temp.wine('hill');delete from public.wine_reviews where wine_id=pg_temp.wine('hill');
create function pg_temp.finds(n text) returns text language plpgsql as $$
declare who integer;answer text:='';
begin
 foreach who in array array[null,1,8,2,5,3,4] loop
  begin answer:=answer||coalesce((select case when e->>'own' is null then 'y' when e->>'own'=(select coalesce((select audience from public.posts where post_id=pg_temp.id(n)),(select audience from public.wine_reviews where review_id=pg_temp.id(n)))) then 'o' else '?' end from pg_temp.entry(who,'hill',n) e where e is not null),'-');
  exception when insufficient_privilege then answer:=answer||'x';end;
 end loop;
 return answer;end $$;
select pg_temp.review('review',2,'hill',1),pg_temp.post('post',2,'hill',2),pg_temp.post('page_post',2,'hill',3,'everyone','now');
select is(pg_temp.after(format($f$update public.wine_reviews set audience=%1$L where review_id=pg_temp.id(%2$L);update public.posts set audience=%1$L where post_id=pg_temp.id(%2$L);%3$s$f$,audience,item,case state when 'plain' then '' when 'hidden' then format('select pg_temp.hide(%L)',item)
  when 'withdrawn' then 'select pg_temp.withdraw(2)' when 'account_off' then 'select pg_temp.off(2)' when 'left' then 'select pg_temp.leave(2)' when 'off_team' then 'select member_internal.end_page_place(pg_temp.key(900),pg_temp.member(2),''removed'',pg_temp.member(9))'
  when 'page_hidden' then 'select pg_temp.moderate(''producer_page'',pg_temp.key(900))' when 'page_lost' then 'update public.producer_claims set state=''taken_away'' where claim_id=pg_temp.team(''now'')' end),format('select pg_temp.finds(%L)',item)),want,concat_ws(', ',item,state,audience)) from (values
-- matrix
 ('review','plain','everyone','yyyo---'),
 ('review','plain','members','-yyo---'),
 ('review','plain','followers','--yo---'),
 ('review','plain','only_me','---o---'),
 ('review','hidden','everyone','-------'),
 ('review','withdrawn','everyone','---o---'),
 ('review','account_off','everyone','---x---'),
 ('review','left','everyone','---x---'),
 ('post','plain','everyone','yyyo---'),
 ('post','plain','members','-yyo---'),
 ('post','plain','followers','--yo---'),
 ('post','plain','only_me','---o---'),
 ('post','hidden','everyone','-------'),
 ('post','withdrawn','everyone','---o---'),
 ('post','account_off','everyone','---x---'),
 ('post','left','everyone','---x---'),
 ('page_post','plain','everyone','yyyoyyy'),
 ('page_post','plain','members','-yyoyyy'),
 ('page_post','hidden','everyone','-------'),
 ('page_post','withdrawn','everyone','yyyoyyy'),
 ('page_post','account_off','everyone','yyyxyyy'),
 ('page_post','left','everyone','yyyxyyy'),
 ('page_post','off_team','everyone','yyyyyyy'),
 ('page_post','off_team','members','-yyyyyy'),
 ('page_post','page_hidden','everyone','---o---'),
 ('page_post','page_lost','everyone','-------')
-- end of matrix
) m(item,state,audience,want);
select is(pg_temp.after($$select pg_temp.moderate('producer_page',pg_temp.key(900))$$,$$select concat_ws(' / ',pg_temp.reads(9,'hill'),pg_temp.reads(10,'hill'),pg_temp.reads(7,'hill'))$$),'page_post post review / post review / post review','a page that a moderator hid: for the team that runs it now, without who is suspended');

-- What is new, what is counted, and how far it is read.
select pg_temp.watch(1,'hill',5),pg_temp.watch(2,'hill',5);
select is(pg_temp.reads(1,'hill')||' / '||pg_temp.counts(1,'hill'),'page_post post review / 0 to 5','nothing came since');
select pg_temp.review('new1',7,'hill/2016',6),pg_temp.post('new2',7,'hill/2018',8);
select is(concat_ws(' / ',pg_temp.reads(1,'hill'),pg_temp.reads(1,'hill','new'),pg_temp.reads(1,'hill/2016','new'),pg_temp.counts(1,'hill'),pg_temp.reads(8,'hill','new'),pg_temp.reads(8,'hill')),
 '*new2 *new1 page_post post review / *new2 *new1 / *new1 / 2 to 8 / none / new2 new1 page_post post review','two came: for who watches the wine they are new, and for nobody else');
select is(pg_temp.after($$select pg_temp.post('mine',1,'hill',9,'only_me')$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill','new'),pg_temp.counts(1,'hill'),pg_temp.reads(1,'hill'))$$),'*new2 *new1 / 2 to 9 / +mine *new2 *new1 page_post post review','one''s own is never new and never counted, but it is read');
select is(pg_temp.after($$select pg_temp.review('mine',1,'hill',7)$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill','new'),pg_temp.counts(1,'hill'))$$),'*new2 *new1 / 2 to 8','also one in between');
select is(pg_temp.after($$select pg_temp.post('mine',1,'hill',8.5),pg_temp.post('mine_hidden',1,'hill',9),pg_temp.hide('mine_hidden')$$,$$select pg_temp.counts(1,'hill')$$),'2 to 8.5','of one''s own, one that a moderator hid doesn''t stand for the one before it');
select is(pg_temp.after($$select pg_temp.hide('new2')$$,$$select pg_temp.counts(1,'hill')$$)||' / '||pg_temp.after($$select pg_temp.contact(7,'block',1)$$,$$select pg_temp.counts(1,'hill')$$)||' / '||pg_temp.after($$select pg_temp.contact(1,'mute',7)$$,$$select pg_temp.counts(1,'hill')$$)
 ||' / '||pg_temp.after($$update public.posts set audience='followers' where post_id=pg_temp.id('new2')$$,$$select pg_temp.counts(1,'hill')$$),'1 to 6 / 0 to 5 / 0 to 5 / 1 to 6','what the reader may not see is not counted, and its day isn''t told');
select is(pg_temp.after($$select pg_temp.post('ours',2,'hill',9,'everyone','now')$$,$$select concat_ws(' / ',pg_temp.reads(2,'hill','new'),pg_temp.counts(2,'hill'),pg_temp.reads(1,'hill','new'))$$),'*new2 *new1 / 2 to 9 / *ours *new2 *new1','what somebody wrote for their page is their own');
select is(pg_temp.after($$select pg_temp.post('ours',2,'hill',9,'everyone','now');select member_internal.end_page_place(pg_temp.key(900),pg_temp.member(2),'removed',pg_temp.member(9))$$,$$select concat_ws(' / ',pg_temp.reads(2,'hill','new'),pg_temp.counts(2,'hill'))$$),'*ours *new2 *new1 / 3 to 9','until they are off its team');
select is(pg_temp.after($$select pg_temp.moderate('wine_page',pg_temp.wine('hill'));select pg_temp.as_user(1)$$,$$select concat_ws(' ',r->'wine',r#>>'{watch,newCount}',r#>'{watch,readTo}'=r#>'{watch,seenUntil}') from jsonb_array_elements(public.read_watched_wines()#>'{body,rows}') r$$),'null 0 t','a hidden wine page tells nothing of what came');

select is(pg_temp.after('update public.wine_watches set seen_until=pg_temp.day(8)',$$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$$)||', '||pg_temp.after('update public.wine_watches set seen_until=pg_temp.day(6)',$$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$$),
 'none / 0 to 8, *new2 / 1 to 8','what came at the very moment of the mark was read');
select is(pg_temp.after($$update public.wine_watches set seen_until=pg_temp.day(8);select pg_temp.names('new2','hill/2016',9)$$,$$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$$),'none / 0 to 8','also when it named one more vintage since');
select is(pg_temp.after($$select pg_temp.leave(7);update pg_temp.s_member set id=pg_temp.join_as(7,'pia_again_0234') where i=7;select pg_temp.post('again',7,'hill',9,'only_me')$$,$$select pg_temp.reads(7,'hill')$$),'+again page_post post review','somebody who left and joined again has what they wrote since, as their own');
create function pg_temp.again(p_first text) returns text language sql as $$ select pg_temp.after(p_first||$f$;select pg_temp.leave(7);update pg_temp.s_member set id=pg_temp.join_as(7,'pia_again_0234') where i=7;select pg_temp.post('again',7,'hill',9)$f$,
 $f$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$f$) $$;
select is(pg_temp.again('select 1')||', '||pg_temp.again($$select pg_temp.contact(1,'mute',7)$$),'*again / 1 to 9, none / 0 to 5','whom the reader muted stays muted after they join again');
select is(pg_temp.after($$select pg_temp.contact(7,'mute',1)$$,$$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$$),'*new2 *new1 / 2 to 8','a mute by the writer hides nothing from the reader');
select is(pg_temp.after($$select pg_temp.moderate('member_profile',pg_temp.member(7))$$,$$select string_agg((r->'source')::text,' ') from jsonb_array_elements(pg_temp.story(1,'hill')->'rows') r where (r->>'isNew')::boolean$$),
 (select concat_ws(' ',h,h) from jsonb_build_object('state','hidden','memberId',pg_temp.member(7)) h),'what stands under a name that a moderator hid is there without the name');

-- A post that named the wine later than it was posted.
select is(pg_temp.after($$select pg_temp.post('old',7,'side',1);select pg_temp.names('old','hill/2016',9)$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill'),pg_temp.reads(1,'hill','new'),pg_temp.counts(1,'hill'),pg_temp.entry(1,'hill','old')->>'date'=member_internal.moment(pg_temp.day(1)),pg_temp.entry(1,'hill','old')->>'arrivedAt'=member_internal.moment(pg_temp.day(9)))$$),
 '*new2 *new1 page_post post *old review / *new2 *new1 *old / 3 to 9 / t / t','it stands under its own day, and is new since it named the wine');
select is(pg_temp.after($$select pg_temp.names('post','hill/2016',9)$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill','new'),pg_temp.reads(1,'hill/2016','new'),pg_temp.counts(1,'hill'),pg_temp.reads(1,'hill/2016'),pg_temp.entry(1,'hill/2016','post')->>'arrivedAt'=member_internal.moment(pg_temp.day(2)))$$),
 '*new2 *new1 / *new1 / 2 to 8 / *new1 post / t','one more vintage of it doesn''t make the post new');
select is(pg_temp.after($$select pg_temp.names('new2','hill/2016',7)$$,$$select concat_ws(' ',pg_temp.counts(1,'hill'),pg_temp.entry(1,'hill','new2')->>'arrivedAt'=member_internal.moment(pg_temp.day(7)))$$),'2 to 7 t','the earliest of two days is its arrival');

-- Through the commands of the app.
select pg_temp.as_user(7);
select is(pg_temp.after(format('select public.write_wine_review(pg_temp.key(),%L);select public.create_post(pg_temp.key(),%L)',jsonb_build_object('kind','write_review','wineId',pg_temp.wine('side'),'editionId',pg_temp.ed('side/2016'),'halfStars',9,'text','Said so.','audience','everyone'),
  jsonb_build_object('kind','create_post','asPage',null,'audience','everyone','text','Wrote so.','wines',jsonb_build_array(jsonb_build_object('wineId',pg_temp.wine('side'),'editionId',null)),'photos',null)),
 $$select string_agg(concat_ws(' ',r->>'kind',r->>'text',r#>>'{vintages,0,vintage}',r->'date'=r->'arrivedAt'),', ' order by o) from jsonb_array_elements(pg_temp.story(1,'side')->'rows') with ordinality x(r,o) where o<3$$),'post Wrote so. t, wine_review Said so. 2016 t','a review and a post are there once they are saved');

-- Pages that were merged. Pia reviewed 2016 on both, and changed the older one last.
create function pg_temp.merge() returns void language sql as $$ update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('twin') $$;
select is(pg_temp.after($$select pg_temp.review('twin1',7,'twin/2016',9),pg_temp.merge()$$,$$select pg_temp.reads(1,'hill')||' / '||pg_temp.counts(1,'hill')$$),'*twin1 *new2 page_post post review / 2 to 9','of two reviews of one vintage the one that was written last stands');
select is(pg_temp.after($$select pg_temp.review('twin1',7,'twin/2016',9),pg_temp.merge();update public.wine_reviews set changed_at=pg_temp.day(10) where review_id=pg_temp.id('new1')$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill'),pg_temp.reads(1,'hill','new'),pg_temp.counts(1,'hill'))$$),
 '*new2 *new1 page_post post review / *new2 *new1 / 2 to 8','or the one that was changed last, and the other is nowhere');
select is(pg_temp.after($$select pg_temp.names('new2','twin/2016',8),pg_temp.names('new2','twin/2021',8),pg_temp.names('new2','hill/2016',8),pg_temp.merge()$$,$$select concat_ws(' / ',pg_temp.short(jsonb_build_object('rows',jsonb_path_query_array(pg_temp.story(1,'twin'),'$.rows[*] ? (@.kind=="post")'))),
  pg_temp.entry(1,'twin/2021','new2')->'vintages'=jsonb_build_array(pg_temp.v('hill/2016','2016'),pg_temp.v('hill/2018','2018'),pg_temp.v('hill/2021','2021')))$$),'*new2 page_post post / t','a post that names both is one entry, with each vintage once as it is now');
select is(pg_temp.after($$select pg_temp.names('new2','twin',3),pg_temp.merge()$$,$$select pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill')$$),'*new1 / 1 to 6','it arrived when it named the first of the two');
select is(pg_temp.after($$select pg_temp.review('wes16',2,'twin/2016',9),pg_temp.merge()$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill/2016'),pg_temp.entry(1,'hill','wes16')->'vintages'=jsonb_build_array(pg_temp.v('hill/2016','2016')),pg_temp.entry(1,'hill','wes16')->'byProducer')$$),
 '*wes16 *new1 / t / true','a review of the other page is in the story of its vintage, which it names as it is now');

-- One that is closed to the reader takes no other along. The newest is asked about first.
select is(pg_temp.after($$select pg_temp.hide('new2')$$,$$select pg_temp.reads(1,'hill')$$),'*new1 page_post post review','a post that a moderator hid, before a review of the same person');
select is(pg_temp.after($$select pg_temp.post('page_later',2,'hill',9,'everyone','now'),pg_temp.hide('page_later')$$,$$select pg_temp.reads(1,'hill')$$),'*new2 *new1 page_post post review','and one of a page, before another post of that page');
select is(pg_temp.after($$select pg_temp.hide('post');select pg_temp.withdraw(2)$$,$$select pg_temp.reads(2,'hill')$$),'*new2 *new1 +page_post +review','without their consent the writer still finds the rest of their own');
select is(pg_temp.after($$select pg_temp.post('later',2,'hill',9)$$,$$select pg_temp.reads(3,'hill')$$),'new2 new1 page_post','whoever blocks the writer still finds the page''s post');
select is(pg_temp.after($$select pg_temp.post('before',7,'hill',9,'everyone','earlier');update public.producer_claims set state='taken_away' where claim_id=pg_temp.team('earlier')$$,$$select pg_temp.reads(1,'hill')$$),'*new2 *new1 page_post post review','a team that lost the page over a false claim takes only its own along');
select is(pg_temp.after($$select pg_temp.post('before',7,'hill',9,'everyone','earlier')$$,$$select pg_temp.reads(1,'hill')||' / '||pg_temp.reads(7,'hill')$$),'*before *new2 *new1 page_post post review / before +new2 +new1 page_post post review','one that only ended keeps its posts, and they are nobody''s own');

-- Pages. Reviews and posts, with hidden ones between them, in the order of the port: by date, arrival, kind and id. The first page ends among some
-- of one date, where posts that arrived later stand before the reviews. The second ends among some of one moment, where reviews have the lower ids.
insert into s_item select 'm'||n,case when n%3=0 then 'wine_review' else 'post' end,overlay(gen_random_uuid()::text placing case when n%3=0 then '1' else 'e' end from 1 for 1)::uuid from generate_series(1,60) n;
create function pg_temp.at(n integer) returns timestamptz language sql immutable as $$ select pg_temp.day(case when n>45 then 15 when n>14 then 17 else 20-n/10.0 end) $$;
create function pg_temp.came(n integer) returns timestamptz language sql immutable as $$ select pg_temp.at(n)+case when n between 15 and 45 and n%3>0 then n%5 else 0 end*interval '1 hour' $$;
set local session_replication_role=replica;
insert into public.wine_reviews(review_id,member_id,wine_id,audience,half_stars,written_at) select s.id,pg_temp.key(5000+n),pg_temp.wine('many'),'everyone',5,pg_temp.at(n) from generate_series(1,60) n join s_item s on s.name='m'||n where s.kind='wine_review';
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,display_name) select pg_temp.key(5000+n),pg_temp.key(6000+n),pg_temp.key(7000+n),'many_0234_'||n,'Many' from generate_series(1,60) n where n%3=0;
insert into public.actors(id,auth_user_id) select pg_temp.key(6000+n),pg_temp.account(6000+n) from generate_series(1,60) n where n%3=0;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(6000+n),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0234-many-'||n||'@terroir.local','','{}','{}',now(),now() from generate_series(1,60) n where n%3=0;
set local session_replication_role=origin;
insert into public.posts(post_id,author_member_id,audience,text,posted_at) select s.id,pg_temp.member(7),'everyone','x',pg_temp.at(n) from generate_series(1,60) n join s_item s on s.name='m'||n where s.kind='post';
insert into public.post_items(post_id,position,wine_id,named_at) select s.id,1,pg_temp.wine('many'),pg_temp.came(n) from generate_series(1,60) n join s_item s on s.name='m'||n where s.kind='post';
select pg_temp.hide('m'||n) from generate_series(1,60) n where n%7 in (0,3);
create function pg_temp.walk(who integer,w text,p_only text default null) returns text language plpgsql as $$
declare j jsonb;m text;r text:='';k integer:=0;
begin loop j:=pg_temp.story(who,w,p_only,m);r:=r||jsonb_array_length(j->'rows')||' ('||pg_temp.short(j)||') ';m:=j->>'next';k:=k+1;exit when m is null or k>9;end loop;return trim(r);end $$;
create function pg_temp.wanted() returns text language sql as $$
 with l as (select s.name,row_number() over(order by pg_temp.at(substr(s.name,2)::integer) desc,pg_temp.came(substr(s.name,2)::integer) desc,s.kind collate "C" desc,s.id::text collate "C" desc) n from pg_temp.s_item s where s.name ~ '^m[0-9]+$' and substr(s.name,2)::integer%7 not in (0,3)),
  p as (select (n-1)/20 g,count(*) c,string_agg(name,' ' order by n) t from l group by 1)
 select string_agg((c+case when g=2 then 1 else 0 end)||' ('||t||')',' ' order by g) from p $$;
select is(pg_temp.walk(1,'many'),pg_temp.wanted(),'three pages with the wine page at the end, filled after what is hidden was left out, and nothing twice or lost');
select is(pg_temp.walk(null,'many'),pg_temp.wanted(),'the same for a visitor');
insert into s_item select 'f'||n,'post',gen_random_uuid() from generate_series(1,20) n;
insert into public.posts(post_id,author_member_id,audience,text,posted_at) select s.id,pg_temp.member(7),'everyone','x',pg_temp.day(30) from s_item s where s.name ~ '^f[0-9]';
insert into public.post_items(post_id,position,wine_id,named_at) select s.id,1,pg_temp.wine('full'),pg_temp.day(30) from s_item s where s.name ~ '^f[0-9]';
select is((select concat_ws(' ',jsonb_array_length(j->'rows'),j->>'next' is not null,jsonb_array_length(pg_temp.story(1,'full',null,j->>'next')->'rows')) from pg_temp.story(1,'full') j),'20 t 1','a page full of posts, and the wine page on the next');
select is(pg_temp.after($$update public.wine_pages set added_at='2030-01-01' where wine_id=pg_temp.wine('full');select pg_temp.hide('f1')$$,$$select concat_ws(' ',jsonb_array_length(j->'rows'),j->'next') from pg_temp.story(1,'full') j$$),'20 null','exactly one page has no next');

-- The count stops at a hundred, and what to read up to is still the last that came. Each came in the opposite order of its date.
set local track_functions='all';
create function pg_temp.asks(q text) returns text language plpgsql as $$ declare o constant oid:='member_internal.can_see(uuid,text,uuid)'::regprocedure;before bigint:=coalesce(pg_stat_get_xact_function_calls(o),0);answer text;
begin execute q into answer;return answer||', '||coalesce(pg_stat_get_xact_function_calls(o),0)-before||' asked';end $$;
insert into s_item select 'c'||n,'post',gen_random_uuid() from generate_series(1,130) n;
insert into public.posts(post_id,author_member_id,audience,text,posted_at) select s.id,pg_temp.member(7),'everyone','x',pg_temp.day(30-substr(s.name,2)::integer/10.0) from s_item s where s.name ~ '^c[0-9]';
insert into public.post_items(post_id,position,wine_id,named_at) select s.id,1,pg_temp.wine('cap'),pg_temp.day(30+substr(s.name,2)::integer/10.0) from s_item s where s.name ~ '^c[0-9]';
select pg_temp.watch(1,'cap',20);
select is(pg_temp.counts(1,'cap'),'100 to 43','a hundred new ones, up to the last of all');
select is(pg_temp.after($$update public.post_items set named_at=pg_temp.day(19) where wine_id=pg_temp.wine('cap') and post_id in (select id from pg_temp.s_item where name ~ '^c([1-9]|[12][0-9]|3[01])$')$$,$$select pg_temp.counts(1,'cap')$$),'99 to 43','and ninety-nine are ninety-nine');
select is(pg_temp.after($$insert into public.wine_page_editions(edition_id,wine_id,year,added_at) values(pg_temp.key(903),pg_temp.wine('cap'),2020,pg_temp.day(50))$$,$$select pg_temp.counts(1,'cap')$$),'100 to 50','with a new vintage it is a hundred still');
select is(pg_temp.walk(1,'cap','new'),(select string_agg(c||' ('||t||')',' ' order by g) from (select (n-1)/20 g,count(*) c,string_agg('*c'||n,' ' order by n) t from generate_series(1,130) n group by 1) p),'all that is new, on seven pages');
create function pg_temp.listed() returns text language plpgsql as $$ begin perform pg_temp.as_user(1);return (select r#>>'{watch,newCount}' from jsonb_array_elements(public.read_watched_wines()#>'{body,rows}') r where r->>'wineId'=pg_temp.wine('cap')::text);end $$;
delete from public.wine_watches where wine_id<>pg_temp.wine('cap');
select is(pg_temp.asks('select pg_temp.listed()'),'100, 100 asked','it asks about no more than it counts');
select is(pg_temp.asks($$select pg_temp.reads(null,'cap')$$),(select string_agg('c'||n,' ' order by n) from generate_series(1,20) n)||', 21 asked','and a page about one more than it shows, the last in date first');
select is(pg_temp.after($$select pg_temp.contact(7,'block',1)$$,$$select pg_temp.asks('select pg_temp.listed()')$$),'0, 1 asked','a writer who is shut to the reader costs one question');
select is(pg_temp.after(f,$$select pg_temp.asks('select pg_temp.listed()')$$),'0, 1 asked',w) from (values('select pg_temp.withdraw(7)','also without their consent'),('select pg_temp.off(7)','or while their account is off')) v(f,w);
select is(pg_temp.after($$update public.posts set page_id=pg_temp.key(900),team_id=pg_temp.team('now') where post_id in (select i.post_id from public.post_items i where i.wine_id=pg_temp.wine('cap'));select pg_temp.moderate('producer_page',pg_temp.key(900))$$,$$select pg_temp.asks('select pg_temp.listed()')$$),'0, 3 asked','and so does a team, with two about its page');
select is(pg_temp.after($$update public.posts set author_member_id=pg_temp.member(1) where post_id in (select id from pg_temp.s_item where name ~ '^c[0-9]')$$,$$select pg_temp.asks('select pg_temp.listed()')||' / '||pg_temp.counts(1,'cap')$$),'0, 1 asked / 0 to 43','of one''s own it asks about the last alone');
select is(pg_temp.after($$update public.posts set author_member_id=pg_temp.member(1) where post_id=pg_temp.id('c130')$$,$$select pg_temp.counts(1,'cap')$$),'100 to 43','one''s own doesn''t stand in for a new one');
select is(pg_temp.after($$update public.posts set author_member_id=pg_temp.member(1) where post_id in (select id from pg_temp.s_item where name ~ '^c[0-9]');delete from public.wine_watches$$,$$select pg_temp.asks('select jsonb_array_length(pg_temp.story(1,''cap'')->''rows'')::text')$$),'20, 21 asked','and a page of one''s own is a page');
select is(pg_temp.after($$update public.posts set audience='only_me' where post_id in (select id from pg_temp.s_item where name ~ '^c[0-9]')$$,$$select pg_temp.asks('select pg_temp.listed()')$$),'0, 0 asked','and about nothing that its audience leaves out');

select * from finish();
