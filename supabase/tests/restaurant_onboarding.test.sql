-- 0175 restaurant onboarding. Run as postgres against the bootstrapped candidate; rollback-only.
-- Synthetic accounts only. Single-session behaviour: refusals, the one-business cap, request-key replay, the role map,
-- last owner, other business, and that an added wine is receivable at once. Concurrent double submits and a real
-- double-click race are in the live suite (src/adapters/pilot/setup/onboarding-live.test.ts).
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f1751000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1752000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text,true) $$;

-- 1 owner, 2 staff, 3 disabled, 4 second owner, 5 no actor, 6 owner of another business, 7 deleted account,
-- 8 an address that was never confirmed.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,deleted_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','setup-'||i||'@example.test','{}','{"restaurant_name":"Synthetic legacy"}',now(),now(),
 case when i=7 then now() end,case when i<>8 then now() end
from generate_series(1,8) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.user_id(3),now());

create temporary table s_ids(name text primary key,id uuid not null);
grant all on s_ids to authenticated;

set local role authenticated;

-- Not signed in.
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),'North','Bar',null)$$,'42501','SETUP_AUTH_REQUIRED','no session is refused');

-- A disabled actor is refused and stays disabled.
select pg_temp.as_user(3);
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(3),'Disabled','Bar',null)$$,'42501','SETUP_ACTOR_DISABLED','a disabled account cannot create a restaurant');
select is(public.pilot_setup_status()->>'actor','disabled','status reports a disabled account');

-- Status for an account with no actor, without creating one.
select pg_temp.as_user(1);
select is(public.pilot_setup_status(),'{"version":1,"actor":"none","owned":[],"otherAccess":false}'::jsonb,'status of a new account');

-- Invalid input.
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),' North','Bar',null)$$,'22023','SETUP_REQUEST_INVALID','an untrimmed name is refused');
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),'North','Bar','["Cellar","cellar"]')$$,'22023','SETUP_REQUEST_INVALID','repeated places are refused');
select throws_ok($$select public.pilot_setup_create_restaurant(null,'North','Bar',null)$$,'22023','SETUP_REQUEST_INVALID','a missing key is refused');
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),null,'Bar',null)$$,'22023','SETUP_REQUEST_INVALID','a missing name is refused');

-- Create: actor made, business, venue, root and rooms, one owner grant.
insert into s_ids select 'create',(public.pilot_setup_create_restaurant(pg_temp.key(1),'North Wine Bar','Main room','["Cellar","Back bar"]')->>'businessId')::uuid;
reset role;
select is((select count(*)::integer from public.actors where auth_user_id=pg_temp.user_id(1)),1,'the creating account now has one actor');
insert into s_ids select 'actor1',id from public.actors where auth_user_id=pg_temp.user_id(1);
insert into s_ids select 'venue1',id from public.venues where business_id=(select id from s_ids where name='create');
select is((select count(*)::integer from public.scope_grants where tenant_id=(select id from s_ids where name='create') and revoked_at is null
 and scope_kind='business_all' and role_label='owner' and actor_id=(select id from s_ids where name='actor1')
 and can_receive and can_count and can_service and can_correct and enter_cost and view_cost and can_manage_places and can_place_sealed and can_reconcile_pos and not can_manage_collection),1,
 'the creator holds one owner grant with the working capabilities');
select is((select array_agg(name order by name) from public.custody_locations where venue_id=(select id from s_ids where name='venue1')),
 array['Back bar','Cellar','Venue stock'],'the venue has its root and both rooms');
set local role authenticated;
select pg_temp.as_user(1);

-- Replay and conflict.
select is((public.pilot_setup_create_restaurant(pg_temp.key(1),'North Wine Bar','Main room','["Cellar","Back bar"]')->>'replayed')::boolean,true,'the same request replays');
select is(public.pilot_setup_create_restaurant(pg_temp.key(1),'North Wine Bar','Main room','["Cellar","Back bar"]')->>'businessId',
 (select id::text from s_ids where name='create'),'the replay names the same business');
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(1),'Other','Main room',null)$$,'23505','SETUP_KEY_CONFLICT','a reused key with another request is refused');
select throws_ok($$select public.pilot_setup_create_restaurant(pg_temp.key(2),'Second','Main room',null)$$,'23505','SETUP_ALREADY_OWNS','one business per owner');
select is(jsonb_array_length(public.pilot_setup_status()->'owned'),1,'status lists one owned business');
select is(public.pilot_setup_status()#>>'{owned,0,venues,0,places}','["Back bar", "Cellar"]','status lists the rooms');

-- Venues.
select throws_ok(format($$select public.pilot_setup_add_venue(pg_temp.key(3),%L,'main ROOM',null)$$,(select id from s_ids where name='create')),'23505','SETUP_VENUE_NAME_TAKEN','a venue name is unique without case');
insert into s_ids select 'venue2',(public.pilot_setup_add_venue(pg_temp.key(3),(select id from s_ids where name='create'),'Terrace','["Fridge"]')->>'venueId')::uuid;
select is((public.pilot_setup_add_venue(pg_temp.key(3),(select id from s_ids where name='create'),'Terrace','["Fridge"]')->>'replayed')::boolean,true,'adding a venue replays');
select is(public.pilot_setup_update_venue((select id from s_ids where name='create'),(select id from s_ids where name='venue2'),'Garden terrace',null)->>'venueName','Garden terrace','an owner renames a venue');
select throws_ok(format($$select public.pilot_setup_update_venue(%L,%L,'Main room',null)$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue2')),'23505','SETUP_VENUE_NAME_TAKEN','a rename cannot take another venue name');

-- At most 20 open venues; the 21st is refused with its own code.
reset role;
insert into public.venues(business_id,name) select (select id from s_ids where name='create'),'Filler '||n from generate_series(1,18) n;
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok(format($$select public.pilot_setup_add_venue(pg_temp.key(11),%L,'Annex',null)$$,(select id from s_ids where name='create')),'54000','SETUP_VENUE_LIMIT','a 21st venue is refused');
reset role;
update public.venues set archived_at=now() where business_id=(select id from s_ids where name='create') and name='Filler 1';
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok(format($$select public.pilot_setup_add_venue(pg_temp.key(11),%L,'Annex',null)$$,(select id from s_ids where name='create')),'an archived venue frees a place');
-- Renames and wine adds of one business are serialized on its tenant row (the race itself is in the live suite).
reset role;
select ok(pg_get_functiondef('public.pilot_setup_update_venue(uuid,uuid,text,jsonb)'::regprocedure) ~ 'from public\.tenants t where t\.id=p_business_id for no key update',
 'a rename locks the business before it checks the name');
select ok(pg_get_functiondef('public.pilot_setup_add_wines(uuid,uuid,uuid,jsonb)'::regprocedure) ~ 'from public\.tenants t where t\.id=p_business_id for no key update',
 'adding wines locks the business');
set local role authenticated;
select pg_temp.as_user(1);

-- Wines.
select throws_ok(format($$select public.pilot_setup_add_wines(pg_temp.key(4),%L,%L,'[{"producer":"Clos Test","wine":"Rouge","vintageKind":"year","volumeMl":750}]')$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','SETUP_REQUEST_INVALID','a year needs its vintage');
select throws_ok(format($$select public.pilot_setup_add_wines(pg_temp.key(4),%L,%L,'[{"producer":"Clos Test","wine":"Rouge","vintageKind":"non_vintage","volumeMl":750,"price":9}]')$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','SETUP_REQUEST_INVALID','an unknown field is refused');
select throws_ok(format($$select public.pilot_setup_add_wines(pg_temp.key(4),%L,%L,(select jsonb_agg('{"producer":"P","wine":"W","vintageKind":"unknown","volumeMl":750}'::jsonb) from generate_series(1,201)))$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','SETUP_REQUEST_INVALID','more than 200 wines is refused');
create temporary table s_wines as select public.pilot_setup_add_wines(pg_temp.key(4),(select id from s_ids where name='create'),(select id from s_ids where name='venue1'),
 '[{"producer":"Clos Test","wine":"Rouge","vintageKind":"year","vintageYear":2019,"volumeMl":750},
   {"producer":"clos  test","wine":"ROUGE","vintageKind":"year","vintageYear":2019,"volumeMl":1500},
   {"producer":"Clos Test","wine":"Blanc","vintageKind":"non_vintage","volumeMl":750},
   {"producer":"Clos Test","wine":"Rouge","vintageKind":"year","vintageYear":2019,"volumeMl":750}]') r;
select is((select (r->>'added')::integer from s_wines),3,'three wines are added');
select is((select (r->>'alreadyListed')::integer from s_wines),1,'a repeated line is already listed');
select is((select r#>>'{wines,3,outcome}' from s_wines),'already_listed','the repeated line says so');
select is((select r#>>'{wines,0,packageId}' from s_wines),(select r#>>'{wines,3,packageId}' from s_wines),'a repeated line names the same bottle');
select is((public.pilot_setup_add_wines(pg_temp.key(4),(select id from s_ids where name='create'),(select id from s_ids where name='venue1'),
 '[{"producer":"Clos Test","wine":"Rouge","vintageKind":"year","vintageYear":2019,"volumeMl":750},
   {"producer":"clos  test","wine":"ROUGE","vintageKind":"year","vintageYear":2019,"volumeMl":1500},
   {"producer":"Clos Test","wine":"Blanc","vintageKind":"non_vintage","volumeMl":750},
   {"producer":"Clos Test","wine":"Rouge","vintageKind":"year","vintageYear":2019,"volumeMl":750}]')->>'replayed')::boolean,true,'adding wines replays');
reset role;
select is((select count(distinct p.producer_id)::integer from public.pilot_wines p join public.pilot_releases r on r.wine_id=p.id join public.pilot_packages k on k.release_id=r.id
 where k.id in (select (w->>'packageId')::uuid from s_wines,jsonb_array_elements(r->'wines') w)),1,'one producer row, matched without case or spacing');
select is((select count(distinct r.wine_id)::integer from public.pilot_releases r join public.pilot_packages k on k.release_id=r.id
 where k.id in (select (w->>'packageId')::uuid from s_wines,jsonb_array_elements(r->'wines') w)),2,'two wine rows');
set local role authenticated;
select pg_temp.as_user(1);
select is((select v->>'listedWines' from jsonb_array_elements(public.pilot_setup_status()#>'{owned,0,venues}') v where v->>'venueId'=(select id::text from s_ids where name='venue1')),'3','status counts listed wines');
-- The receiving lookup accepts the new bottle at once.
select ok(exists(select 1 from public.pilot_catalog_approvals a where a.id=(select (r#>>'{wines,0,approvalId}')::uuid from s_wines)
 and a.venue_id=(select id from s_ids where name='venue1') and a.withdrawn_at is null and a.effective_from<=current_date),'the approval is active today and visible to the owner');

-- An approval that has ended is not on the list: adding the wine again replaces it and says so.
reset role;
update public.pilot_catalog_approvals set effective_from=current_date-10,effective_to=current_date-1 where id=(select (r#>>'{wines,2,approvalId}')::uuid from s_wines);
set local role authenticated;
select pg_temp.as_user(1);
create temporary table s_relist as select public.pilot_setup_add_wines(pg_temp.key(10),(select id from s_ids where name='create'),(select id from s_ids where name='venue1'),
 '[{"producer":"Clos Test","wine":"Blanc","vintageKind":"non_vintage","volumeMl":750}]') r;
select is((select r#>>'{wines,0,outcome}' from s_relist),'listed_again','an ended approval is listed again, not reported as listed');
select is((select (r->>'listedAgain')::integer from s_relist),1,'the count says one was listed again');
reset role;
select ok((select withdrawn_at is not null and withdrawn_by=pg_temp.user_id(1) from public.pilot_catalog_approvals where id=(select (r#>>'{wines,2,approvalId}')::uuid from s_wines)),
 'the ended approval is withdrawn by the owner');
select ok((select effective_from<=current_date and effective_to is null and withdrawn_at is null from public.pilot_catalog_approvals where id=(select (r#>>'{wines,0,approvalId}')::uuid from s_relist)),
 'the new approval is in force today');
set local role authenticated;
select pg_temp.as_user(1);

-- Team: unknown, unconfirmed, deleted and disabled accounts get one neutral refusal.
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'nobody-0175@example.test','server')$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','TEAM_ACCOUNT_UNAVAILABLE','an unknown email is neutral');
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'setup-7@example.test','server')$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','TEAM_ACCOUNT_UNAVAILABLE','a deleted account is neutral');
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'setup-8@example.test','server')$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','TEAM_ACCOUNT_UNAVAILABLE','an unconfirmed address is neutral');
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'setup-3@example.test','server')$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','TEAM_ACCOUNT_UNAVAILABLE','a disabled account is neutral');
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'SETUP-1@example.test','server')$$,(select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'22023','TEAM_SELF','an owner cannot change their own access');
select throws_ok(format($$select public.pilot_team_set_access(%L,null,'setup-2@example.test','server')$$,(select id from s_ids where name='create')),'22023','SETUP_REQUEST_INVALID','a venue role needs a venue');

-- Server, then receiver (in place), then manager; an account with no actor gets one.
insert into s_ids select 'grant2',(public.pilot_team_set_access((select id from s_ids where name='create'),(select id from s_ids where name='venue1'),' Setup-2@Example.test ','server')->>'grantId')::uuid;
select is(public.pilot_team_set_access((select id from s_ids where name='create'),(select id from s_ids where name='venue1'),'setup-2@example.test','server')->>'outcome','unchanged','the same role is unchanged');
select is(public.pilot_team_set_access((select id from s_ids where name='create'),(select id from s_ids where name='venue1'),'setup-2@example.test','receiver')->>'grantId',
 (select id::text from s_ids where name='grant2'),'a role change keeps the grant');
reset role;
select is((select (can_receive,can_count,can_place_sealed,can_service,view_cost,enter_cost) from public.scope_grants where id=(select id from s_ids where name='grant2'))::text,
 '(t,t,t,f,f,f)','a receiver receives, counts and places bottles but sees no cost');
set local role authenticated;
select pg_temp.as_user(1);
select is((select m->>'role' from jsonb_array_elements(public.pilot_team_list((select id from s_ids where name='create'))->'members') m where m->>'email'='setup-2@example.test'),'receiver','the list reads the role back');

-- Other accounts are refused: staff, a no-actor account, another owner.
select pg_temp.as_user(2);
select is(public.pilot_setup_status()->>'otherAccess','true','staff see they have other access');
select throws_ok(format($$select public.pilot_team_list(%L)$$,(select id from s_ids where name='create')),'42501','SETUP_NOT_OWNER','staff cannot list the team');
select throws_ok(format($$select public.pilot_setup_add_wines(pg_temp.key(5),%L,%L,'[{"producer":"P","wine":"W","vintageKind":"unknown","volumeMl":750}]')$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='venue1')),'42501','SETUP_NOT_OWNER','staff cannot add wines');
select pg_temp.as_user(5);
select throws_ok(format($$select public.pilot_team_list(%L)$$,(select id from s_ids where name='create')),'42501','SETUP_DENIED','an account with no actor is refused');
select pg_temp.as_user(6);
insert into s_ids select 'other',(public.pilot_setup_create_restaurant(pg_temp.key(6),'South Cellar','Shop',null)->>'businessId')::uuid;
insert into s_ids select 'venue_other',v.id from public.venues v where v.business_id=(select id from s_ids where name='other');
select throws_ok(format($$select public.pilot_team_revoke(%L,%L)$$,(select id from s_ids where name='create'),(select id from s_ids where name='grant2')),'42501','SETUP_NOT_OWNER','another owner cannot revoke here');
select throws_ok(format($$select public.pilot_team_revoke(%L,%L)$$,(select id from s_ids where name='other'),(select id from s_ids where name='grant2')),'42501','TEAM_GRANT_UNAVAILABLE','a grant of another business is unavailable');
select throws_ok(format($$select public.pilot_team_set_access(%L,%L,'setup-2@example.test','manager')$$,(select id from s_ids where name='other'),(select id from s_ids where name='venue1')),'42501','SETUP_NOT_OWNER','a venue of another business is refused');
select throws_ok(format($$select public.pilot_setup_add_wines(pg_temp.key(7),%L,%L,'[{"producer":"P","wine":"W","vintageKind":"unknown","volumeMl":750}]')$$,
 (select id from s_ids where name='other'),(select id from s_ids where name='venue1')),'42501','SETUP_NOT_OWNER','wines cannot be listed at another business venue');
-- Same names in another business mint separate rows.
select isnt((public.pilot_setup_add_wines(pg_temp.key(8),(select id from s_ids where name='other'),(select id from s_ids where name='venue_other'),
 '[{"producer":"Clos Test","wine":"Rouge","vintageKind":"year","vintageYear":2019,"volumeMl":750}]')#>>'{wines,0,packageId}'),
 (select r#>>'{wines,0,packageId}' from s_wines),'another business never reuses these rows');

-- Last owner, promotion and demotion.
select pg_temp.as_user(1);
select throws_ok(format($$select public.pilot_team_revoke(%L,(select g.id from public.scope_grants g where g.tenant_id=%L and g.scope_kind='business_all'))$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='create')),'55000','TEAM_LAST_OWNER','the last owner cannot be revoked');
select is(public.pilot_team_set_access((select id from s_ids where name='create'),null,'setup-4@example.test','owner')->>'outcome','granted','a second owner is added');
select is(public.pilot_team_set_access((select id from s_ids where name='create'),null,'setup-2@example.test','owner')->>'outcome','changed','staff promoted to owner');
reset role;
select is((select count(*)::integer from public.scope_grants g join public.actors a on a.id=g.actor_id where a.auth_user_id=pg_temp.user_id(2)
 and g.tenant_id=(select id from s_ids where name='create') and g.revoked_at is null),1,'a promoted owner keeps no venue grant beside the owner grant');
set local role authenticated;
select pg_temp.as_user(1);
select is(public.pilot_team_set_access((select id from s_ids where name='create'),(select id from s_ids where name='venue2'),'setup-4@example.test','manager')->>'outcome','changed','an owner moved to manager');
select is(public.pilot_team_revoke((select id from s_ids where name='create'),(select (m->>'grantId')::uuid from jsonb_array_elements(public.pilot_team_list((select id from s_ids where name='create'))->'members') m where m->>'email'='setup-2@example.test'))->>'outcome',
 'revoked','an owner revokes another owner');
select throws_ok(format($$select public.pilot_team_revoke(%L,(select g.id from public.scope_grants g where g.tenant_id=%L and g.scope_kind='business_all' and g.revoked_at is null))$$,
 (select id from s_ids where name='create'),(select id from s_ids where name='create')),'55000','TEAM_LAST_OWNER','still the last owner');
select is(public.pilot_team_revoke((select id from s_ids where name='create'),(select id from s_ids where name='grant2'))->>'outcome','unchanged','a revoked grant is unchanged');

-- No direct writes for client roles.
select throws_ok($$insert into public.pilot_setup_requests(actor_id,kind,request_key,business_id,request,result) values(gen_random_uuid(),'add_venue',gen_random_uuid(),gen_random_uuid(),'{}','{}')$$,
 '42501',null,'clients cannot write request keys');
select throws_ok($$select setup_internal.caller_actor(true)$$,'42501',null,'clients cannot call internal helpers');
reset role;
select is((select count(*)::integer from information_schema.role_routine_grants where routine_schema='public' and routine_name like 'pilot_setup%' and grantee='anon'),0,'anon has no setup function');

select * from finish();
