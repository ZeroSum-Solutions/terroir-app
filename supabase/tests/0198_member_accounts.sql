-- 0198: sign-up without a restaurant, and no restaurant for such an account. Run as postgres; rollback-only, synthetic rows
-- only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- Accounts: 1 and 5 announced, 2 restaurant owner, 3 named restaurant, 4 announced and never made.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f1981000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1982000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create function pg_temp.sign_up(i integer,meta jsonb,app jsonb default '{"provider":"email","providers":["email"]}') returns void language sql as $$
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,created_at,updated_at)
 values(pg_temp.account(i),'authenticated','authenticated','member-198-'||i||'@example.test',app,meta,now(),now(),now()) $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select id from public.actors where auth_user_id=pg_temp.account(i) $$;
create temporary table s_ids(name text primary key,id uuid);
grant all on s_ids to authenticated,service_role;

-- Who may call what.
select is((select array_agg(r) from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.open_member_signup(uuid)','execute')),
 array['service_role'],'only the server announces an account');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where has_schema_privilege(r,'member_internal','usage')
 or exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))
 or exists(select 1 from pg_class c where c.relnamespace='member_internal'::regnamespace
  and c.relkind='r' and (has_table_privilege(r,c.oid,'select,insert,update,delete,truncate') or not c.relrowsecurity))),0,'no API role reaches the table or a private helper');

-- Sign-up.
set local role service_role;
select lives_ok($$select public.open_member_signup(pg_temp.account(i)) from unnest(array[1,1,4,5]) i$$,'the server announces accounts, and twice is once');
select throws_ok($$select public.open_member_signup(null)$$,'22023','PEOPLE_REQUEST_INVALID','a missing id is refused');
reset role;
select pg_temp.sign_up(1,'{"restaurant_name":"Should not exist"}','{"provider":"email","providers":["email"],"terroir_member":true}'),pg_temp.sign_up(5,'{}'),pg_temp.sign_up(2,'{}'),
 pg_temp.sign_up(3,'{"restaurant_name":"  North Wine Bar  "}');
select is((select count(*)::integer from public.memberships where user_id in (pg_temp.account(1),pg_temp.account(5)))
 +(select count(*)::integer from public.restaurants where name='Should not exist'),0,'an announced account gets no restaurant and no membership');
select is((select array_agg(r.name||'/'||m.role||'/'||(select count(*)>0 from public.reason_codes c where c.restaurant_id=r.id) order by r.name) from public.memberships m
 join public.restaurants r on r.id=m.restaurant_id where m.user_id in (pg_temp.account(2),pg_temp.account(3))),
 array['My Restaurant/owner/true','North Wine Bar/owner/true'],'every other account gets its restaurant, owner role and reason codes as before');
set local role service_role;
select throws_ok($$select public.open_member_signup(pg_temp.account(2))$$,'23505','MEMBER_ACCOUNT_EXISTS','a restaurant account cannot become a member account');
reset role;

-- No restaurant for a marked account, on either path.
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),'North','Bar',null)$$,'42501','SETUP_DENIED','a member account cannot create a restaurant');
select pg_temp.as_user(2);
insert into s_ids select 'business',(public.pilot_setup_create_restaurant(pg_temp.key(2),'South','Bar',null)->>'businessId')::uuid;
select ok((select id from s_ids where name='business') is not null,'a restaurant account still can');
select throws_ok($$select public.pilot_team_set_access((select id from s_ids where name='business'),null,'member-198-1@example.test','owner')$$,
 '22023','TEAM_ACCOUNT_UNAVAILABLE','an owner cannot give a member account access');
insert into s_ids select 'venue',(j->'venues'->0->>'venueId')::uuid from public.pilot_team_list((select id from s_ids where name='business')) j;
select throws_ok($$select public.pilot_team_set_access((select id from s_ids where name='business'),(select id from s_ids where name='venue'),'member-198-1@example.test','server')$$,
 '22023','TEAM_ACCOUNT_UNAVAILABLE','nor a role in one venue');
select is(public.pilot_team_set_access((select id from s_ids where name='business'),null,'member-198-3@example.test','owner')->>'outcome','granted','an owner still can give it to a restaurant account');
reset role;
select is(pg_temp.actor(1),null,'the refused calls left no actor behind');
select pg_temp.as_user(1);
select throws_ok('select setup_internal.serialize_caller()','42501','SETUP_DENIED','the refusal comes at the first step of an owner''s command, before the grant gate');
select throws_ok($$insert into public.memberships(user_id,restaurant_id,role) select pg_temp.account(1),restaurant_id,'staff' from public.memberships where user_id=pg_temp.account(2)$$,
 '22023','TEAM_ACCOUNT_UNAVAILABLE','nobody adds a member account to a restaurant in the older table');
select throws_ok($$update public.memberships set user_id=pg_temp.account(1) where user_id=pg_temp.account(2)$$,'22023','TEAM_ACCOUNT_UNAVAILABLE','or moves a place in it to one');
insert into s_ids select 'restaurant',restaurant_id from public.memberships where user_id=pg_temp.account(2);
set local role service_role;
select throws_ok($$insert into public.memberships(user_id,restaurant_id,role) values(pg_temp.account(1),(select id from s_ids where name='restaurant'),'staff')$$,
 '22023','TEAM_ACCOUNT_UNAVAILABLE','nor does the server, which accepts an invite like this');
reset role;

-- Auth empties app_metadata when it soft-deletes an account, and an account can be restored.
select is((select raw_app_meta_data->>'terroir_member' from auth.users where id=pg_temp.account(1)),'true','the account carries the app''s copy of the mark');
update auth.users set raw_app_meta_data='{}',deleted_at=now() where id=pg_temp.account(1);
select throws_ok($$select public.open_member_signup(pg_temp.account(1))$$,'23505','MEMBER_ACCOUNT_EXISTS','an account that was made is not announced again, also not while it is deleted');
update auth.users set deleted_at=null where id=pg_temp.account(1);
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(3),'North','Bar',null)$$,'42501','SETUP_DENIED','a restored member account is still a member account');
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(3),'North','Bar',null)$$,'42501','SETUP_AUTH_REQUIRED','signed out is still signed out');
reset role;
-- The last line of defence, for a path that does not start with an owner's command.
insert into public.actors(auth_user_id) values(pg_temp.account(1));
select throws_ok($$insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
 values(pg_temp.actor(1),(select id from s_ids where name='business'),'business','business_all','owner',pg_temp.actor(2))$$,'22023','TEAM_ACCOUNT_UNAVAILABLE','no business grant is written for it on any path');
select throws_ok($$insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_service,granted_by_actor_id)
 values(pg_temp.actor(1),(select id from s_ids where name='business'),'business','venue',(select id from s_ids where name='venue'),'staff',true,true,pg_temp.actor(2))$$,
 '22023','TEAM_ACCOUNT_UNAVAILABLE','and no venue grant');
insert into public.tenants(id,kind,name) values(pg_temp.key(9),'personal','My cellar');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.key(9),pg_temp.actor(1));
select lives_ok($$insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id)
 values(pg_temp.actor(1),pg_temp.key(9),'personal','personal','owner',pg_temp.actor(1))$$,'its own cellar is no restaurant: a personal grant is written, as joining does');

-- The down file's own guard, word for word: schema-consumer-migrations.test.ts compares them.
select throws_ok($down$do $$begin
 if exists(select 1 from member_internal.accounts) then raise exception using errcode='55000',message='MEMBER_ACCOUNTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_ACCOUNTS_DOWN_REQUIRES_NO_ROWS','the down migration refuses while an account is announced');
select * from finish();
