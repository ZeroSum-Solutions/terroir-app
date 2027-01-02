-- The block matrix: what a block between two people closes, for every kind of content, in one place. Run as postgres; rollback-only, synthetic
-- rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The kinds come from `surface_switches`: a migration
-- that adds one fails here until the kind has its item, its rows in s_matrix and s_read, and one in s_way. What else each kind asks of a reader
-- (audience, age, a hidden or deleted item) is in the suite of its own migration.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 mia made every item. 2 ann is anybody, 3 ben is blocked by mia, 4 cat blocks mia, 5 tom wrote the post that mia commented on.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('fb101000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('fb102000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$ select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid,cellar uuid,listing uuid,page uuid);
create function pg_temp.mia() returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,5) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','block-matrix-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into s_member(i,id) select i,pg_temp.join_as(i::integer,h||'_matrix') from unnest(array['mia','ann','ben','cat','tom']) with ordinality v(h,i);
update s_member m set actor=p.actor_id,cellar=c.id from public.member_profiles p join public.personal_contexts c on c.owner_actor_id=p.actor_id where p.member_id=m.id;
update public.surface_switches set is_on=true;

-- What mia made, once for each reader: the same item, or for what only two people read, the one that this reader has with her. `more` is what it
-- stands in: the post, the chat, the listing or the wine. Its words hold "post mark" and the like, so that an answer tells whether the item is in it. A list may leave them out and name only its id.
create temporary table s_item(kind text,reader integer,id uuid not null,more uuid,mark text not null,primary key(kind,reader));
create function pg_temp.item(p_kind text,p_id uuid,p_more uuid default null,p_mark text default null) returns void language sql as $$
 insert into pg_temp.s_item select p_kind,i,p_id,p_more,coalesce(p_mark,replace(p_kind,'_',' ')||' mark') from generate_series(2,4) i $$;
create function pg_temp.made(p_kind text) returns table(reader integer,id uuid,more uuid,mark text) language sql as $$ select i.reader,i.id,i.more,i.mark from pg_temp.s_item i where i.kind=p_kind $$;
create function pg_temp.one(p_kind text) returns table(id uuid,more uuid,mark text) language sql as $$ select distinct i.id,i.more,i.mark from pg_temp.s_item i where i.kind=p_kind $$;
update public.member_profiles set audience='everyone' where member_id in (select id from s_member);
select pg_temp.item('member_profile',pg_temp.mia(),null,'mia_matrix');
select pg_temp.item('wine_page',gen_random_uuid());
insert into public.wine_pages(wine_id,added_by,producer,name) select id,pg_temp.mia(),'Block matrix',mark from pg_temp.one('wine_page');
create function pg_temp.wine() returns uuid language sql as $$ select id from pg_temp.one('wine_page') $$;
select pg_temp.item('post',gen_random_uuid()),pg_temp.item('comment',gen_random_uuid(),gen_random_uuid());
insert into public.posts(post_id,author_member_id,audience,text) select id,pg_temp.mia(),'everyone',mark from pg_temp.one('post') union all select more,m.id,'everyone','By tom' from pg_temp.one('comment'),s_member m where m.i=5;
insert into public.post_items(post_id,position,wine_id,named_at) select id,1,pg_temp.wine(),now() from pg_temp.one('post');
insert into public.comments(comment_id,post_id,author_member_id,text) select id,more,pg_temp.mia(),mark from pg_temp.one('comment');
-- A chat with each.
insert into s_item select 'message',i,gen_random_uuid(),gen_random_uuid(),'message mark' from generate_series(2,4) i;
insert into public.conversations(chat_id,at) select more,clock_timestamp() from pg_temp.made('message');
insert into public.conversation_members(chat_id,member_id,other_id,joined) select c.more,s.one,s.other,true from pg_temp.made('message') c join s_member m on m.i=c.reader cross join lateral (values(m.id,pg_temp.mia()),(pg_temp.mia(),m.id)) s(one,other);
insert into public.messages(message_id,chat_id,writer_id,text,written_at) select id,more,pg_temp.mia(),mark,clock_timestamp() from pg_temp.made('message');
select pg_temp.item('lesson',gen_random_uuid());
insert into public.lessons(lesson_id) select id from pg_temp.one('lesson');
insert into public.lesson_versions(lesson_id,version,content,published_by) select id,1,jsonb_build_object('title',mark,'summary','About','sections','[{"heading":"One","text":"Words"}]'::jsonb,
 'sources','[{"title":"A book","by":"Some Press","url":null}]'::jsonb,'wines','[]'::jsonb),pg_temp.mia() from pg_temp.one('lesson');
-- A bottle of each, by the collection's own commands, and a listing of it. Mia asks about those of the three others.
create function pg_temp.stock(who integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.pilot_commit_collection((select m.cellar from pg_temp.s_member m where m.i=who),null,pg_temp.key(),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.bottle(who integer) returns uuid language sql as $$
 select (pg_temp.stock(who,jsonb_build_object('kind','add','packageId',w.j->>'packageId','packageCount',1,'locationId',l.j->>'locationId','sourceRef','Made up','consent',true,'consentVersion','collection-v1'))#>>'{bottleIds,0}')::uuid
 from (select pg_temp.stock(who,'{"kind":"identity","producerName":"Made up","wineName":"Block matrix","vintageKind":"year","vintageYear":2020,"volumeMl":750,"sourceRef":"Made up","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}') j) w,
  (select pg_temp.stock(who,'{"kind":"location","name":"Cellar","parentLocationId":null,"locationKind":"personal_cellar"}') j) l $$;
update s_member set listing=gen_random_uuid() where i<5;
insert into public.listings(listing_id,seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,note,expires_at) select listing,id,pg_temp.bottle(i),cellar,750,pg_temp.wine(),'listing mark',now()+interval '9 days' from s_member where i<5;
select pg_temp.item('listing',listing) from s_member where i=1;
insert into s_item select 'listing_enquiry',i,gen_random_uuid(),listing,'listing enquiry mark' from s_member where i between 2 and 4;
insert into public.listing_enquiries(enquiry_id,listing_id,buyer_id,words) select id,more,pg_temp.mia(),mark from pg_temp.made('listing_enquiry');
-- A producer page of mia's, and one that each of the others manages.
create function pg_temp.page(who integer,p_name text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.write_producer(pg_temp.key(),jsonb_build_object('kind','add_page','name',p_name,'country','FR'))->>'pageId')::uuid;end $$;
update s_member set page=pg_temp.page(i,case i when 1 then 'producer page mark' else 'Block matrix '||i end) where i<5;
select pg_temp.item('producer_page',page) from s_member where i=1;
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) select page,page,id,'x','accepted' from s_member where i between 2 and 4;
insert into public.producer_places(team_id,member_id,role) select page,id,'manager' from s_member where i between 2 and 4;
select pg_temp.item('wine_review',gen_random_uuid(),pg_temp.wine()),pg_temp.item('wine_price',gen_random_uuid(),pg_temp.wine());
insert into public.wine_reviews(review_id,member_id,wine_id,audience,half_stars,text) select id,pg_temp.mia(),more,'everyone',8,mark from pg_temp.one('wine_review');
insert into public.wine_prices(price_id,member_id,wine_id,amount_minor,currency,shop,seen_on) select id,pg_temp.mia(),more,1000,'EUR',mark,current_date from pg_temp.one('wine_price');

-- A club of mia's, and one that each of the others runs, under the id of their producer page.
select pg_temp.item('club',gen_random_uuid());
insert into public.clubs(club_id,name,access,changed_by) select id,mark,'public',pg_temp.mia() from pg_temp.one('club') union all select page,'Block matrix '||i,'public',id from s_member where i between 2 and 4;
insert into public.club_members(club_id,actor_id,member_id,place,since,organiser_since) select case i when 1 then (select id from pg_temp.one('club')) else page end,actor,id,'organiser',now(),now() from s_member where i<5;
-- A tasting of mia's club, and a note of hers at one of tom's, to which all of them came.
create function pg_temp.tasting(p_id uuid,p_club uuid,p_title text,p_writer uuid,p_start timestamp) returns void language sql as $$
 insert into public.club_events(event_id,club_id,title,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by) values(p_id,p_club,p_title,'everyone',false,p_start,'Africa/Abidjan',600,p_start at time zone 'UTC',p_start at time zone 'UTC'+interval '10 hours',p_writer) $$;
select pg_temp.item('club_event',gen_random_uuid()),pg_temp.item('event_note',gen_random_uuid(),gen_random_uuid());
select pg_temp.tasting(e.id,c.id,e.mark,pg_temp.mia(),'2031-06-01 19:00') from pg_temp.one('club_event') e,pg_temp.one('club') c;
create temporary table s_tom as select gen_random_uuid() club,gen_random_uuid() event,m.id from s_member m where m.i=5;
insert into public.clubs(club_id,name,access,changed_by) select club,'Tom''s','public',id from s_tom;
insert into public.club_members(club_id,actor_id,member_id,place,since,organiser_since) select t.club,m.actor,m.id,case i when 5 then 'organiser' else 'member' end,now(),case i when 5 then now() end from s_tom t,s_member m;
select pg_temp.tasting(event,club,'By tom',id,(now() at time zone 'UTC')-interval '1 hour') from s_tom;
insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) select t.event,m.actor,m.id,'going',now() from s_tom t,s_member m where m.i<5;
insert into public.event_wines(pour_id,event_id,position,wine_id,shown_at) select n.more,t.event,1,pg_temp.wine(),now() from s_tom t,pg_temp.one('event_note') n;
insert into public.event_notes(note_id,event_id,pour_id,actor_id,member_id,words) select n.id,t.event,n.more,m.actor,m.id,n.mark from s_tom t,pg_temp.one('event_note') n,s_member m where m.i=1;

-- The matrix. `closed`: the two no longer see it of each other. `open`: they still do, and why.
create temporary table s_matrix(kind text primary key,block text not null check(block in ('closed','open')),why text,check((block='open')=(why is not null)));
insert into s_matrix values
 ('member_profile','closed',null),
 ('wine_page','open','it is about a wine, belongs to everyone and names nobody'),
 ('post','closed',null),
 ('comment','closed',null),
 ('message','closed',null),
 ('lesson','open','it is by Terroir and names no moderator'),
 ('listing','closed',null),
 ('listing_enquiry','closed',null),
 ('producer_page','open','it is a producer''s, and says who acted to its team alone'),
 ('club','open','it belongs to nobody, and the page names no organiser to somebody who has a block with one'),
 ('club_event','open','it is its club''s and names nobody, and the list of who comes leaves out a block'),
 ('event_note','closed',null),
 ('wine_review','closed',null),
 ('wine_price','open','it names nobody, and a no would tell whose it is');
-- Where a reader comes across it: every list and page of its lane. %1$L is the item, %2$L what it stands in. The way from her page to the
-- chat names only the chat, so its id counts as the mark.
create temporary table s_read(kind text,q text);
insert into s_read values
 ('member_profile','select public.read_member_profile(%1$L)'),('member_profile','select public.find_members(''mia_matrix'')'),
 ('wine_page','select public.public_wine_page(%1$L,null)'),
 ('post','select public.read_post(%1$L)'),('post','select public.read_feed(''{"view":"latest"}'')'),('post','select public.read_feed(jsonb_build_object(''view'',''wine'',''id'',pg_temp.wine()))'),
 ('comment','select public.read_comments(%2$L,null)'),
 ('message','select public.read_chat(%2$L,null)'),('message','select public.read_my_chats(null)'),('message','select replace(public.read_chat_with(pg_temp.mia())::text,%2$L,''message mark'')'),
 ('lesson','select public.read_lessons(jsonb_build_object(''view'',''lesson'',''id'',%1$L))'),('lesson','select public.read_lessons(''{"view":"lessons"}'')'),
 ('listing','select public.read_listing(%1$L)'),('listing','select public.read_listings(null,null,null)'),('listing','select public.read_listings(null,pg_temp.mia(),null)'),
 ('listing_enquiry','select public.read_enquiry(%1$L)'),('listing_enquiry','select public.read_enquiries(''selling'',%2$L,null)'),
 ('producer_page','select public.read_producers(jsonb_build_object(''view'',''page'',''id'',%1$L))'),('producer_page','select public.read_producers(''{"view":"directory","name":"producer page mark"}'')'),
 ('club','select public.read_clubs(jsonb_build_object(''view'',''club'',''clubId'',%1$L))'),('club','select public.read_clubs(''{"view":"clubs","text":"club mark"}'')'),
 ('club_event','select public.read_club_events(jsonb_build_object(''view'',''event'',''eventId'',%1$L))'),('club_event','select public.read_club_events(jsonb_build_object(''view'',''club_events'',''when'',''coming'',''clubId'',(select id from pg_temp.one(''club''))))'),
 ('event_note','select public.read_club_events(jsonb_build_object(''view'',''notes'',''eventId'',(select event from s_tom),''pourId'',%2$L))'),
 ('wine_review','select public.read_wine_reviews(jsonb_build_object(''view'',''reviews'',''wineId'',%2$L))'),
 ('wine_price','select public.read_wine_reviews(jsonb_build_object(''view'',''prices'',''wineId'',%2$L))');
-- Every way to reach mia through it: to follow, answer, write, ask or invite. None: nobody is written to through it. %3$L is the reader, and %4$L a
-- producer page that they manage.
create temporary table s_way(kind text,what text,q text,refusal text,check((q is null)=(refusal is null)));
insert into s_way values
 ('member_profile','follow','select public.follow_member(pg_temp.key(),%1$L)','42501 PEOPLE_NOT_FOUND'),
 ('member_profile','write to her','select public.send_message(pg_temp.key(),jsonb_build_object(''kind'',''send'',''to'',jsonb_build_object(''kind'',''member'',''memberId'',%1$L,''from'',%3$L),''text'',''Hello'',''wine'',null,''photos'',''[]''::jsonb))','42501 INBOX_NOT_FOUND'),
 ('wine_page','none',null,null),
 ('post','comment on it','select public.add_comment(pg_temp.key(),jsonb_build_object(''kind'',''add_comment'',''postId'',%1$L,''replyTo'',null,''text'',''Hello''))','42501 FEED_NOT_FOUND'),
 ('comment','answer it','select public.add_comment(pg_temp.key(),jsonb_build_object(''kind'',''add_comment'',''postId'',%2$L,''replyTo'',%1$L,''text'',''Hello''))','42501 FEED_NOT_FOUND'),
 ('message','write in the chat','select public.send_message(pg_temp.key(),jsonb_build_object(''kind'',''send'',''to'',jsonb_build_object(''kind'',''chat'',''chatId'',%2$L),''text'',''Hello'',''wine'',null,''photos'',''[]''::jsonb))','42501 INBOX_NOT_FOUND'),
 ('lesson','none',null,null),
 ('listing','ask about it','select public.send_enquiry(pg_temp.key(),jsonb_build_object(''kind'',''enquire'',''listingId'',%1$L,''words'',''Hello''))','42501 MARKET_NOT_FOUND'),
 ('listing_enquiry','answer it','select public.answer_enquiry(pg_temp.key(),jsonb_build_object(''kind'',''answer_enquiry'',''enquiryId'',%1$L))','42501 MARKET_NOT_FOUND'),
 ('producer_page','invite to a team','select public.write_producer(pg_temp.key(),jsonb_build_object(''kind'',''invite'',''pageId'',%4$L,''memberId'',pg_temp.mia(),''role'',''writer''))','42501 PEOPLE_NOT_FOUND'),
 ('club','join it','select public.write_club(pg_temp.key(),jsonb_build_object(''kind'',''join_club'',''clubId'',%1$L))','PT409 CLUBS_UNAVAILABLE'),
 ('club','invite her to another','select public.write_club(pg_temp.key(),jsonb_build_object(''kind'',''admit_person'',''clubId'',%4$L,''memberId'',pg_temp.mia(),''from'',''none''))','42501 CLUBS_PERSON_NOT_FOUND'),
 -- Coming to it takes a place in the club, and a block with an organiser ends that.
 ('club_event','none',null,null),
 ('event_note','none',null,null),
 ('wine_review','none',null,null),
 ('wine_price','none',null,null);

create function pg_temp.without(p_has text[]) returns text language sql as $$ select string_agg(w.kind,' ' order by w.kind) from public.surface_switches w where w.kind<>all(p_has) $$;
select is(pg_temp.without(array(select kind from s_matrix)),null,'every kind in surface_switches has its row in s_matrix');
select is(pg_temp.without(array(select kind from s_item)),null,'an item,');
select is(pg_temp.without(array(select kind from s_read)),null,'somewhere to read it');
select is(pg_temp.without(array(select kind from s_way)),null,'and a way to reach its writer, or the word that there is none');
select is((select string_agg(distinct x.kind,' ') from (select kind from s_matrix union all select kind from s_item union all select kind from s_read union all select kind from s_way) x where not exists(select 1 from public.surface_switches w where w.kind=x.kind)),null,'and no row is about a kind that is gone');

-- y or n for ann, ben and cat.
create function pg_temp.yn(p boolean) returns text language sql as $$ select case when p then 'y' else 'n' end $$;
create function pg_temp.sees(p_kind text) returns text language sql as $$ select string_agg(pg_temp.yn(member_internal.can_see(m.actor,p_kind,i.id)),'' order by m.i) from pg_temp.s_item i join pg_temp.s_member m on m.i=i.reader where i.kind=p_kind $$;
create function pg_temp.reports(p_kind text) returns text language sql as $$ select string_agg(pg_temp.yn(member_internal.could_open(m.actor,p_kind,i.id)),'' order by m.i) from pg_temp.s_item i join pg_temp.s_member m on m.i=i.reader where i.kind=p_kind $$;
create function pg_temp.fill(q text,i pg_temp.s_item) returns text language sql as $$ select format(q,i.id,i.more,m.id,m.page) from pg_temp.s_member m where m.i=i.reader $$;
-- Whether the answer holds the item, by its words or its id. A refusal doesn't.
create function pg_temp.holds(i pg_temp.s_item,q text) returns boolean language plpgsql as $$ declare answer text;
begin perform pg_temp.as_user(i.reader);execute pg_temp.fill(q,i) into answer;return coalesce(position(i.mark in answer)+position(i.id::text in answer)>0,false);exception when insufficient_privilege then return false;end $$;
create function pg_temp.reads(p_kind text,q text) returns text language sql as $$ select string_agg(pg_temp.yn(pg_temp.holds(i,q)),'' order by i.reader) from pg_temp.s_item i where i.kind=p_kind $$;
-- "ok" or the refusal. Nothing of it stays.
create function pg_temp.tried(i pg_temp.s_item,q text) returns text language plpgsql as $$
begin perform pg_temp.as_user(i.reader);execute pg_temp.fill(q,i);raise exception using errcode='P0001',message='ok';exception when others then return case when sqlerrm='ok' then 'ok' else sqlstate||' '||sqlerrm end;end $$;
create function pg_temp.tries(p_kind text,q text) returns text language sql as $$ select string_agg(pg_temp.tried(i,q),', ' order by i.reader) from pg_temp.s_item i where i.kind=p_kind $$;
create function pg_temp.contact(who integer,p_kind text,whom integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.set_member_contact(pg_temp.key(),p_kind,(select m.id from pg_temp.s_member m where m.i=whom))->>'outcome';end $$;

-- Before the block all three have all of it, so what is gone afterwards went with the block.
select is(pg_temp.sees(kind),'yyy',kind||': seen by all three') from s_matrix order by kind;
select is(pg_temp.reads(kind,q),'yyy',kind||': read by all three, '||q) from s_read order by kind,q;
select is(pg_temp.tries(kind,q),'ok, ok, ok',kind||': all three can '||what) from s_way where q is not null order by kind,what;
-- A mute by the reader closes nothing, and its maker can't be told from anybody else.
select is(pg_temp.contact(3,'mute',1)||' '||pg_temp.contact(1,'mute',4),'done done','two mutes');
select is(pg_temp.sees(kind),'yyy',kind||': a mute closes nothing') from s_matrix order by kind;
select is(pg_temp.contact(3,'unmute',1)||' '||pg_temp.contact(1,'unmute',4),'done done','and no mute');

select is(pg_temp.contact(1,'block',3)||' '||pg_temp.contact(4,'block',1),'done done','mia blocks ben, and cat blocks mia');
select is(pg_temp.sees(kind),case block when 'closed' then 'ynn' else 'yyy' end,kind||coalesce(': still seen, '||why,': seen by ann alone')) from s_matrix order by kind;
select is(pg_temp.reads(r.kind,r.q),case m.block when 'closed' then 'ynn' else 'yyy' end,r.kind||': '||m.block||' in '||r.q) from s_read r join s_matrix m using(kind) order by r.kind,r.q;
select is(pg_temp.tries(kind,q),'ok, '||refusal||', '||refusal,kind||': ann alone can '||what) from s_way where q is not null order by kind,what;
-- Whoever was hurt first and blocked then can still report it.
select is(pg_temp.reports(kind),'yyy',kind||': a report looks past a block') from s_matrix order by kind;

select is(pg_temp.contact(1,'unblock',3)||' '||pg_temp.contact(4,'unblock',1),'done done','no block any more');
select is(pg_temp.sees(kind),'yyy',kind||': back after the block') from s_matrix order by kind;
select is(pg_temp.reads(kind,q),'yyy',kind||': back in '||q) from s_read order by kind,q;
select is(pg_temp.tries(kind,q),'ok, ok, ok',kind||': all three can '||what||' again') from s_way where q is not null order by kind,what;

-- This suite notices a kind that it doesn't know.
insert into public.surface_switches(kind) values('kind_of_tomorrow');
select is(pg_temp.without(array(select kind from s_matrix)),'kind_of_tomorrow','a new kind without a row fails the first test');
select * from finish();
