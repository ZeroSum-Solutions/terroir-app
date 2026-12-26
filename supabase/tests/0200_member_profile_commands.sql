-- 0200: what a member does with their profile, and who can read it. Run as postgres; rollback-only, synthetic rows only.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Blocked, suspended and moderator readers
-- come with the safety migration.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- Accounts: 1 the person read about, 2 another member, 3 a restaurant account that joins, 4 marked and never joined,
-- 5 a restaurant account that never joined, 6 and 7 marked accounts that have a restaurant all the same, 8 an actor that is
-- turned off. 0198 refuses 6 and 7, so their access is written before the mark.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f1991000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1992000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid);
grant all on s_member to authenticated,service_role;
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
-- What a reader gets of person 1: the detail and the name, or the refusal.
create function pg_temp.page(visitor boolean default false) returns text language plpgsql as $$
declare j jsonb;
begin
 if visitor then j:=public.public_member_profile(pg_temp.member(1));else j:=public.read_member_profile(pg_temp.member(1));end if;
 return concat_ws(' ',j->>'detail',j->'person'->>'state',j->'person'->>'displayName',case when jsonb_typeof(j->'relation')='null' then 'no relation' else 'relation' end);
exception when insufficient_privilege then return sqlerrm;end $$;
create function pg_temp.found(h text) returns text[] language sql as $$
 select coalesce(array_agg(x->>'handle' order by n),'{}') from jsonb_array_elements(public.find_members(h)->'people') with ordinality p(x,n) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from unnest(array[1,2,4]) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-199-'||i||'@example.test',now(),now(),now() from generate_series(1,8) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.account(8),now());
set local role authenticated;
select pg_temp.as_user(1);
insert into s_member select 1,(public.join_terroir(pg_temp.key(1),'rosa','Rosa Test',true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
select pg_temp.as_user(2);
insert into s_member select 2,(public.join_terroir(pg_temp.key(2),'rosalind','Rosalind Test',true,'age-1','FR',true,'membership-test-1')->'profile'->>'memberId')::uuid;
select pg_temp.as_user(3);
insert into s_member select 3,(public.join_terroir(pg_temp.key(3),'rory','Rory Test',true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
reset role;

-- Who may call what.
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('confirm_member_age','save_member_profile','set_member_consent','close_membership','read_member_profile',
  'find_members','read_member_records','public_member_profile') and has_function_privilege(r,p.oid,'execute')),
 array['close_membership authenticated','confirm_member_age authenticated','find_members authenticated','public_member_profile service_role','read_member_profile authenticated',
  'read_member_records authenticated','save_member_profile authenticated','set_member_consent authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace
 and has_function_privilege(r,p.oid,'execute')),0,'no API role can run a private helper');

-- Signed out, not joined.
set local role authenticated;
create temporary table s_calls as select * from (values
 ('confirm_member_age',$$select public.confirm_member_age(pg_temp.key(90),true,'age-1','US')$$),
 ('save_member_profile',$$select public.save_member_profile(pg_temp.key(90),1,'New Name','everyone')$$),
 ('set_member_consent',$$select public.set_member_consent(pg_temp.key(90),false,'membership-test-1')$$),
 ('close_membership',$$select public.close_membership(pg_temp.key(90))$$),
 ('read_member_profile',$$select public.read_member_profile(pg_temp.member(1))$$),
 ('find_members',$$select public.find_members('rosa')$$)) c(name,call);
select set_config('request.jwt.claims','{}',true);
select throws_ok(call,'42501','SETUP_AUTH_REQUIRED','signed out: '||name) from s_calls;
select throws_ok($$select public.read_member_records()$$,'42501','SETUP_AUTH_REQUIRED','signed out: read_member_records');
select pg_temp.as_user(8);
select throws_ok(call,'42501','SETUP_ACTOR_DISABLED','turned off: '||name) from s_calls;
select pg_temp.as_user(5);
select throws_ok(call,'42501','PEOPLE_NOT_JOINED','not joined: '||name) from s_calls;
select is(public.read_member_records()-'readAt'-'membership','{"version":1,"view":"records","closedProfiles":[],"ageConfirmations":[],"consents":[]}','an account that never joined has empty records');

-- Who sees person 1, by audience.
create function pg_temp.set_audience(k integer,to_audience text) returns text language sql as $$
 select public.save_member_profile(pg_temp.key(k),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,'Rosa Test',to_audience)->>'outcome' $$;
select pg_temp.as_user(2);
select is(pg_temp.page(),'name_only member Rosa Test relation','followers: another member sees the name only');
select is(pg_temp.found('ros'),'{}','followers: the start of a handle finds nobody');
select is(pg_temp.found('rosa'),array['rosa'],'followers: the whole handle finds the person');
select pg_temp.as_user(1);
select is(pg_temp.set_audience(10,'only_me'),'saved','narrowed to only me');
select is(pg_temp.page(),'full member Rosa Test no relation','the person sees their own page');
select is(pg_temp.found('rosa'),'{}','only me: not found, not even by oneself');
select pg_temp.as_user(2);
select is(pg_temp.page(),'PEOPLE_NOT_FOUND','only me: not found');
select is(pg_temp.found('rosa'),'{}','only me: the whole handle finds nobody');
select pg_temp.as_user(1);
select is(pg_temp.set_audience(11,'members'),'saved','widened to members');
select pg_temp.as_user(2);
select is(pg_temp.page(),'full member Rosa Test relation','members: another member sees the page');
select is(pg_temp.found('ros'),array['rosa'],'members: the start of a handle finds the person, and not the one for followers');
select pg_temp.as_user(5);
select is(pg_temp.page(),'PEOPLE_NOT_JOINED','members: an account that has not joined is told to join');
reset role;set local role service_role;
select is(pg_temp.page(true),'PEOPLE_NOT_FOUND','members: a visitor finds nothing');
reset role;set local role authenticated;
select pg_temp.as_user(1);
select is(pg_temp.set_audience(12,'everyone'),'saved','widened to everyone');
reset role;set local role service_role;
select is(pg_temp.page(true),'full member Rosa Test no relation','everyone: a visitor sees the page');
select throws_ok($$select public.public_member_profile(pg_temp.member(2))$$,'42501','PEOPLE_NOT_FOUND','followers: a visitor finds nothing');
select throws_ok($$select public.public_member_profile(pg_temp.key(99))$$,'42501','PEOPLE_NOT_FOUND','an unknown id gets the same answer');
reset role;set local role authenticated;
select pg_temp.as_user(2);
select throws_ok($$select public.read_member_profile(pg_temp.key(99))$$,'42501','PEOPLE_NOT_FOUND','an unknown id gets the same answer from a member');
select throws_ok(format('select public.find_members(%L)',h),'22023','PEOPLE_REQUEST_INVALID','not a handle to look for: '||coalesce(h,'none')) from unnest(array[null,'ro','Rosa','ros%','_ros','ros~',repeat('a',31)]) h;

-- Saving: the version, the key, what a member who is not ready may still do.
select pg_temp.as_user(1);
select is(public.save_member_profile(pg_temp.key(12),4-1,'Rosa Test','everyone')->>'replayed','true','the same key gives the first answer again');
select throws_ok($$select public.save_member_profile(pg_temp.key(12),3,'Rosa Test','members')$$,'23505','PEOPLE_KEY_CONFLICT','the same key with other details is refused');
select throws_ok($$select public.save_member_profile(pg_temp.key(13),1,'Rosa Test','members')$$,'PT409','PEOPLE_PROFILE_STALE','a page opened before the last change');
select is((select j->>'outcome'||' '||(j->'profile'->>'profileVersion') from public.save_member_profile(pg_temp.key(14),4,'Rosa Test','everyone') j),'unchanged 4','saving the same is no change');
select throws_ok(q,'22023','PEOPLE_REQUEST_INVALID',q) from unnest(array[$$select public.save_member_profile(pg_temp.key(15),4,'@rosa','everyone')$$,
 $$select public.save_member_profile(pg_temp.key(15),4,'Rosa','friends')$$,$$select public.save_member_profile(pg_temp.key(15),null,'Rosa','everyone')$$,
 $$select public.confirm_member_age(pg_temp.key(15),true,'age-1','us')$$,$$select public.set_member_consent(pg_temp.key(15),null,'membership-test-1')$$,$$select public.close_membership(null)$$]) q;

-- Consent: a no hides the person at once, and a yes brings them back.
select throws_ok($$select public.set_member_consent(pg_temp.key(20),true,'membership-0')$$,'PT409','PEOPLE_RULES_CHANGED','a yes to older terms');
select is(public.set_member_consent(pg_temp.key(20),true,'membership-test-1')->>'outcome','unchanged','a second yes is no change');
select is(public.set_member_consent(pg_temp.key(21),false,'membership-9'),'{"version":1,"kind":"set_consent","outcome":"saved","consent":{"agreed":false,"version":"membership-test-1"},"replayed":false}',
 'a no is saved whatever it names, with the version that was agreed to');
select is(pg_temp.page(),'full member Rosa Test no relation','withdrawn: the person still sees their own name');
select throws_ok($$select public.save_member_profile(pg_temp.key(22),4,'Rosa Other','everyone')$$,'42501','PEOPLE_CONSENT_NEEDED','withdrawn: no new name');
select is(pg_temp.set_audience(23,'members'),'saved','withdrawn: showing less is allowed');
select throws_ok($$select public.save_member_profile(pg_temp.key(24),5,'Rosa Test','everyone')$$,'42501','PEOPLE_CONSENT_NEEDED','withdrawn: showing more is not');
select pg_temp.as_user(2);
select is(pg_temp.page(),'PEOPLE_NOT_FOUND','withdrawn: nobody else finds the page');
select is(pg_temp.found('rosa'),'{}','withdrawn: nor the handle');
reset role;
select is(member_internal.person(pg_temp.member(1)),jsonb_build_object('state','hidden','memberId',pg_temp.member(1)),'withdrawn: named as hidden');
set local role authenticated;
select pg_temp.as_user(1);
select is(public.set_member_consent(pg_temp.key(25),true,'membership-test-1')->>'outcome','saved','agreeing again');
select pg_temp.as_user(2);
select is(pg_temp.page(),'full member Rosa Test relation','brings the page back');
reset role;
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(1),'membership','membership-test-0',true,'local-synthetic');
set local role authenticated;
select pg_temp.as_user(1);
select is(public.read_my_membership()->>'consent','outdated','a yes to older terms');
select is(public.set_member_consent(pg_temp.key(26),true,'membership-test-1')->>'outcome','saved','agreeing to today''s is saved');
select is(public.read_my_membership()->>'consent','given','and counts');
select pg_temp.as_user(2);

-- An age answer from an older rule: read one's own page, show less, and nothing else until it is confirmed again.
reset role;
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(2),'age-0','FR','local-synthetic');
set local role authenticated;
select is(pg_temp.page(),'PEOPLE_AGE_NEEDED','an old age answer: no page of anyone else');
select throws_ok($$select public.find_members('rosa')$$,'42501','PEOPLE_AGE_NEEDED','an old age answer: no search');
select is(public.read_member_profile(pg_temp.member(2))->>'isMe','true','an old age answer: the own page still opens');
select throws_ok($$select public.save_member_profile(pg_temp.key(30),1,'Rosalind Test','members')$$,'42501','PEOPLE_AGE_NEEDED','an old age answer: not shown to more people');
select throws_ok($$select public.confirm_member_age(pg_temp.key(31),true,'age-0','FR')$$,'PT409','PEOPLE_RULES_CHANGED','the older rule cannot be confirmed');
select throws_ok($$select public.confirm_member_age(pg_temp.key(31),false,'age-1','FR')$$,'42501','PEOPLE_AGE_NEEDED','a no is refused');
select matches(public.confirm_member_age(pg_temp.key(31),true,'age-1','DE')->>'confirmedAt','^2[0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9:]{8}[.][0-9]{6}Z$','a yes is saved, with its time in UTC');
select is(public.confirm_member_age(pg_temp.key(31),true,'age-1','DE')->>'replayed','true','the same key gives the first answer again');
select is(pg_temp.page(),'full member Rosa Test relation','and the pages open again');
select is((select array_agg(x->>'ruleVersion'||' '||(x->>'country')||' '||(x->>'dataRegion') order by n) from jsonb_array_elements(public.read_member_records()->'ageConfirmations') with ordinality y(x,n)),
 array['age-1 FR local-synthetic','age-0 FR local-synthetic','age-1 DE local-synthetic'],'the records name every answer, oldest first, and no refused one');

-- Closing.
select pg_temp.as_user(3);
select is(public.set_member_consent(pg_temp.key(39),false,'membership-test-1')->>'outcome','saved','one more takes their consent back');
select is(public.close_membership(pg_temp.key(40)),'{"version":1,"kind":"delete_account","deleteAccount":false,"replayed":false}','without it, a restaurant account closes its profile and stays');
select is(public.close_membership(pg_temp.key(40))->>'replayed','true','the same key gives the first answer again');
select throws_ok($$select public.close_membership(pg_temp.key(41))$$,'42501','PEOPLE_NOT_JOINED','there is nothing left to close');
select is(public.read_my_membership()->>'state','not_joined','it is no longer a member');
select throws_ok($$select public.join_terroir(pg_temp.key(42),'rory','Rory Test',true,'age-1','US',true,'membership-test-1')$$,'23505','PEOPLE_HANDLE_TAKEN','nobody gets the old handle, not even its owner');
insert into s_member select 33,(public.join_terroir(pg_temp.key(43),'rory_two','Rory Test',true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
select is((select j->'closedProfiles'->0->>'handle'||' '||jsonb_array_length(j->'consents')||' '||(j->'membership'->'profile'->>'handle') from public.read_member_records() j),'rory 3 rory_two','the records hold the closed profile and all three answers about consent');
reset role;
select isnt(pg_temp.member(33),pg_temp.member(3),'joining again makes a new public id');
select is((select handle||' '||coalesce(display_name,'no name') from public.member_profiles where member_id=pg_temp.member(3)),'rory no name','the closed profile keeps its handle and loses its name');
select is(member_internal.person(pg_temp.member(3)),'{"state":"former"}','and is named as a former member, without an id, also after the consent was taken back');
select is((select count(*)::integer from public.scope_grants g join public.actors a on a.id=g.actor_id where a.auth_user_id=pg_temp.account(3) and g.tenant_kind='personal' and g.revoked_at is null),1,'the cellar and its grant stay');
select is((select array_agg(kind order by kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id=pg_temp.account(3)),array['delete_account','join'],'the answers stored before closing are gone');
set local role authenticated;
select pg_temp.as_user(1);
select is(public.close_membership(pg_temp.key(50))->>'deleteAccount','true','a marked account is to be deleted');
select is(public.close_membership(pg_temp.key(51))->>'deleteAccount','true','and gets that answer again when the deletion did not happen');
select pg_temp.as_user(4);
select is(public.close_membership(pg_temp.key(52)),'{"version":1,"kind":"delete_account","deleteAccount":true,"replayed":false}','so does a marked account that never joined');
select pg_temp.as_user(7);
select public.pilot_setup_create_restaurant(pg_temp.key(53),'Synthetic Bistro','Bar',null);
reset role;
select is((select count(*)::integer from public.actors where auth_user_id=pg_temp.account(4)),0,'without making an actor for it');
delete from public.memberships where user_id=pg_temp.account(7);
insert into member_internal.accounts(account_id) values(pg_temp.account(6)),(pg_temp.account(7));
select is((select array_agg(concat_ws(' ',i,exists(select 1 from public.memberships m where m.user_id=pg_temp.account(i)),
  exists(select 1 from public.scope_grants g join public.actors a on a.id=g.actor_id where a.auth_user_id=pg_temp.account(i) and g.tenant_kind='business' and g.revoked_at is null))) from generate_series(6,7) i),
 array['6 t f','7 f t'],'two marked accounts, each with one kind of access to a restaurant');
select is(public.close_membership(pg_temp.key(54))->>'deleteAccount','false','an account with restaurant access stays, whatever its mark says: '||i) from generate_series(6,7) i,pg_temp.as_user(i);

-- The deletion failed, and the person joined again before the command was repeated. What was made in between goes too.
create function pg_temp.profile(i integer) returns text language sql as $$
 select string_agg(concat_ws(' ',p.handle,p.display_name,case when p.closed_at is null then 'open' else 'closed' end),', ' order by p.joined_at,p.handle)
 from public.member_profiles p join public.actors a on a.id=p.actor_id where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.come_back(i integer,k integer,handle text) returns void language sql as $$
 select pg_temp.as_user(i);select public.join_terroir(pg_temp.key(k),handle,'Test Again',true,'age-1','US',true,'membership-test-1') $$;
-- Joining skips a personal tenant that is archived, and its grant: one person has no other, and one has a newer, open one.
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-199-'||i||'@example.test',now(),now(),now() from generate_series(10,11) i;
insert into public.actors(auth_user_id) select pg_temp.account(i) from generate_series(10,11) i on conflict do nothing;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
insert into public.tenants(id,kind,name,created_at,archived_at) values(pg_temp.key(80),'personal','Archived','2026-01-01Z',now()),(pg_temp.key(81),'personal','Archived','2026-01-01Z',now()),
 (pg_temp.key(82),'personal','Open','2026-02-01Z',null);
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.key(80),pg_temp.actor(10)),(pg_temp.key(81),pg_temp.actor(11)),(pg_temp.key(82),pg_temp.actor(11));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
 select a,t,'personal','personal','owner',a from (values(pg_temp.actor(10),pg_temp.key(80)),(pg_temp.actor(11),pg_temp.key(81))) v(a,t);
create temporary table s_joined as select i,(public.join_terroir(pg_temp.key(80+i),'cellar_'||i,'Test',true,'age-1','US',true,'membership-test-1')->>'tenantId')::uuid tenant from generate_series(10,11) i,pg_temp.as_user(i);
select is((select array_agg(concat_ws(' ',t.name,t.archived_at is null,(select count(*) from public.personal_contexts p where p.owner_actor_id=pg_temp.actor(j.i)),
  (select count(*) from public.scope_grants g where g.tenant_id=t.id and g.actor_id=pg_temp.actor(j.i) and g.revoked_at is null and g.can_service and g.can_manage_collection)) order by j.i)
 from s_joined j join public.tenants t on t.id=j.tenant),array['My cellar t 2 1','Open t 2 1'],'an archived personal tenant is skipped: a new one is made, or the open one is used, with a grant');
select is((select array_agg(g.can_service or g.can_manage_collection) from public.scope_grants g where g.tenant_id in (pg_temp.key(80),pg_temp.key(81))),array[false,false],'and the grants on the archived ones gain nothing');
-- A login without the mark that lost its restaurant: only the profile goes.
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 values(pg_temp.account(9),'authenticated','authenticated','member-199-9@example.test',now(),now(),now());
delete from public.memberships where user_id=pg_temp.account(9);
select pg_temp.come_back(9,55,'rita');
select is(public.close_membership(pg_temp.key(56))->>'deleteAccount','false','an account without the mark stays, also without a restaurant');
set local role authenticated;
select pg_temp.come_back(1,60,'rosa_two');
select is(public.close_membership(pg_temp.key(51)),'{"version":1,"kind":"delete_account","deleteAccount":true,"replayed":false}','repeated: the account still goes');
select is(public.close_membership(pg_temp.key(51))->>'replayed','true','and the next repeat finds nothing more to do');
select pg_temp.as_user(3);
select is((select concat_ws(' ',j->>'deleteAccount',j->>'replayed') from public.close_membership(pg_temp.key(40)) j),'false true','an account that stays: a late repeat');
reset role;
select is(pg_temp.profile(1)||'; '||pg_temp.profile(3),'rosa closed, rosa_two closed; rory closed, rory_two Rory Test open','the new profile is closed only where the account goes');

-- An account that is deleted takes its open profile along; one that is only turned off does not.
-- Nobody finds or opens the profile of an actor that is turned off, also when it is open to everyone.
create function pg_temp.seen(k text) returns text language plpgsql as $$
declare id uuid:=pg_temp.member(2);
begin
 perform pg_temp.as_user(10);
 return case k when 'read' then public.read_member_profile(id)->>'detail' when 'visitor' then public.public_member_profile(id)->>'detail'
  when 'search' then case when 'rosalind'=any(pg_temp.found('rosalind')) then 'full' else 'PEOPLE_NOT_FOUND' end end;
exception when insufficient_privilege then return sqlerrm;end $$;
update public.member_profiles p set audience='everyone' where p.member_id=pg_temp.member(2);
select is(pg_temp.seen(k),'full','before it is turned off: '||k) from unnest(array['read','search','visitor']) k;
update public.actors a set disabled_at=now() where a.auth_user_id=pg_temp.account(2);
select is(pg_temp.profile(2),'rosalind Rosalind Test open','turned off');
select is(pg_temp.seen(k),'PEOPLE_NOT_FOUND','turned off, and still open to everyone: '||k) from unnest(array['read','search','visitor']) k;
select pg_temp.come_back(1,61,'rosa_three');
update public.member_profiles p set audience='everyone' where p.handle='rosa_three';
select is((select member_internal.profile_access(null,p.member_id) from public.member_profiles p where p.handle='rosa_three'),'full','everyone reads this page');
update auth.users set deleted_at=now() where id=pg_temp.account(1);
select is(pg_temp.profile(1),'rosa closed, rosa_two closed, rosa_three closed','deleted, and the row is kept');
select is((select member_internal.profile_access(null,p.member_id) from public.member_profiles p where p.handle='rosa_three' and p.audience='everyone'),null,'and nobody reads the page of a closed profile');
delete from auth.users where id=pg_temp.account(3);
select is((select p.display_name is null and p.closed_at is not null from public.member_profiles p where p.handle='rory_two'),true,'deleted for good');
update auth.users set deleted_at=now() where id=pg_temp.account(2);
select is(pg_temp.profile(2),'rosalind closed','turned off first, and deleted after that');
select is((select count(*)::integer from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('confirm_member_age','save_member_profile','set_member_consent','close_membership')
 and p.prosrc ~ 'member_internal[.](lock_account|writer_profile)[(][)]'),4,'every command holds the account');
select is((select p.prosrc ~ 'perform member_internal[.]lock_account[(][)];.* public[.]actors .* for share;.*reader_profile' from pg_proc p where p.oid='member_internal.writer_profile()'::regprocedure),true,'and its actor, and reads the profile after that');
select is((select p.prosrc ~ 'public[.]actors [^;]* for share;\s*a:=setup_internal[.]caller_actor' from pg_proc p where p.oid='public.close_membership(uuid)'::regprocedure),true,'so does closing, which asks who is signed in after that');
-- Auth deletes accounts with its own role, which has no right on these tables.
select is((select array_agg(p.proname order by p.proname) from pg_proc p where p.oid in ('member_internal.end_with_account()'::regprocedure,'setup_internal.disable_actor_with_account()'::regprocedure) and p.prosecdef),
 array['disable_actor_with_account','end_with_account']::name[],'the two triggers run with their owner''s rights');
-- The down file deletes the answers that these commands stored. 0199's looks for profiles only, and closing also answers
-- somebody who never joined.
create function pg_temp.answers() returns text[] language sql as $$ select array_agg(distinct concat(r.kind,case when p.actor_id is null then ' without a profile' end))
 from member_internal.requests r join public.actors a on a.id=r.actor_id and a.auth_user_id::text like 'f1991000-%' left join public.member_profiles p on p.actor_id=a.id $$;
select pg_temp.as_user(10);
select public.confirm_member_age(pg_temp.key(92),true,'age-1','US'),public.set_member_consent(pg_temp.key(93),true,'membership-test-1'),public.save_member_profile(pg_temp.key(94),1,'Test','members');
select is(pg_temp.answers(),array['confirm_age','delete_account','delete_account without a profile','join','save_profile','set_consent'],'an answer of every kind is there, one of somebody without a profile');
delete from member_internal.requests where kind in ('confirm_age','save_profile','set_consent','delete_account');
select is(pg_temp.answers(),array['join'],'after the down file only joining has answers, each of somebody with a profile');
-- A search gives 20 people at most.
insert into auth.users(id,aud,role,email,created_at,updated_at) select pg_temp.account(100+i),'authenticated','authenticated','many-200-'||i||'@example.test',now(),now() from generate_series(1,21) i;
set local role authenticated;
select pg_temp.as_user(100+i),public.join_terroir(pg_temp.key(100+i),'many_'||(100+i),'Many',true,'age-1','US',true,'membership-test-1') from generate_series(1,21) i;
select public.save_member_profile(pg_temp.key(200+i),1,'Many','members') from generate_series(1,21) i,pg_temp.as_user(100+i);
select is(cardinality(pg_temp.found('many_')),20,'21 match, 20 are shown') from pg_temp.as_user(101);
select * from finish();
