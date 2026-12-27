-- 0206: who may look at a photo, one's own photos, and removing the files of deleted ones. Run as postgres; rollback-only,
-- synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. No file is stored: a row
-- in storage.objects stands for one. No kind that can use a photo has landed, so this suite adds "post" to the four helpers
-- the way a later migration will. Two callers at once need two sessions: here only what they hold is checked.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 olga owns every photo, 2 max is a member, 3 fay follows her, 4 ben is blocked by her, 5 cleo blocked her, 6 sam is suspended,
-- 7 mia and 8 dan moderate, 9 wes withdrew his own consent, 10 ada has an old age answer, 11 has not joined, 12 is turned off.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2061000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2062000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select ('f2063000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.member(i integer) returns uuid language sql as $$ select p.member_id from public.member_profiles p where p.actor_id=pg_temp.actor(i) and p.closed_at is null $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->>'outcome';end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,11) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-206-'||i||'@example.test',now(),now(),now() from generate_series(1,12) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.account(12),now());
select is((select string_agg(pg_temp.join_as(i::integer,i::integer,h),' ' order by i) from unnest(array['olga','max','fay','ben','cleo','sam','mia','dan','wes','ada']) with ordinality x(h,i)),
 btrim(repeat('joined ',10)),'ten members');

-- The kind "post", as its migration will add it. An item is its author, its audience and its photos.
create temporary table s_item(id uuid primary key,author integer,audience text);
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record language sql stable security definer set search_path='' as $$
 select pg_temp.member(i.author),pg_temp.actor(i.author),false,false,now(),'A post',member_internal.item_photos_for_report('post',i.id) from pg_temp.s_item i where p_kind='post' and i.id=p_item $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable security definer set search_path='' as $$ select p_kind='post' $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind<>'post' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from pg_temp.s_item i where i.id=p_item and pg_temp.actor(i.author)=p_actor);
end $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare i pg_temp.s_item%rowtype;s record;
begin
 if p_kind<>'post' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 select * into i from pg_temp.s_item x where x.id=p_item;
 if not found or member_internal.is_hidden(p_kind,p_item) then return false;end if;
 if pg_temp.actor(i.author)=p_viewer then return true;end if;
 select * into s from member_internal.actor_standing(p_viewer);
 return not member_internal.blocked_between(p_viewer,pg_temp.actor(i.author)) and (i.audience='everyone' or (s.joined and s.age_confirmed and (i.audience='members'
  or (i.audience='followers' and member_internal.relation(p_viewer,pg_temp.member(i.author))->>'iFollow'='yes'))));
end $$;
insert into public.surface_switches(kind,is_on) values('post',true) on conflict (kind) do update set is_on=true;

-- A photo of somebody's, stored unless its size is null, on these posts.
create function pg_temp.add(who integer,n integer,stored boolean default true) returns void language sql as $$
 insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 values(pg_temp.photo(n),pg_temp.actor(who),pg_temp.key(1000+n),repeat('a',64),9,'took_it','media-rights-test-1',case when stored then now() end,
  case when stored then repeat('b',64) end,case when stored then 1000+n end,case when stored then 640 end,case when stored then 480 end) $$;
create function pg_temp.attach(who integer,kind text,item integer,n integer) returns void language sql as $$
 select member_internal.attach_media(pg_temp.actor(who),kind,pg_temp.key(item),jsonb_build_object('shown','[]'::jsonb,'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(n),'description',null)))) $$;
create function pg_temp.report(who integer,k integer,item integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'post',pg_temp.key(item),'spam',null)->>'outcome';end $$;
create function pg_temp.decide(who integer,k integer,item integer,action text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select public.decide_case(pg_temp.key(k),'post',pg_temp.key(item),action,case when action in ('hide','suspend') then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action'
  from member_internal.case_facts('post',pg_temp.key(item)) c);end $$;
-- What one reader may load of photos 1 to 13: each by its number, a dash for a no, or the refusal when it is the same for all.
create function pg_temp.reads(who integer) returns text language plpgsql as $$
declare n integer;answers text:='';said text;refusals text[]:='{}';
begin
 perform pg_temp.as_user(who);
 for n in 1..13 loop
  begin
   said:=case when public.read_media(pg_temp.photo(n)) then n::text else '-' end;
  exception when insufficient_privilege then said:=sqlerrm;refusals:=refusals||said;end;
  answers:=answers||' '||said;
 end loop;
 return case when cardinality(refusals)=13 and (select count(distinct r) from unnest(refusals) r)=1 then refusals[1] else btrim(answers) end;
end $$;
create function pg_temp.visitor() returns text language plpgsql as $$ begin return (select string_agg(case when public.public_read_media(pg_temp.photo(n)) then n::text else '-' end,' ' order by n) from generate_series(1,13) n);end $$;

-- Photo n is on post 200+n. 1 everyone, 2 members, 3 followers, 4 only olga, 5 everyone but hidden, 6 only olga and reported, 7 on a post of
-- dan's that is hidden, 8 on a storage map and on a club, 9 on nothing, 10 deleted, 11 only started, 12 on a club, a storage map and a post for everyone, 13 no such photo.
select pg_temp.add(1,n,n<>11) from generate_series(1,12) n;
insert into s_item select pg_temp.key(200+n::integer),case n when 7 then 8 else 1 end,a from unnest(array['everyone','members','followers','only_me','everyone','only_me','everyone',null,null,null,null,'everyone']) with ordinality x(a,n) where a is not null;
select pg_temp.attach(1,'post',200+n,n) from unnest(array[1,2,3,4,5,6,7,12]) n;
select pg_temp.attach(1,'storage_unit',208,8),pg_temp.attach(1,'club',208,8),pg_temp.attach(1,'storage_unit',212,12),pg_temp.attach(1,'club',212,12);
update public.member_media set deleted_at=now() where media_id=pg_temp.photo(10);
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(3),pg_temp.member(1),'yes'),(pg_temp.member(2),pg_temp.member(1),'requested');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7)),(pg_temp.actor(8));
select pg_temp.as_user(1);
select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(4));
select pg_temp.as_user(5);
select public.set_member_contact(pg_temp.key(21),'block',pg_temp.member(1));
select pg_temp.as_user(9);
select public.set_member_consent(pg_temp.key(22),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(10),'age-0','US','local-synthetic');
select is((select string_agg(pg_temp.report(2,30+n,200+n),' ' order by n) from generate_series(5,7) n),'done done done','max reports three posts');
insert into s_item values(pg_temp.key(220),6,'everyone');
select is(pg_temp.report(2,29,220)||' '||pg_temp.decide(7,24,220,'suspend'),'done suspend','sam is suspended');
select is(pg_temp.decide(7,25,205,'hide')||' '||pg_temp.decide(7,26,207,'hide'),'hide hide','mia hides two posts, one of them dan''s');

-- The access matrix.
select is(pg_temp.reads(i),e,'matrix: '||w) from (values
 (1, '1 2 3 4 5 6 7 8 9 - - 12 -','the owner: all of hers, but not one that is deleted, unfinished or missing'),
 (2, '1 2 - - - - - - - - - 12 -','a member, whose request to follow waits'),
 (3, '1 2 3 - - - - - - - - 12 -','a follower'),
 (4, '- - - - - - - - - - - - -','blocked by the owner'),
 (5, '- - - - - - - - - - - - -','who blocked the owner'),
 (6, '1 2 - - - - - - - - - 12 -','suspended: reads like any member'),
 (7, '1 2 - - 5 6 7 - - - - 12 -','a moderator: also what was reported'),
 (8, '1 2 - - 5 6 - - - - - 12 -','a moderator: not in their own case'),
 (9, '1 2 - - - - - - - - - 12 -','who withdrew their own consent: reads'),
 (10,'PEOPLE_AGE_NEEDED','an outdated age answer: the same for any id'),
 (11,'PEOPLE_NOT_JOINED','not joined'),(12,'SETUP_ACTOR_DISABLED','turned off'),(null,'SETUP_AUTH_REQUIRED','signed out, by the signed-in read')) v(i,e,w);
select is(pg_temp.visitor(),'1 - - - - - - - - - - 12 -','matrix: a visitor, by the server''s read');
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('read_media','public_read_media','read_my_media','claim_media_removals','confirm_media_removed') and has_function_privilege(r,p.oid,'execute')),
 array['claim_media_removals service_role','confirm_media_removed service_role','public_read_media service_role','read_media authenticated','read_my_media authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and no private helper has one');
select throws_ok(q,'22023','MEDIA_REQUEST_INVALID','no photo named') from unnest(array['select public.read_media(null) from pg_temp.as_user(2)','select public.public_read_media(null)']) q;

-- What closes a photo, closes it for whoever saw it before.
select pg_temp.as_user(2);
select public.set_member_contact(pg_temp.key(40),'block',pg_temp.member(1));
select is(pg_temp.reads(2),'- - - - - - - - - - - - -','max blocks olga: nothing is left');
select public.set_member_contact(pg_temp.key(41),'unblock',pg_temp.member(1));
select is(pg_temp.reads(2),'1 2 - - - - - - - - - 12 -','and unblocks her');
select is(pg_temp.report(2,42,201)||' '||pg_temp.decide(7,43,201,'hide'),'done hide','post 1 is hidden');
select is(pg_temp.reads(2)||' / '||pg_temp.visitor(),'- 2 - - - - - - - - - 12 - / - - - - - - - - - - - 12 -','hidden from a member and a visitor');
select is(pg_temp.decide(7,44,201,'restore')||' '||pg_temp.reads(2),'restore 1 2 - - - - - - - - - 12 -','and restored');
select pg_temp.as_user(1);
select public.set_member_consent(pg_temp.key(45),false,'membership-test-1');
select is(pg_temp.reads(3)||' / '||pg_temp.visitor(),'- - - - - - - - - - - - - / - - - - - - - - - - - - -','olga withdraws consent: nobody else sees a photo');
select is(pg_temp.reads(1)||' / '||pg_temp.reads(7),'1 2 3 4 5 6 7 8 9 - - 12 - / 1 - - - 5 6 7 - - - - - -','but herself, and a moderator what was reported');
select is(member_internal.item_photos(null,'post',pg_temp.key(201)),'[]','the list of photos agrees');
select pg_temp.as_user(1);
select public.set_member_consent(pg_temp.key(46),true,'membership-test-1');
select is(pg_temp.reads(3),'1 2 3 - - - - - - - - 12 -','a new yes shows them again');
select is(pg_temp.report(2,47,206)||' '||pg_temp.report(3,48,206),'unchanged done','fay reports post 6 too');
select pg_temp.as_user(1);
select public.delete_media(pg_temp.key(50+n),jsonb_build_object('kind','delete','mediaId',pg_temp.photo(n))) from unnest(array[2,6]) n;
select is(pg_temp.reads(1)||' / '||pg_temp.reads(3),'1 - 3 4 5 - 7 8 9 - - 12 - / 1 - 3 - - - - - - - - 12 -','olga deletes two: nobody sees them, not even she');
select is(pg_temp.reads(7),'1 - - - 5 6 7 - - - - 12 -','but a moderator the one in an open report');
insert into s_item values(pg_temp.key(221),7,'everyone');
select is(pg_temp.report(2,49,221)||' '||pg_temp.decide(8,58,221,'suspend')||' '||pg_temp.reads(7),'done suspend 1 - - - - - - - - - - 12 -','a suspended moderator reads like any member');
select is(pg_temp.decide(8,59,221,'lift')||' '||pg_temp.reads(7),'lift 1 - - - 5 6 7 - - - - 12 -','until it is lifted');
update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(7);
select is(pg_temp.reads(7),'1 - - - - - - - - - - 12 -','and so does one whose grant was taken back');
update public.moderator_grants set revoked_at=null where actor_id=pg_temp.actor(7);

-- Fault in a helper that isn't "unknown kind" is not swallowed.
create temporary table s_see as select pg_get_functiondef('member_internal.can_see(uuid,text,uuid)'::regprocedure) d;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$ begin raise exception using errcode='42501',message='SAFETY_SUSPENDED';end $$;
select throws_ok($$select public.public_read_media(pg_temp.photo(1))$$,'42501','SAFETY_SUSPENDED','another refusal of can_see is passed on');
do $$ begin execute (select d from s_see);end $$;

-- One's own photos: self only.
select pg_temp.as_user(1);
select is((select j-'photos' from public.read_my_media(null) j),jsonb_build_object('version',1,'view','mine','accountId',pg_temp.account(1),'next',null),'olga''s page');
select is((select array_agg(x->>'mediaId' order by o) from jsonb_array_elements(public.read_my_media(null)->'photos') with ordinality p(x,o)),(select array_agg(pg_temp.photo(n)::text order by n) from unnest(array[1,3,4,5,7,8,9,12]) n),
 'stored and not deleted, in order of id, also on a hidden post');
select is(public.read_my_media(pg_temp.photo(9))->'photos',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(12),'width',640,'height',480,'storedBytes',1012,'rights','took_it','rightsVersion','media-rights-test-1',
 'uploadedAt',member_internal.moment(now()),'uses',jsonb_build_array(jsonb_build_object('kind','club','itemId',pg_temp.key(212)),jsonb_build_object('kind','post','itemId',pg_temp.key(212)),jsonb_build_object('kind','storage_unit','itemId',pg_temp.key(212))))),'one photo, whole, after another');
select is((select public.read_my_media(null)-'accountId' from pg_temp.as_user(i)),'{"version":1,"view":"mine","photos":[],"next":null}','no photos of others for account '||i) from unnest(array[2,7,11]) i;
select throws_ok(format('select public.read_my_media(null) from pg_temp.as_user(%s)',i),'42501',e,e) from (values('12','SETUP_ACTOR_DISABLED'),('null','SETUP_AUTH_REQUIRED')) v(i,e);
select pg_temp.add(3,n) from generate_series(300,400) n;
select pg_temp.as_user(3);
select is((select concat_ws(' ',jsonb_array_length(j->'photos'),j->>'next') from public.read_my_media(null) j),'100 '||pg_temp.photo(399),'a full page names where the next one starts');
select is((select concat_ws(' ',jsonb_array_length(j->'photos'),coalesce(j->>'next','end')) from public.read_my_media(pg_temp.photo(399)) j),'1 end','the last one');
select is((select concat_ws(' ',jsonb_array_length(j->'photos'),coalesce(j->>'next','end')) from public.read_my_media(pg_temp.photo(300)) j),'100 end','exactly a hundred have no next page');
-- An account that stays (it has a business of its own) keeps its photos after it closed the profile.
delete from member_internal.accounts where account_id=pg_temp.account(9);
select pg_temp.add(9,500);
select pg_temp.as_user(9);
select is(public.close_membership(pg_temp.key(60))->>'deleteAccount','false','wes leaves and keeps his account');
select is(jsonb_array_length(public.read_my_media(null)->'photos')||' '||public.read_media(pg_temp.photo(500)),'1 true','he still reads his own photo');
select throws_ok($$select public.read_media(pg_temp.photo(1))$$,'42501','PEOPLE_NOT_JOINED','and nobody else''s');

-- Handing out files. These helpers look at this suite's photos only.
create function pg_temp.numbers(p uuid[]) returns text language sql as $$ select coalesce(string_agg(ltrim(right(x::text,12),'0'),' ' order by o),'none') from unnest(p) with ordinality u(x,o) where x::text like 'f2063000-%' $$;
create function pg_temp.claim(p integer) returns text language plpgsql as $$ begin return pg_temp.numbers(public.claim_media_removals(p));end $$;
create function pg_temp.confirm(variadic p integer[]) returns text language plpgsql as $$ begin return pg_temp.numbers(public.confirm_media_removed(array(select pg_temp.photo(n) from unnest(p) n)));end $$;
create function pg_temp.file(n integer) returns void language sql as $$ insert into storage.objects(bucket_id,name) values('member-media',pg_temp.photo(n)||'.webp') $$;
select throws_ok(format('select public.%s',q),'22023','MEDIA_REQUEST_INVALID','refused: '||q) from unnest(array['claim_media_removals(null)','claim_media_removals(0)','claim_media_removals(101)','confirm_media_removed(null)','confirm_media_removed(array[null]::uuid[])',
 'confirm_media_removed(array(select gen_random_uuid() from generate_series(1,101)))']) q;
update public.member_media set started_at=now()-interval '25 hours' where media_id=any(array[pg_temp.photo(1),pg_temp.photo(9),pg_temp.photo(11),pg_temp.photo(300)]);
update public.member_media set started_at=now()-interval '23 hours 59 minutes' where media_id=pg_temp.photo(301);
select is(pg_temp.claim(100),'none','what was deleted within the hour is not handed out');
select is((select array_agg(ltrim(right(m.media_id::text,12),'0')::integer order by m.media_id) from public.member_media m where m.media_id::text like 'f2063000-%' and m.deleted_at is not null),
 array[2,6,9,10,11,300],'what nothing used for a day is deleted: neither photo 1, which a post uses, nor a younger one');
update public.member_media set started_at=now()-interval '40 days' where media_id=pg_temp.photo(303);
update public.member_media set started_at=now()-interval '50 days' where media_id=pg_temp.photo(302);
select is(pg_temp.claim(1),'none','one more small call');
select is((select array_agg(ltrim(right(m.media_id::text,12),'0')::integer) from public.member_media m where m.media_id in (pg_temp.photo(302),pg_temp.photo(303)) and m.deleted_at is not null),array[302],'deletes no more than it was asked for, the oldest first');
update public.member_media m set deleted_at=now()-interval '1 hour'-d*interval '1 minute' from (values(2,1),(6,9),(9,2),(10,4),(11,3)) v(n,d) where m.media_id=pg_temp.photo(n);
select pg_temp.file(n) from unnest(array[2,6,9,10]) n;
insert into storage.buckets(id,name) values('suite-206','suite-206');
insert into storage.objects(bucket_id,name) values('suite-206',pg_temp.photo(11)||'.webp');
select is(pg_temp.confirm(11),'none','a row that was never handed out stays');
select is(pg_temp.claim(2),'10 11','the oldest two first, and never the evidence');
select is(pg_temp.claim(1),'9','then one that was not handed out yet');
update public.member_media set claimed_at=now()-interval '5 minutes' where media_id=pg_temp.photo(11);
select is(pg_temp.claim(2),'2 11','then the one that was handed out longest ago');
select is(pg_temp.confirm(10,11,11,2,1,6,13),'11','only the row whose file is gone goes');
select is(pg_temp.confirm(11),'none','a second confirmation finds nothing');
set local storage.allow_delete_query='true';
delete from storage.objects where bucket_id='member-media' and name in (pg_temp.photo(2)||'.webp',pg_temp.photo(6)||'.webp');
set local storage.allow_delete_query='false';
select is(pg_temp.claim(100),'10 9 2','whoever stopped halfway: each is handed out again');
update public.member_media set claimed_at=now() where media_id=pg_temp.photo(6);
select is(pg_temp.confirm(2,6),'2','the evidence stays, whoever names it');
select is(pg_temp.decide(7,70,206,'dismiss')||' '||pg_temp.reads(7),'dismiss 1 - - - 5 - 7 - - - - 12 -','the report is decided: no moderator sees the deleted photo any more');
select is(pg_temp.confirm(6),'6','and its row goes');
select is(pg_temp.confirm(1,3),'none','a photo that is not deleted never does');
select pg_temp.as_user(1);
select throws_ok($$select public.delete_media(pg_temp.key(71),jsonb_build_object('kind','delete','mediaId',pg_temp.photo(2)))$$,'42501','MEDIA_NOT_FOUND','a photo whose row is gone can''t be deleted again');
select is(public.read_media(pg_temp.photo(2)),false,'and reads as missing');
select is(exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended('media_removals',206)),true,'one call hands out at a time');
select is((select count(*)::integer from pg_proc p where p.oid='public.claim_media_removals(integer)'::regprocedure and p.prosrc ~ 'pg_try_advisory_xact_lock.*for update skip locked.*for update skip locked'),1,'handing out waits for nobody');
select is((select count(*)::integer from pg_proc p where p.oid='public.confirm_media_removed(uuid[])'::regprocedure and p.prosrc ~ 'order by m[.]media_id for update;\s+with gone'),1,'and confirming holds the photos before it looks at them');

-- Repair 1: a key goes only with the photo it names.
create function pg_temp.start(who integer,k integer,n integer) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.start_media_upload(pg_temp.key(k),jsonb_build_object('kind','upload','sourceSha256',lpad(n::text,64,'0'),'sourceBytes',n,'rights','took_it','rightsVersion','media-rights-test-1'));end $$;
create temporary table s_up as select (pg_temp.start(2,600,1)->>'mediaId')::uuid old,null::uuid new;
select member_internal.drop_media(array[old]) from s_up;
update s_up set new=(pg_temp.start(2,600,1)->>'mediaId')::uuid;
select member_internal.drop_media(array[old]) from s_up;
select is(pg_temp.start(2,600,1)->>'mediaId',(select new::text from s_up),'the key still names the newer upload after the older one is dropped again');
-- Repair 2: the shape is looked at before the cast.
select is((select array_agg(member_internal.count_ok(v::jsonb,10) order by o) from unnest(array['1','10','11','0','-1','1.5','99999999999999999999','"x"','"5"','null','[1]','{}','true']) with ordinality x(v,o)),
 array[true,true]||array_fill(false,array[11]),'a whole number from 1 to 10, whatever comes in');
select is((select p.prosrc ~ 'case when jsonb_typeof' from pg_proc p where p.oid='member_internal.count_ok(jsonb,integer)'::regprocedure),true,'by a CASE');
-- Repair 3: asking again needs the standing, spends nothing, and keeps a photo for one more day at most.
create function pg_temp.uses(who integer) returns integer language sql as $$ select count(*)::integer from member_internal.allowance_uses u where u.actor_id=pg_temp.actor(who) and u.action='upload' $$;
select is(pg_temp.uses(2),2,'max started two uploads');
update public.member_media m set started_at=now()-interval '20 hours' from s_up where m.media_id=s_up.new;
select is(pg_temp.start(2,600,1)->>'state','started','asked again within the day');
select is((select m.started_at>=now() from public.member_media m,s_up where m.media_id=s_up.new)||' '||pg_temp.uses(2),'true 2','the clock starts anew, and nothing is spent');
insert into s_item values(pg_temp.key(222),2,'everyone');
select is(pg_temp.report(3,601,222)||' '||pg_temp.decide(7,602,222,'suspend'),'done suspend','max is suspended');
select throws_ok($$select pg_temp.start(2,600,1)$$,'42501','SAFETY_SUSPENDED','and gets no yes to send the file');
select is(pg_temp.decide(7,603,222,'lift'),'lift','lifted');
select pg_temp.as_user(2);
select public.set_member_consent(pg_temp.key(604),false,'membership-test-1');
select throws_ok($$select pg_temp.start(2,600,1)$$,'42501','PEOPLE_CONSENT_NEEDED','nor without consent');
select public.set_member_consent(pg_temp.key(605),true,'membership-test-1');
update member_internal.requests set created_at=now()-interval '25 hours' where actor_id=pg_temp.actor(2) and request_key=pg_temp.key(600);
select is(pg_temp.start(2,600,1)->>'mediaId',(select new::text from s_up),'after a day it is the same upload while its last day runs');
update public.member_media m set started_at=now()-interval '22 hours 59 minutes' from s_up where m.media_id=s_up.new;
select is(pg_temp.start(2,600,1)->>'mediaId',(select new::text from s_up),'and still an hour before that day is over');
update public.member_media m set started_at=now()-interval '23 hours' from s_up where m.media_id=s_up.new;
create temporary table s_late as select (pg_temp.start(2,600,1)->>'mediaId')::uuid id;
select is((select l.id<>s.new and m.deleted_at is not null from s_late l,s_up s join public.member_media m on m.media_id=s.new)||' '||pg_temp.uses(2),'true 3','and after that a new one, which spends one');
insert into storage.objects(bucket_id,name,metadata) select 'member-media',id||'.webp','{"size":5,"mimetype":"image/webp"}' from s_late;
select is((select public.finish_media_upload(id,jsonb_build_object('sha256',repeat('c',64),'storedBytes',5,'width',4,'height',3)) from s_late)->>'replayed','false','it is stored');
update public.member_media m set started_at=now()-interval '20 hours' from s_late where m.media_id=s_late.id;
update member_internal.requests set created_at=now()-interval '25 hours' where actor_id=pg_temp.actor(2) and request_key=pg_temp.key(600);
select is(pg_temp.start(2,600,1)->>'state','stored','a stored one answers its receipt');
select is((select m.started_at<now()-interval '19 hours' from public.member_media m,s_late where m.media_id=s_late.id),true,'and is not kept any longer');
update public.member_media m set started_at=now()-interval '24 hours' from s_late where m.media_id=s_late.id;
select throws_ok($$select pg_temp.start(2,600,1)$$,'42501','MEDIA_NOT_FOUND','once its time is over it is gone, not a receipt for something about to go');
update public.member_media m set used_at=now() from s_late where m.media_id=s_late.id;
select is(pg_temp.start(2,600,1)->>'state','stored','unless an item uses it');
-- Repair 4: who and what is asked before anything is read. A null actor could take photos off an item.
select throws_ok(format('select member_internal.attach_media(%s,%s,pg_temp.key(201),jsonb_build_object(%L,%L::jsonb,%L,jsonb_build_array(pg_temp.photo(1))))',a,k,'photos','[]','shown'),'22023','MEDIA_REQUEST_INVALID',w)
 from (values('null','''post''','no actor'),('pg_temp.actor(1)','''no_such_kind''','an unknown kind'),('pg_temp.actor(1)','''Post''','a kind in capitals'),('pg_temp.actor(1)','null','no kind')) v(a,k,w);
select is(jsonb_array_length(member_internal.item_photos_for_report('post',pg_temp.key(201))),1,'nothing changed');
-- A description: 300 characters as the port counts them, without any white space around it.
select is((select array_agg(member_internal.photo_text_ok(t) order by o) from unnest(array[repeat(chr(128512),300),repeat(chr(128512),301),'a'||chr(160)||'b',chr(160),chr(12288)||'a','a'||chr(65279),'a'||chr(8232),'a ','a'||chr(8203),null]) with ordinality x(t,o)),
 array[true,false,true,false,false,false,false,false,true,false],'what passes, and what the port would trim');
-- What a moderator still sees: evidence that was deleted, but not in their own case, and a photo that was only taken off the reported item.
select pg_temp.add(1,n) from generate_series(700,701) n;
insert into s_item values(pg_temp.key(230),8,'everyone'),(pg_temp.key(231),1,'only_me'),(pg_temp.key(232),1,'only_me');
select pg_temp.attach(1,'post',i,n) from (values(230,700),(231,701),(232,701)) v(i,n);
select is(pg_temp.report(3,700,230)||' '||pg_temp.report(3,701,231),'done done','two more reports');
select pg_temp.as_user(1);
select public.delete_media(pg_temp.key(702),jsonb_build_object('kind','delete','mediaId',pg_temp.photo(700)));
select member_internal.attach_media(pg_temp.actor(1),'post',pg_temp.key(231),jsonb_build_object('shown',jsonb_build_array(pg_temp.photo(701)),'photos','[]'::jsonb));
select is((select array_agg(m.deleted_at is null order by m.media_id) from public.member_media m where m.media_id in (pg_temp.photo(700),pg_temp.photo(701))),array[false,true],'one is deleted, one only taken off');
create function pg_temp.evidence(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.read_media(pg_temp.photo(700))||' '||public.read_media(pg_temp.photo(701));end $$;
select is(pg_temp.evidence(i),e,w)
 from (values(7,'true true','a moderator sees both'),(8,'false true','one who wrote the reported post doesn''t see its deleted photo'),(3,'false false','who reported them sees neither')) v(i,e,w);
-- As the callers they are for, not as postgres: each needs the rights of its owner.
create function pg_temp.by_role(r text,q text) returns text language plpgsql as $$
declare said text;
begin execute format('set local role %I',r);execute q into said;reset role;return said;end $$;
select pg_temp.as_user(3);
select is(pg_temp.by_role(r,format(q,pg_temp.photo(n))),e,'as '||r||': '||q) from (values
 ('authenticated','select public.read_media(%L)',1,'true'),('authenticated','select public.read_media(%L)',701,'false'),
 ('authenticated','select jsonb_array_length(public.read_my_media(%L)->''photos'')>0',1,'true'),
 ('service_role','select public.public_read_media(%L)',1,'true'),
 ('service_role','select cardinality(public.claim_media_removals(1))<=1 and %L is not null',1,'true'),
 ('service_role','select cardinality(public.confirm_media_removed(array[%L]::uuid[]))',1,'0')) v(r,q,n,e);
select is(public.confirm_media_removed('{}'::uuid[]),'{}'::uuid[],'an empty confirmation is fine');
-- An outdated age answer closes other people's photos, not one's own.
select pg_temp.add(10,710);
select pg_temp.as_user(10);
select is(public.read_media(pg_temp.photo(710)),true,'ada still sees her own photo');
select throws_ok($$select public.read_media(pg_temp.photo(1))$$,'42501','PEOPLE_AGE_NEEDED','and is asked her age for another');
-- A receipt for what is stored already needs no standing.
select is(pg_temp.report(3,711,222)||' '||pg_temp.decide(7,712,222,'suspend'),'done suspend','max is suspended again');
select is(pg_temp.start(2,600,1)->>'state','stored','and still gets the receipt of a stored photo');
select * from finish();
