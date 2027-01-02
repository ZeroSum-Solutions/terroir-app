-- 0229: notices. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows of s_kind are read by src/test/contracts/pilot-notice-matrix.test.ts too, which holds them against
-- NOTICE_KINDS of the port: so the database and the rules can't drift apart unnoticed. Two people at once need two sessions: here it
-- only shows which locks are held.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
delete from public.notices;
delete from public.notice_marks;

-- 1 ana reads. 2 bo, 3 cy and 4 dee do things. 5 eve's follows need a yes. 6 ada has an old age answer. 7 mia moderates. 8 has not joined.
-- 9 wes is for the last parts.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2291000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2292000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid,name text);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select x.id from pg_temp.s_id x where x.what=p $$;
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
create function pg_temp.tell(p_to integer,p_by integer,p_kind text,p_about uuid default null,p_opens uuid default null) returns void language sql as $$
 select member_internal.notify(pg_temp.member(p_to),pg_temp.member(p_by),p_kind,p_about,p_opens) $$;
create function pg_temp.forget(p_to integer,p_by integer,p_kind text,p_about uuid default null) returns void language sql as $$
 select member_internal.forget_notice(pg_temp.member(p_to),pg_temp.member(p_by),p_kind,p_about) $$;
create function pg_temp.read(who integer,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_inbox_notices(p_after);end $$;
-- Somebody's list: each as its kind and who did it, with * when it is new.
create function pg_temp.list(who integer) returns text language sql as $$
 select coalesce(string_agg(concat_ws(' ',r->>'kind',split_part(r#>>'{by,handle}','_',1))||case when (r->>'isNew')::boolean then '*' else '' end,', ' order by o),'none') from jsonb_array_elements(pg_temp.read(who)->'rows') with ordinality x(r,o) $$;
create function pg_temp.see_to(who integer,p_until text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.mark_notices_seen(pg_temp.key(900),jsonb_build_object('kind','notices_seen','until',p_until))->>'outcome';end $$;
create function pg_temp.see(who integer) returns text language sql as $$ select pg_temp.see_to(who,pg_temp.read(who)#>>'{rows,0,at}') $$;
create function pg_temp.new_ones(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_inbox_counts()->>'notices';end $$;
create function pg_temp.contact(who integer,k integer,p_what text,p_other integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(k),p_what,pg_temp.member(p_other));end $$;
create function pg_temp.follows(who integer,k integer,p_what text,p_other integer) returns text language plpgsql as $$
declare t uuid:=pg_temp.member(p_other);r jsonb;
begin perform pg_temp.as_user(who);
 r:=case p_what when 'follow' then public.follow_member(pg_temp.key(k),t) when 'unfollow' then public.unfollow_member(pg_temp.key(k),t) when 'remove' then public.remove_follower(pg_temp.key(k),t)
  else public.answer_follow(pg_temp.key(k),t,p_what='yes') end;
 return r#>>'{relation,iFollow}'||' '||(r#>>'{relation,followsMe}');end $$;
create function pg_temp.post_it(who integer,k integer,p_audience text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.create_post(pg_temp.key(k),jsonb_build_object('kind','create_post','asPage',null,'audience',p_audience,'text','A synthetic post','wines','[]'::jsonb,'photos',null))->>'postId')::uuid;end $$;
create function pg_temp.comment(who integer,k integer,p_post text,p_reply text default null) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.add_comment(pg_temp.key(k),jsonb_build_object('kind','add_comment','postId',pg_temp.id(p_post),'replyTo',pg_temp.id(p_reply),'text','Words '||k))->>'commentId')::uuid;end $$;
create function pg_temp.hide(p_kind text,p_item uuid,p_author integer) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values(p_kind,p_item,1,'hide','spam','x',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(p_author)) $$;
create function pg_temp.holds(who integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l cross join (select hashtextextended('member_notices:'||pg_temp.member(who),229) k) h
  where l.pid=pg_backend_pid() and l.locktype='advisory' and l.classid::bigint=((h.k>>32)&4294967295) and l.objid::bigint=(h.k&4294967295)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,9) i where i<>8;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0229-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,9) i;
insert into s_member select i,pg_temp.join_as(i,i,h||'_0229'),null,h from (values(1,'ana'),(2,'bo'),(3,'cy'),(4,'dee'),(5,'eve'),(6,'ada'),(7,'mia'),(9,'wes')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7));
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(6),'age-0','US','local-synthetic');
update public.member_profiles set audience=case when member_id=pg_temp.member(5) then 'followers' else 'everyone' end where member_id in (select m.id from s_member m);
update public.surface_switches set is_on=true where kind in ('post','comment');
insert into s_id values('post',pg_temp.post_it(1,20,'everyone')),('other post',pg_temp.post_it(1,21,'everyone'));
insert into s_id values('comment',pg_temp.comment(2,30,'post'));
delete from public.notices;

-- Rights.
select is((select string_agg(r||' '||t||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['public.notices','public.notice_marks']) t,unnest(array['select','insert','update','delete','truncate']) p
 where has_table_privilege(r,t,p)),null,'nobody reads or writes the two tables');
select is((select count(*)::integer from pg_class where oid in ('public.notices'::regclass,'public.notice_marks'::regclass) and relrowsecurity),2,'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by p.proname,r) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace and p.proname in ('read_inbox_notices','mark_notices_seen')
 and has_function_privilege(r,p.oid,'execute')),'authenticated mark_notices_seen, authenticated read_inbox_notices','the two functions are for signed-in people alone');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace
 and p.proname in ('notify','forget_notice','forget_follow','lock_notices','notice_rule','notice_fits','shown_notices','notices_seen_to','end_notices') and has_function_privilege(r,p.oid,'execute')),0,'nobody calls the inner ones');
select is((select count(*)::integer from public.write_allowances w where w.action like '%notice%'),0,'reading and marking count nowhere');

-- The table of kinds: who is told of the person, when it is new again, what it is about and what it opens.
create temporary table s_kind(kind text primary key,by_whom text,again text,about text,opens text);
insert into s_kind values
 -- kinds
 ('followed','named','never',null,null),
 ('follow_asked','named','hourly',null,null),
 ('follow_accepted','named','hourly',null,null),
 ('post_commented','named','never','comment','post'),
 ('comment_replied','named','never','comment','post'),
 ('post_liked','named','never','post','post'),
 ('comment_liked','named','never','comment','post'),
 ('club_invited','unnamed','hourly','club','club'),
 ('club_asked','unnamed','hourly','club','club'),
 ('club_role','unnamed','hourly','club','club'),
 ('club_let_in','nobody','always','club','club'),
 ('event_moved','nobody','always','club_event','club_event'),
 ('event_cancelled','nobody','always','club_event','club_event'),
 ('event_seat','nobody','always','club_event','club_event'),
 ('producer_invite','nobody','hourly','producer_page','producer_page'),
 ('producer_claim','nobody','always','producer_page','producer_page'),
 ('enquiry_received','unnamed','hourly','listing','listing'),
 ('offer_received','unnamed','hourly','listing','listing'),
 ('offer_accepted','nobody','always','listing','listing'),
 ('offer_declined','nobody','always','listing','listing'),
 ('offer_closed','nobody','always','listing','listing'),
 ('agreement_ended','nobody','always','listing','listing'),
 ('listing_flagged','nobody','always','listing','listing');
 -- end of kinds
select is((select string_agg(k.kind,' ') from s_kind k,member_internal.notice_rule(k.kind) r where (r.by_whom,r.again,coalesce(r.about,'-'),coalesce(r.opens,'-')) is distinct from (k.by_whom,k.again,coalesce(k.about,'-'),coalesce(k.opens,'-'))),null,'the database has the port''s table');
select is((select string_agg(distinct x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'\(''([a-z_]+)'',''(?:named|unnamed|nobody)''','g') x where p.oid='member_internal.notice_rule(text)'::regprocedure and x[1] not in (select k.kind from s_kind k)),null,'and no other kind');
select is((select count(*)::integer from s_kind k,unnest(array[true,false]) b,unnest(array[true,false]) a,unnest(array[true,false]) o where member_internal.notice_fits(k.kind,b,a,o)
 and (b,a,o)=(k.by_whom<>'nobody',k.about is not null,k.opens is not null)),23,'each kind takes the ids that it needs');
select is((select count(*)::integer from s_kind k,unnest(array[true,false]) b,unnest(array[true,false]) a,unnest(array[true,false]) o where member_internal.notice_fits(k.kind,b,a,o)),23,'and no others');
select is(member_internal.notice_fits('waved',false,false,false),false,'a kind that is not there fits nothing');

-- The kinds that came later than this one aren't here yet.
delete from public.surface_switches where kind in ('club','club_event');

-- A fault of the function that gives it, and not a refusal. Nothing is written then.
select is(pg_temp.said(q),'23514 NOTICE_DOES_NOT_FIT',w) from (values
 ($$select pg_temp.tell(1,2,'waved')$$,'an unknown kind'),($$select pg_temp.tell(1,2,null)$$,'no kind'),($$select pg_temp.tell(8,2,'followed')$$,'nobody to tell'),
 ($$select pg_temp.tell(1,null,'followed')$$,'nobody behind it where there is somebody'),($$select pg_temp.tell(1,2,'producer_claim',pg_temp.id('post'),pg_temp.id('post'))$$,'somebody behind it where there is nobody'),
 ($$select pg_temp.tell(1,2,'followed',pg_temp.id('post'))$$,'a follow about a thing'),($$select pg_temp.tell(1,2,'post_liked',null,pg_temp.id('post'))$$,'a like about nothing'),
 ($$select pg_temp.tell(1,2,'post_liked',pg_temp.id('post'))$$,'a like that opens nothing'),
 ($$select pg_temp.tell(1,2,'club_asked',pg_temp.id('post'),pg_temp.id('post'))$$,'a club, while nothing here knows clubs: the whole list would stop at it')) v(q,w);
select is((select count(*)::integer from public.notices),0,'none of them left a row');
select is(pg_temp.said(format('insert into public.notices(to_id,by_id,kind,about_id,opens_id,at) values(pg_temp.member(1),%s,now())',v)) like '23514 %notices_fit_check%',true,'the table refuses '||w) from (values
 ('pg_temp.member(2),''followed'',pg_temp.id(''post''),null','an id too many'),('null,''followed'',null,null','an id too few'),('null,''waved'',null,null','an unknown kind')) v(v,w);
select is(pg_temp.said($$insert into public.notices(to_id,by_id,kind,at) values(pg_temp.member(1),pg_temp.member(1),'followed',now())$$) like '23514 %','t','and one for oneself');

-- What each kind does when it is given again: seen in between, taken back in between, and an hour later. For a moment there are clubs.
insert into public.surface_switches(kind,is_on) values('club',false),('club_event',false);
create function pg_temp.life(k pg_temp.s_kind) returns text language plpgsql as $$
declare by_one integer:=case when k.by_whom<>'nobody' then 2 end;about uuid:=case when k.about is not null then pg_temp.id('post') end;opens uuid:=case when k.opens is not null then pg_temp.id('post') end;told text:='';
begin
 perform pg_temp.tell(1,by_one,k.kind,about,opens);told:=told||pg_temp.stands();
 perform pg_temp.see_to(1,member_internal.moment(clock_timestamp()));told:=told||pg_temp.stands();
 perform pg_temp.tell(1,by_one,k.kind,about,opens);told:=told||pg_temp.stands();
 perform pg_temp.see_to(1,member_internal.moment(clock_timestamp()));
 perform pg_temp.forget(1,by_one,k.kind,about);told:=told||pg_temp.stands();
 perform pg_temp.tell(1,by_one,k.kind,about,opens);told:=told||pg_temp.stands();
 update public.notices set at=at-interval '59 minutes';update public.notice_marks set seen_to=seen_to-interval '59 minutes';
 perform pg_temp.tell(1,by_one,k.kind,about,opens);told:=told||pg_temp.stands();
 update public.notices set at=at-interval '2 minutes';update public.notice_marks set seen_to=clock_timestamp()-interval '1 minute';
 perform pg_temp.tell(1,by_one,k.kind,about,opens);told:=told||pg_temp.stands();
 delete from public.notices;delete from public.notice_marks;
 return told;
end $$;
-- N: one notice that is new. s: one that was seen. -: one that was taken back.
create function pg_temp.stands() returns text language sql as $$ select coalesce(string_agg(case when n.taken_back then '-' when n.at>member_internal.notices_seen_to(n.to_id) then 'N' else 's' end,''),'0') from public.notices n $$;
select is(pg_temp.life(k),case k.again when 'never' then 'Nss-sss' when 'hourly' then 'Nss-ssN' else 'NsN-NNN' end,k.kind||' is new again: '||k.again) from s_kind k;
delete from public.surface_switches where kind in ('club','club_event');

-- The list.
select pg_temp.tell(1,2,'followed'),pg_temp.tell(1,3,'follow_asked'),pg_temp.tell(1,2,'post_commented',pg_temp.id('comment'),pg_temp.id('post'));
select is(pg_temp.read(1)-'rows','{"version":1,"view":"notices","next":null}'::jsonb||jsonb_build_object('accountId',pg_temp.account(1)),'the answer around the rows');
select is(pg_temp.read(1)->'rows'->0,(select jsonb_build_object('noticeId',n.notice_id,'kind','post_commented','by',jsonb_build_object('state','member','memberId',pg_temp.member(2),'handle','bo_0229','displayName','Bo_0229'),
 'aboutId',pg_temp.id('comment'),'opensId',pg_temp.id('post'),'at',member_internal.moment(n.at),'isNew',true) from public.notices n where n.kind='post_commented'),'a whole row');
select is(pg_temp.read(1)#>'{rows,1}' @> '{"aboutId":null,"opensId":null}',true,'a follow has no thing');
select is(pg_temp.list(1),'post_commented bo*, follow_asked cy*, followed bo*','newest first, and new');
select is(pg_temp.new_ones(1)||' '||pg_temp.new_ones(2),'3 0','the count says so, to the reader alone');
select is(pg_temp.list(2),'none','nobody else has them');
select is(pg_temp.see_to(1,pg_temp.read(1)#>>'{rows,1,at}'),'done','seen up to the second');
select is(pg_temp.list(1)||' | '||pg_temp.new_ones(1),'post_commented bo*, follow_asked cy, followed bo | 1','the newer one is still new');
select is(concat_ws(' ',pg_temp.see_to(1,pg_temp.read(1)#>>'{rows,1,at}'),pg_temp.see_to(1,pg_temp.read(1)#>>'{rows,2,at}')),'unchanged unchanged','the mark was there, and never goes back');
select is(pg_temp.see(1)||' '||pg_temp.list(1),'done post_commented bo, follow_asked cy, followed bo','all seen');
select is(pg_temp.see_to(1,'2199-01-01T00:00:00.000000Z'),'done','a time still to come counts as now');
select pg_temp.tell(1,4,'followed');
select is(pg_temp.list(1),'followed dee*, post_commented bo, follow_asked cy, followed bo','so what comes after it is new');
select is(public.mark_notices_seen(pg_temp.key(901),'{"kind":"notices_seen","until":"2026-01-01T00:00:00.000000Z"}'),jsonb_build_object('version',1,'operationKey',pg_temp.key(901),'replayed',false,'kind','notices_seen','outcome','unchanged'),'the whole answer') from pg_temp.as_user(1);
select is((select count(*)::integer from member_internal.requests r where r.kind like '%notice%'),0,'it keeps no key');
select is(pg_temp.said(format('select public.mark_notices_seen(%s,%L)',k,c)),'22023 INBOX_REQUEST_INVALID',w) from pg_temp.as_user(1),(values
 ('null','{"kind":"notices_seen","until":"2026-01-01T00:00:00.000000Z"}','no key'),('pg_temp.key(902)',null,'no command'),('pg_temp.key(902)','[]','no object'),('pg_temp.key(902)','{"kind":"notices_seen"}','no time'),
 ('pg_temp.key(902)','{"kind":"seen","until":"2026-01-01T00:00:00.000000Z"}','another kind'),('pg_temp.key(902)','{"kind":"notices_seen","until":"2026-01-01T00:00:00.000000Z","to":1}','a field too many'),
 ('pg_temp.key(902)','{"kind":"notices_seen","until":null}','a time that is null'),('pg_temp.key(902)','{"kind":"notices_seen","until":"2026-01-01T00:00:00Z"}','a time without its microseconds'),
 ('pg_temp.key(902)','{"kind":"notices_seen","until":"2026-02-30T00:00:00.000000Z"}','a day that is not there'),('pg_temp.key(902)','{"kind":"notices_seen","until":"now"}','a word'),
 ('pg_temp.key(902)','{"kind":"notices_seen","until":"infinity"}','for ever')) v(k,c,w);

-- Taking one back leaves every other one: of another kind, about another thing, by somebody else, and to somebody else.
delete from public.notices;delete from public.notice_marks;
select pg_temp.tell(1,2,'post_liked',pg_temp.id('post'),pg_temp.id('post')),pg_temp.tell(1,2,'post_liked',pg_temp.id('other post'),pg_temp.id('other post')),pg_temp.tell(1,3,'post_liked',pg_temp.id('post'),pg_temp.id('post')),
 pg_temp.tell(1,2,'followed'),pg_temp.tell(1,2,'follow_accepted'),pg_temp.tell(9,2,'followed');
create function pg_temp.all_of_them() returns text[] language sql as $$ select array_agg(concat_ws(' ',m.name,b.name,n.kind,s.what) order by n.at) from public.notices n join s_member m on m.id=n.to_id join s_member b on b.id=n.by_id left join s_id s on s.id=n.about_id where not n.taken_back $$;
select is(pg_temp.after(format('select pg_temp.forget(%s)',q),'select pg_temp.all_of_them()'),array_remove(pg_temp.all_of_them(),gone)::text,'taken back: '||gone) from (values('1,2,''post_liked'',pg_temp.id(''post'')','ana bo post_liked post'),
 ('1,2,''post_liked'',pg_temp.id(''other post'')','ana bo post_liked other post'),('1,3,''post_liked'',pg_temp.id(''post'')','ana cy post_liked post'),('1,2,''followed''','ana bo followed'),('1,2,''follow_accepted''','ana bo follow_accepted'),('9,2,''followed''','wes bo followed')) v(q,gone);
select is(pg_temp.after('select pg_temp.forget(1,4,''followed'')','select pg_temp.all_of_them()'),pg_temp.all_of_them()::text,'and one that is not there takes nothing');

-- Who may. Reading asks for a joined member with a current age answer, marking for a joined member alone.
select is(pg_temp.said('select pg_temp.read('||i||')')||', '||pg_temp.said('select pg_temp.see_to('||i||',''2026-01-01T00:00:00.000000Z'')'),a,w) from (values('null','42501 SETUP_AUTH_REQUIRED, 42501 SETUP_AUTH_REQUIRED','signed out'),
 ('8','42501 PEOPLE_NOT_JOINED, 42501 PEOPLE_NOT_JOINED','not joined'),('6','42501 PEOPLE_AGE_NEEDED, ok','an old age answer')) v(i,a,w);
select is(pg_temp.after(q,$$select pg_temp.said('select pg_temp.read(1)')||', '||pg_temp.said('select pg_temp.see(1)')$$),a,w) from (values
 ($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(910),false,'membership-test-1')$$,'ok, ok','a withdrawn consent stops neither'),
 ($$insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,until) values('member_profile',pg_temp.member(1),1,'suspend','spam','x',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(1),now()+interval '7 days')$$,'ok, ok','nor does a suspension'),
 ('update public.actors set disabled_at=now() where id=pg_temp.actor(1)','42501 SETUP_ACTOR_DISABLED, 42501 SETUP_ACTOR_DISABLED','an account that is turned off')) v(q,a,w);
select is(pg_temp.said(format('select pg_temp.read(1,%L)',c)),'22023 INBOX_REQUEST_INVALID','a place that no answer gave: '||c) from unnest(array['','x','2026-01-01T00:00:00.000000Z','2026-13-01T00:00:00.000000Z f2291000-0000-4000-8000-000000000001']) c;

-- Given to nobody: oneself, across a block either way, whom the reader muted. Each is silent.
delete from public.notices;delete from public.notice_marks;
select is(pg_temp.after(q||';select pg_temp.tell(1,2,''followed'')','select count(*) from public.notices'),n::text,w) from (values
 ('select pg_temp.contact(1,911,''block'',2)',0,'ana blocked bo'),('select pg_temp.contact(2,911,''block'',1)',0,'bo blocked ana'),('select pg_temp.contact(1,911,''mute'',2)',0,'ana muted bo'),
 ('select pg_temp.contact(2,911,''mute'',1)',1,'bo muted ana, which stops nothing'),('select 1',1,'nothing between them')) v(q,n,w);
select is(pg_temp.said('select pg_temp.tell(1,1,''followed'')')||' '||(select count(*) from public.notices),'ok 0','nobody hears of themselves');

-- Left out while it can't be shown, and back after: nothing is deleted.
select pg_temp.tell(1,2,'followed'),pg_temp.tell(1,3,'post_commented',pg_temp.id('comment'),pg_temp.id('post'));
select is(pg_temp.list(1),'post_commented cy*, followed bo*','two of them');
select is(pg_temp.after(q,'select pg_temp.list(1)||'' ''||pg_temp.new_ones(1)||'' ''||(select count(*) from public.notices)'),a,w) from (values
 ('insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id) values(pg_temp.actor(1),pg_temp.member(3),pg_temp.actor(3))','followed bo* 1 2','she blocked cy'),
 ('insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id) values(pg_temp.actor(3),pg_temp.member(1),pg_temp.actor(1))','followed bo* 1 2','cy blocked her'),
 ('select pg_temp.contact(1,912,''mute'',2)','post_commented cy* 1 2','she muted bo'),
 ('select pg_temp.as_user(2);select public.set_member_consent(pg_temp.key(912),false,''membership-test-1'')','none 0 2','bo withdrew consent, and the comment is bo''s too'),
 ('select pg_temp.hide(''member_profile'',pg_temp.member(3),3)','followed bo* 1 2','a moderator hid cy''s profile'),
 ('update public.actors set disabled_at=now() where id=pg_temp.actor(3)','followed bo* 1 2','cy''s account is turned off'),
 ('select pg_temp.hide(''comment'',pg_temp.id(''comment''),2)','followed bo* 1 2','a moderator hid the comment'),
 ('select pg_temp.as_user(2);select public.delete_comment(pg_temp.key(912),jsonb_build_object(''kind'',''delete_comment'',''commentId'',pg_temp.id(''comment'')))','followed bo* 1 2','the comment was deleted'),
 ('select pg_temp.as_user(1);select public.delete_post(pg_temp.key(912),jsonb_build_object(''kind'',''delete_post'',''postId'',pg_temp.id(''post'')))','post_commented cy*, followed bo* 2 2','the post was deleted, and the comment below it can still be seen'),
 ('select 1','post_commented cy*, followed bo* 2 2','and with all of it undone both are there')) v(q,a,w);
-- Where the reader is not told who it was, a block or a mute after the fact would tell. Only a closing takes those out.
delete from public.notices;
insert into public.surface_switches(kind,is_on) values('club',false);
alter function member_internal.can_see(uuid,text,uuid) rename to can_see_but_clubs;
create function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean language sql stable set search_path='' as $$ select p_kind='club' or member_internal.can_see_but_clubs(p_viewer,p_kind,p_item) $$;
select pg_temp.tell(1,2,'club_asked',pg_temp.key(1),pg_temp.key(1)),pg_temp.tell(1,3,'club_asked',pg_temp.key(1),pg_temp.key(1)),pg_temp.tell(1,null,'club_let_in',pg_temp.key(1),pg_temp.key(1));
select is(pg_temp.list(1),'club_let_in*, club_asked*, club_asked*','one for each person, and no name');
select is(pg_temp.read(1)->'rows' @> '[{"by":null,"kind":"club_asked"}]' and pg_temp.read(1)::text not like '%'||pg_temp.member(2)||'%' and pg_temp.read(1)::text not like '%bo_0229%',true,'nor any other sign of who it was');
select is(pg_temp.after(q,'select pg_temp.list(1)'),a,w) from (values('select pg_temp.contact(1,913,''block'',2)','club_let_in*, club_asked*, club_asked*','a block changes nothing'),
 ('select pg_temp.contact(1,913,''mute'',2)','club_let_in*, club_asked*, club_asked*','nor a mute'),('update public.actors set disabled_at=now() where id=pg_temp.actor(2)','club_let_in*, club_asked*, club_asked*','nor an account that is turned off'),
 ('select pg_temp.as_user(2);select public.close_membership(pg_temp.key(913))','club_let_in*, club_asked*','but a profile that closes does')) v(q,a,w);
select is(pg_temp.after('select pg_temp.tell(1,2,''followed'');select pg_temp.contact(1,913,''mute'',2)','select pg_temp.list(1)'),'club_let_in*, club_asked*, club_asked*','a mute hides what names them, and not the rest');
select pg_temp.forget(1,2,'club_asked',pg_temp.key(1));
select is((select string_agg(coalesce(m.name,'nobody'),' ' order by n.at) from public.notices n left join s_member m on m.id=n.by_id),'cy nobody','only the one that was taken back is gone');
drop function member_internal.can_see(uuid,text,uuid);
alter function member_internal.can_see_but_clubs(uuid,text,uuid) rename to can_see;
delete from public.notices;
delete from public.surface_switches where kind='club';

-- Pages of fifty, and a count that stops at a hundred.
insert into public.notices(to_id,by_id,kind,about_id,opens_id,at) select pg_temp.member(1),pg_temp.member(2),'post_liked',pg_temp.key(5000+n),pg_temp.key(5000+n),now()-n*interval '1 minute' from generate_series(1,30) n;
insert into public.posts(post_id,author_member_id,audience,text) select pg_temp.key(6000+n),pg_temp.member(1),'everyone','Synthetic '||n from generate_series(1,120) n;
insert into public.notices(to_id,by_id,kind,about_id,opens_id,at) select pg_temp.member(1),pg_temp.member(2),'post_liked',pg_temp.key(6000+n),pg_temp.key(6000+n),now()-(30+n)*interval '1 minute' from generate_series(1,120) n;
create temporary table s_page(n integer,body jsonb);
insert into s_page values(1,pg_temp.read(1));insert into s_page select 2,pg_temp.read(1,p.body->>'next') from s_page p;insert into s_page select 3,pg_temp.read(1,p.body->>'next') from s_page p where p.n=2;
select is((select string_agg(jsonb_array_length(p.body->'rows')||case when p.body->>'next' is null then ' end' else ' more' end,', ' order by p.n) from s_page p),'50 more, 50 more, 20 end','three pages, and those about things that are not there count for none');
select is((select string_agg(r->>'aboutId',' ' order by p.n,o) from s_page p,jsonb_array_elements(p.body->'rows') with ordinality x(r,o)),(select string_agg(pg_temp.key(6000+n)::text,' ' order by n) from generate_series(1,120) n),'each once, in order');
select is(pg_temp.new_ones(1),'100','a hundred stands for a hundred or more');
-- A read looks at 200 rows. With as many on top that can't be shown, the page is empty and leads on.
delete from public.notices where opens_id not in (pg_temp.key(6001),pg_temp.key(6002));
insert into public.notices(to_id,by_id,kind,about_id,opens_id,at) select pg_temp.member(1),pg_temp.member(2),'post_liked',pg_temp.key(5000+n),pg_temp.key(5000+n),now()-n*interval '1 second' from generate_series(1,199) n;
truncate s_page;insert into s_page values(1,pg_temp.read(1));insert into s_page select 2,pg_temp.read(1,p.body->>'next') from s_page p;
select is((select string_agg(jsonb_array_length(p.body->'rows')||case when p.body->>'next' is null then ' end' else ' more' end,', ' order by p.n) from s_page p)||' | '||pg_temp.new_ones(1),'1 more, 1 end | 1','it stops after 200, and the next page goes on there');
delete from public.notices where opens_id=pg_temp.key(6002);
select is((select jsonb_array_length(r->'rows')||' '||coalesce(r->>'next','end') from pg_temp.read(1) r),'1 end','with 200 in all there is no next page');
delete from public.notices;
-- Comments that were deleted again, and a further row by somebody who was blocked, are no part of the 200.
insert into public.comments(comment_id,post_id,author_member_id,text,deleted_at) select pg_temp.key(7000+n),pg_temp.key(6001),pg_temp.member(case when n<=300 then 3 else 2 end),case when n>300 then 'Synthetic' end,case when n<=300 then now() end from generate_series(1,600) n;
insert into public.notices(to_id,by_id,kind,about_id,opens_id,at) select pg_temp.member(1),pg_temp.member(case when n<=300 then 3 else 2 end),'post_commented',pg_temp.key(7000+n),pg_temp.key(6001),now()-n*interval '1 second' from generate_series(1,600) n;
insert into public.notices(to_id,by_id,kind,at) values(pg_temp.member(1),pg_temp.member(4),'followed',now()-interval '1 day');
select is(pg_temp.new_ones(1)||' '||(pg_temp.read(1)#>>'{rows,0,aboutId}'),'100 '||pg_temp.key(7301),'three hundred deleted comments hide nothing');
select is(pg_temp.after('select pg_temp.contact(1,913,''block'',2)','select pg_temp.list(1)||'' ''||pg_temp.new_ones(1)||'' ''||coalesce(pg_temp.read(1)->>''next'',''end'')'),'followed dee* 1 end','nor do three hundred by somebody who was blocked');
delete from public.notices;delete from public.comments where comment_id between pg_temp.key(7001) and pg_temp.key(7600);

-- The clock went back: the newest one is an hour ahead. The next is later still, and both can be seen.
insert into public.notices(to_id,by_id,kind,at) values(pg_temp.member(1),pg_temp.member(2),'followed',clock_timestamp()+interval '1 hour');
select pg_temp.tell(1,3,'followed');
select is(pg_temp.list(1)||' | '||pg_temp.see(1)||' | '||pg_temp.list(1),'followed cy*, followed bo* | done | followed cy, followed bo','the order and the mark hold when the clock goes back');
select pg_temp.tell(1,4,'followed');
select is(pg_temp.list(1),'followed dee*, followed cy, followed bo','and nothing arrives behind the mark');
select pg_temp.see(1),pg_temp.forget(1,2,'followed'),pg_temp.forget(1,3,'followed'),pg_temp.forget(1,4,'followed');
select pg_temp.tell(1,2,'follow_asked');
select is(pg_temp.list(1),'follow_asked bo*','also when those before it were taken back');

-- Follows.
delete from public.notices;delete from public.notice_marks;
select is(pg_temp.follows(2,40,'follow',1)||' | '||pg_temp.list(1)||' | '||pg_temp.list(2),'yes no | followed bo* | none','a follow that needs no yes tells the one who is followed');
select is(pg_temp.follows(2,40,'follow',1)||pg_temp.follows(2,41,'follow',1)||' '||(select count(*) from public.notices),'yes noyes no 1','the same key, or a follow that stands, tells nothing');
select pg_temp.see(1);
select is(pg_temp.follows(2,42,'unfollow',1)||' | '||pg_temp.list(1)||' | '||pg_temp.stands(),'no no | none | -','an end takes it out of the list');
select is(pg_temp.follows(2,43,'unfollow',1)||' | '||pg_temp.stands(),'no no | -','a second end finds nothing');
select is(pg_temp.follows(2,44,'follow',1)||' | '||pg_temp.list(1),'yes no | followed bo','and following again brings it back as seen: once is enough');
select is(pg_temp.follows(1,45,'remove',2)||' | '||pg_temp.list(1),'no no | none','so does removing a follower');
select is(pg_temp.follows(3,46,'follow',5)||' | '||pg_temp.list(5),'requested no | follow_asked cy*','one that has to wait asks');
select is(pg_temp.follows(3,47,'follow',5)||' '||(select count(*) from public.notices n where n.to_id=pg_temp.member(5)),'requested no 1','asking again meanwhile says no more');
select is(pg_temp.holds(3),false,'nobody holds the notices of cy yet');
select is(pg_temp.follows(5,48,'yes',3)||' | '||pg_temp.list(5)||' | '||pg_temp.list(3),'no yes | none | follow_accepted eve*','the yes tells the one who asked, and the question is gone');
select is(pg_temp.holds(3) and pg_temp.holds(5),true,'the yes holds the notices of both');
select is(pg_temp.follows(3,49,'unfollow',5)||' | '||pg_temp.list(3),'no no | none','the end of the follow takes the yes back');
select is(pg_temp.follows(4,50,'follow',5)||' | '||pg_temp.follows(5,51,'no',4)||' | '||pg_temp.list(5)||' | '||pg_temp.list(4),'requested no | no no | none | none','a no tells nobody, and the question is gone');
select is(pg_temp.follows(4,52,'follow',5)||' | '||pg_temp.follows(4,53,'unfollow',5)||' | '||pg_temp.list(5),'requested no | no no | none','nor does it stay when the question is taken back');
select pg_temp.follows(4,54,'follow',5);
update public.member_profiles set audience='everyone' where member_id=pg_temp.member(5);
select is(pg_temp.follows(4,55,'follow',5)||' | '||pg_temp.list(5),'yes no | followed dee*','asked once more after the profile opened, it is a follow, and the question is gone');
update public.member_profiles set audience='followers' where member_id=pg_temp.member(5);
select is(pg_temp.said('select pg_temp.follows(5,56,''yes'',4)')||' | '||pg_temp.list(5)||' | '||pg_temp.list(4),'PT409 PEOPLE_REQUEST_GONE | followed dee* | none','an answer to nothing tells nothing');
-- A block ends the follows both ways, and the notices of them: also those it would only have left out.
select pg_temp.follows(1,57,'follow',3),pg_temp.follows(3,58,'follow',1),pg_temp.follows(3,59,'follow',5),pg_temp.follows(5,60,'yes',3),pg_temp.follows(1,61,'follow',5);
select is(pg_temp.list(1)||' | '||pg_temp.list(3)||' | '||pg_temp.list(5),'followed cy* | follow_accepted eve*, followed ana* | follow_asked ana*, followed dee*','before the blocks');
select pg_temp.contact(3,62,'block',1),pg_temp.contact(5,63,'block',3),pg_temp.contact(1,64,'block',5);
select pg_temp.contact(3,65,'unblock',1),pg_temp.contact(5,66,'unblock',3),pg_temp.contact(1,67,'unblock',5);
select is(pg_temp.list(1)||' | '||pg_temp.list(3)||' | '||pg_temp.list(5),'none | none | followed dee*','after an unblock they stay gone, and nobody else''s went');

-- Comments. The writer of the post hears of a comment, the writer of a comment of an answer, and who is both of the answer alone.
delete from public.notices;delete from public.notice_marks;
insert into s_id values('first',pg_temp.comment(2,70,'post'));
select is((select string_agg(concat_ws(' ',m.name,n.kind,n.about_id=pg_temp.id('first'),n.opens_id=pg_temp.id('post')),', ') from public.notices n join s_member m on m.id=n.to_id),'ana post_commented t t','a comment');
select is(pg_temp.comment(2,70,'post')=pg_temp.id('first') and (select count(*)=1 from public.notices),true,'the same key again tells nothing');
insert into s_id values('answer',pg_temp.comment(3,71,'post','first')),('own answer',pg_temp.comment(1,72,'post','first'));
insert into s_id values('to ana',pg_temp.comment(3,73,'post','own answer')),('to self',pg_temp.comment(3,74,'post','answer')),('own',pg_temp.comment(1,75,'post'));
select is((select string_agg(s.what||': '||coalesce((select string_agg(m.name||' '||n.kind,' + ' order by n.kind) from public.notices n join s_member m on m.id=n.to_id where n.about_id=s.id),'nobody'),', ' order by s.what)
 from s_id s where s.what in ('answer','own answer','to ana','to self','own')),'answer: bo comment_replied + ana post_commented, own: nobody, own answer: bo comment_replied, to ana: ana comment_replied, to self: ana post_commented','who hears of which');
select is(pg_temp.list(1),'post_commented cy*, comment_replied cy*, post_commented cy*, post_commented bo*','each comment gives its own');
-- Somebody who was shut out of the post hears of no answer there: it would tell that the post is still up. Bo's age answer is an old one here,
-- because a block between ana and bo hides bo's comment from cy too.
delete from public.notices;
select is(pg_temp.after('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(2),''age-0'',''US'',''local-synthetic'');update public.posts set audience=''members'' where post_id=pg_temp.id(''post'');select pg_temp.comment(3,78,''post'',''first'')',
 'select string_agg(m.name||'' ''||n.kind,'', '') from public.notices n join s_member m on m.id=n.to_id'),'ana post_commented','an answer to somebody who can''t open the post any more');
select is(pg_temp.after('select pg_temp.contact(1,80,''mute'',3);select pg_temp.comment(3,81,''post'',''first'')','select (select count(*) from public.comments c where c.text=''Words 81'')||'' ''||(select string_agg(m.name,'' '') from public.notices n join s_member m on m.id=n.to_id)'),'1 bo','ana muted cy: the comment is there, and only bo hears of it');

-- A closing takes the notices to that profile along, with its mark. Those by it are left out. Nobody hears of a profile that is closed.
delete from public.notices;delete from public.notice_marks;
select pg_temp.tell(9,2,'followed'),pg_temp.tell(1,9,'followed'),pg_temp.tell(1,2,'followed');
select pg_temp.see(9);
select is((select count(*)::integer from public.notice_marks),1,'wes has a mark');
select public.close_membership(pg_temp.key(82)) from pg_temp.as_user(9);
select is((select count(*) from public.notices where to_id=pg_temp.member(9))||' '||(select count(*) from public.notice_marks)||' '||pg_temp.list(1),'0 0 followed bo*','wes''s are gone, and the one by wes is left out');
select pg_temp.tell(9,2,'follow_asked');
select is((select count(*)::integer from public.notices where to_id=pg_temp.member(9)),0,'none is made for the closed profile');
select is(pg_temp.said('select pg_temp.see_to(9,''2026-01-01T00:00:00.000000Z'')'),'42501 PEOPLE_NOT_JOINED','and it has nothing to see');
insert into s_member select 10,pg_temp.join_as(9,83,'wes_again'),pg_temp.actor(9),'wes again';
select is(pg_temp.list(9)||' | '||pg_temp.list(1),'none | followed bo*','a new profile brings none of it back');
select pg_temp.tell(10,9,'followed');
select is(pg_temp.list(9),'none','and an earlier profile of the same person is oneself');
select pg_temp.follows(9,84,'follow',1);
select is(pg_temp.list(1),'followed wes*, followed bo*','wes follows ana from the new profile');
select pg_temp.contact(1,85,'block',10),pg_temp.contact(1,86,'unblock',10);
select is(pg_temp.list(1),'followed bo*','and a block ends that as well');

-- The locks: last of all, each reader once, and in the order of the ids. Triggers fire in the order of their names.
select is((select string_agg(distinct x.last,' ') from (select distinct on (t.tgrelid) t.tgname::text as last from pg_trigger t where t.tgrelid in ('public.member_profiles'::regclass,'public.member_blocks'::regclass) and not t.tgisinternal and t.tgtype&2=0
 order by t.tgrelid,t.tgname::text collate "C" desc) x),'member_blocks_zz_notices_trg member_profiles_zz_notices_trg','both triggers are the last on their table');
select is((select string_agg(distinct p.proname,' ') from pg_trigger t join pg_proc p on p.oid=t.tgfoid where t.tgrelid in ('public.member_profiles'::regclass,'public.member_blocks'::regclass) and p.prosrc ~ '\m(notify|forget_notice|forget_follow|lock_notices)\('),
 'end_notices','and no other one there gives or forgets a notice, which would take the locks out of order');
select is((select p.prosrc ~ 'writer_profile.*hold_profile.*lock_notices.*clock_timestamp.*insert into public.notice_marks' from pg_proc p where p.oid='public.mark_notices_seen(uuid,jsonb)'::regprocedure),true,'the mark takes the profile, then the lock, then the time');
select is((select p.prosrc ~ 'lock_notices.*closed_at is null.*clock_timestamp.*insert into public.notices' from pg_proc p where p.oid='member_internal.notify(uuid,uuid,text,uuid,uuid)'::regprocedure),true,'notify takes the lock, then looks at the profile and the time');
select is((select count(*)::integer from pg_proc p where p.oid in ('member_internal.change_follow(uuid,text,uuid,boolean)'::regprocedure,'public.add_comment(uuid,jsonb)'::regprocedure) and p.prosrc ~ 'remember[(].*(lock_notices|notify)[(]' and p.prosrc !~ '(lock_notices|notify|forget_notice)[(].*remember[(]'),2,'a follow and a comment tell last of all');
select is((select count(*)::integer from pg_proc p where p.oid='member_internal.forget_follow(uuid,uuid)'::regprocedure and p.prosrc ~ 'begin\s+perform member_internal.lock_notices[(]array.p_follower,p_followed.[)];\s+perform member_internal.forget_notice'
 or p.oid='member_internal.change_follow(uuid,text,uuid,boolean)'::regprocedure and p.prosrc ~ 'lock_notices[(]array.mine.member_id,p_member_id.[)];\s+perform member_internal.forget_notice'),2,'what touches the notices of two people locks both first');
select is((select p.prosrc ~ 'order by t.member_id loop' from pg_proc p where p.oid='public.add_comment(uuid,jsonb)'::regprocedure),true,'a comment tells two people in the order of their ids');

-- The down file's guard, word for word.
delete from public.notices;delete from public.notice_marks;
select lives_ok($down$do $$begin
 if exists(select 1 from public.notices) or exists(select 1 from public.notice_marks) then raise exception using errcode='55000',message='NOTICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
insert into public.notice_marks values(pg_temp.member(1),now());
select throws_ok($down$do $$begin
 if exists(select 1 from public.notices) or exists(select 1 from public.notice_marks) then raise exception using errcode='55000',message='NOTICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','NOTICES_DOWN_REQUIRES_NO_ROWS','not over a mark');
delete from public.notice_marks;
select pg_temp.tell(1,2,'followed');
select throws_ok($down$do $$begin
 if exists(select 1 from public.notices) or exists(select 1 from public.notice_marks) then raise exception using errcode='55000',message='NOTICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','NOTICES_DOWN_REQUIRES_NO_ROWS','nor over a notice');
select * from finish();
