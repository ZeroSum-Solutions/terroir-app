-- 0240: a member's own words and bottles, for a copy of their data. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- 1 mia has written and has a collection, 2 max is another member with one, 3 ned moderates, 4 kim never joined and has a collection,
-- 5 never had an actor, 6 ada joins later.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2401000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2402000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.home(i integer) returns uuid language sql immutable as $$ select ('f2403000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
create function pg_temp.key() returns uuid language sql as $$ select pg_temp.key(nextval('pg_temp.s_key')::integer) $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create function pg_temp.member(i integer) returns uuid language sql as $$ select p.member_id from public.member_profiles p join public.actors a on a.id=p.actor_id where a.auth_user_id=pg_temp.account(i) and p.closed_at is null $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select s.id from s_id s where s.what=p_what $$;
create function pg_temp.keep(p_what text,p uuid) returns void language sql as $$ insert into s_id values(p_what,p) $$;
create function pg_temp.hide(p_kind text,p_item uuid) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)
 values(p_kind,p_item,1,'hide','spam','x',1,pg_temp.actor(3),pg_temp.member(3)) $$;
-- An answer, a refusal as text, and all pages with the number of rows on each.
create function pg_temp.reads(who integer,what text,after text default null) returns jsonb language plpgsql as $$ declare j jsonb;begin perform pg_temp.as_user(who);
 execute format('select public.%I($1)',case what when 'feed' then 'read_feed_records' when 'reviews' then 'read_wine_review_records' else 'read_my_bottle_records' end) into j using after;return case what when 'bottles' then j else j->'body' end;end $$;
create function pg_temp.look(who integer,what text,after text default null) returns text language sql as $$ select pg_temp.said(format('select pg_temp.reads(%L,%L,%L)',who,what,after)) $$;
create function pg_temp.pages(who integer,what text,out rows jsonb,out sizes text) language plpgsql as $$ declare j jsonb;after text;begin rows:='[]';
 for i in 1..50 loop j:=pg_temp.reads(who,what,after);rows:=rows||(j->'rows');sizes:=concat_ws(' ',sizes,jsonb_array_length(j->'rows'));after:=j->>'next';exit when after is null;end loop;end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from unnest(array[1,2,3,6]) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','suite-0240-'||i||'@example.test',now(),now(),now() from generate_series(1,6) i;
insert into public.actors(auth_user_id) values(pg_temp.account(4)) on conflict do nothing;
delete from public.actors where auth_user_id=pg_temp.account(5);
create function pg_temp.joins(who integer,h text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.join_terroir(pg_temp.key(),h||'_0240',initcap(h),true,'age-1','US',true,'membership-test-1');end $$;
select lives_ok($$select pg_temp.joins(1,'mia'),pg_temp.joins(2,'max'),pg_temp.joins(3,'ned')$$,'three people joined');
update public.surface_switches set is_on=true where kind in ('post','comment','producer_page','wine_review','wine_price');
update public.write_allowances set hourly=10000;
insert into s_id select w,pg_temp.key(900+n::integer) from unnest(array['hill','slope','gone','h18','s18','estate','team','p1','p2']) with ordinality l(w,n);
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.id(w),pg_temp.member(2),'Suite 0240',initcap(w) from unnest(array['hill','slope','gone']) w;
insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.id('h18'),pg_temp.id('hill'),2018),(pg_temp.id('s18'),pg_temp.id('slope'),2018);
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.id('estate'),'Estate 0240','FR',pg_temp.member(2));
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.id('team'),pg_temp.id('estate'),pg_temp.member(2),'x','accepted');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.id('team'),pg_temp.member(2),'manager'),(pg_temp.id('team'),pg_temp.member(1),'writer');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.id(p),pg_temp.actor(1),pg_temp.key(),repeat('a',64),1,'took_it','photo-rights-1',now(),repeat('b',64),1,10,10 from unnest(array['p1','p2']) p;

-- Rights.
select is((select string_agg(p.proname||' '||r,', ' order by p.proname,r) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.proname in ('read_feed_records','read_wine_review_records','read_my_bottle_records') and has_function_privilege(r,p.oid,'execute')),
 'read_feed_records authenticated, read_my_bottle_records authenticated, read_wine_review_records authenticated','only signed-in people');
select is((select string_agg(distinct p.provolatile::text||' '||p.prosecdef||' '||array_to_string(p.proconfig,','),'; ') from pg_proc p where p.proname in ('read_feed_records','read_wine_review_records','read_my_bottle_records')),'s true search_path=""','they only read, as their owner');

-- Posts, comments and wines that are followed. Each is written as the app writes it, by 1 unless it says another.
select is(pg_temp.reads(1,'feed'),'{"rows":[],"next":null}'::jsonb,'nothing was written yet');
select is((select jsonb_object_agg(k,v) from jsonb_each(public.read_feed_records()) l(k,v) where k<>'body'),jsonb_build_object('version',1,'accountId',pg_temp.account(1),'view','records'),'what stands around an answer');
create function pg_temp.post(who integer,p_what text,p_more jsonb) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);
 perform pg_temp.keep(p_what,(public.create_post(pg_temp.key(),jsonb_build_object('kind','create_post','asPage',null,'audience','everyone','text',p_what,'wines','[]'::jsonb,'photos',null)||p_more)->>'postId')::uuid);end $$;
create function pg_temp.say(who integer,p_what text,p_post text,p_to text default null) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);
 perform pg_temp.keep(p_what,(public.add_comment(pg_temp.key(),jsonb_build_object('kind','add_comment','postId',pg_temp.id(p_post),'replyTo',pg_temp.id(p_to),'text',p_what))->>'commentId')::uuid);end $$;
create function pg_temp.wine(p_wine text,p_edition text) returns jsonb language sql as $$ select jsonb_build_object('wineId',pg_temp.id(p_wine),'editionId',pg_temp.id(p_edition)) $$;
select lives_ok($$select pg_temp.post(1,'first',jsonb_build_object('wines',jsonb_build_array(pg_temp.wine('slope','s18'),pg_temp.wine('hill',null)),'photos',jsonb_build_object('shown','[]'::jsonb,'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.id('p2'),'description','A cellar'),jsonb_build_object('mediaId',pg_temp.id('p1'),'description',null)))))$$,'a post with wines and photos');
select lives_ok($$select pg_temp.post(2,'theirs','{}'),pg_temp.say(2,'their comment','theirs')$$,'somebody else writes');
select lives_ok($$select pg_temp.say(1,'answer','theirs','their comment')$$,'a comment that answers one');
select lives_ok($$select pg_temp.post(1,'for the page',jsonb_build_object('asPage',pg_temp.id('estate')))$$,'a post for a page');
select lives_ok($$select pg_temp.post(1,'for me','{"audience":"only_me"}')$$,'a post for nobody else');
select lives_ok($$select public.set_wine_watch(pg_temp.key(),'watch',pg_temp.id('gone')),public.set_wine_watch(pg_temp.key(),'watch',pg_temp.id('slope'))$$,'two wines are followed');
select lives_ok($$select pg_temp.post(1,'taken down','{}'),pg_temp.say(1,'taken back','theirs'),public.delete_post(pg_temp.key(),jsonb_build_object('kind','delete_post','postId',pg_temp.id('taken down'))),
 public.delete_comment(pg_temp.key(),jsonb_build_object('kind','delete_comment','commentId',pg_temp.id('taken back')))$$,'a post and a comment that are deleted again');
select lives_ok($$select public.change_audience(pg_temp.key(),jsonb_build_object('kind','change_audience','postId',pg_temp.id('first'),'expectedVersion',1,'audience','members'))$$,'an audience is changed');
create function pg_temp.at(p_what text) returns jsonb language sql as $$ select to_jsonb(member_internal.moment(coalesce((select p.posted_at from public.posts p where p.post_id=pg_temp.id(p_what)),(select c.written_at from public.comments c where c.comment_id=pg_temp.id(p_what)),
 (select w.since from public.wine_watches w where w.wine_id=pg_temp.id(p_what) and w.member_id=pg_temp.member(1))))) $$;
create function pg_temp.feed(p_what text,p_more jsonb) returns jsonb language sql as $$ select jsonb_build_object('kind','post','postId',pg_temp.id(p_what),'asPage',null,'audience','everyone','text',p_what,'photos','[]'::jsonb,'wines','[]'::jsonb,'at',pg_temp.at(p_what),'changedAt',null,'hidden',false)||p_more $$;
create function pg_temp.feed_rows(p_hidden boolean) returns jsonb language sql as $$ select jsonb_build_array(
 jsonb_build_object('kind','follow','target',jsonb_build_object('kind','wine_page','id',pg_temp.id('slope')),'at',pg_temp.at('slope')),
 jsonb_build_object('kind','follow','target',jsonb_build_object('kind','wine_page','id',pg_temp.id('gone')),'at',pg_temp.at('gone')),
 pg_temp.feed('for me','{"audience":"only_me"}'),
 pg_temp.feed('for the page',jsonb_build_object('asPage',pg_temp.id('estate'),'hidden',p_hidden)),
 jsonb_build_object('kind','comment','commentId',pg_temp.id('answer'),'postId',pg_temp.id('theirs'),'replyTo',pg_temp.id('their comment'),'text','answer','at',pg_temp.at('answer'),'hidden',p_hidden),
 pg_temp.feed('first',jsonb_build_object('audience','members','changedAt',(select member_internal.moment(p.changed_at) from public.posts p where p.post_id=pg_temp.id('first')),
  'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.id('p2'),'description','A cellar'),jsonb_build_object('mediaId',pg_temp.id('p1'),'description',null)),'wines',jsonb_build_array(pg_temp.wine('slope','s18'),pg_temp.wine('hill',null))))) $$;
select is(pg_temp.reads(1,'feed'),jsonb_build_object('rows',pg_temp.feed_rows(false),'next',null),'all that wasn''t deleted, newest first, as it was written');
select is((select string_agg(coalesce(x->>'text',x->>'kind'),', ') from jsonb_array_elements(pg_temp.reads(2,'feed')->'rows') x),'their comment, theirs','everybody gets their own');

-- What changes nothing in it: a block, a place on a team that is lost, what a moderator hides, a page that was merged, what somebody else deletes.
create function pg_temp.trouble() returns void language plpgsql as $$ begin
 perform pg_temp.hide('post',pg_temp.id('for the page')),pg_temp.hide('comment',pg_temp.id('answer')),pg_temp.hide('wine_page',pg_temp.id('gone')),pg_temp.hide('producer_page',pg_temp.id('estate'));
 perform member_internal.end_page_place(pg_temp.id('estate'),pg_temp.member(1),'removed',pg_temp.member(2));
 perform member_internal.merge_wine_pages(pg_temp.id('slope'),pg_temp.id('hill'));
 perform pg_temp.as_user(2);perform public.delete_comment(pg_temp.key(),jsonb_build_object('kind','delete_comment','commentId',pg_temp.id('their comment')));perform public.set_member_contact(pg_temp.key(),'block',pg_temp.member(1));
 perform pg_temp.as_user(1);end $$;
select is(pg_temp.after('select pg_temp.trouble()','select (pg_temp.reads(1,''feed'')->''rows''=pg_temp.feed_rows(true))||'' ''||member_internal.can_see(pg_temp.actor(1),''post'',pg_temp.id(''theirs''))||'' ''||member_internal.can_see(pg_temp.actor(1),''post'',pg_temp.id(''for the page''))'),
 'true false false','their words stay theirs below a post that closed, and for a page that they left; what a moderator hid says so; ids are as they were');

select is(pg_temp.after(q,'select pg_temp.reads(1,''feed'')->''rows''=pg_temp.feed_rows(false)'),'true','nor does '||w) from (values('a post above it that is deleted',$$select pg_temp.as_user(2),public.delete_post(pg_temp.key(),jsonb_build_object('kind','delete_post','postId',pg_temp.id('theirs')))$$),
 ('a page that is hidden: its post itself isn''t','select pg_temp.hide(''producer_page'',pg_temp.id(''estate''))')) v(w,q);
select is(pg_temp.after($$select pg_temp.as_user(2),public.delete_post(pg_temp.key(),jsonb_build_object('kind','delete_post','postId',pg_temp.id('for the page')))$$,'select pg_temp.reads(1,''feed'')->''rows''=pg_temp.feed_rows(false)-3'),'true','a post for the page that its manager deletes is gone here too');

-- Who may ask, the same for posts and reviews.
create function pg_temp.hindered() returns void language plpgsql as $$ begin
 insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic');
 insert into public.member_consents(member_id,purpose,version,agreed,data_region) select c.member_id,c.purpose,c.version,false,c.data_region from public.member_consents c where c.member_id=pg_temp.member(1) limit 1;
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) values('member_profile',pg_temp.member(1),1,'suspend','spam','x',1,pg_temp.actor(3),pg_temp.member(3),pg_temp.actor(1));
 update public.surface_switches set is_on=false;update public.write_allowances set hourly=1;end $$;
select is(pg_temp.after('select pg_temp.hindered()',format('select pg_temp.look(1,%L)||'', ''||(member_internal.standing(pg_temp.member(1)))::text||'' ''||member_internal.is_suspended(pg_temp.actor(1))',w)),'ok, (t,f,f,t) true','no age, consent, suspension or switch stands in the way: '||w) from unnest(array['feed','reviews']) w;
select is(pg_temp.look(i,w),r,coalesce(i::text,'nobody')||' '||w) from unnest(array['feed','reviews']) w,(values(null,'42501 SETUP_AUTH_REQUIRED'),(4,'42501 PEOPLE_NOT_JOINED'),(5,'42501 PEOPLE_NOT_JOINED'),(6,'42501 PEOPLE_NOT_JOINED')) v(i,r);
select is(pg_temp.after('update public.actors set disabled_at=now() where id=pg_temp.actor(1)',format('select pg_temp.look(1,%L,''made up'')',w)),'42501 SETUP_ACTOR_DISABLED','an account that is turned off is told so first: '||w) from unnest(array['feed','reviews','bottles']) w;

-- Reviews with their earlier versions, and prices.
create function pg_temp.writes(who integer,p jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return case when p->>'kind' like '%price' then public.write_wine_price(pg_temp.key(),p) else public.write_wine_review(pg_temp.key(),p) end;end $$;
create function pg_temp.review(who integer,p_wine text,p_edition text,p_stars integer,p_text text default null,p_audience text default 'everyone') returns uuid language sql as $$
 select (pg_temp.writes(who,pg_temp.wine(p_wine,p_edition)||jsonb_build_object('kind','write_review','halfStars',p_stars,'text',p_text,'audience',p_audience))->>'reviewId')::uuid $$;
create function pg_temp.price(who integer,p_wine text,p_edition text,p_amount text) returns uuid language sql as $$
 select (pg_temp.writes(who,pg_temp.wine(p_wine,p_edition)||jsonb_build_object('kind','add_price','price',jsonb_build_object('amountMinor',p_amount,'currency','EUR'),'shop','Example Cellars','seenOn','2026-12-20'))->>'priceId')::uuid $$;
select is(pg_temp.reads(1,'reviews'),'{"rows":[],"next":null}'::jsonb,'no review and no price yet');
select is((select jsonb_object_agg(k,v) from jsonb_each(public.read_wine_review_records()) l(k,v) where k<>'body'),jsonb_build_object('version',1,'accountId',pg_temp.account(1),'view','records'),'what stands around an answer');
select lives_ok($$select pg_temp.review(2,'hill',null,6,'Theirs'),pg_temp.price(2,'hill',null,'9900')$$,'somebody else writes');
select lives_ok($$select pg_temp.keep('r1',pg_temp.review(1,'hill',null,8,'Cherry.','only_me'))$$,'a review');
select lives_ok($$select pg_temp.keep('c1',pg_temp.price(1,'hill','h18','4200'))$$,'a price');
select lives_ok($$select pg_temp.keep('r2',pg_temp.review(1,'slope','s18',4))$$,'another review');
select is(pg_temp.review(1,'hill',null,9,null,'members'),pg_temp.id('r1'),'the first one is changed');
select is(pg_temp.review(1,'hill',null,10,'Darker.','only_me'),pg_temp.id('r1'),'and again');
select lives_ok($$select pg_temp.keep('c2',pg_temp.price(1,'gone',null,'5000'))$$,'another price');
select lives_ok($$select pg_temp.keep('r3',pg_temp.review(1,'gone',null,3))$$,'a review beside it');
select lives_ok($$select pg_temp.keep('c3',pg_temp.price(1,'slope','s18','7700'))$$,'and a third price');
select lives_ok($$select pg_temp.writes(1,jsonb_build_object('kind','delete_price','priceId',pg_temp.price(1,'hill',null,'10'))),pg_temp.review(1,'hill','h18',5,'Gone'),pg_temp.review(1,'hill','h18',6,'Gone'),
 pg_temp.writes(1,jsonb_build_object('kind','delete_review','reviewId',pg_temp.review(1,'hill','h18',7,'Gone')))$$,'a price and a review that are deleted again');
select pg_temp.hide('wine_review',pg_temp.id('r1')),pg_temp.hide('wine_price',pg_temp.id('c1')),pg_temp.hide('wine_page',pg_temp.id('gone'));
create function pg_temp.hill(p_edition text,p_vintage jsonb) returns jsonb language sql as $$ select pg_temp.wine('hill',p_edition)||jsonb_build_object('producer','Suite 0240','name','Hill','style',null,'vintage',p_vintage) $$;
create function pg_temp.slope() returns jsonb language sql as $$ select pg_temp.wine('slope','s18')||'{"producer":"Suite 0240","name":"Slope","style":null,"vintage":2018}' $$;
create function pg_temp.about(p_wine text,p_edition text,p_named jsonb,p_hidden boolean) returns jsonb language sql as $$ select pg_temp.wine(p_wine,p_edition)||jsonb_build_object('wine',p_named,'hidden',p_hidden) $$;
create function pg_temp.cost(p_what text,p_amount text) returns jsonb language sql as $$ select jsonb_build_object('kind','price','priceId',c.price_id,'price',jsonb_build_object('amountMinor',p_amount,'currency','EUR'),'shop','Example Cellars','seenOn','2026-12-20','addedAt',member_internal.moment(c.added_at))
 from public.wine_prices c where c.price_id=pg_temp.id(p_what) $$;
create function pg_temp.told(p_what text,p_more jsonb) returns jsonb language sql as $$ select jsonb_build_object('kind','review','reviewId',r.review_id,'writtenAt',member_internal.moment(r.written_at),'changedAt',member_internal.moment(r.changed_at),'current',true)||p_more from public.wine_reviews r where r.review_id=pg_temp.id(p_what) $$;
create function pg_temp.before(p_what text,p_version integer,p_stars integer,p_text text) returns jsonb language sql as $$ select jsonb_build_object('kind','earlier_version','reviewId',v.review_id,'halfStars',p_stars,'text',p_text,'at',member_internal.moment(v.written_at))
 from public.wine_review_versions v where v.review_id=pg_temp.id(p_what) and v.version=p_version $$;
select is(pg_temp.reads(1,'reviews'),jsonb_build_object('rows',jsonb_build_array(
  pg_temp.cost('c3','7700')||pg_temp.about('slope','s18',pg_temp.slope(),false),
  pg_temp.told('r3','{"halfStars":3,"text":null,"audience":"everyone"}')||pg_temp.about('gone',null,null,false),
  pg_temp.cost('c2','5000')||pg_temp.about('gone',null,null,false),
  pg_temp.told('r2','{"halfStars":4,"text":null,"audience":"everyone"}')||pg_temp.about('slope','s18',pg_temp.slope(),false),
  pg_temp.cost('c1','4200')||pg_temp.about('hill','h18',pg_temp.hill('h18','2018'),true),
  pg_temp.told('r1','{"halfStars":10,"text":"Darker.","audience":"only_me"}')||pg_temp.about('hill',null,pg_temp.hill(null,null),true),
  pg_temp.before('r1',2,9,null),pg_temp.before('r1',1,8,'Cherry.')),'next',null),'every review, each earlier version behind it, and every price, with what was hidden and what stands on a hidden page');
select is((select string_agg((x->>'at'),' ' order by x->>'at') from jsonb_array_elements(pg_temp.reads(1,'reviews')->'rows') x where x->>'kind'='earlier_version'),(select member_internal.moment(r.written_at)||' '||member_internal.moment(v.written_at) from public.wine_reviews r join public.wine_review_versions v on v.review_id=r.review_id and v.version=2 where r.review_id=pg_temp.id('r1')),
 'an earlier version stands by when it was written');

-- Two reviews that stand for one vintage since a merge: the one changed last counts, whichever was written first. The ids stay, of a price too.
create function pg_temp.merged(p_change text) returns text language sql as $$ select pg_temp.after(format('select %s;select pg_temp.writes(1,jsonb_build_object(''kind'',''delete_review'',''reviewId'',pg_temp.id(''r1'')));select member_internal.merge_wine_pages(pg_temp.id(''slope''),pg_temp.id(''hill''))',p_change),
 $q$select string_agg(concat_ws(' ',x->>'halfStars',x#>>'{price,amountMinor}',x->>'current',(select s.what from s_id s where s.id=(x->>'wineId')::uuid),(select s.what from s_id s where s.id=(x->>'editionId')::uuid),x#>>'{wine,name}',(select s.what from s_id s where s.id=(x#>>'{wine,editionId}')::uuid)),', ' order by n)
  from jsonb_array_elements(pg_temp.reads(1,'reviews')->'rows') with ordinality l(x,n) where x->>'wineId'<>pg_temp.id('gone')::text or not x ? 'wineId'$q$) $$;
select is(pg_temp.merged('pg_temp.review(1,''hill'',''h18'',7)'),'7 true hill h18 Hill h18, 7700 slope s18 Hill h18, 4 false slope s18 Hill h18, 4200 hill h18 Hill h18','the older one is set aside and is still in the copy');
select is(pg_temp.merged('pg_temp.review(1,''hill'',''h18'',7),pg_temp.review(1,''slope'',''s18'',5)'),'7 false hill h18 Hill h18, 7700 slope s18 Hill h18, 5 true slope s18 Hill h18, 4, 4200 hill h18 Hill h18','or the newer one, when the older one was changed after it');

-- Pages: no gap and no row twice, also when something is changed or deleted between two of them, and when two rows have one moment.
create function pg_temp.short(j jsonb) returns text[] language sql as $$ select array_agg(coalesce(x->>'text',x#>>'{price,amountMinor}',x->>'kind') order by n) from jsonb_array_elements(j) with ordinality l(x,n) $$;
select lives_ok($$select pg_temp.as_user(6),pg_temp.joins(6,'ada')$$,'6 joins');
select count(pg_temp.review(6,'hill',null,2+n%2,'Version '||n)) from generate_series(1,45) n;
select lives_ok($$select pg_temp.price(6,'hill',null,'4200')$$,'45 versions and a price');
create temporary table s_page as select pg_temp.reads(6,'reviews') j;
select is((select jsonb_array_length(j->'rows')||' '||(j#>>'{rows,19,text}') from s_page),'20 Version 27','twenty a page');
select pg_temp.review(6,'hill',null,10,'Version 46') is not null;
create temporary table s_rest as select pg_temp.reads(6,'reviews',(select j->>'next' from s_page)) j;
insert into s_rest select pg_temp.reads(6,'reviews',(select j->>'next' from s_rest));
select is((select pg_temp.short(p.j->'rows')||(select pg_temp.short(jsonb_agg(e order by r.j->>'next' nulls last,n)) from s_rest r,jsonb_array_elements(r.j->'rows') with ordinality l(e,n)) from s_page p),array['4200']||array(select 'Version '||n from generate_series(45,1,-1) n),'a review that is changed in between comes once, with every version');
select is((select count(*)::integer from s_rest where j->>'next' is null),1,'and the last page says so');
select is((select sizes from pg_temp.pages(6,'reviews')),'20 20 7','then there is one more');
insert into public.posts(author_member_id,audience,text,posted_at) select pg_temp.member(6),'everyone','p'||n,'2026-12-20 12:00:00Z'::timestamptz-n*interval '1 minute' from generate_series(1,60) n;
insert into public.comments(post_id,author_member_id,text,written_at) select pg_temp.id('theirs'),pg_temp.member(6),'c'||n,'2026-12-20 12:00:00Z'::timestamptz-n*interval '1 minute' from generate_series(1,60) n;
insert into public.wine_watches(member_id,wine_id,since,seen_until) select pg_temp.member(6),pg_temp.id('hill'),x,x from (select '2026-12-20 11:35:00Z'::timestamptz) v(x);
select is((select sizes||' '||jsonb_array_length(rows)||' '||(select count(distinct x) from jsonb_array_elements(rows) x) from pg_temp.pages(6,'feed')),'50 50 21 121 121','fifty a page, each row once');
select is((select pg_temp.short(rows) from pg_temp.pages(6,'feed')),array(select v.w from (select p.text w,p.posted_at at,p.post_id id from public.posts p where p.author_member_id=pg_temp.member(6) union all select c.text,c.written_at,c.comment_id from public.comments c where c.author_member_id=pg_temp.member(6)
  union all select 'follow','2026-12-20 11:35:00Z',pg_temp.id('hill')) v order by v.at desc,v.id desc),'by the moment and then by the id, across the kinds');
create temporary table s_feed as select pg_temp.reads(6,'feed') j;
update public.posts set text=null,deleted_at=now() where author_member_id=pg_temp.member(6) and text in ('p3','p25','p40');
select ok((select not pg_temp.short(f.j->'rows')&&pg_temp.short(n.j->'rows') and not pg_temp.short(n.j->'rows')@>array['p40'] and jsonb_array_length(n.j->'rows')=50 from s_feed f,lateral pg_temp.reads(6,'feed',f.j->>'next') n(j)),'the next page goes on from there, also when the last row or a later one was deleted meanwhile');

-- One kind alone fills a page too, and a page that just holds all is the last one. Oldest first in the table, so the order is asked for.
create function pg_temp.many(w text,n integer) returns text language sql as $$ select format(case w
 when 'post' then 'insert into public.posts(author_member_id,audience,text,posted_at) select %1$L,''everyone'',''x''||i,x from (select i,''2026-11-01Z''::timestamptz+i*interval ''1 day'' x from generate_series(1,%2$s) i) v'
 when 'comment' then 'insert into public.comments(post_id,author_member_id,text,written_at) select pg_temp.id(''theirs''),%1$L,''x''||i,x from (select i,''2026-11-01Z''::timestamptz+i*interval ''1 day'' x from generate_series(1,%2$s) i) v'
 when 'follow' then 'with p as (insert into public.wine_pages(wine_id,added_by,producer,name) select gen_random_uuid(),pg_temp.member(2),''Suite'',i::text from generate_series(1,%2$s) i returning wine_id,name) insert into public.wine_watches(member_id,wine_id,since,seen_until) select %1$L,p.wine_id,x,x from p,lateral (select ''2026-11-01Z''::timestamptz+p.name::integer*interval ''1 day'' x) v'
 when 'review' then 'with p as (insert into public.wine_pages(wine_id,added_by,producer,name) select gen_random_uuid(),pg_temp.member(2),''Suite'',i::text from generate_series(1,%2$s) i returning wine_id,name) insert into public.wine_reviews(member_id,wine_id,audience,half_stars,written_at) select %1$L,p.wine_id,''everyone'',5,''2026-11-01Z''::timestamptz+p.name::integer*interval ''1 day'' from p'
 else 'with p as (insert into public.wine_pages(wine_id,added_by,producer,name) select gen_random_uuid(),pg_temp.member(2),''Suite'',i::text from generate_series(1,%2$s) i returning wine_id,name) insert into public.wine_prices(member_id,wine_id,amount_minor,currency,shop,seen_on,added_at) select %1$L,p.wine_id,p.name::bigint,''EUR'',''S'',''2026-12-20'',''2026-11-01Z''::timestamptz+p.name::integer*interval ''1 day'' from p' end,pg_temp.member(3),n) $$;
select is(pg_temp.after(pg_temp.many(w,n),format('select sizes||'' ''||(rows=(select jsonb_agg(x order by coalesce(x->>''at'',x->>''addedAt'',x->>''writtenAt'') desc) from jsonb_array_elements(rows) x)) from pg_temp.pages(3,%L)',case when w in ('price','review') then 'reviews' else 'feed' end)),want||' true',n||' of one kind: '||w)
 from (values('post',50,'50'),('post',52,'50 2'),('comment',50,'50'),('comment',52,'50 2'),('follow',50,'50'),('follow',52,'50 2'),('review',20,'20'),('review',42,'20 20 2'),('price',20,'20'),('price',22,'20 2')) v(w,n,want);

-- A place is one that this read gave.
create function pg_temp.bad(w text) returns setof text language sql as $$ select a from (select pg_temp.reads(6,w)->>'next' m) x,lateral unnest(array['','made up',left(m,60),m||'0123456789',upper(m)||'x',' '||m,m||chr(10),'2026-13-45'||substr(m,11),replace(m,'_',' ')]) a $$;
select is(pg_temp.look(6,w,a),'22023 '||upper(w)||'_REQUEST_INVALID','no place: '||w||' '||a) from unnest(array['feed','reviews']) w,pg_temp.bad(w) a;
select is(pg_temp.look(6,'reviews',pg_temp.reads(6,'feed')->>'next'),'22023 REVIEWS_REQUEST_INVALID','nor a place in another list');
select is(pg_temp.look(6,'feed',pg_temp.reads(6,'reviews')->>'next'),'22023 FEED_REQUEST_INVALID','the other way round');
select is(pg_temp.look(6,'reviews',regexp_replace(pg_temp.reads(6,'reviews')->>'next','_[0-9]+$',v)),'22023 REVIEWS_REQUEST_INVALID','no version: '||v) from unnest(array['_0','_01','_-1','_1234567890','_1_1','_','_1.5']) v;
select is((select pg_temp.short(public.read_wine_reviews(jsonb_build_object('view','person','memberId',pg_temp.member(6)))#>'{body,rows}')),array['Version 46'],'the other views are as they were');
select is(pg_temp.said('select public.read_wine_reviews(''{"view":"records"}'')'),'22023 REVIEWS_REQUEST_INVALID','and refuse this one');

-- A profile that closes takes its words along. What was written for a page stays, and so it is in the copy of whoever wrote it once they are back.
select lives_ok($$select pg_temp.as_user(1),public.close_membership(pg_temp.key())$$,'1 leaves');
select is(pg_temp.look(1,w),'42501 PEOPLE_NOT_JOINED','without a profile there is no copy: '||w) from unnest(array['feed','reviews']) w;
select lives_ok($$select pg_temp.joins(1,'mia2')$$,'1 comes back');
select is((select pg_temp.short(rows) from pg_temp.pages(1,'feed')),array['for the page'],'with the post for the page');
select is(pg_temp.reads(1,'reviews'),'{"rows":[],"next":null}'::jsonb,'and no review');

-- Bottles. Two collections of 1, and one each of 2 and of 4, who never joined.
insert into public.tenants(id,kind,name) select pg_temp.home(i),'personal','Synthetic collection '||i from generate_series(1,4) i;
insert into public.personal_contexts(id,owner_actor_id) select pg_temp.home(i),pg_temp.actor(case i when 3 then 2 when 4 then 4 else 1 end) from generate_series(1,4) i;
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_manage_collection,granted_by_actor_id)
 select p.owner_actor_id,p.id,'personal','personal','owner',true,true,p.owner_actor_id from public.personal_contexts p where p.id::text like 'f2403000-%';
create function pg_temp.stock(who integer,home uuid,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.pilot_commit_collection(home,null,pg_temp.key(),c||'{"version":1}');end $$;
create function pg_temp.fill(who integer,home uuid,names text[],wine text,place text) returns void language plpgsql as $$ declare p jsonb;l jsonb;added jsonb;begin
 p:=pg_temp.stock(who,home,jsonb_build_object('kind','identity','producerName','Synthetic estate','wineName',wine,'vintageKind','year','vintageYear',2019,'volumeMl',750,'sourceRef','Synthetic label','rights','owner-created','consent',true,'consentVersion','collection-v1'))->'packageId';
 l:=pg_temp.stock(who,home,jsonb_build_object('kind','location','name',place,'parentLocationId',null,'locationKind','personal_cellar'))->'locationId';
 added:=pg_temp.stock(who,home,jsonb_build_object('kind','add','packageId',p,'packageCount',cardinality(names),'locationId',l,'sourceRef','Synthetic delivery','consent',true,'consentVersion','collection-v1'));
 insert into s_id select n,(added->'bottleIds'->>(i::integer-1))::uuid from unnest(names) with ordinality u(n,i);end $$;
select is(pg_temp.reads(i,'bottles'),'{"rows":[],"next":null}'::jsonb,i||' has no bottle') from unnest(array[1,4,5]) i;
select is(pg_temp.look(null,'bottles'),'42501 SETUP_AUTH_REQUIRED','signed out');
select lives_ok($$select pg_temp.fill(1,pg_temp.home(1),array['a1','a2','a3'],'Hill','Cellar'),pg_temp.fill(1,pg_temp.home(2),array['b1'],'Valley','Attic'),pg_temp.fill(2,pg_temp.home(3),array['t1'],'Hill','Shed'),pg_temp.fill(4,pg_temp.home(4),array['k1'],'Hill','Shed')$$,'bottles come in');
create function pg_temp.takes_out(who integer,b text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.take_out_personal_bottle(pg_temp.key(),jsonb_build_object('kind','take_out','bottleId',pg_temp.id(b),'expectedVersion',0,'reason','lost','note',null));end $$;
create function pg_temp.claims(who integer,b text,w text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.record_bottle_claim(pg_temp.key(),jsonb_build_object('kind','add_claim','bottleId',pg_temp.id(b),'claim',jsonb_build_object('kind','gift','when','1999','source','memory','confidence','likely','words',w)));end $$;
select lives_ok($$select pg_temp.takes_out(1,'a2'),pg_temp.claims(1,'a2','From a friend')$$,'one is taken out and has a past');
create function pg_temp.serves(b text,c jsonb) returns text language plpgsql as $$ declare x public.physical_bottles%rowtype;k uuid:=pg_temp.key();begin perform pg_temp.as_user(1);select * into x from public.physical_bottles p where p.id=pg_temp.id(b);
 return public.pilot_commit_physical_service(x.owner_tenant_id,null,k,jsonb_build_object('version',1,'operationKey',k,'actorId',pg_temp.actor(1),'tenantId',x.owner_tenant_id,'venueId',null,'bottleId',x.id,'lotId',x.lot_id,'wineId',x.wine_id,
  'capturedCapacityMl',x.captured_capacity_ml,'expectedVersion',x.state_version,'expectedRemainingMl',x.remaining_ml,'expectedStatus',x.status)||c)#>>'{postState,status}';end $$;
select is(pg_temp.serves('a1','{"kind":"open","preservationMethod":"none"}')||' '||pg_temp.serves('b1','{"kind":"open","preservationMethod":"none"}')||' '||pg_temp.serves('b1','{"kind":"pour","amountMl":750}')||' '||pg_temp.serves('b1','{"kind":"close"}'),'open open open closed','one is open and one is finished');
-- The bottles of a person in the order of their ids, each with what its own page says.
create function pg_temp.every(who integer) returns jsonb language plpgsql as $$ declare j jsonb;begin perform pg_temp.as_user(who);
 select jsonb_agg(jsonb_build_object('bottleId',b.id,'wine',h#>'{bottle,wine}','capacityMl',h#>'{bottle,capacityMl}','gone',h#>'{bottle,gone}','entry',e) order by b.id,n) into j
 from public.physical_bottles b join public.personal_contexts c on c.id=b.owner_tenant_id and c.owner_actor_id=pg_temp.actor(who) cross join lateral public.read_personal_bottle_history(b.id) h cross join lateral jsonb_array_elements(h->'rows') with ordinality l(e,n);return j;end $$;
select is(pg_temp.reads(1,'bottles'),jsonb_build_object('rows',pg_temp.every(1),'next',null),'every line of every bottle of both collections, as its own page has it');
select is((select string_agg(concat_ws(' ',x#>>'{entry,kind}',x->>'gone',x->>'capacityMl',x#>>'{wine,wineName}',x#>>'{wine,vintageYear}'),', ' order by n) from jsonb_array_elements(pg_temp.reads(1,'bottles')->'rows') with ordinality l(x,n) where x->>'bottleId'=pg_temp.id('a2')::text),
 'claim true 750 Hill 2019, added true 750 Hill 2019, take_out true 750 Hill 2019','one that is gone too, with its past first');
select is((select string_agg(x#>>'{entry,kind}',' ' order by n) from jsonb_array_elements(pg_temp.reads(1,'bottles')->'rows') with ordinality l(x,n) where x->>'bottleId'=pg_temp.id(b)::text),want,b||' has each line of its own') from (values('a1','added open'),('a3','added'),('b1','added open pour close')) v(b,want);
select is((select string_agg(x->>'bottleId',' ') from jsonb_array_elements(pg_temp.reads(i,'bottles')->'rows') x),pg_temp.id(b)::text,i||' gets their own, with or without a profile') from (values(2,'t1'),(4,'k1')) v(i,b);

-- Pages of a hundred lines. A page can end inside a bottle, at the end of one, and at the last line of all.
select lives_ok($$select pg_temp.fill(4,pg_temp.home(4),array(select 'm'||n from generate_series(1,98) n),'Valley','Attic')$$,'99 bottles');
select is((select sizes from pg_temp.pages(4,'bottles')),'99','99 lines are one page');
select lives_ok($$select pg_temp.claims(4,'k1','w1')$$,'one line more');
select is((select sizes from pg_temp.pages(4,'bottles')),'100','a hundred are one page, which says that it is the last');
select count(pg_temp.claims(4,b.what,'x'||n)) from (select s.what from s_id s where s.what ~ '^m[0-9]+$' order by s.id desc limit 1) b,generate_series(1,99) n;
select is((select sizes||' '||(rows=pg_temp.every(4)) from pg_temp.pages(4,'bottles')),'100 99 true','inside the last bottle');
select is(pg_temp.after('select count(pg_temp.claims(2,''t1'',''x''||n)) from generate_series(1,100) n','select sizes from pg_temp.pages(2,''bottles'')'),'100 1','a bottle with more lines than a page');
select lives_ok($$select pg_temp.claims(4,(select s.what from s_id s where s.what ~ '^(m[0-9]+|k1)$' order by s.id limit 1),'early')$$,'and one line on the first bottle');
select is((select sizes||' '||(rows=pg_temp.every(4)) from pg_temp.pages(4,'bottles')),'100 100 true','the same lines in the same order');
select is((select count(distinct (x->>'bottleId')||(x#>>'{entry,entryId}'))::integer from pg_temp.pages(4,'bottles') p,jsonb_array_elements(p.rows) x),200,'each once');
create temporary table s_bottles as select pg_temp.reads(4,'bottles') j;
select is((select j->>'next' from s_bottles),(select (j#>>'{rows,99,bottleId}')||'/'||(j#>>'{rows,99,entry,entryId}') from s_bottles),'a place is a bottle and a line');
select is(pg_temp.after('select pg_temp.takes_out(4,(select s.what from s_id s,s_bottles b where s.id=(b.j#>>''{rows,98,bottleId}'')::uuid))',
 'select string_agg(distinct x#>>''{entry,kind}'','' '')||'' ''||count(*) from s_bottles b,jsonb_array_elements(pg_temp.reads(4,''bottles'',b.j->>''next'')->''rows'') x'),'added claim 100','a line that comes in behind the place changes nothing after it');
select is(pg_temp.look(4,'bottles',a),'22023 BOTTLES_REQUEST_INVALID','no place: '||a) from s_bottles b,lateral unnest(array['','/','made up',split_part(j->>'next','/',1),split_part(j->>'next','/',1)||'/',(j->>'next')||'/','gone/'||split_part(j->>'next','/',1),upper(j->>'next')||'x',(j->>'next')||chr(10),
 split_part(j->>'next','/',1)||'/'||pg_temp.key(1),pg_temp.key(1)||'/'||split_part(j->>'next','/',2),(j#>>'{rows,99,bottleId}')||'/'||(j#>>'{rows,0,entry,entryId}')]) a;
select is(pg_temp.look(i,'bottles',(select j->>'next' from s_bottles)),'22023 BOTTLES_REQUEST_INVALID','nor one of another person, for '||i) from unnest(array[1,5]) i;

-- Every collection of a person as long as they may manage it. A fault in one history is a fault of the copy.
create function pg_temp.names() returns text language sql as $$ select string_agg(distinct s.what,' ' order by s.what) from jsonb_array_elements(pg_temp.reads(1,'bottles')->'rows') x join s_id s on s.id=(x->>'bottleId')::uuid $$;
select is(pg_temp.names(),'a1 a2 a3 b1','two collections');
select is(pg_temp.after(q,'select pg_temp.names()'),'a1 a2 a3','one without '||q) from unnest(array['update public.scope_grants set can_manage_collection=false where tenant_id=pg_temp.home(2)','update public.tenants set archived_at=now() where id=pg_temp.home(2)',
 'update public.scope_grants set revoked_at=now(),revoked_by_actor_id=pg_temp.actor(1) where tenant_id=pg_temp.home(2)']) q;
select is(pg_temp.after($$set local session_replication_role=replica;insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_manage_collection,granted_by_actor_id) values(pg_temp.actor(3),pg_temp.home(1),'personal','personal','owner',true,true,pg_temp.actor(1))$$,
 'select pg_temp.reads(3,''bottles'')->>''rows''||pg_temp.names()||'' ''||(pg_temp.reads(1,''bottles'')->''rows''=pg_temp.every(1))'),'[]a1 a2 a3 b1 true','a grant on another person''s collection shows nothing and lists nothing twice');
select is(pg_temp.after($$set local session_replication_role=replica;delete from public.receipts where owner_tenant_id=pg_temp.home(2)$$,'select pg_temp.look(1,''bottles'')'),'XX000 BOTTLE_HISTORY_INCOMPLETE','a history with a line missing is never given as if it were whole');
select * from finish();
