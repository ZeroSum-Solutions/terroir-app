-- 0179 venue settings. Run as postgres against the bootstrapped candidate; rollback-only, synthetic rows only.
-- Single-session behaviour: who reads and who writes, "not set", valid and refused values, the currency rules, stale
-- saves, request-key replay, row security and grants. Two owners saving at once is in the live suite
-- (src/adapters/pilot/venue-settings/venue-settings-live.test.ts). A save that waits for a delivery is in neither: it
-- needs two open transactions. Here only the order of the locks is read from the source.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0153_stock_ledger.sql

-- From the fixture: business 1 with venues 1 and 2, business 2 with venue 3; person 1 works at venue 1 with costs,
-- person 4 only reads there. Added: 5 owns business 1, 6 has a venue-only grant labelled owner, 7 owns business 2,
-- 8 owned business 1 and is turned off, 9 has a grant labelled owner that lacks one permission.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'authenticated','authenticated',
 'venue-settings-'||i||'@example.test','{}','{"restaurant_name":"Synthetic settings legacy"}',now(),now() from generate_series(6,9) i;
insert into public.actors(id,auth_user_id)
select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(6,9) i;
create function pg_temp.k(i integer) returns uuid language sql immutable as $$ select ('f1791000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.person(i integer) returns uuid language sql immutable as $$ select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.business(i integer) returns uuid language sql immutable as $$ select ('f1534000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.venue(i integer) returns uuid language sql immutable as $$ select ('f1535000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.settings(p_zone text,p_hour integer,p_currency text) returns jsonb language sql immutable as $$
 select jsonb_build_object('timeZone',p_zone,'dayStartHour',p_hour,'currency',p_currency) $$;
create function pg_temp.save(p_key integer,p_venue integer,p_version bigint,p_settings jsonb) returns jsonb language sql as $$
 select public.pilot_setup_save_venue_settings(pg_temp.k(p_key),pg_temp.business(1),pg_temp.venue(p_venue),p_version,p_settings) $$;
create function pg_temp.seen(p_venue integer) returns jsonb language sql as $$
 select public.pilot_read_venue_settings(pg_temp.business(1),pg_temp.venue(p_venue)) $$;
select setup_internal.insert_grant(pg_temp.person(5),pg_temp.business(1),null,'owner',pg_temp.person(5));
select setup_internal.insert_grant(pg_temp.person(7),pg_temp.business(2),null,'owner',pg_temp.person(7));
select setup_internal.insert_grant(pg_temp.person(8),pg_temp.business(1),null,'owner',pg_temp.person(5));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,can_receive,can_correct,
 enter_cost,can_service,can_count,can_reconcile_pos,can_manage_places,can_place_sealed,granted_by_actor_id)
values(pg_temp.person(6),pg_temp.business(1),'business','venue',pg_temp.venue(1),'owner',true,true,true,true,true,true,true,true,true,true,pg_temp.person(5));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,view_cost,can_receive,can_correct,
 enter_cost,can_service,can_count,can_reconcile_pos,can_manage_places,can_place_sealed,granted_by_actor_id)
values(pg_temp.person(9),pg_temp.business(1),'business','business_all','owner',true,true,true,true,true,true,false,true,true,true,pg_temp.person(5));
update public.actors set disabled_at=now() where id=pg_temp.person(8);

-- Not set is a real state: every value is null, at version 0, and reading makes no row.
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.seen(2),jsonb_build_object('version',1,'businessId',pg_temp.business(1),'venueId',pg_temp.venue(2),'settingsVersion',0,
 'timeZone',null,'dayStartHour',null,'currency',null,'updatedAt',null,'canEdit',true,'recordedCurrencies','[]'::jsonb),'an owner reads a venue with nothing set');
select pg_temp.as_user(4);
select is(pg_temp.seen(1),jsonb_build_object('version',1,'businessId',pg_temp.business(1),'venueId',pg_temp.venue(1),'settingsVersion',0,
 'timeZone',null,'dayStartHour',null,'currency',null,'updatedAt',null,'canEdit',false,'recordedCurrencies',null),'a member reads the same, without editing or cost facts');
select is((select count(*)::integer from public.pilot_venue_settings),0,'reading creates no row');

-- Who may write.
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_NOT_OWNER','a member who only reads cannot save');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_NOT_OWNER','a member with every working permission cannot save');
select pg_temp.as_user(6);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_NOT_OWNER','a venue-only grant labelled owner cannot save');
select is(pg_temp.seen(1)->>'canEdit','false','and is not told it can');
select pg_temp.as_user(9);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_NOT_OWNER','a grant labelled owner that lacks one permission cannot save');
select is(pg_temp.seen(1)-array['version','businessId','venueId','settingsVersion','timeZone','dayStartHour','currency','updatedAt'],
 jsonb_build_object('canEdit',false,'recordedCurrencies',null),'and is not told it can, nor shown which currencies costs use');
select pg_temp.as_user(7);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_NOT_OWNER','another business cannot save');
select throws_ok($$select pg_temp.seen(1)$$,'42501','VENUE_SETTINGS_DENIED','another business cannot read');
select throws_ok($$select public.pilot_setup_save_venue_settings(pg_temp.k(1),pg_temp.business(2),pg_temp.venue(1),0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,
 '42501','SETUP_NOT_OWNER','an owner cannot name a venue of another business as its own');
select throws_ok($$select public.pilot_read_venue_settings(pg_temp.business(2),pg_temp.venue(1))$$,'42501','VENUE_SETTINGS_DENIED','nor read it that way');
select pg_temp.as_user(8);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_ACTOR_DISABLED','an owner who is turned off cannot save');
select throws_ok($$select pg_temp.seen(1)$$,'42501','VENUE_SETTINGS_DENIED','nor read');
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select pg_temp.save(1,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'42501','SETUP_AUTH_REQUIRED','no session cannot save');
select throws_ok($$select pg_temp.seen(1)$$,'42501','VENUE_SETTINGS_DENIED','no session cannot read');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.seen(2)$$,'42501','VENUE_SETTINGS_DENIED','a member of one venue cannot read another venue of the business');

-- Values.
select pg_temp.as_user(5);
select throws_ok(format('select pg_temp.save(2,2,0,%L::jsonb)',v),'22023','SETUP_REQUEST_INVALID',v||' is refused') from unnest(array[
 '{"timeZone":"Mars/Olympus","dayStartHour":null,"currency":null}','{"timeZone":"europe/paris","dayStartHour":null,"currency":null}',
 '{"timeZone":"UTC","dayStartHour":null,"currency":null}','{"timeZone":"EST","dayStartHour":null,"currency":null}',
 '{"timeZone":"Etc/GMT+5","dayStartHour":null,"currency":null}','{"timeZone":"+02:00","dayStartHour":null,"currency":null}',
 '{"timeZone":"posix/Europe/Paris","dayStartHour":null,"currency":null}','{"timeZone":" Europe/Paris","dayStartHour":null,"currency":null}',
 '{"timeZone":"","dayStartHour":null,"currency":null}','{"timeZone":7,"dayStartHour":null,"currency":null}',
 '{"timeZone":null,"dayStartHour":24,"currency":null}','{"timeZone":null,"dayStartHour":-1,"currency":null}',
 '{"timeZone":null,"dayStartHour":5.5,"currency":null}','{"timeZone":null,"dayStartHour":"5","currency":null}',
 '{"timeZone":null,"dayStartHour":null,"currency":"usd"}','{"timeZone":null,"dayStartHour":null,"currency":"XXX"}',
 '{"timeZone":null,"dayStartHour":null}','{"timeZone":null,"dayStartHour":null,"currency":null,"venueName":"x"}','[]','null']) v;
select throws_ok($$select pg_temp.save(2,2,0,null)$$,'22023','SETUP_REQUEST_INVALID','missing settings are refused');
select throws_ok($$select pg_temp.save(2,2,-1,pg_temp.settings(null,null,null))$$,'22023','SETUP_REQUEST_INVALID','a negative version is refused');
select throws_ok($$select pg_temp.save(2,2,null,pg_temp.settings(null,null,null))$$,'22023','SETUP_REQUEST_INVALID','a missing version is refused');
select throws_ok($$select public.pilot_setup_save_venue_settings(null,pg_temp.business(1),pg_temp.venue(2),0,pg_temp.settings(null,null,null))$$,
 '22023','SETUP_REQUEST_INVALID','a missing request key is refused');
reset role;
select is((select count(*)::integer from public.pilot_venue_settings where owner_tenant_id::text like 'f1534000-%'),0,'no refused save left a row');
select ok(setup_internal.known_time_zone(z),z||' is known') from unnest(array['Europe/Paris','America/New_York','America/Argentina/Buenos_Aires',
 'America/Port-au-Prince','Asia/Kolkata','Asia/Tokyo','Australia/Lord_Howe']) z;

-- Save, replay, unchanged, stale.
set local role authenticated;
select pg_temp.as_user(5);
select is(pg_temp.save(10,2,0,pg_temp.settings(null,null,null))->>'outcome','unchanged','saving nothing over nothing changes nothing');
select is((select count(*)::integer from public.pilot_venue_settings),0,'and makes no row');
select is(pg_temp.save(11,2,0,pg_temp.settings('Europe/Paris',null,null)),jsonb_build_object('version',1,'kind','venue_settings',
 'businessId',pg_temp.business(1),'venueId',pg_temp.venue(2),'settingsVersion',1,'timeZone','Europe/Paris','dayStartHour',null,'currency',null,
 'outcome','saved','replayed',false),'one value can be set while the others stay not set');
select is(pg_temp.save(12,2,1,pg_temp.settings('Europe/Paris',0,'EUR'))->>'settingsVersion','2','midnight and a currency make version 2');
select is(pg_temp.seen(2)-'updatedAt',jsonb_build_object('version',1,'businessId',pg_temp.business(1),'venueId',pg_temp.venue(2),'settingsVersion',2,
 'timeZone','Europe/Paris','dayStartHour',0,'currency','EUR','canEdit',true,'recordedCurrencies','[]'::jsonb),'a read shows what was saved; midnight is not "not set"');
select ok(pg_temp.seen(2)->>'updatedAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$','and when');
select throws_ok($$select pg_temp.save(13,2,1,pg_temp.settings('Asia/Tokyo',5,'JPY'))$$,'PT409','VENUE_SETTINGS_STALE','a save from an older version is refused');
select throws_ok($$select pg_temp.save(13,2,3,pg_temp.settings('Asia/Tokyo',5,'JPY'))$$,'PT409','VENUE_SETTINGS_STALE','a save from a version that does not exist is refused');
select throws_ok($$select pg_temp.save(13,2,1,pg_temp.settings('Europe/Paris',0,'EUR'))$$,'PT409','VENUE_SETTINGS_STALE','even when it would change nothing');
select is(pg_temp.seen(2)->>'settingsVersion','2','a stale save changes nothing');
select is(pg_temp.save(12,2,1,pg_temp.settings('Europe/Paris',0,'EUR'))->>'replayed','true','the same request again gives the stored answer');
select is(pg_temp.seen(2)->>'settingsVersion','2','and saves nothing twice');
select throws_ok($$select pg_temp.save(12,2,1,pg_temp.settings('Europe/Paris',4,'EUR'))$$,'23505','SETUP_KEY_CONFLICT','a used key with other values is refused');
select is((pg_temp.save(14,2,2,pg_temp.settings('Europe/Paris',0,'EUR'))-'replayed')->>'outcome','unchanged','the stored values again are unchanged');
select is(pg_temp.seen(2)->>'settingsVersion','2','and keep the version');
select is(pg_temp.save(15,2,2,pg_temp.settings('Europe/Paris',0,'USD'))->>'currency','USD','with no money recorded the currency can change');
select is(pg_temp.save(16,2,3,pg_temp.settings(null,null,null))->>'settingsVersion','4','everything can go back to not set');
select is(pg_temp.save(17,2,4,pg_temp.settings('Europe/Paris',5,'EUR'))->>'settingsVersion','5','and the version keeps counting');
reset role;
select is((select updated_by_actor_id from public.pilot_venue_settings where venue_id=pg_temp.venue(2)),pg_temp.person(5),'the row names who saved it');
select is((select count(*)::integer from public.pilot_setup_requests where kind='venue_settings' and business_id=pg_temp.business(1)),7,'each accepted request is kept once');

-- Currency against money already recorded at venue 1. First a real delivery that is ready to record with its cost.
create function pg_temp.delivery(p_action text,p_revision integer,p_value jsonb) returns jsonb language sql as $$
 select public.pilot_write_receiving_cost_draft(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(401),p_revision,p_action,p_value) $$;
create function pg_temp.delivery_typing() returns jsonb language sql as $$
 select jsonb_build_object('version',2,'scope',jsonb_build_object('actorUserId',auth.uid(),'businessId',pg_temp.business(1),'venueId',pg_temp.venue(1)),
 'query','synthetic','packageCount','4','sourceRef','Synthetic settings delivery','costAmount','12.50','costCurrency','EUR','costConfirmed',true,
 'attempt',jsonb_build_object('operationKey',pg_temp.k(402),'candidate',jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003',
 'producerName','Synthetic producer','wineName','Synthetic wine','vintageKind','year','vintageYear',2020,'packageKind','bottle','volumeMl',1500,'countryCode',null,'canonicalIdentity','synthetic 2020 1500 ml'))) $$;
create function pg_temp.delivery_ready() returns jsonb language sql as $$
 select jsonb_build_object('operationKey',pg_temp.k(402),'approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003','packageCount',4,
 'packageVolumeMl',1500,'sourceRef','Synthetic settings delivery','expectedActorUserId',auth.uid(),'cost',jsonb_build_object('costMinor','1250','currency','EUR','basis','per_package')) $$;
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$select pg_temp.delivery('save',0,pg_temp.delivery_typing())$$,'a delivery is typed with a cost in EUR');
select pg_temp.as_user(5);
select is(pg_temp.seen(1)->'recordedCurrencies','[]'::jsonb,'typing does not hold the currency');
select pg_temp.as_user(1);
select lives_ok($$select pg_temp.delivery('prepare',1,pg_temp.delivery_ready())$$,'and is made ready to record');
select pg_temp.as_user(5);
select is(pg_temp.seen(1)->'recordedCurrencies','["EUR"]'::jsonb,'a delivery ready to record holds its currency');
select throws_ok($$select pg_temp.save(19,1,0,pg_temp.settings(null,null,'USD'))$$,'55000','VENUE_CURRENCY_IN_USE','another currency is refused while it waits');
select pg_temp.as_user(1);
select lives_ok($$select pg_temp.delivery('abandon',2,null)$$,'the delivery is given up');
select pg_temp.as_user(5);
select is(pg_temp.seen(1)->'recordedCurrencies','[]'::jsonb,'and no longer holds it');
select pg_temp.as_user(1);
select lives_ok($$select public.pilot_commit_receipt(pg_temp.business(1),pg_temp.venue(1),pg_temp.k(101),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic settings receipt','approval_id','f1537400-0000-4000-8000-000000000001','package_id','f1537300-0000-4000-8000-000000000001',
 'package_count','2','cost',jsonb_build_object('cost_minor','1200','currency','USD')))$$,'a receipt records a cost in USD');
select pg_temp.as_user(5);
select is(pg_temp.seen(1)->'recordedCurrencies','["USD"]'::jsonb,'the owner sees which currency costs use');
select is(pg_temp.seen(2)->'recordedCurrencies','[]'::jsonb,'the other venue has none');
select pg_temp.as_user(4);
select is(pg_temp.seen(1)->'recordedCurrencies','null'::jsonb,'a member is never told which currency costs use, even when there are some');
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(20,1,0,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'55000','VENUE_CURRENCY_IN_USE','a first currency must match the recorded costs');
select is(pg_temp.seen(1)->>'settingsVersion','0','a refused currency saves none of the settings');
select is(pg_temp.save(21,1,0,pg_temp.settings('Europe/Paris',5,null))->>'settingsVersion','1','the other settings can be saved without a currency');
select is(pg_temp.save(22,1,1,pg_temp.settings('Europe/Paris',5,'USD'))->>'currency','USD','the recorded currency is accepted');
select throws_ok($$select pg_temp.save(23,1,2,pg_temp.settings('Europe/Paris',5,'EUR'))$$,'55000','VENUE_CURRENCY_IN_USE','a change away from the recorded currency is refused');
select throws_ok($$select pg_temp.save(23,1,2,pg_temp.settings('Europe/Paris',5,null))$$,'55000','VENUE_CURRENCY_IN_USE','clearing it is refused');
select is(pg_temp.save(24,1,2,pg_temp.settings('Europe/Rome',6,'USD'))->>'settingsVersion','3','the other settings still change');
select is(pg_temp.save(25,2,5,pg_temp.settings('Europe/Paris',5,'GBP'))->>'currency','GBP','another venue of the business is not held by these costs');

-- A price on the approved list counts, and with two currencies recorded a set currency no longer moves.
reset role;
insert into public.pilot_approval_costs(approval_id,cost_minor,currency,recorded_by)
values('f1537400-0000-4000-8000-000000000002',900,'EUR','f1531000-0000-4000-8000-000000000001');
select is(setup_internal.venue_money_currencies(pg_temp.business(1),pg_temp.venue(1)),array['EUR','USD'],'list costs and receipt costs both count');
select is(setup_internal.venue_currency(pg_temp.business(1),pg_temp.venue(1)),'USD','another writer reads the stored currency');
select is(setup_internal.venue_currency(pg_temp.business(1),pg_temp.venue(99)),null,'and null when there is none');
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(26,1,3,pg_temp.settings('Europe/Rome',6,'EUR'))$$,'55000','VENUE_CURRENCY_IN_USE','a change is refused while another currency is recorded');
select is(pg_temp.save(27,1,3,pg_temp.settings('Europe/Rome',7,'USD'))->>'settingsVersion','4','the currency in use stays valid');
-- The same venue as if no currency had been chosen: either recorded one may be chosen, a third may not.
reset role;
update public.pilot_venue_settings set currency=null where venue_id=pg_temp.venue(1);
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(28,1,4,pg_temp.settings('Europe/Rome',7,'GBP'))$$,'55000','VENUE_CURRENCY_IN_USE','a first currency nobody used is refused');
select is(pg_temp.save(29,1,4,pg_temp.settings('Europe/Rome',7,'EUR'))->>'currency','EUR','a venue with costs in two currencies can choose one of them');

-- A cost that is ready to record counts; unfinished typing and a prepared delivery without a cost do not.
reset role;
insert into public.pilot_receiving_cost_drafts(id,owner_tenant_id,venue_id,actor_id,revision,state,draft,submission,created_at,updated_at) values
 (pg_temp.k(201),pg_temp.business(1),pg_temp.venue(2),pg_temp.person(1),1,'draft','{"costCurrency":"USD"}',null,now(),now()),
 (pg_temp.k(202),pg_temp.business(1),pg_temp.venue(2),pg_temp.person(5),1,'prepared','{}',jsonb_build_object('operationKey',pg_temp.k(302),'cost',null),now(),now());
select is(setup_internal.venue_money_currencies(pg_temp.business(1),pg_temp.venue(2)),array[]::text[],'typing and a delivery without a cost do not count');
insert into public.pilot_receiving_cost_drafts(id,owner_tenant_id,venue_id,actor_id,revision,state,draft,submission,created_at,updated_at) values
 (pg_temp.k(203),pg_temp.business(1),pg_temp.venue(2),pg_temp.person(6),1,'prepared','{}',
  jsonb_build_object('operationKey',pg_temp.k(303),'cost',jsonb_build_object('costMinor','5','currency','CAD','basis','per_package')),now(),now());
select is(setup_internal.venue_money_currencies(pg_temp.business(1),pg_temp.venue(2)),array['CAD'],'a cost ready to record counts');

-- A venue archived after the first check and before the locks: this stand-in for the business lock archives it there.
create or replace function setup_internal.lock_business(p_business_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin update public.venues set archived_at=now() where business_id=p_business_id and archived_at is null; end $$;
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(30,2,6,pg_temp.settings('Europe/Rome',6,'GBP'))$$,'42501','SETUP_NOT_OWNER','a venue archived while the save waited is not changed');
select is(pg_temp.seen(2)->>'settingsVersion','6','and keeps its settings');
reset role;

-- An archived venue or business is closed to both.
update public.venues set archived_at=now() where id=pg_temp.venue(2);
set local role authenticated;
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.save(30,2,6,pg_temp.settings('Europe/Paris',6,'GBP'))$$,'42501','SETUP_NOT_OWNER','an archived venue cannot be changed');
select throws_ok($$select pg_temp.seen(2)$$,'42501','VENUE_SETTINGS_DENIED','nor read');

-- Row security and grants.
select is((select array_agg(venue_id) from public.pilot_venue_settings),array[pg_temp.venue(1)],'the owner sees the open venue');
select pg_temp.as_user(4);
select is((select array_agg(venue_id) from public.pilot_venue_settings),array[pg_temp.venue(1)],'a member sees their venue');
select pg_temp.as_user(7);
select is((select count(*)::integer from public.pilot_venue_settings),0,'another business sees no row');
select pg_temp.as_user(5);
select throws_ok($$update public.pilot_venue_settings set currency='USD'$$,'42501',null,'an owner cannot update the table directly');
select throws_ok($$insert into public.pilot_venue_settings(venue_id,owner_tenant_id,version,updated_at,updated_by_actor_id)
 values(pg_temp.venue(2),pg_temp.business(1),1,now(),pg_temp.person(5))$$,'42501',null,'nor insert');
select throws_ok($$delete from public.pilot_venue_settings$$,'42501',null,'nor delete');
reset role;
select ok((select relrowsecurity from pg_class where oid='public.pilot_venue_settings'::regclass),'row security is on');
select ok(not has_table_privilege(r,'public.pilot_venue_settings','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),r||' has no table access') from unnest(array['anon','service_role']) r;
select ok(not has_table_privilege('authenticated','public.pilot_venue_settings','INSERT,UPDATE,DELETE,TRUNCATE'),'signed-in people have no direct write');
select ok(has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE') and not has_function_privilege('service_role',f,'EXECUTE'),
 f||' is for signed-in people only') from unnest(array['public.pilot_read_venue_settings(uuid,uuid)','public.pilot_setup_save_venue_settings(uuid,uuid,uuid,bigint,jsonb)']) f;
select ok(not has_function_privilege(r,f,'EXECUTE'),r||' cannot call '||f) from unnest(array['anon','authenticated','service_role']) r,
 unnest(array['setup_internal.known_time_zone(text)','setup_internal.venue_settings_valid(jsonb)','setup_internal.venue_money_currencies(uuid,uuid)','setup_internal.venue_currency(uuid,uuid)']) f;
select throws_ok($$insert into public.pilot_venue_settings(venue_id,owner_tenant_id,version,updated_at,updated_by_actor_id)
 values(pg_temp.venue(3),pg_temp.business(1),1,now(),pg_temp.person(5))$$,'23503',null,'a row cannot join a venue to another business');
select ok(pg_get_functiondef('public.pilot_setup_save_venue_settings(uuid,uuid,uuid,bigint,jsonb)'::regprocedure)
 ~ 'setup_internal\.lock_business\(p_business_id\);.*for update;.*VENUE_SETTINGS_STALE.*setup_internal\.venue_money_currencies','the business is locked before the version and the currencies are read');

-- The down file refuses while settings exist.
select throws_ok($down$do $$begin
 if exists(select 1 from public.pilot_venue_settings) then
 raise exception using errcode='55000',message='VENUE_SETTINGS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','VENUE_SETTINGS_DOWN_REQUIRES_NO_ROWS','the way back is closed while a venue has settings');
select lives_ok('set constraints all immediate','every deferred check passes');
select * from finish();
