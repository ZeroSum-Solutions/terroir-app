-- 0238: the small functions behind "may this person see this?" keep their plan. In a made-up world each one is asked about everybody and
-- everything, first as it is now and then with the same question in SQL: the answers are the same. That the questions are those of before is held by
-- src/test/contracts/member-check-plans-migration.test.ts. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
truncate public.listing_history,public.listing_offers,public.listing_enquiries,public.listings;
\ir fixtures/0154_physical_stock.sql

-- The functions themselves.
create temporary view s_plans as select p.oid,p.proname::text name,l.lanname::text language,p.provolatile,p.prosecdef,p.proconfig,p.proowner,p.proacl,p.proretset,p.procost,p.prosrc
 from pg_proc p join pg_language l on l.oid=p.prolang where p.pronamespace='member_internal'::regnamespace and p.proname in ('standing','actor_standing','blocked_between','is_hidden','suspensions',
 'is_suspended','relation','profile_access','page_shows','post_opens','writer_opens','comment_opens','chats_of','review_opens','price_opens','listing_state','listing_opens','enquiry_opens','club_apart',
 'club_place','club_opens','note_opens');
select is((select count(*)||' '||string_agg(distinct concat_ws(' ',language,provolatile,prosecdef,proconfig,procost),' | ') from s_plans),'22 plpgsql s t {"search_path=\"\""} 100',
 '22 functions that keep their plan, answer with the rights of their owner, and that the planner treats as before');
select is((select string_agg(distinct proowner::regrole::text||' '||proacl::text,' | ') from s_plans),'postgres {postgres=X/postgres}','nobody else may ask them');
create function pg_temp.languages() returns text language sql as $$ select string_agg(distinct language,',') from pg_temp.s_plans $$;
-- The question inside a function, without what PL/pgSQL puts around it and without the names of the answers.
create function pg_temp.question(p text) returns text language sql immutable as $$ select regexp_replace(regexp_replace(regexp_replace(replace(q,'select s.* into','select * into'),
 ' into (joined,age_confirmed,consent_given,consent_withdrawn|place,since) ',' '),'^begin return \( ?(.*?) ?\);end$|^begin (?:return query )?(.*?)( s)?;end$','\1\2'),' $','') from btrim(regexp_replace(p,'\s+',' ','g')) q $$;
create temporary table s_questions as select name,pg_temp.question(prosrc) question from s_plans;

-- People: 1 to 4 have profiles for everyone, for members, for followers and for themselves. 5 confirmed an older rule, 6 took back their
-- consent, 7 agreed to an older text, 8 is turned off, 9 left, 10 is suspended, 11 was, 12 has no account any more, 13 is hidden, and 14 left
-- and came back. 15 has an account and no profile. 2 moderates.
create function pg_temp.key(kind text,n integer) returns uuid language sql immutable as $$ select ('f238'||kind||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.as_user(p uuid) returns void language sql as $$ select set_config('request.jwt.claims',jsonb_build_object('sub',p,'role','authenticated')::text,true) $$;
create temporary table s_who(i integer primary key,account uuid,actor uuid,member uuid);
insert into s_who(i,account) select i,pg_temp.key('1000',i) from generate_series(1,15) i;
insert into member_internal.accounts(account_id) select account from s_who;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','suite-0238-'||i||'@terroir.local',now(),now(),now() from s_who;
create function pg_temp.join_as(who integer,k integer,p_handle text) returns void language plpgsql as $$ begin perform pg_temp.as_user(pg_temp.key('1000',who));
 perform public.join_terroir(pg_temp.key('2000',k),p_handle,'Person '||who,true,'age-1','US',true,'membership-test-1');
 update pg_temp.s_who w set member=p.member_id,actor=p.actor_id from public.member_profiles p where p.handle=p_handle and w.i=who;end $$;
select pg_temp.join_as(i,i,'who_'||i||'_0238') from generate_series(1,14) i;
create function pg_temp.member(n integer) returns uuid language sql as $$ select w.member from pg_temp.s_who w where w.i=n $$;
create function pg_temp.actor(n integer) returns uuid language sql as $$ select w.actor from pg_temp.s_who w where w.i=n $$;
insert into public.actors(id,auth_user_id) select gen_random_uuid(),account from s_who where i=15 and not exists(select 1 from public.actors a where a.auth_user_id=s_who.account);
update s_who w set actor=a.id from public.actors a where w.i=15 and a.auth_user_id=w.account;
update public.member_profiles p set audience=(array['everyone','members','followers','only_me'])[1+(w.i-1)%4] from s_who w where w.member=p.member_id;
insert into public.age_confirmations(member_id,country,rule_version,data_region) values(pg_temp.member(5),'US','age-0','local-synthetic');
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(6),'membership','membership-test-1',false,'local-synthetic'),(pg_temp.member(7),'membership','membership-test-0',true,'local-synthetic');
update public.actors set disabled_at=now() where id=pg_temp.actor(8);
create temporary table s_profile as select row_number() over(order by w.i)::integer n,w.member id,w.actor from s_who w where w.member is not null;
update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id in (pg_temp.member(9),pg_temp.member(14));
select pg_temp.join_as(14,114,'back_0238');
insert into s_profile values(15,pg_temp.member(14),pg_temp.actor(14));
update auth.users set deleted_at=now() where id=pg_temp.key('1000',12);
create temporary sequence s_number;
create function pg_temp.decide(p_kind text,p_item uuid,p_action text,p_author uuid default null,p_until timestamptz default null) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,until)
 select p_kind,p_item,nextval('pg_temp.s_number'),p_action,case when p_action in ('hide','warn','suspend') then 'spam' end,'x',1,pg_temp.actor(m.i),pg_temp.member(m.i),p_author,p_until from (select case when p_author=pg_temp.actor(2) then 1 else 2 end i) m $$;
select pg_temp.decide('post',gen_random_uuid(),'suspend',pg_temp.actor(10)),pg_temp.decide('post',gen_random_uuid(),'suspend',pg_temp.actor(11)),pg_temp.decide('member_profile',pg_temp.member(11),'lift',pg_temp.actor(11)),
 pg_temp.decide('member_profile',pg_temp.member(13),'hide'),pg_temp.decide('member_profile',pg_temp.member(1),'hide'),pg_temp.decide('member_profile',pg_temp.member(1),'restore');

-- Who blocks whom, and who follows whom: yes or asked.
insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) select a.actor,b.actor,b.id from s_profile a join s_profile b on a.actor<>b.actor where (a.n*7+b.n*5)%17=1;
insert into public.member_follows(follower_id,followed_id,state) select a.id,b.id,case when (a.n+b.n)%3=0 then 'requested' else 'yes' end from s_profile a join s_profile b on a.actor<>b.actor
 where (a.n*3+b.n)%4<>0 and not exists(select 1 from public.member_blocks x where (x.blocker_actor_id,x.blocked_actor_id) in ((a.actor,b.actor),(b.actor,a.actor)));

-- Posts by everybody for each audience, some deleted or hidden. Two producers' pages have a team, and the team of the second was taken away.
insert into public.posts(post_id,author_member_id,audience,text,deleted_at) select pg_temp.key('3000',p.n*10+g),p.id,(array['everyone','members','followers','only_me'])[g],case when (p.n+g)%9<>0 then 'Words' end,
 case when (p.n+g)%9=0 then now() end from s_profile p,generate_series(1,4) g;
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.key('3100',g),'Suite 0238 house '||g,'FR',pg_temp.member(2) from generate_series(1,3) g;
insert into public.producer_claims(claim_id,page_id,member_id,statement,state,decided_at) select pg_temp.key('3200',g),pg_temp.key('3100',g),pg_temp.member(g),'Ours',(array['accepted','taken_away','accepted'])[g],now() from generate_series(1,3) g;
insert into public.producer_places(team_id,member_id,role,until) select pg_temp.key('3200',g),p.id,case when (p.n+g)%2=0 then 'manager' else 'writer' end,case when p.n%5=0 then clock_timestamp()+interval '1 second' end
 from generate_series(1,3) g join s_profile p on (p.n+g)%3=0;
insert into public.posts(post_id,author_member_id,audience,text,page_id,team_id) select pg_temp.key('3300',g*100+p.n),p.id,(array['everyone','members','followers'])[1+(p.n/3)%3],'Words',pg_temp.key('3100',g),pg_temp.key('3200',g)
 from generate_series(1,3) g join s_profile p on (p.n+g)%3=0;
select pg_temp.decide('post',post_id,'hide') from public.posts where post_id::text like 'f2383000%' and right(post_id::text,3)::integer%7=0;
select pg_temp.decide('producer_page',pg_temp.key('3100',3),'hide');
create temporary table s_on as select post_id from public.posts where post_id in (pg_temp.key('3000',11),pg_temp.key('3000',22),pg_temp.key('3000',53),pg_temp.key('3000',101)) or post_id=(select min(post_id::text)::uuid from public.posts where page_id is not null);
insert into public.comments(comment_id,post_id,author_member_id,text,deleted_at) select pg_temp.key('3400',(row_number() over(order by o.post_id,p.n))::integer),o.post_id,p.id,case when p.n%8<>0 then 'Yes' end,case when p.n%8=0 then now() end from s_on o,s_profile p;
select pg_temp.decide('comment',comment_id,'hide') from public.comments where comment_id::text like 'f2383400%' and right(comment_id::text,3)::integer%11=0;

-- Chats: each has one side that wrote first. Some were answered, some were left, and the words of some are deleted or hidden.
create temporary table s_chat as select (row_number() over(order by a.n,b.n))::integer n,a.id one,b.id other from s_profile a join s_profile b on a.n<b.n and a.actor<>b.actor and (a.n+b.n)%3=0;
insert into public.conversations(chat_id,at) select pg_temp.key('4000',n),now()-n*interval '1 minute' from s_chat;
insert into public.conversation_members(chat_id,member_id,other_id,joined,left_at) select pg_temp.key('4000',n),one,other,true,case when n%5=0 then now()-interval '1 hour' end from s_chat
 union all select pg_temp.key('4000',n),other,one,n%2=0,case when n%7=0 then now()-interval '1 hour' end from s_chat;
insert into public.messages(message_id,chat_id,writer_id,text,written_at,deleted_at) select pg_temp.key('4100',c.n*10+g),pg_temp.key('4000',c.n),case when g=1 or c.n%2=1 then c.one else c.other end,case when (c.n+g)%6<>0 then 'Hello' end,
 now()-interval '2 hours'+g*interval '45 minutes',case when (c.n+g)%6=0 then now() end from s_chat c,generate_series(1,2) g;
select pg_temp.decide('message',message_id,'hide') from public.messages where message_id::text like 'f2384100%' and right(message_id::text,3)::integer%13=0;

-- Reviews and prices of a wine.
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.key('5000',g),pg_temp.member(2),'Suite 0238','Hill '||g from generate_series(1,4) g;
insert into public.wine_reviews(review_id,member_id,wine_id,audience,half_stars,text,deleted_at) select pg_temp.key('5100',p.n*10+g),p.id,pg_temp.key('5000',g),(array['everyone','members','followers','only_me'])[g],8,'Good',null from s_profile p,generate_series(1,4) g;
insert into public.wine_prices(price_id,member_id,wine_id,amount_minor,currency,shop,seen_on) select pg_temp.key('5200',p.n),p.id,pg_temp.key('5000',1),1000,'EUR','A shop',current_date from s_profile p;
select pg_temp.decide('wine_review',review_id,'hide') from public.wine_reviews where review_id::text like 'f2385100%' and right(review_id::text,3)::integer%7=0;
select pg_temp.decide('wine_price',pg_temp.key('5200',3),'hide');

-- Listings of everybody: open, run out, with the bottle gone, finished, taken down and emptied. One cellar holds all the bottles.
select pg_temp.as_user('f1531000-0000-4000-8000-000000000001');
create function pg_temp.stock(c jsonb) returns jsonb language sql as $$ select public.pilot_commit_collection('f1544000-0000-4000-8000-000000000001',null,gen_random_uuid(),'{"version":1}'::jsonb||c) $$;
create temporary table s_bottle as select row_number() over() n,(b#>>'{}')::uuid id from jsonb_array_elements(pg_temp.stock(jsonb_build_object('kind','add','sourceRef','Synthetic','consent',true,'consentVersion','collection-v1','packageCount',60,
 'packageId',pg_temp.stock('{"kind":"identity","producerName":"Suite 0238","wineName":"Hill","vintageKind":"year","vintageYear":2020,"volumeMl":750,"sourceRef":"Synthetic","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}')->>'packageId',
 'locationId',pg_temp.stock('{"kind":"location","name":"Cellar","parentLocationId":null,"locationKind":"personal_cellar"}')->>'locationId'))->'bottleIds') b;
insert into public.listings(listing_id,seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,amount_minor,currency,expires_at,bottle_gone,outcome,ended_at,wiped_at)
 select pg_temp.key('6000',k.n),p.id,b.id,'f1544000-0000-4000-8000-000000000001',750,pg_temp.key('5000',1),case when k.g<>5 then 9000 end,case when k.g<>5 then 'EUR' end,case when k.g=2 then now()-interval '1 hour' else now()+interval '9 days' end,k.g=3,
  case when k.g=4 then 'finished' when k.g=5 then 'taken_down' end,case when k.g>3 then now() end,case when k.g=5 then now() end
 from s_profile p cross join lateral (select (p.n-1)*4+h n,1+(p.n+h)%5 g,h from generate_series(1,4) h) k join s_bottle b on b.n=k.n;
insert into public.listing_enquiries(enquiry_id,listing_id,buyer_id,words,deleted_at) select pg_temp.key('6100',(row_number() over(order by l.listing_id,p.n))::integer),l.listing_id,p.id,case when p.n%6<>0 then 'Is it there?' end,case when p.n%6=0 then now() end
 from public.listings l join s_profile p on p.id<>l.seller_id and (right(l.listing_id::text,3)::integer+p.n)%5=0 and right(l.listing_id::text,3)::integer%4 in (0,3);
insert into public.listing_offers(enquiry_id,listing_id,amount_minor,currency,buyer_terms,seller_terms,state,settled_at) select q.enquiry_id,q.listing_id,8000,'EUR','x','x','accepted',now()
 from (select distinct on (listing_id) * from public.listing_enquiries order by listing_id,enquiry_id) q where right(q.listing_id::text,3)::integer%4=0;
select pg_temp.decide('listing',pg_temp.key('6000',n),'hide') from unnest(array[1,17,30]) n;
select pg_temp.decide('listing_enquiry',enquiry_id,'hide') from public.listing_enquiries where enquiry_id::text like 'f2386100%' and right(enquiry_id::text,3)::integer%10=0;

-- Clubs of each kind, one closed and one hidden, with places of every kind, and each with a tasting that began and one that didn't.
insert into public.clubs(club_id,name,access,changed_by,private_since,closed_at) select pg_temp.key('7000',g),'Suite 0238 club '||g,(array['public','request','private'])[1+g%3],pg_temp.member(1),case when g%3=2 then now() end,case when g in (4,5) then now() end from generate_series(1,7) g;
insert into public.club_members(club_id,actor_id,member_id,place,since,organiser_since) select pg_temp.key('7000',g),p.actor,p.id,x.place,now(),case when x.place='organiser' then now()-p.n*interval '1 day' end
 from generate_series(1,7) g join s_profile p on p.n<>14 cross join lateral (select (array['organiser','member','invited','asked',null,'member'])[1+(p.n+g)%6] place) x where x.place is not null;
insert into public.club_removals(club_id,actor_id,member_id,since,late) select pg_temp.key('7000',g),p.actor,p.id,now(),false from generate_series(1,7) g join s_profile p on p.n<>14 and (p.n+g)%6=4;
insert into public.club_events(event_id,club_id,title,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by) select pg_temp.key('7100',g*10+h),pg_temp.key('7000',g),'Tasting',case when (g+h)%2=0 then 'everyone' else 'club' end,false,
 (now() at time zone 'UTC')+d.x,'UTC',60,now()+d.x,now()+d.x+interval '1 hour',pg_temp.member(1) from generate_series(1,7) g,generate_series(1,2) h cross join lateral (select case h when 1 then interval '-2 days' else interval '2 days' end x) d;
insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) select e.event_id,m.actor_id,m.member_id,'going',now() from public.club_events e join public.club_members m using(club_id) where e.event_id::text like 'f2387100%' and m.place in ('member','organiser');
insert into public.event_wines(pour_id,event_id,position,wine_id,shown_at) select pg_temp.key('7200',right(e.event_id::text,3)::integer*10+g),e.event_id,g,pg_temp.key('5000',g),case when g=1 then now() end from public.club_events e,generate_series(1,2) g where e.event_id<pg_temp.key('7100',50) and e.event_id::text like 'f2387100%';
insert into public.event_notes(note_id,event_id,pour_id,actor_id,member_id,words) select pg_temp.key('7300',(row_number() over(order by w.pour_id,p.n))::integer),w.event_id,w.pour_id,p.actor,p.id,'Good' from public.event_wines w join s_profile p on p.n%3=w.position%3 where w.pour_id::text like 'f2387200%';
select pg_temp.decide('club',pg_temp.key('7000',6),'hide');

-- Everybody asks: the 15, a visitor, and somebody nobody knows.
create temporary table s_asks as select w.actor viewer,w.i n from s_who w union all select null,0 union all select pg_temp.key('9000',1),16;
create temporary table s_answers(round integer,ask text,about text,answer text);
create function pg_temp.ask_all(p_round integer) returns void language plpgsql as $$ begin
 insert into pg_temp.s_answers select p_round,q.ask,q.about,q.answer from (
  select 'standing' ask,i.id::text about,to_jsonb(s)::text answer from (select id from pg_temp.s_profile union all select null union all select pg_temp.key('9000',1)) i cross join lateral member_internal.standing(i.id) s
  union all select 'actor_standing',v.n::text,to_jsonb(s)::text from pg_temp.s_asks v cross join lateral member_internal.actor_standing(v.viewer) s
  union all select 'blocked_between',v.n||' '||w.n,member_internal.blocked_between(v.viewer,w.viewer)::text from pg_temp.s_asks v,pg_temp.s_asks w
  union all select 'is_hidden',m.kind||' '||m.item_id,member_internal.is_hidden(m.kind,m.item_id)::text from (select distinct kind,item_id from public.moderation_actions where moderator_actor_id in (pg_temp.actor(1),pg_temp.actor(2)) union all select 'post',post_id from public.posts where post_id::text like 'f2383%' union all select null,null) m
  union all select 'suspensions',v.n::text,(select jsonb_agg(to_jsonb(s) order by s.id)::text from member_internal.suspensions(v.viewer) s) from pg_temp.s_asks v
  union all select 'is_suspended',v.n::text,member_internal.is_suspended(v.viewer)::text from pg_temp.s_asks v
  union all select 'relation',v.n||' '||p.n,member_internal.relation(v.viewer,p.id)::text from pg_temp.s_asks v,pg_temp.s_profile p
  union all select 'profile_access',v.n||' '||p.n,member_internal.profile_access(v.viewer,p.id) from pg_temp.s_asks v,pg_temp.s_profile p
  union all select 'page_shows',concat_ws(' ',v.n,g,t),member_internal.page_shows(v.viewer,pg_temp.key('3100',g),pg_temp.key('3200',t))::text from pg_temp.s_asks v,generate_series(1,4) g,generate_series(1,3) t
  union all select 'post_opens',concat_ws(' ',v.n,p.post_id,r),member_internal.post_opens(v.viewer,p.post_id,r)::text from pg_temp.s_asks v,(select post_id from public.posts where post_id::text like 'f2383%' union all select pg_temp.key('9000',1)) p,unnest(array[true,false]) r
  union all select 'writer_opens',concat_ws(' ',v.n,p.n,o.post_id),member_internal.writer_opens(v.viewer,p.id,o.post_id)::text from pg_temp.s_asks v,pg_temp.s_profile p,pg_temp.s_on o
  union all select 'comment_opens',concat_ws(' ',v.n,c.comment_id,r),member_internal.comment_opens(v.viewer,c,r)::text from pg_temp.s_asks v,public.comments c,unnest(array[true,false]) r where c.comment_id::text like 'f2383400%'
  union all select 'chats_of',concat_ws(' ',p.n,c.id),(select jsonb_agg(to_jsonb(x) order by x.chat_id)::text from member_internal.chats_of(p.id,c.id) x) from pg_temp.s_profile p,(select null::uuid id union all select pg_temp.key('4000',n) from pg_temp.s_chat) c
  union all select 'review_opens',concat_ws(' ',v.n,w.review_id,r),member_internal.review_opens(v.viewer,w,r)::text from pg_temp.s_asks v,public.wine_reviews w,unnest(array[true,false]) r where w.review_id::text like 'f2385100%'
  union all select 'price_opens',concat_ws(' ',w.price_id,r),member_internal.price_opens(w,r)::text from public.wine_prices w,unnest(array[true,false]) r where w.price_id::text like 'f2385200%'
  union all select 'listing_state',l.listing_id::text,member_internal.listing_state(l) from public.listings l
  union all select 'listing_opens',concat_ws(' ',v.n,l.listing_id,r),member_internal.listing_opens(v.viewer,l,r)::text from pg_temp.s_asks v,public.listings l,unnest(array[true,false]) r
  union all select 'enquiry_opens',concat_ws(' ',v.n,e.enquiry_id,r),member_internal.enquiry_opens(v.viewer,e,r)::text from pg_temp.s_asks v,public.listing_enquiries e,unnest(array[true,false]) r
  union all select 'club_apart',concat_ws(' ',v.n,g,(d.made).member_id,(d.made).blocker_actor_id),member_internal.club_apart(pg_temp.key('7000',g),v.viewer,d.made)::text from pg_temp.s_asks v,generate_series(1,8) g,(select x made from public.member_blocks x where x.blocker_actor_id in (select actor from pg_temp.s_profile) union all select null) d
  union all select 'club_place',concat_ws(' ',v.n,g),to_jsonb(m)::text from pg_temp.s_asks v,generate_series(1,8) g cross join lateral member_internal.club_place(v.viewer,pg_temp.key('7000',g)) m
  union all select 'club_opens',concat_ws(' ',v.n,c.club_id),member_internal.club_opens(v.viewer,c)::text from pg_temp.s_asks v,public.clubs c where c.club_id::text like 'f2387000%'
  union all select 'note_opens',concat_ws(' ',v.n,e.note_id,r),member_internal.note_opens(v.viewer,e,r)::text from pg_temp.s_asks v,public.event_notes e,unnest(array[true,false]) r where e.note_id::text like 'f2387300%') q;end $$;

-- The plan is kept, and not the answer. ann (1) looks at what bo (2) and cy (3) have, and cy at a private club that di (4) runs. Asked often
-- enough for the plans to settle, then once more after a change, which is undone.
create temporary table s_look(name text primary key,viewer uuid,kind text,item uuid);
insert into s_look values('profile',pg_temp.actor(1),'member_profile',pg_temp.member(2)),('post',pg_temp.actor(1),'post',pg_temp.key('3000',22)),('followed',pg_temp.actor(1),'post',pg_temp.key('3000',33)),
 ('comment',pg_temp.actor(1),'comment',(select comment_id from public.comments where author_member_id=pg_temp.member(2) and post_id=pg_temp.key('3000',11))),
 ('message',pg_temp.actor(2),'message',pg_temp.key('4100',11)),('review',pg_temp.actor(1),'wine_review',pg_temp.key('5100',22)),('price',pg_temp.actor(1),'wine_price',pg_temp.key('5200',2)),('listing',pg_temp.actor(1),'listing',pg_temp.key('6000',7)),
 ('enquiry',pg_temp.actor(1),'listing_enquiry',(select enquiry_id from public.listing_enquiries where listing_id=pg_temp.key('6000',3) and buyer_id=pg_temp.member(2))),('page post',pg_temp.actor(1),'post',pg_temp.key('3300',102)),
 ('club',pg_temp.actor(3),'club',pg_temp.key('7000',2)),('tasting',pg_temp.actor(3),'club_event',pg_temp.key('7100',21)),
 ('note',pg_temp.actor(3),'event_note',(select note_id from public.event_notes where pour_id=pg_temp.key('7200',211) and member_id=pg_temp.member(4)));
create function pg_temp.lost(change text) returns text language plpgsql as $$ declare before text;after text;
 ask constant text:='select string_agg(l.name,'', '' order by l.name) from pg_temp.s_look l where not member_internal.can_see(l.viewer,l.kind,l.item)';begin
 begin for i in 1..12 loop execute ask into before;end loop;execute change;execute ask into after;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return coalesce(before||' / ','')||coalesce(after,'nothing');end $$;
select is(pg_temp.lost('select 1'),'nothing','ann, bo and cy may see all of it');
select is(pg_temp.lost($$insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) values(pg_temp.actor(2),pg_temp.actor(1),pg_temp.member(1))$$),'comment, enquiry, listing, message, post, profile, review','a block counts at the next question');
select is(pg_temp.lost($$delete from public.member_follows where follower_id=pg_temp.member(1) and followed_id=pg_temp.member(3)$$),'followed','so does a follow that ends');
select is(pg_temp.lost($$select pg_temp.decide(l.kind,l.item,'hide') from pg_temp.s_look l$$),'club, comment, enquiry, followed, listing, message, note, page post, post, price, profile, review, tasting','what a moderator hides');
select is(pg_temp.lost($$update public.member_profiles set audience='followers' where member_id=pg_temp.member(2);delete from public.member_follows where followed_id=pg_temp.member(2)$$),'profile','another audience');
select is(pg_temp.lost($$insert into public.age_confirmations(member_id,country,rule_version,data_region) values(pg_temp.member(1),'US','age-0','local-synthetic')$$),'enquiry, followed, listing, post, profile, review','an age that isn''t confirmed any more');
select is(pg_temp.lost($$insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(2),'membership','membership-test-1',false,'local-synthetic')$$),'comment, enquiry, listing, post, price, profile, review','a consent that is taken back');
select is(pg_temp.lost($$select pg_temp.decide('post',gen_random_uuid(),'suspend',pg_temp.actor(2))$$),'listing','a suspension');
select is(pg_temp.lost($$update public.actors set disabled_at=now() where id=pg_temp.actor(2)$$),'comment, enquiry, listing, message, post, price, profile, review','an account that is turned off');
select is(pg_temp.lost($$update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=pg_temp.member(2)$$),'comment, enquiry, listing, message, post, price, profile, review','somebody who leaves');
select is(pg_temp.lost($$update public.listings set expires_at=now()-interval '1 second' where listing_id=pg_temp.key('6000',7)$$),'listing','a listing that runs out');
select is(pg_temp.lost($$update public.producer_claims set state='taken_away' where claim_id=pg_temp.key('3200',1)$$),'page post','a team that is taken away');
select is(pg_temp.lost($$update public.club_members set place='asked' where club_id=pg_temp.key('7000',2) and member_id=pg_temp.member(3)$$),'club, note, tasting','and a place in a club');

-- One chat, or all of them: two questions with one answer.
select is((select count(*)::integer from s_profile p cross join lateral member_internal.chats_of(p.id,null) a where to_jsonb(a) is distinct from (select to_jsonb(o) from member_internal.chats_of(p.id,a.chat_id) o)),0,'one chat is answered as it is among all of them');
select is((select count(*)::integer from s_profile p cross join lateral member_internal.chats_of(p.id,null) a),(select count(*)::integer from public.conversation_members where chat_id::text like 'f2384000%'),'all of them are the chats one is in');
select is((select count(*)::integer from s_profile p,s_chat c,member_internal.chats_of(p.id,pg_temp.key('4000',c.n)) a where p.id not in (c.one,c.other)),0,'and somebody else''s is not among them');

select pg_temp.ask_all(1);
-- The older functions: the same questions in SQL. Only chats_of asked another one. A contract test holds both to the text of the down file.
update s_questions set question=$$
 select c.chat_id,c.at,c.opened,m.other_id,them.actor_id,m.joined,m.left_at,m.seen_at,o.joined,o.left_at,o.seen_at,them.closed_at is null,s.consent_withdrawn,
  case when m.joined or exists(select 1 from public.messages t where t.chat_id=c.chat_id and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id))
   then member_internal.chat_state(m.joined,m.left_at is not null,o.joined,o.left_at is not null,
    me.closed_at is null and them.closed_at is null and member_internal.blocked_between(me.actor_id,them.actor_id),not s.joined or s.consent_withdrawn) end
 from public.conversation_members m join public.conversations c on c.chat_id=m.chat_id join public.conversation_members o on o.chat_id=m.chat_id and o.member_id=m.other_id
  join public.member_profiles me on me.member_id=m.member_id join public.member_profiles them on them.member_id=m.other_id
  cross join lateral member_internal.standing(m.other_id) s
 where m.member_id=p_member and (p_chat is null or m.chat_id=p_chat) $$ where name='chats_of';
do $$declare f record;begin for f in select p.oid,q.question,pg_get_functiondef(p.oid) made from s_plans p join s_questions q using(name) loop
 execute replace(split_part(f.made,'AS $function$',1),' LANGUAGE plpgsql',' LANGUAGE sql')||'AS '||quote_literal(f.question);end loop;end $$;
select is(pg_temp.languages(),'sql','the same questions in SQL again');
select pg_temp.ask_all(2);
select is((select string_agg(x.ask||' '||x.about||': '||coalesce(x.answer,'nothing')||', before '||coalesce(y.answer,'nothing'),E'\n' order by x.ask,x.about) from s_answers x join s_answers y using(ask,about) where x.round=1 and y.round=2 and x.answer is distinct from y.answer),null,
 'the same answer in every case');
select is((select string_agg(ask||' '||answers,', ' order by ask) from (select ask,count(distinct answer) answers from s_answers where round=1 group by ask) q),'actor_standing 6, blocked_between 2, chats_of 85, club_apart 2, club_opens 2, club_place 6, comment_opens 2, enquiry_opens 2, is_hidden 2, is_suspended 2, listing_opens 2, listing_state 6, '
 ||'note_opens 2, page_shows 2, post_opens 2, price_opens 2, profile_access 2, relation 3, review_opens 2, standing 6, suspensions 1, writer_opens 2','and nearly every question has more than one answer here');
select * from finish();
