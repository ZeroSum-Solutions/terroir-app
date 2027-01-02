-- 0244: tastings and lessons by a page in a wine's story, and one walk for all watched wines. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by
-- src/test/contracts/pilot-story-sources-matrix.test.ts too, which holds them against the fake of the port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 2 wes writes everything here: reviews, posts, lessons for the page `estate`, and the clubs that he runs with 9 tom. 1 mia is anybody, 8 fay follows him, 5 max muted him,
-- 3 ben blocks him, 4 bea is blocked by him. 6 ned moderates. 7 pia writes too. 9 tom manages the page.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2441000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2442000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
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
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)
  values(p_kind,p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,14) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0244-'||i||'@example.test',now(),now(),now() from generate_series(1,14) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0244'),null from unnest(array['mia','wes','ben','bea','max','ned','pia','fay','tom','sam','ivy','asa','ray','kim']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
update public.surface_switches set is_on=true where kind in ('post','wine_review','lesson','producer_page','club','club_event');
select pg_temp.contact(5,'mute',2),pg_temp.contact(3,'block',2),pg_temp.contact(2,'block',4);
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(8),pg_temp.member(2),'yes');

-- The page `estate`. Its team took over from another one, that of Pia.
create function pg_temp.team(n text) returns uuid language sql immutable as $$ select pg_temp.key(case n when 'now' then 901 when 'earlier' then 902 end) $$;
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.key(900),'Estate 0244','FR',pg_temp.member(9));
insert into public.producer_saves(page_id,part,value,saved_by) values(pg_temp.key(900),'name','Estate 0244',pg_temp.member(9));
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.team('now'),pg_temp.key(900),pg_temp.member(9),'x','accepted'),(pg_temp.team('earlier'),pg_temp.key(900),pg_temp.member(7),'x','ended');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.team('now'),pg_temp.member(9),'manager'),(pg_temp.team('now'),pg_temp.member(2),'writer');

-- Wines, each with a page of 2020. `hill/2016` is one vintage, `hill/nv` the wine without a year, `hill` the page alone.
create function pg_temp.wine(w text) returns uuid language sql immutable as $$ select md5('0244 '||split_part(w,'/',1))::uuid $$;
create function pg_temp.ed(w text) returns uuid language sql immutable as $$ select case when w like '%/%' then md5('0244 '||w)::uuid end $$;
insert into public.wine_pages(wine_id,added_by,producer,name,style,added_at) select pg_temp.wine(w),pg_temp.member(6),'Estate 0244',w,'red','2020-01-01' from unnest(array['hill','twin','side','clubs','both']||array(select 'w'||n from generate_series(1,40) n)) w;
insert into public.wine_page_editions(edition_id,wine_id,year,added_at) select pg_temp.ed(w),pg_temp.wine(w),nullif(split_part(w,'/',2),'nv')::smallint,'2020-01-02' from unnest(array['hill/2016','hill/2018','hill/nv','twin/2016','twin/2021','side/2016']||array(select 'both/'||y from generate_series(2001,2016) y)) w;

-- What was written, planned and poured, and when. Day 1 is 1 March 2026.
create function pg_temp.day(d numeric) returns timestamptz language sql immutable as $$ select timestamptz '2026-02-28 00:00:00+00'+d*interval '1 day' $$;
create temporary table s_item(name text primary key,kind text,id uuid);
create function pg_temp.id(n text) returns uuid language sql as $$ select s.id from pg_temp.s_item s where s.name=n $$;
create function pg_temp.review(n text,who integer,w text,d numeric,p_audience text default 'everyone') returns void language sql as $$
 insert into pg_temp.s_item values(n,'wine_review',gen_random_uuid());
 insert into public.wine_reviews(review_id,member_id,wine_id,edition_id,audience,half_stars,text,written_at) values(pg_temp.id(n),pg_temp.member(who),pg_temp.wine(w),pg_temp.ed(w),p_audience,8,'Cherry.',pg_temp.day(d)) $$;
create function pg_temp.post(n text,who integer,w text,d numeric,p_audience text default 'everyone',p_team text default null) returns void language sql as $$
 insert into pg_temp.s_item values(n,'post',gen_random_uuid());
 insert into public.posts(post_id,author_member_id,audience,text,posted_at,page_id,team_id) values(pg_temp.id(n),pg_temp.member(who),p_audience,'We drank it.',pg_temp.day(d),case when p_team is not null then pg_temp.key(900) end,pg_temp.team(p_team));
 insert into public.post_items(post_id,position,wine_id,edition_id,named_at) values(pg_temp.id(n),1,pg_temp.wine(w),pg_temp.ed(w),pg_temp.day(d)) $$;
create function pg_temp.version(n text,p_version integer,d numeric,w text[]) returns void language sql as $$
 insert into public.lesson_versions(lesson_id,version,note,content,published_by,published_at) values(pg_temp.id(n),p_version,case when p_version>1 then 'Clearer' end,jsonb_build_object('title',n||repeat(' again',p_version-1),'summary','About '||n||repeat(' again',p_version-1),'sections',jsonb_build_array(jsonb_build_object('heading','One','text','Words')),
  'sources',jsonb_build_array(jsonb_build_object('title','A book','by','Some Press','url',null)),'wines',(select coalesce(jsonb_agg(jsonb_build_object('wineId',pg_temp.wine(x),'editionId',pg_temp.ed(x))),'[]') from unnest(w) x)),pg_temp.member(2),pg_temp.day(d)) $$;
-- By Terroir when there is no team.
create function pg_temp.lesson(n text,w text[],d numeric,p_team text default 'now') returns void language sql as $$
 insert into pg_temp.s_item values(n,'lesson',gen_random_uuid());
 insert into public.lessons(lesson_id,author,page_id,team_id,published_at) values(pg_temp.id(n),case when p_team is null then 'terroir' else 'producer' end,case when p_team is not null then pg_temp.key(900) end,pg_temp.team(p_team),pg_temp.day(d));
 select pg_temp.version(n,1,d,w) $$;
create function pg_temp.club(n text,p_access text) returns void language sql as $$
 insert into pg_temp.s_item values(n,'club',gen_random_uuid());
 insert into public.clubs(club_id,name,access,changed_by,private_since) values(pg_temp.id(n),initcap(n)||' 0244',p_access,pg_temp.member(2),case when p_access='private' then now() end);
 insert into public.club_members(club_id,actor_id,member_id,place,since,organiser_since) select pg_temp.id(n),pg_temp.actor(i),pg_temp.member(i),p,now(),case when p='organiser' then now() end
  from (values(2,'organiser'),(9,'organiser'),(10,'member'),(11,'invited'),(12,'asked'),(13,'member')) v(i,p);
 insert into public.club_removals(club_id,actor_id,member_id,since,late) values(pg_temp.id(n),pg_temp.actor(14),pg_temp.member(14),now(),false) $$;
-- d: when it starts. A pour is shown on a day, or null while it is covered.
create function pg_temp.pour(n text,w text,d numeric) returns void language sql as $$
 insert into public.event_wines(event_id,position,wine_id,edition_id,shown_at) select pg_temp.id(n),(select count(*)+1 from public.event_wines x where x.event_id=pg_temp.id(n)),pg_temp.wine(w),pg_temp.ed(w),pg_temp.day(d) $$;
create function pg_temp.tasting(n text,c text,d numeric,w text,p_shown numeric,p_audience text default 'everyone') returns void language sql as $$
 insert into pg_temp.s_item values(n,'club_event',gen_random_uuid());
 insert into public.club_events(event_id,club_id,title,about,area,address,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by)
  values(pg_temp.id(n),pg_temp.id(c),n,'Secret words','Secret area','Secret address',p_audience,p_shown is null,pg_temp.day(d) at time zone 'Europe/Paris','Europe/Paris',90,pg_temp.day(d),pg_temp.day(d)+interval '90 minutes',pg_temp.member(2));
 select pg_temp.pour(n,w,p_shown) $$;
create function pg_temp.hide(n text) returns void language sql as $$ select pg_temp.moderate((select kind from pg_temp.s_item where name=n),pg_temp.id(n)) $$;

-- The story for a member, or for a visitor when who is null.
create function pg_temp.story(who integer,w text,p_only text default null,p_after text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);
 return case when who is null then public.public_wine_story(pg_temp.wine(w),pg_temp.ed(w),p_after) else public.read_wine_story(pg_temp.wine(w),pg_temp.ed(w),p_only,p_after) end->'body';end $$;
-- What is in it by name: a star before a new one, a plus before one's own. Without the page and its vintages.
create function pg_temp.short(p jsonb) returns text language sql as $$
 select coalesce(string_agg(case when (r->>'isNew')::boolean then '*' else '' end||case when r->>'own' is not null then '+' else '' end||coalesce(s.name,r->>'id'),' ' order by o),'none')
 from jsonb_array_elements(p->'rows') with ordinality x(r,o) left join pg_temp.s_item s on s.id=(r->>'id')::uuid where r->>'kind'<>'wine_statement' $$;
create function pg_temp.reads(who integer,w text,p_only text default null) returns text language sql as $$ select pg_temp.short(pg_temp.story(who,w,p_only)) $$;
create function pg_temp.entry(who integer,w text,n text) returns jsonb language sql as $$ select r from jsonb_array_elements(pg_temp.story(who,w)->'rows') r where r->>'id'=pg_temp.id(n)::text $$;
create function pg_temp.watch(who integer,w text,d numeric,p_since numeric default 0) returns void language sql as $$ insert into public.wine_watches(member_id,wine_id,since,seen_until) values(pg_temp.member(who),pg_temp.wine(w),pg_temp.day(p_since),pg_temp.day(d)) $$;
-- How many are new, and the day up to which it is read. The same on the wine's page and in the list.
create function pg_temp.counts(who integer,w text) returns text language plpgsql as $$
declare one jsonb:=pg_temp.story(who,w)->'watch';two jsonb;
begin perform pg_temp.as_user(who);
 select r->'watch' into two from jsonb_array_elements(public.read_watched_wines()#>'{body,rows}') r where r->>'wineId'=(pg_temp.story(who,w)->>'wineId');
 return case when one=two then concat_ws(' to ',one->>'newCount',trim_scale((extract(epoch from (one->>'readTo')::timestamptz-pg_temp.day(0))/86400)::numeric(12,4))) else 'two answers' end;end $$;

-- Who may call what, and nothing new is open.
select is((select string_agg(p.proname||':'||r,' ') from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and (p.proname like 'story_%' or p.proname='watch_view')
 and has_function_privilege(r,p.oid,'execute')),null,'the inner functions, nobody');
select is((select string_agg(p.proname||'('||pg_get_function_identity_arguments(p.oid)||')','; ' order by p.proname) from pg_proc p where p.pronamespace='member_internal'::regnamespace and (p.proname like 'story_%' or p.proname='watch_view') and p.prosecdef and p.provolatile='s' and p.proconfig @> array['search_path=""']),
 'story_entries(p_actor uuid, p_wines uuid[], p_since timestamp with time zone[], p_edition_id uuid, p_for text, p_mark text[], p_most integer); story_shows(p_actor uuid, p_wine_id uuid, p_kind text, p_id uuid); story_view(p_reader member_profiles, p_wine_id uuid, p_edition_id uuid, p_only text, p_after text); story_vintages(p_wine_id uuid, p_editions uuid[]); watch_view(p_actor uuid, p_wines uuid[], p_since timestamp with time zone[], p_seen_until timestamp with time zone[])',
 'each has an empty search path and only reads, and none of the earlier ones is left beside them');
select is((select string_agg(distinct m[1],' ' order by m[1]) from pg_proc p cross join lateral regexp_matches(p.prosrc,'public\.([a-z_]+)','g') m where p.pronamespace='member_internal'::regnamespace and (p.proname like 'story_%' or p.proname='watch_view')),
 'club_events club_members clubs event_wines lesson_versions lessons member_follows member_mutes member_profiles post_items posts wine_page_editions wine_pages wine_reviews wine_watches','they read these tables, and none of seats, notes, bottles, messages or comments');

-- What an entry shows.
select pg_temp.club('open','public'),pg_temp.tasting('two','open',20,'hill/nv',3),pg_temp.pour('two','hill/2016',5),pg_temp.pour('two','side/2016',2),pg_temp.pour('two','hill/2018',null),pg_temp.lesson('ours',array['hill/2018','hill','hill/2016','side'],4),pg_temp.lesson('theirs',array['hill'],1,null);
create function pg_temp.v(w text,p jsonb) returns jsonb language sql as $$ select jsonb_build_object('editionId',pg_temp.ed(w),'vintage',p) $$;
select is(pg_temp.entry(null,'hill','two'),jsonb_build_object('kind','club_event','id',pg_temp.id('two'),'date','2026-03-20T00:00:00.000000Z','arrivedAt',member_internal.moment(pg_temp.day(3)),'isNew',false,'own',null,
 'vintages',jsonb_build_array(pg_temp.v('hill/2016','2016'),pg_temp.v('hill/nv','"non_vintage"')),'source',jsonb_build_object('state','club','clubId',pg_temp.id('open'),'name','Open 0244'),'title','two',
 'time','{"startsAt":"2026-03-20T00:00:00.000000Z","startsLocal":"2026-03-20T01:00","timeZone":"Europe/Paris","endsAt":"2026-03-20T01:30:00.000000Z","endsLocal":"2026-03-20T02:30"}'::jsonb),
 'a tasting: once, at its start, here since the first of this wine was shown, with the vintages that are shown, and without its address, its words or its guests');
select is(pg_temp.entry(2,'hill','two')=pg_temp.entry(null,'hill','two'),true,'its organiser reads the same, and isn''t told of the vintage that is covered');
select is(pg_temp.entry(1,'side','two')->'vintages',jsonb_build_array(pg_temp.v('side/2016','2016')),'in the story of another wine it names that wine''s vintage alone');
select is(concat_ws(' / ',pg_temp.reads(1,'hill/2016'),pg_temp.reads(1,'hill/2018'),pg_temp.reads(2,'hill/2018'),pg_temp.reads(1,'hill/nv'),pg_temp.reads(1,'twin')),'two ours / ours / ours / two / none','each vintage, but for an organiser neither the one that is covered, and a wine that was not poured');
select is(pg_temp.after($$update public.event_wines set shown_at=pg_temp.day(9) where event_id=pg_temp.id('two') and shown_at is null$$,$$select concat_ws(' ',pg_temp.reads(1,'hill/2018'),pg_temp.entry(1,'hill/2018','two')->>'arrivedAt'=member_internal.moment(pg_temp.day(3)))$$),'two ours t','once it is shown it is in the story of its vintage too, and came with the first');
select is(pg_temp.entry(null,'hill','ours'),jsonb_build_object('kind','lesson','id',pg_temp.id('ours'),'date',member_internal.moment(pg_temp.day(4)),'arrivedAt',member_internal.moment(pg_temp.day(4)),'isNew',false,'own',null,
 'vintages',jsonb_build_array(pg_temp.v('hill/2016','2016'),pg_temp.v('hill/2018','2018')),'source',jsonb_build_object('state','page','pageId',pg_temp.key(900),'name','Estate 0244'),'title','ours','summary','About ours'),'a page''s lesson: under the page''s name');
select is(pg_temp.entry(2,'hill','ours')=pg_temp.entry(null,'hill','ours'),true,'nobody''s own, for who wrote it neither');
select is(pg_temp.entry(1,'hill','theirs')->'source','{"state":"terroir"}'::jsonb,'and one by Terroir beside it');
select is(pg_temp.after($$select pg_temp.version('ours',2,7,array['hill/nv','side/2016'])$$,$$select pg_temp.entry(1,'hill','ours')$$)::jsonb,pg_temp.entry(1,'hill','ours')||jsonb_build_object('title','ours again','summary','About ours again','vintages',jsonb_build_array(pg_temp.v('hill/nv','"non_vintage"'))),
 'after a new version its words and its vintages, under the day of the first');
select is(pg_temp.after(format($$select pg_temp.post('long',7,'hill',30);update public.posts set text=repeat('x',400)||%L where post_id=pg_temp.id('long')$$,rest),$$select concat_ws(' ',length(e->>'text'),e->>'text' ~ '^x+$',e->>'cut') from pg_temp.entry(1,'hill','long') e$$),r,w) from (values
 ('','400 t false','a post of 400 characters is whole'),('y','400 t true','and a longer one is cut there')) v(rest,r,w);
select is(pg_temp.reads(1,'hill'),'two ours theirs','in order of their dates');

-- The page itself and its vintages. `book` comes from a catalog, with 2015 and a wine without a year, and a member added 2016. Day 10 to 12.
insert into public.wine_pages(wine_id,added_by,producer,name,style,added_at,xwines_id,checked) values(pg_temp.wine('book'),pg_temp.member(6),'Estate 0244','book','red',pg_temp.day(10),2000000244,false),(pg_temp.wine('sure'),pg_temp.member(6),'Estate 0244','sure','red',pg_temp.day(10),null,true);
insert into public.wine_page_editions(edition_id,wine_id,year,added_at,from_entry) values(pg_temp.ed('book/2015'),pg_temp.wine('book'),2015,pg_temp.day(10),true),(pg_temp.ed('book/nv'),pg_temp.wine('book'),null,pg_temp.day(10),true),(pg_temp.ed('book/2016'),pg_temp.wine('book'),2016,pg_temp.day(12),false);
create function pg_temp.said(who integer,w text) returns text language sql as $$
 select coalesce(string_agg(concat_ws(', ',regexp_replace(r->>'text',' was added to Terroir.',''),trim_scale((extract(epoch from (r->>'date')::timestamptz-pg_temp.day(0))/86400)::numeric(12,4)),case when r->'arrivedAt'<>r->'date' then 'another day' end,r#>>'{source,source}',r#>>'{source,confidence}',
  case when r#>>'{source,link}' ~ '^https://' then 'link' end,case when (r->>'isNew')::boolean then 'new' end),' | ' order by r->>'date' desc,r->>'text' desc),'nothing') from jsonb_array_elements(pg_temp.story(who,w)->'rows') r where r->>'kind'='wine_statement' $$;
select is(pg_temp.said(null,'book'),'The 2016 vintage, 12, Added by a member, low | This wine, 10, X-Wines, medium, link','a page from a catalog says so, and a vintage that came with it has no entry of its own');
select is(pg_temp.said(null,'sure')||' / '||pg_temp.after('update public.wine_pages set checked=true where wine_id=pg_temp.wine(''book'')','select pg_temp.said(1,''book'')'),'This wine, 10, Added by a member, high / The 2016 vintage, 12, Added by a member, low | This wine, 10, X-Wines, high, link','what a moderator checked is sure, and a vintage isn''t checked');
select is(pg_temp.said(1,'book/2015')||' / '||pg_temp.said(1,'book/2016'),'nothing / The 2016 vintage, 12, Added by a member, low','so the story of such a vintage can be empty');
-- `typed` is older: 2014, 2015 and 2016 were typed there on day 2 and 2017 on day 20. Mia watches it from day 5 on, and Pia `book` from day 15 on.
insert into public.wine_pages(wine_id,added_by,producer,name,style,added_at) values(pg_temp.wine('typed'),pg_temp.member(6),'Estate 0244','typed','red',pg_temp.day(1));
insert into public.wine_page_editions(edition_id,wine_id,year,added_at) select pg_temp.ed('typed/'||y),pg_temp.wine('typed'),y,pg_temp.day(case y when 2017 then 20 else 2 end) from generate_series(2014,2017) y;
select pg_temp.watch(1,'typed',5),pg_temp.watch(7,'book',15);
select is(pg_temp.after(format('select member_internal.merge_wine_pages(pg_temp.wine(%L),pg_temp.wine(%L))',goes,stays),$$select concat_ws(' / ',pg_temp.said(1,'typed'),pg_temp.counts(1,'typed'),pg_temp.counts(7,'book'))$$),want,w) from (values
 ('typed','book','The 2017 vintage, 20, Added by a member, low, new | The 2016 vintage, 2, Added by a member, low | The 2014 vintage, 2, Added by a member, low | This wine, 1, X-Wines, medium, link / 1 to 20 / 1 to 20','after a merge each stands under its earliest day, and only what neither had is new'),
 ('book','typed','The 2017 vintage, 20, Added by a member, low, new | The 2016 vintage, 2, Added by a member, low | The 2015 vintage, 2, Added by a member, low | The 2014 vintage, 2, Added by a member, low | This wine, 1, Added by a member, low / 1 to 20 / 1 to 20','and the other way round')) v(goes,stays,want,w);
delete from public.wine_watches;

-- Who finds what: for a visitor, anybody, a follower, the writer, who muted them, who blocks them, and whom they block. y: it is there. o: as one's own. x: refused.
create function pg_temp.finds(n text) returns text language plpgsql as $$
declare who integer;answer text:='';
begin
 foreach who in array array[null,1,8,2,5,3,4] loop
  begin answer:=answer||coalesce((select case when e->>'own' is null then 'y' else 'o' end from pg_temp.entry(who,'side',n) e where e is not null),'-');
  exception when insufficient_privilege then answer:=answer||'x';end;
 end loop;
 return answer;end $$;
select pg_temp.lesson('page_lesson',array['side'],5),pg_temp.lesson('lesson',array['side'],5,null),pg_temp.tasting('tasting','open',6,'side',5);
-- for_club: for the people of the club alone, and Mia is one of them.
select is(pg_temp.after(case state when 'plain' then 'select 1' when 'hidden' then format('select pg_temp.hide(%L)',item) when 'withdrawn' then 'select pg_temp.withdraw(2)' when 'account_off' then 'select pg_temp.off(2)' when 'left' then 'select pg_temp.leave(2)'
  when 'off_team' then 'select member_internal.end_page_place(pg_temp.key(900),pg_temp.member(2),''removed'',pg_temp.member(9))' when 'page_hidden' then 'select pg_temp.moderate(''producer_page'',pg_temp.key(900))'
  when 'page_lost' then 'update public.producer_claims set state=''taken_away'' where claim_id=pg_temp.team(''now'')' when 'removed' then format('update public.lessons set removed_at=now(),removed_by=pg_temp.member(9) where lesson_id=pg_temp.id(%L)',item)
  when 'cancelled' then 'update public.club_events set cancelled_at=now() where event_id=pg_temp.id(''tasting'')' when 'covered' then 'update public.event_wines set shown_at=null where event_id=pg_temp.id(''tasting'')' when 'club_hidden' then 'select pg_temp.hide(''open'')'
  when 'for_club' then 'update public.club_events set audience=''club'' where event_id=pg_temp.id(''tasting'');insert into public.club_members(club_id,actor_id,member_id,place,since) values(pg_temp.id(''open''),pg_temp.actor(1),pg_temp.member(1),''member'',now())' end,
 format('select pg_temp.finds(%L)',item)),want,concat_ws(', ',item,state)) from (values
-- matrix
 ('lesson','plain','yyyyyyy'),
 ('lesson','hidden','-------'),
 ('lesson','removed','-------'),
 ('page_lesson','plain','yyyyyyy'),
 ('page_lesson','hidden','-------'),
 ('page_lesson','removed','-------'),
 ('page_lesson','withdrawn','yyyyyyy'),
 ('page_lesson','account_off','yyyxyyy'),
 ('page_lesson','left','yyyxyyy'),
 ('page_lesson','off_team','yyyyyyy'),
 ('page_lesson','page_hidden','-------'),
 ('page_lesson','page_lost','-------'),
 ('tasting','plain','yyyyyyy'),
 ('tasting','hidden','-------'),
 ('tasting','club_hidden','-------'),
 ('tasting','cancelled','-------'),
 ('tasting','covered','-------'),
 ('tasting','withdrawn','yyyyyyy'),
 ('tasting','account_off','yyyxyyy'),
 ('tasting','left','yyyxyyy'),
 ('tasting','for_club','-y-y---')
-- end of matrix
) m(item,state,want);

-- Tastings are those of wine_events, for everybody and in whatever state a club and a tasting are in.
select pg_temp.club(concat_ws('_',a,s),a) from unnest(array['public','request','private']) a cross join unnest(array['plain','closed','hidden']) s;
select pg_temp.tasting(concat_ws('_',a,s,f,t),concat_ws('_',a,s),10,'clubs',case when t<>'covered' then 10 end,f) from unnest(array['public','request','private']) a cross join unnest(array['plain','closed','hidden']) s cross join unnest(array['everyone','club']) f
 cross join unnest(array['plain','again','cancelled','hidden','covered']) t;
update public.clubs set closed_at=now() where club_id in (select id from s_item where kind='club' and name like '%_closed');
update public.club_events set cancelled_at=now() where event_id in (select id from s_item where kind='club_event' and name like '%_cancelled');
select pg_temp.hide(name) from s_item where (kind='club' and name like '%_hidden') or (kind='club_event' and name like '%_hidden');
create function pg_temp.of_clubs(who integer) returns text language plpgsql as $$
declare q jsonb:=jsonb_build_object('view','wine_events','wine',pg_temp.wine('clubs'));j jsonb;begin perform pg_temp.as_user(who);
 j:=case when who is null then public.public_club_events(q) else public.read_club_events(q) end->'body';if j->>'next' is not null then raise exception 'more than one page';end if;
 return (select coalesce(string_agg(s.name,' ' order by s.name),'none') from jsonb_array_elements(j->'rows') r join pg_temp.s_item s on s.id=(r#>>'{event,eventId}')::uuid);end $$;
create function pg_temp.of_story(who integer,p_for text) returns text language sql as $$
 select coalesce(string_agg(s.name,' ' order by s.name),'none') from member_internal.story_entries(pg_temp.actor(who),array[pg_temp.wine('clubs')],array['-infinity'::timestamptz],null,p_for,null,1000) e join pg_temp.s_item s on s.id=e.id $$;
select is(pg_temp.of_story(i,'page')||' | '||pg_temp.of_story(i,'watch'),pg_temp.of_clubs(i)||' | '||pg_temp.of_clubs(i),n||' finds the tastings that Clubs gives them') from (values(null,'a visitor'),(1,'anybody'),(2,'an organiser'),(9,'the other organiser'),(10,'a member of the clubs'),
 (11,'somebody who is invited'),(12,'somebody who asked'),(14,'somebody who was removed'),(3,'who blocks an organiser'),(4,'whom an organiser blocks')) v(i,n);
select is((select string_agg(n||' '||case when pg_temp.of_clubs(i)='none' then 0 else cardinality(string_to_array(pg_temp.of_clubs(i),' ')) end,', ' order by o) from (values(1,null,'visitor'),(2,10,'member'),(3,11,'invited')) v(o,i,n)),'visitor 4, member 24, invited 6','and those differ');
select is(pg_temp.after(format('select pg_temp.contact(%s)',c),format('select (pg_temp.of_story(%1$s,''page'')=pg_temp.of_clubs(%1$s))||'' ''||(pg_temp.of_clubs(%1$s) like ''%%private%%'')',i)),'true false',w) from (values('10,''block'',2',10,'a member who blocks an organiser leaves the clubs'),('2,''block'',13',13,'so does one whom an organiser blocks')) v(c,i,w);

-- What is new, what is counted, and how far it is read.
select pg_temp.watch(i,'hill',3) from unnest(array[1,2]) i;
select is(pg_temp.reads(1,'hill')||' / '||pg_temp.reads(1,'hill','new')||' / '||pg_temp.counts(1,'hill'),'two *ours theirs / *ours / 1 to 4','what came at the moment of the mark was read, and what came since is new');
select is(pg_temp.counts(2,'hill'),'1 to 4','a lesson for their page is new to who wrote it');
select is(pg_temp.after($$update public.event_wines set shown_at=pg_temp.day(8) where event_id=pg_temp.id('two') and shown_at=pg_temp.day(3)$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill','new'),pg_temp.reads(2,'hill/2016','new'),pg_temp.counts(1,'hill'),pg_temp.reads(1,'hill/nv','new'))$$),
 '*two *ours / *two *ours / 2 to 5 / *two','a tasting counts once it shows the wine, also for an organiser, from the first that is shown');
select is(pg_temp.after(f,$$select pg_temp.counts(1,'hill')$$),r,w) from (values($$select pg_temp.hide('ours')$$,'0 to 3','a hidden lesson isn''t counted'),($$select pg_temp.moderate('producer_page',pg_temp.key(900))$$,'0 to 3','nor one of a hidden page'),
 ($$select pg_temp.tasting('closed','private_plain',9,'hill',9)$$,'1 to 4','nor a tasting of a club that is closed to the reader, and its day isn''t told'),($$select pg_temp.version('theirs',2,7,array['hill'])$$,'1 to 4','a new version is nothing new'),
 ($$select pg_temp.version('ours',2,7,array['side'])$$,'0 to 3','nor is a lesson that names the wine no more'),($$select pg_temp.version('theirs',2,7,'{}'),pg_temp.version('theirs',3,8,array['hill'])$$,'1 to 4','nor one that dropped it and names it again'),
 ($$insert into public.wine_page_editions(edition_id,wine_id,year,added_at) values(pg_temp.key(903),pg_temp.wine('hill'),2020,pg_temp.day(6))$$,'2 to 6','a new vintage is')) v(f,r,w);
select is(pg_temp.after($$select pg_temp.lesson('late',array['side'],2);select pg_temp.version('late',2,7,array['hill/2016'])$$,$$select concat_ws(' / ',pg_temp.reads(1,'hill'),pg_temp.counts(1,'hill'),pg_temp.reads(1,'hill/2018'))$$),'two *ours *late theirs / 2 to 7 / *ours','a lesson that names the wine later stands under its own day, and is new since then');

-- Pages that were merged: one entry, which came with the first of the two. Mia read `hill` up to day 3 and `twin` up to day 9, and what either page still has to tell is new.
select is(pg_temp.after($$select pg_temp.pour('two','twin/2016',2),pg_temp.pour('two','twin/2021',2),pg_temp.tasting('other','open',7,'twin/2016',4),pg_temp.lesson('of_twin',array['twin/2021','hill/2016'],6),pg_temp.lesson('twins',array['twin/2016'],5),pg_temp.tasting('seen','open',8,'twin/2016',2),pg_temp.pour('seen','hill',6),pg_temp.watch(1,'twin',9,2);update public.wine_pages set merged_into=pg_temp.wine('hill') where wine_id=pg_temp.wine('twin')$$,
 $$select concat_ws(' / ',pg_temp.reads(1,'twin'),pg_temp.counts(1,'hill'),pg_temp.entry(1,'hill','two')->>'arrivedAt'=member_internal.moment(pg_temp.day(2)),pg_temp.entry(1,'hill','two')->'vintages'=jsonb_build_array(pg_temp.v('hill/2016','2016'),pg_temp.v('hill/nv','"non_vintage"')),
  pg_temp.reads(1,'hill/2016'),pg_temp.entry(1,'hill','of_twin')->'vintages'=jsonb_build_array(pg_temp.v('hill/2016','2016')))$$),'two seen *other *of_twin *twins *ours theirs / 4 to 6 / t / t / two seen *other *of_twin *twins *ours / t','under the old id too, with the vintages as they are now');

-- The walk asks can_see once for each writer, page and club, kind and audience. Here stand four of each. The second is hidden, and the fourth, which is the newest, is
-- gone: deleted, removed or cancelled. What the walk gives is what can_see says about each of them, to everybody and in whatever state its writer, page and club are in.
create temporary table s_both(name text primary key,kind text,audience text,who text,w text default 'both');
insert into s_both(name,kind,audience,who) select concat_ws('_',k,a,w,n),k,a,w from unnest(array['wine_review','post']) k cross join unnest(array['everyone','members','followers','only_me']) a cross join unnest(array['2','7']) w cross join generate_series(1,4) n
 union all select concat_ws('_','post',a,w,n),'post',a,w from unnest(array['everyone','members']) a cross join unnest(array['now','earlier']) w cross join generate_series(1,4) n
 union all select concat_ws('_','lesson',coalesce(w,'terroir'),n),'lesson','everyone',w from unnest(array['now','earlier',null]) w cross join generate_series(1,4) n
 union all select concat_ws('_','tasting',a,w,n),'club_event',a,w from unnest(array['everyone','club']) a cross join unnest(array['both_open','both_shut']) w cross join generate_series(1,4) n;
alter table s_both add d integer default 11;update s_both set d=12 where name like '%_4';
-- Somebody has one review of a vintage, so those are about sixteen.
update s_both b set w='both/'||2000+x.n from (select name,row_number() over(partition by who order by name) n from s_both where kind='wine_review') x where x.name=b.name;
select pg_temp.club('both_open','request'),pg_temp.club('both_shut','private');
select case kind when 'wine_review' then pg_temp.review(name,who::integer,w,d,audience) when 'post' then pg_temp.post(name,case who when 'now' then 2 when 'earlier' then 7 else who::integer end,'both',d,audience,case when who in ('now','earlier') then who end)
 when 'lesson' then pg_temp.lesson(name,array['both'],d,who) else pg_temp.tasting(name,who,d,'both',d,audience) end from s_both;
select pg_temp.hide(name) from s_both where name like '%_2';
update public.wine_reviews set deleted_at=now(),half_stars=null,text=null where review_id in (select pg_temp.id(name) from s_both where name like '%_4');update public.posts set deleted_at=now(),text=null where post_id in (select pg_temp.id(name) from s_both where name like '%_4');
update public.lessons set removed_at=now(),removed_by=pg_temp.member(9) where lesson_id in (select pg_temp.id(name) from s_both where name like '%_4');update public.club_events set cancelled_at=now() where event_id in (select pg_temp.id(name) from s_both where name like '%_4');
-- Whoever muted Wes finds nothing that stands under his name. On the list of watched wines one's own isn't counted.
create function pg_temp.differs() returns text language sql as $$
 with r as (select i,pg_temp.actor(i) a from unnest(array[null,1,2,3,4,5,7,8,9,10,11,12,14]) i),
  asked as (select coalesce(r.i,0) i,b.name from r cross join pg_temp.s_both b where member_internal.can_see(r.a,b.kind,pg_temp.id(b.name)) and (r.i=5 and b.who='2') is not true and b.name not like '%_4'),
  walked as (select coalesce(r.i,0) i,s.name,f,e.own from r cross join unnest(array['page','new','watch']) f cross join lateral member_internal.story_entries(r.a,array[pg_temp.wine('side'),pg_temp.wine('both')],array['infinity'::timestamptz,'-infinity'],null,f,null,1000) e join pg_temp.s_item s on s.id=e.id)
 select coalesce((select string_agg(concat_ws(' ',i,name,f),', ') from (
   (select i,name,'missing' f from asked except select i,name,'missing' from walked where f='page') union all (select i,name,'too many' from walked where f='page' except select i,name,'too many' from asked)
   union all (select i,name,f from (select i,name from walked where f='page' and own is null) p cross join unnest(array['new','watch']) f except select i,name,f from walked)
   union all (select i,name,f from walked where f<>'page' and own is null except select i,name,g.f from walked p cross join unnest(array['new','watch']) g(f) where p.f='page')) x),'none')||', '||(select count(*) from asked)||' found' $$;
select is(pg_temp.after(f,'select pg_temp.differs()'),r,w) from (values('select 1','none, 420 found','as it stands'),('select pg_temp.withdraw(2)','none, 348 found','without consent'),('select pg_temp.off(7)','none, 304 found','with an account that is off'),('select pg_temp.leave(7)','none, 304 found','with a writer who left'),
 ($$select pg_temp.moderate('producer_page',pg_temp.key(900))$$,'none, 284 found','with a hidden page'),($$update public.producer_claims set state='taken_away' where claim_id=pg_temp.team('earlier')$$,'none, 344 found','with a team that lost the page over a false claim'),
 ($$select pg_temp.hide('both_open')$$,'none, 388 found','with a hidden club'),($$update public.clubs set closed_at=now() where club_id=pg_temp.id('both_open')$$,'none, 400 found','with a closed one'),
 ('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(10),''age-0'',''US'',''local-synthetic'')','none, 402 found','for somebody without a current age answer')) v(f,r,w);

-- How often it asks.
set local track_functions='all';
create function pg_temp.asks(q text) returns text language plpgsql as $$ declare o constant oid:='member_internal.can_see(uuid,text,uuid)'::regprocedure;before bigint:=coalesce(pg_stat_get_xact_function_calls(o),0);answer text;
begin execute q into answer;return answer||', '||coalesce(pg_stat_get_xact_function_calls(o),0)-before||' asked';end $$;
delete from public.wine_watches;
select pg_temp.review('r'||n,7,'w'||n,20),pg_temp.tasting('t'||n,'open',n,'w'||n,20),pg_temp.lesson('l'||n,array['w'||n],20),pg_temp.watch(1,'w'||n,10) from generate_series(1,40) n;
create function pg_temp.listed() returns text language plpgsql as $$ declare j jsonb;begin perform pg_temp.as_user(1);j:=public.read_watched_wines()#>'{body,rows}';
 return jsonb_array_length(j)||' wines, '||(select sum((r#>>'{watch,newCount}')::integer) from jsonb_array_elements(j) r)||' new';end $$;
select is(pg_temp.asks('select pg_temp.listed()'),'40 wines, 120 new, 4 asked','one writer, one club and one page in forty wines: one question for each, and one about the page itself');
select is(pg_temp.after(f,$$select pg_temp.asks('select pg_temp.listed()')$$),r,w) from (values($$select pg_temp.contact(7,'block',1)$$,'40 wines, 80 new, 4 asked','a no counts for all wines too'),($$select pg_temp.hide('r'||n) from generate_series(1,40) n$$,'40 wines, 80 new, 3 asked','and about what is hidden itself it asks nothing'),
 ($$select pg_temp.hide('open')$$,'40 wines, 80 new, 4 asked','a hidden club'),($$select pg_temp.moderate('producer_page',pg_temp.key(900))$$,'40 wines, 80 new, 4 asked','a hidden page')) v(f,r,w);
select is(pg_temp.after($$delete from public.wine_watches;select pg_temp.post('mine1',1,'w1',30),pg_temp.post('mine2',1,'w2',31);insert into public.wine_watches(member_id,wine_id,since,seen_until) select pg_temp.member(1),pg_temp.wine('w'||n),pg_temp.day(n),pg_temp.day(10) from generate_series(1,3) n$$,
 $$select concat_ws(', ',(select string_agg(p.name,' ' order by o) from jsonb_array_elements((select public.read_watched_wines() from pg_temp.as_user(1))#>'{body,rows}') with ordinality x(r,o) join public.wine_pages p on p.wine_id=(r->>'wineId')::uuid),pg_temp.counts(1,'w1'),pg_temp.counts(1,'w2'),pg_temp.counts(1,'w3'))$$),
 'w3 w2 w1, 3 to 30, 3 to 31, 3 to 20','the list begins with what was watched last, and one''s own moves each of them as far as it is read');
select is(pg_temp.after('delete from public.wine_watches;select pg_temp.as_user(1)',$$select public.read_watched_wines()#>'{body,rows}'$$),'[]','somebody who watches nothing has an empty list');

select * from finish();
