-- 0199: joining, with a profile, an age confirmation and a consent. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Two joins at once need two sessions: not here.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- Accounts: 1 member, 2 restaurant owner who joins, 5 member whose first tries are refused, 6 restaurant account with two
-- personal tenants, 7 turned off.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f1981000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1982000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create function pg_temp.sign_up(i integer,meta jsonb) returns void language sql as $$
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,created_at,updated_at)
 values(pg_temp.account(i),'authenticated','authenticated','member-198-'||i||'@example.test','{}',meta,now(),now(),now()) $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select id from public.actors where auth_user_id=pg_temp.account(i) $$;
create function pg_temp.member(i integer) returns uuid language sql as $$ select member_id from public.member_profiles where actor_id=pg_temp.actor(i) $$;
create function pg_temp.join(k integer,handle text,name text default 'Ada Test',old boolean default true,age text default 'age-1',
 country text default 'US',agreed boolean default true,terms text default 'membership-test-1') returns jsonb language sql as $$
 select public.join_terroir(pg_temp.key(k),handle,name,old,age,country,agreed,terms) $$;

-- Who may call what.
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('join_terroir','read_my_membership') and has_function_privilege(r,p.oid,'execute')),
 array['join_terroir authenticated','read_my_membership authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where has_schema_privilege(r,'member_internal','usage')
 or exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))
 or exists(select 1 from pg_class c where (c.relnamespace='member_internal'::regnamespace or c.relname in ('member_profiles','age_confirmations','member_consents'))
  and c.relkind='r' and (has_table_privilege(r,c.oid,'select,insert,update,delete,truncate') or not c.relrowsecurity))
 or exists(select 1 from unnest(array['age_confirmations','member_consents']) t where has_sequence_privilege(r,'public.'||t||'_id_seq','usage,select,update'))),0,
 'no API role reaches a table, a sequence or a private helper');

-- Sign-up: 0198 proves it.
insert into member_internal.accounts(account_id) values(pg_temp.account(1)),(pg_temp.account(5));
select pg_temp.sign_up(i,'{}') from unnest(array[1,2,5,6,7]) i;
set local role authenticated;
select pg_temp.as_user(2);
select isnt(public.pilot_setup_create_restaurant(pg_temp.key(2),'South','Bar',null)->>'businessId',null,'a restaurant account has its restaurant');
reset role;

-- Not joined.
set local role authenticated;
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select pg_temp.join(10,'ada')$$,'42501','SETUP_AUTH_REQUIRED','nobody joins signed out');
select throws_ok($$select public.read_my_membership()$$,'42501','SETUP_AUTH_REQUIRED','and nobody has a membership signed out');
select pg_temp.as_user(1);
select is(public.read_my_membership(),jsonb_build_object('version',1,'view','me','state','not_joined','accountId',pg_temp.account(1),'marked',true),'a marked account that has not joined');

-- Whether this transaction holds an advisory lock, by the text and the seed of its key.
create function pg_temp.holds(p text,seed integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and l.objsubid=1
  and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended(p,seed)) $$;

-- Joining.
select is(pg_temp.holds('pilot_setup:'||pg_temp.account(1),175),false,'reading takes no lock');
create temporary table s_first as select pg_temp.join(11,'ada') answer;
select is(pg_temp.holds('pilot_setup:'||pg_temp.account(1),175),true,'joining holds the account, so two joins by one person follow each other');
select is(pg_temp.join(11,'ada'),(select answer||'{"replayed":true}' from s_first),'the same key gives the first answer again');
select throws_ok($$select pg_temp.join(11,'ada_two')$$,'23505','PEOPLE_KEY_CONFLICT','the same key with another form is refused');
select is(pg_temp.join(12,'ada_two','Other Name'),(select answer||'{"outcome":"already_joined"}' from s_first),'a second join with a new key changes nothing');
select is(public.read_my_membership(),(select jsonb_build_object('version',1,'view','me','state','joined','accountId',pg_temp.account(1),'marked',true,'tenantId',answer->'tenantId',
 'profile',answer->'profile','ageConfirmed',true,'consent','given') from s_first),'the membership of somebody who joined');
reset role;
select is((select answer from s_first),(select jsonb_build_object('version',1,'kind','join','outcome','joined','replayed',false,'tenantId',p.personal_tenant_id,'profile',
 jsonb_build_object('memberId',p.member_id,'handle','ada','displayName','Ada Test','audience','followers','profileVersion',1)) from public.member_profiles p where p.actor_id=pg_temp.actor(1)),'the first answer, whole');
select throws_ok(format('select member_internal.replay(%L,%L,%L,%L,%L)','PEOPLE',pg_temp.actor(1),'set_consent',pg_temp.key(11),jsonb_build_array('ada','Ada Test',true,'age-1','US',true,'membership-test-1')),'23505','PEOPLE_KEY_CONFLICT','a key is for one command, also when all the rest is the same');
select is((select count(*)||' '||min(x.name)||' '||min(x.id::text) from public.personal_contexts p join public.tenants x on x.id=p.id where p.owner_actor_id=pg_temp.actor(1)),
 '1 My cellar '||(select answer->>'tenantId' from s_first),'one actor with one personal tenant');
select is((select jsonb_agg(to_jsonb(g)-array['id','actor_id','tenant_id','granted_at','granted_by_actor_id']) from public.scope_grants g where g.actor_id=pg_temp.actor(1)),
 (select jsonb_build_array(jsonb_object_agg(attname,case when attname in ('can_service','can_manage_collection') then 'true'::jsonb when atttypid='boolean'::regtype then 'false'
  when attname in ('tenant_kind','scope_kind') then '"personal"' when attname='role_label' then '"owner"' else 'null' end))
  from pg_attribute where attrelid='public.scope_grants'::regclass and attnum>0 and not attisdropped and attname not in ('id','actor_id','tenant_id','granted_at','granted_by_actor_id')),
 'one grant, with service and collection rights and no other');
select is((select handle||' '||display_name||' '||audience||' '||version from public.member_profiles where actor_id=pg_temp.actor(1)),'ada Ada Test followers 1','a new profile is for followers');
select is((select array_agg(rule_version||' '||country||' '||data_region) from public.age_confirmations where member_id=pg_temp.member(1)),array['age-1 US local-synthetic'],'one age row');
select is((select array_agg(purpose||' '||version||' '||agreed||' '||data_region) from public.member_consents where member_id=pg_temp.member(1)),array['membership membership-test-1 true local-synthetic'],'one consent row');
select isnt(pg_temp.member(1),pg_temp.actor(1),'the public id is not the actor id');
select is(member_internal.standing(pg_temp.member(1))::text,'(t,t,t,f)','ready: joined, age confirmed, consent given');

-- Refusals, each leaving nothing.
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.join(20,'bea','Bea',false)$$,'42501','PEOPLE_AGE_NEEDED','not old enough');
select throws_ok($$select pg_temp.join(20,'bea','Bea',true,'age-1','US',false)$$,'42501','PEOPLE_CONSENT_NEEDED','not agreed');
select throws_ok($$select pg_temp.join(20,'bea','Bea',true,'age-0')$$,'PT409','PEOPLE_RULES_CHANGED','an older age rule');
select throws_ok($$select pg_temp.join(20,'bea','Bea',true,'age-1','US',true,'membership-0')$$,'PT409','PEOPLE_RULES_CHANGED','older terms');
select throws_ok(format('select pg_temp.join(20,%L)',h),'22023','PEOPLE_HANDLE_RESERVED','reserved: '||h) from unnest(array['admin','terroir_fan','former_member']) h;
select throws_ok($$select pg_temp.join(20,'ada')$$,'23505','PEOPLE_HANDLE_TAKEN','a handle somebody has');
select throws_ok(format('select pg_temp.join(20,%L)',h),'22023','PEOPLE_REQUEST_INVALID','not a handle: '||coalesce(replace(h,chr(10),'(line break)'),'none'))
 from unnest(array[null,'','ab','Bea','1bea','bea_','be__a','béa','bea ','bea'||chr(10),repeat('a',31)]) h;
select throws_ok(format('select pg_temp.join(20,%L,%L)','bea',n),'22023','PEOPLE_REQUEST_INVALID','not a name: '||l) from (values
 (null,'missing'),('','empty'),(' Bea','leading space'),('Bea'||chr(160),'no-break space at the end'),('***','no letter'),('Bea'||chr(8203)||'n','zero-width space'),
 ('Bea'||chr(8238)||'n','turned round'),('Bea'||chr(65529)||'n','note mark'),('Bea'||chr(65531)||'n','end of a note'),('Bea'||chr(10)||'n','line break'),('@bea','fakes a handle'),(chr(65312)||'bea','wide at sign'),('Terroir help','our name'),
 (chr(65332)||'erroir','our name in wide letters'),(chr(117993)||'erroir Support','our name in outlined letters'),(chr(117979)||'ormer member','our label in outlined letters'),('Former  Member','our label'),('Name'||chr(8205)||' hidden','our other label'),(repeat(chr(127863),60)||'a','61 characters'),
 (chr(8204)||' Terroir Support','joiner and space before our name'),('Former member '||chr(8205),'joiner after our label'),('Former'||chr(847)||' member','mark inside our label'),
 ('T'||chr(847)||'erroir Support','mark inside our name'),('Name hidden'||chr(65039),'mark after our label'),('Name '||chr(6155)||' hidden','mark between two spaces'),
 (chr(917760)||'Terroir','mark outside the first plane'),('Terr'||chr(6069)||'oir','vowel that shows nothing')) v(n,l);
select throws_ok(format('select pg_temp.join(20,%L,%L,true,%L,%L)','bea','Bea','age-1',c),'22023','PEOPLE_REQUEST_INVALID','not a country: '||c) from unnest(array['us','USA','']) c;
select throws_ok(format('select public.join_terroir(%s,%L,%L,%s,%s,%s,%s,%s)',a[1],'bea','Bea',a[2],a[3],a[4],a[5],a[6]),'22023','PEOPLE_REQUEST_INVALID','a missing answer: '||i)
 from generate_series(1,6) i cross join lateral (select array_agg(case when o=i then 'null' else v end order by o) a
  from unnest(array['pg_temp.key(20)','true','''age-1''','''US''','true','''membership-test-1''']) with ordinality x(v,o)) y;
reset role;
select is(pg_temp.actor(5),null,'no refusal left an actor');
set local role authenticated;
select is(pg_temp.join(20,'bea',repeat(chr(127863),58)||'é1')->>'outcome','joined','the key of a refused join still works, with a name of full length');
reset role;
select ok(member_internal.name_ok(n),'a name: '||n) from unnest(array['李',chr(117974)||' 1','Zoë','O''Neil-Ruiz','أمل','7','क्षितिज']) n;

-- A restaurant account joins without the mark and keeps its restaurant.
set local role authenticated;
select pg_temp.as_user(2);
select is(pg_temp.join(30,'cyn')->>'outcome','joined','a restaurant account joins');
select is((select j->>'state'||' '||(j->>'marked')||' '||(j->>'ageConfirmed')||' '||(j->>'consent') from public.read_my_membership() j),'joined false true given','it is not marked');
reset role;
select is((select count(*)::integer from public.scope_grants where actor_id=pg_temp.actor(2) and tenant_kind='business' and revoked_at is null),1,'and it still owns its restaurant');

-- An actor with personal tenants keeps the oldest and its grant; a revoked grant is followed by a new one.
insert into public.actors(auth_user_id) values(pg_temp.account(6)),(pg_temp.account(7));
insert into public.tenants(id,kind,name,created_at) values(pg_temp.key(61),'personal','Old cellar','2026-01-01Z'),(pg_temp.key(62),'personal','New cellar','2026-02-01Z');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.key(61),pg_temp.actor(6)),(pg_temp.key(62),pg_temp.actor(6));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id) values(pg_temp.actor(6),pg_temp.key(61),'personal','personal','owner',pg_temp.actor(6));
update public.actors set disabled_at=now() where auth_user_id=pg_temp.account(7);
set local role authenticated;
select pg_temp.as_user(6);
select is(pg_temp.join(60,'dia')->>'tenantId',pg_temp.key(61)::text,'the oldest personal tenant is used');
select pg_temp.as_user(7);
select throws_ok($$select pg_temp.join(70,'edi')$$,'42501','SETUP_ACTOR_DISABLED','an account that is turned off cannot join');
select throws_ok($$select public.read_my_membership()$$,'42501','SETUP_ACTOR_DISABLED','and has no membership to read');
reset role;
select is((select array_agg(can_service and can_manage_collection) from public.scope_grants where actor_id=pg_temp.actor(6)),array[true],'its one grant gained the two rights');
update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where actor_id=pg_temp.actor(6);
select is(member_internal.personal_scope(pg_temp.actor(6)),pg_temp.key(61),'the same tenant again');
select is((select count(*)::integer from public.scope_grants where actor_id=pg_temp.actor(6) and revoked_at is null and can_service and can_manage_collection),1,'with a new grant');

-- Append-only, and standing after a "no" and after the account goes.
select throws_ok(q,'23514','MEMBER_HISTORY_IMMUTABLE',q) from unnest(array['update public.age_confirmations set country=''FR''','delete from public.age_confirmations',
 'update public.member_consents set agreed=false','delete from public.member_consents']) q;
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(1),'membership','membership-0',true,'local-synthetic');
select is(member_internal.standing(pg_temp.member(1))::text,'(t,t,f,f)','an old version is not given and not withdrawn');
select pg_temp.as_user(1);
set local role authenticated;
select is(public.read_my_membership()->>'consent','outdated','the person reads that their consent is outdated');
reset role;
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(1),'membership','membership-0',false,'local-synthetic');
select is(member_internal.standing(pg_temp.member(1))::text,'(t,t,f,t)','a no is withdrawn, whatever its version');
set local role authenticated;
select is(public.read_my_membership()->>'consent','withdrawn','and then that it is withdrawn');
reset role;
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(5),'age-0','US','local-synthetic');
select is(member_internal.standing(pg_temp.member(5))::text,'(t,f,t,f)','an older age rule does not count');
select is(public.read_my_membership()->>'ageConfirmed','false','and the person reads that') from pg_temp.as_user(5);
create temporary table s_closed as select pg_temp.member(5) id;
update public.member_profiles set closed_at=clock_timestamp(),display_name=null where actor_id=pg_temp.actor(5);
select is((member_internal.standing((select id from s_closed))).joined,false,'a closed profile is no longer a member');
set local role authenticated;
select pg_temp.as_user(5);
select is(public.read_my_membership()->>'state','not_joined','nor has its account joined');
select throws_ok($$select pg_temp.join(21,'bea')$$,'23505','PEOPLE_HANDLE_TAKEN','nobody gets the handle back');
select is(pg_temp.join(21,'bea_two')->>'outcome','joined','the account can join again');
reset role;
select is((select count(*)||' '||count(distinct member_id)||' '||count(distinct personal_tenant_id) from public.member_profiles where actor_id=pg_temp.actor(5)),'2 2 1','with a new member id and the same cellar');
create temporary table s_member as select pg_temp.member(1) id;
update auth.users set raw_app_meta_data='{}',deleted_at=now() where id=pg_temp.account(1);
select is((member_internal.standing((select id from s_member))).joined,false,'a deleted account is no longer a member');
select is(member_internal.standing(pg_temp.key(99))::text,'(f,f,f,f)','nor is an unknown id');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.member_profiles) then raise exception using errcode='55000',message='MEMBER_PROFILES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_PROFILES_DOWN_REQUIRES_NO_ROWS','the down file refuses');
select * from finish();
