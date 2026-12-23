-- 0182 a deleted or anonymous account turns its actor off. Run as postgres; rollback-only, synthetic rows only.
-- Each writer gets one valid command. It is run and undone while the account is normal, so a refusal later is about the
-- account and never about the command. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all deferred;

-- Person 1 owns business 1 and works at venue 1. Person 4 only reads there. Person 3 is disabled before anything else.
create function pg_temp.b() returns uuid language sql immutable as $$ select 'f1534000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.v() returns uuid language sql immutable as $$ select 'f1535000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.k(i integer) returns uuid language sql immutable as $$ select ('f1821000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.person(i integer) returns uuid language sql immutable as $$ select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.package(i integer) returns uuid language sql immutable as $$ select ('f1537300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.approval(i integer) returns uuid language sql immutable as $$ select ('f1537400-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create function pg_temp.disabled(i integer) returns timestamptz language sql security definer as $$ select disabled_at from public.actors where id=pg_temp.person(i) $$;
create function pg_temp.long_ago() returns timestamptz language sql immutable as $$ select '2026-01-02T03:04:05Z'::timestamptz $$;
create temporary table kept(name text primary key,r jsonb);
create temporary table calls(n integer generated always as identity,name text unique,call text,when_gone text,when_off text,when_on text not null default 'accepted');
grant all on kept,calls to authenticated;
create function pg_temp.r(p text) returns jsonb language sql as $$ select r from kept where name=p $$;
create function pg_temp.scope(i integer) returns jsonb language sql as $$ select jsonb_build_object('version',1,'operationKey',pg_temp.k(i),'actorId',pg_temp.person(1),'tenantId',pg_temp.b(),'venueId',pg_temp.v()) $$;
create function pg_temp.receive(p_package integer,p_count integer,p_cost jsonb) returns jsonb language sql as $$ select jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic account rule','approval_id',pg_temp.approval(p_package),'package_id',pg_temp.package(p_package),'package_count',p_count::text,'cost',p_cost) $$;
create function pg_temp.lot(p text) returns uuid language sql as $$ select lot_id from public.stock_cellar where receipt_id=(pg_temp.r(p)->>'receipt_id')::uuid $$;
create function pg_temp.bottle(i integer) returns uuid language sql as $$ select (pg_temp.r('bottles')->'bottleIds'->>i)::uuid $$;
create function pg_temp.home() returns uuid language sql security definer as $$ select custody_location_id from public.physical_bottles where owner_tenant_id=pg_temp.b() limit 1 $$;
create function pg_temp.on_bottle(i integer,p_bottle integer,p_kind text,p_more jsonb) returns jsonb language sql as $$ select pg_temp.scope(i)||jsonb_build_object(
 'bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,
 'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',p_kind)||p_more from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(p_bottle) $$;
create function pg_temp.digest(i integer) returns text language sql security definer as $$ select digest from public.agent_proposals where id=pg_temp.k(i) $$;
create function pg_temp.add(p_name text,p_function text,p_key uuid,p_command jsonb,p_denied text) returns void language sql as $$
 insert into calls(name,call,when_gone,when_off) values(p_name,format('select public.%s(%L,%L,%L,%L::jsonb)',p_function,pg_temp.b(),pg_temp.v(),p_key,p_command),p_denied,p_denied) $$;
create function pg_temp.add_call(p_name text,p_call text,p_gone text,p_off text) returns void language sql as $$
 insert into calls(name,call,when_gone,when_off) values(p_name,p_call,p_gone,p_off) $$;
-- What a call answers. Whatever it did is undone.
create function pg_temp.try(p_call text) returns text language plpgsql as $$
begin
 execute p_call;
 raise exception using errcode='ZZ182',message='accepted';
exception when others then
 if sqlstate='ZZ182' then return 'accepted';end if;
 return sqlstate||' '||sqlerrm;
end $$;
-- Rows the signed-in person sees under row security.
create function pg_temp.rows_seen() returns text language sql as $$ select concat_ws(' ',(select count(*) from public.physical_bottles where owner_tenant_id=pg_temp.b()),
 (select count(*) from public.receipts where owner_tenant_id=pg_temp.b()),(select count(*) from public.pilot_catalog_approvals where business_id=pg_temp.b()),
 (select count(*) from public.pilot_venue_settings where owner_tenant_id=pg_temp.b()),(select count(*) from public.venues where business_id=pg_temp.b()),
 (select count(*) from public.actors)) $$;

update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml)
values(pg_temp.package(4),'f1537200-0000-4000-8000-000000000003','stock-fixture/package-4','synthetic','stock-fixture/package-4','bottle',3000);
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
values(pg_temp.approval(4),pg_temp.package(4),pg_temp.b(),pg_temp.v(),'synthetic','Synthetic approval',pg_temp.account(1));
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) values('f1821000-0000-4000-9000-000000000003','authenticated','authenticated','setup-182@example.test',now(),now(),now());
create function pg_temp.other_grant() returns uuid language sql security definer as $$ select id from public.scope_grants where actor_id=pg_temp.person(4) and tenant_id=pg_temp.b() and revoked_at is null limit 1 $$;
select setup_internal.insert_grant(pg_temp.person(1),pg_temp.b(),null,'owner',pg_temp.person(1));
update public.actors set disabled_at=pg_temp.long_ago() where id=pg_temp.person(3);

set local role authenticated;
select pg_temp.as_user(1);
insert into kept values('receipt',public.pilot_commit_receipt(pg_temp.b(),pg_temp.v(),pg_temp.k(2),pg_temp.receive(1,6,null)));
insert into kept values('loose',public.pilot_commit_receipt(pg_temp.b(),pg_temp.v(),pg_temp.k(3),pg_temp.receive(2,2,null)));
insert into kept values('bottles',public.pilot_materialize_bottles(pg_temp.b(),pg_temp.v(),pg_temp.k(4),jsonb_build_object('version',1,'lotId',pg_temp.lot('receipt'))));
insert into kept values('place',public.pilot_commit_venue_place(pg_temp.b(),pg_temp.v(),pg_temp.k(1),jsonb_build_object('version',1,'kind','create',
 'placeId',pg_temp.k(900),'parentId',pg_temp.home(),'placeKind','room','name','Synthetic rack')));
select public.pilot_commit_physical_service(pg_temp.b(),pg_temp.v(),pg_temp.k(5),pg_temp.on_bottle(5,0,'open','{"preservationMethod":"none"}'));
insert into kept values('pour',public.pilot_commit_physical_service(pg_temp.b(),pg_temp.v(),pg_temp.k(6),pg_temp.on_bottle(6,0,'pour','{"amountMl":100}')));
select public.pilot_setup_save_venue_settings(pg_temp.k(7),pg_temp.b(),pg_temp.v(),0,'{"timeZone":"Europe/Paris","dayStartHour":null,"currency":"EUR"}');

-- One proposal waiting for an answer, one confirmed (so it can be undone), one count proposal.
create function pg_temp.proposal(i integer,p_key integer) returns jsonb language sql as $$ select public.pilot_agent_propose(pg_temp.b(),pg_temp.v(),pg_temp.k(i),'receive.commit',
 jsonb_build_object('approvalId',pg_temp.approval(2),'packageId',pg_temp.package(2),'packageCount','2','sourceRef','Synthetic proposal','operationKey',pg_temp.k(p_key)),'agent','receiving_agent') $$;
create function pg_temp.count_items() returns jsonb language sql as $$ select jsonb_build_array(jsonb_build_object('kind','bottle','bottleId',pg_temp.bottle(0),'countedRemainingMl',200)) $$;
select pg_temp.proposal(101,111);
select pg_temp.proposal(102,112);
select public.pilot_agent_confirm(pg_temp.b(),pg_temp.v(),pg_temp.k(102),pg_temp.digest(102));
select public.pilot_agent_propose(pg_temp.b(),pg_temp.v(),pg_temp.k(103),'count.commit',jsonb_build_object('items',pg_temp.count_items(),'operationKey',pg_temp.k(113)),'agent','count_agent');
-- A delivery with a cost, prepared but not recorded.
create function pg_temp.cost_draft(p_draft uuid,p_key uuid) returns jsonb language sql as $$
 select jsonb_build_object('version',2,'scope',jsonb_build_object('actorUserId',auth.uid(),'businessId',pg_temp.b(),'venueId',pg_temp.v()),
 'query','synthetic','packageCount','4','sourceRef','Synthetic costed delivery','costAmount','12.50','costCurrency','EUR','costConfirmed',true,
 'attempt',jsonb_build_object('operationKey',p_key,'candidate',jsonb_build_object('approvalId',pg_temp.approval(3),'packageId',pg_temp.package(3),
 'producerName','Synthetic producer','wineName','Synthetic wine','vintageKind','year','vintageYear',2020,'packageKind','bottle','volumeMl',1500,'countryCode',null,'canonicalIdentity','synthetic 2020 1500 ml'))) $$;
create function pg_temp.cost_submission(p_key uuid) returns jsonb language sql as $$
 select jsonb_build_object('operationKey',p_key,'approvalId',pg_temp.approval(3),'packageId',pg_temp.package(3),'packageCount',4,
 'packageVolumeMl',1500,'sourceRef','Synthetic costed delivery','expectedActorUserId',auth.uid(),'cost',jsonb_build_object('costMinor','1250','currency','EUR','basis','per_package')) $$;
select pg_temp.add_call('draft a delivery with a cost',format('select public.pilot_write_receiving_cost_draft(%L,%L,%L,0,''save'',%L::jsonb)',pg_temp.b(),pg_temp.v(),pg_temp.k(120),pg_temp.cost_draft(pg_temp.k(120),pg_temp.k(121))),
 '42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select is(pg_temp.try(call),'accepted','normal account: '||name) from calls where name='draft a delivery with a cost';
select public.pilot_write_receiving_cost_draft(pg_temp.b(),pg_temp.v(),pg_temp.k(120),0,'save',pg_temp.cost_draft(pg_temp.k(120),pg_temp.k(121)));
select public.pilot_write_receiving_cost_draft(pg_temp.b(),pg_temp.v(),pg_temp.k(120),1,'prepare',pg_temp.cost_submission(pg_temp.k(121)));
select public.pilot_list_remove(pg_temp.k(10),pg_temp.b(),pg_temp.v(),pg_temp.approval(4));
-- A wine already taken off the list, and a count in progress. The count session is the last thing to touch the bottles.
insert into kept values('identity',public.pilot_commit_collection('f1544000-0000-4000-8000-000000000001',null,pg_temp.k(8),
 '{"version":1,"kind":"identity","producerName":"Synthetic sourced producer","wineName":"Synthetic sourced wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}'));
insert into kept values('count',public.pilot_begin_count(pg_temp.b(),pg_temp.v(),pg_temp.k(9),jsonb_build_object('version',1,'bottleIds',jsonb_build_array(pg_temp.bottle(0)),'lotIds','[]'::jsonb)));

-- The commands. The third value is the refusal each writer already gives to a disabled actor.
select pg_temp.add('receive without a cost','pilot_commit_receipt',pg_temp.k(20),pg_temp.receive(1,2,null),'42501 STOCK_PERMISSION_DENIED');
select pg_temp.add('receive with a cost','pilot_commit_receipt',pg_temp.k(21),pg_temp.receive(1,2,'{"cost_minor":"1200","currency":"EUR"}'),'42501 STOCK_PERMISSION_DENIED');
select pg_temp.add('repeat a delivery already recorded','pilot_commit_receipt',pg_temp.k(2),pg_temp.receive(1,6,null),'42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('record a prepared delivery',format('select public.pilot_commit_prepared_receiving_cost(%L,%L,%L,2,%L::jsonb)',pg_temp.b(),pg_temp.v(),pg_temp.k(120),pg_temp.cost_submission(pg_temp.k(121))),
 '42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add('set up bottles','pilot_materialize_bottles',pg_temp.k(22),jsonb_build_object('version',1,'lotId',pg_temp.lot('loose')),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('set up bottles together','pilot_materialize_bottles_batch',pg_temp.k(23),jsonb_build_object('version',1,'lotIds',jsonb_build_array(pg_temp.lot('loose'))),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('pour','pilot_commit_physical_service',pg_temp.k(24),pg_temp.on_bottle(24,0,'pour','{"amountMl":50}'),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('undo a pour','pilot_commit_physical_service',pg_temp.k(25),pg_temp.on_bottle(25,0,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(6),'restoreMl',100,'confirmsSameBottlePresent',true)),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('comp a pour','pilot_commit_pour_comp',pg_temp.k(26),pg_temp.scope(26)||jsonb_build_object('bottleId',pg_temp.bottle(0),'pourEventId',pg_temp.r('pour')->'eventId','amountMl',100,'kind','comp','reason','guest','note',null),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('write off a bottle','pilot_commit_write_off',pg_temp.k(27),pg_temp.on_bottle(27,1,'write_off','{"reason":"broken","note":null}'),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('start a count','pilot_begin_count',pg_temp.k(28),jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot('receipt'),'custodyLocationId',pg_temp.home()))),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('finish a count','pilot_commit_count',pg_temp.k(29),pg_temp.scope(29)||jsonb_build_object('version',2,'kind','physical_count','sessionId',pg_temp.r('count')->'sessionId','sealedEntries','[]'::jsonb,
 'entries',jsonb_build_array(((pg_temp.r('count')->'bottles'->0)-'tenantId'-'venueId'-'remainingMl'-'stateVersion'-'status')||jsonb_build_object('expectedVersion',pg_temp.r('count')->'bottles'->0->'stateVersion',
 'expectedRemainingMl',pg_temp.r('count')->'bottles'->0->'remainingMl','expectedStatus','open','targetRemainingMl',200,'note',null))),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('add a place','pilot_commit_venue_place',pg_temp.k(30),jsonb_build_object('version',1,'kind','create','placeId',pg_temp.k(901),'parentId',pg_temp.home(),'placeKind','room','name','Second rack'),'42501 VENUE_PLACES_DENIED');
select pg_temp.add('move one bottle','pilot_commit_venue_place',pg_temp.k(31),(select jsonb_build_object('version',1,'kind','move','bottleId',s.bottle_id,'lotId',s.lot_id,'packageId',pg_temp.package(1),'wineId',s.wine_id,
 'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',pg_temp.k(900),'reason','Synthetic move','confirmsSameBottlePresent',true) from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(2)),'42501 VENUE_PLACES_DENIED');
select pg_temp.add('move bottles together','pilot_commit_batch_move',pg_temp.k(32),(select jsonb_build_object('version',1,'kind','batch_move','packageId',pg_temp.package(1),'sourcePlaceId',s.custody_location_id,
 'destinationPlaceId',pg_temp.k(900),'quantity',2,'expectedSourceCount',5,'reason','Put away','confirmsBottlesPresent',true) from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(2)),'42501 VENUE_PLACES_DENIED');
select pg_temp.add('record a sale','pilot_commit_pos',pg_temp.k(33),jsonb_build_object('version',1,'kind','observe','sourceSystem','synthetic_toast','sourceEventId','sale-1','sourceRevision','1','packageId',pg_temp.package(1),
 'quantityMl',100,'financialStatus','sale','occurredAt','2026-10-11T00:00:00Z','sourceRef','Synthetic sale','provenance','synthetic'),'42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add('match a sale item','pilot_commit_pos_mapping',pg_temp.k(34),jsonb_build_object('version',1,'kind','mapping','sourceNamespace','synthetic_csv','seriesId',pg_temp.k(134),'expectedHeadVersionId',null,'sourceItemId','glass-1',
 'sourceUnit','glass','effectiveFrom','2026-10-01T00:00:00Z','packageId',pg_temp.package(1),'recipeNumeratorMl','150','recipeDenominatorUnits','1','evidence','Synthetic menu'),'42501 POS_MAPPING_DENIED');
reset role;
insert into kept select 'sales',jsonb_build_object('content',c,'rows',(select jsonb_agg(x||'{"disposition":"accepted","reason":"Synthetic review","quantityMl":150}'::jsonb||jsonb_build_object('packageId',pg_temp.package(1))) from jsonb_array_elements(stock_internal.pos_import_parse(c)) x))
 from (select E'source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at\nrow-1,1,House red,1,glass,sale,2026-10-11T00:00:00Z' c) f;
select pg_temp.add('import sales','pilot_commit_pos_import',pg_temp.k(35),pg_temp.r('sales')||jsonb_build_object('version',1,'kind','import','sourceSystem','synthetic_csv_v1','schemaVersion',1,'fileName','synthetic.csv','rights','synthetic_fixture_owned',
 'contentSha256',encode(sha256(convert_to(pg_temp.r('sales')->>'content','UTF8')),'hex'),'reviewSha256',encode(stock_internal.pos_import_review_hash(pg_temp.r('sales')->'rows'),'hex')),'42501 POS_MAPPING_DENIED');
set local role authenticated;
select pg_temp.add_call('propose a delivery','select pg_temp.proposal(104,114)','42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('propose a count',format('select public.pilot_agent_propose(%L,%L,%L,''count.commit'',%L::jsonb,''agent'',''count_agent'')',pg_temp.b(),pg_temp.v(),pg_temp.k(105),jsonb_build_object('items',jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot('receipt'),'custodyLocationId',pg_temp.home(),'countedPackages',5)),'operationKey',pg_temp.k(115))),
 '42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('confirm a proposed delivery',format('select public.pilot_agent_confirm(%L,%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(101),pg_temp.digest(101)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('confirm a proposed count',format('select public.pilot_agent_confirm(%L,%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(103),pg_temp.digest(103)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('reject a proposal',format('select public.pilot_agent_reject(%L,%L,%L,%L,''No'')',pg_temp.b(),pg_temp.v(),pg_temp.k(101),pg_temp.digest(101)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('undo a confirmed proposal',format('select public.pilot_agent_undo(%L,%L,%L,%L,%L,''Synthetic undo'')',pg_temp.b(),pg_temp.v(),pg_temp.k(102),pg_temp.digest(102),pg_temp.k(122)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('take a wine off the list',format('select public.pilot_list_remove(%L,%L,%L,%L)',pg_temp.k(40),pg_temp.b(),pg_temp.v(),pg_temp.approval(1)),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('replace a wine on the list',format('select public.pilot_list_replace(%L,%L,%L,%L,%L::jsonb)',pg_temp.k(41),pg_temp.b(),pg_temp.v(),pg_temp.approval(1),'{"producer":"Synthetic","wine":"Other","vintageKind":"year","vintageYear":2021,"volumeMl":750}'),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('put a wine back on the list',format('select public.pilot_list_put_back(%L,%L,%L,%L)',pg_temp.k(42),pg_temp.b(),pg_temp.v(),pg_temp.approval(4)),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('set a price',format('select public.pilot_set_wine_prices(%L,%L,%L,''EUR'',%L::jsonb)',pg_temp.k(43),pg_temp.b(),pg_temp.v(),jsonb_build_array(jsonb_build_object('approvalId',pg_temp.approval(1),'serving','bottle','pourMl',null,'expectedPriceId',null,'amountMinor','4800','taxBasis','before_tax','startsAt',null))),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('save venue settings',format('select public.pilot_setup_save_venue_settings(%L,%L,%L,1,%L::jsonb)',pg_temp.k(44),pg_temp.b(),pg_temp.v(),'{"timeZone":"Europe/Rome","dayStartHour":null,"currency":"EUR"}'),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('add a venue',format('select public.pilot_setup_add_venue(%L,%L,''Second room'',null)',pg_temp.k(45),pg_temp.b()),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('see the team',format('select public.pilot_team_list(%L)',pg_temp.b()),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('add to a personal collection',format('select public.pilot_commit_collection(%L,null,%L,%L::jsonb)','f1544000-0000-4000-8000-000000000001',pg_temp.k(46),
 '{"version":1,"kind":"identity","producerName":"Synthetic second producer","wineName":"Synthetic second wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}'),'42501 PHYSICAL_PERMISSION_DENIED','42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add_call('record wine facts',format('select public.pilot_assert_wine_facts(%L,%L,%L,%L::jsonb)',pg_temp.b(),pg_temp.v(),pg_temp.k(47),jsonb_build_object('version',1,'packageId',pg_temp.package(1),'sourceKind','owner_label','sourceRef','Synthetic label',
 'observedAt','2026-10-01T00:00:00Z','rights','owner-provided','consent',true,'facts','{"grapes":["Pinot Noir"],"style":"red","sweetness":"dry","body":"light"}'::jsonb)),'42501 PHYSICAL_PERMISSION_DENIED','42501 PHYSICAL_PERMISSION_DENIED');
select pg_temp.add_call('start a conversation',format('select public.pilot_agent_conversation_begin(%L,%L,%L,%L,1,%L,''Synthetic question'')',pg_temp.b(),pg_temp.v(),pg_temp.k(48),pg_temp.k(49),repeat('a',64)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
-- Reads that answer with a refusal.
select pg_temp.add_call('read venue settings',format('select public.pilot_read_venue_settings(%L,%L)',pg_temp.b(),pg_temp.v()),'42501 VENUE_SETTINGS_DENIED','42501 VENUE_SETTINGS_DENIED');
select pg_temp.add_call('read losses',format('select public.pilot_read_losses(%L,%L,now()-interval ''1 day'',now()+interval ''1 day'',50)',pg_temp.b(),pg_temp.v()),'42501 LOSSES_DENIED','42501 LOSSES_DENIED');
select pg_temp.add_call('read a bottle''s history',format('select * from public.pilot_read_bottle_history(%L,%L,%L,%L)',pg_temp.person(1),pg_temp.b(),pg_temp.v(),pg_temp.bottle(0)),'42501 BOTTLE_HISTORY_DENIED','42501 BOTTLE_HISTORY_DENIED');
select pg_temp.add_call('read the wine list',format('select public.pilot_read_wine_list(%L,%L,''listed'',null,null,50)',pg_temp.b(),pg_temp.v()),'42501 LIST_DENIED','42501 LIST_DENIED');
select pg_temp.add_call('read prices',format('select public.pilot_read_wine_prices(%L,%L,array[%L]::uuid[])',pg_temp.b(),pg_temp.v(),pg_temp.package(1)),'42501 LIST_DENIED','42501 LIST_DENIED');
select pg_temp.add_call('read a delivery draft',format('select public.pilot_read_receiving_cost_draft(%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(120)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('read a proposal''s cost',format('select public.pilot_agent_read_proposal_cost(%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(101)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('read a proposal',format('select public.pilot_agent_view_proposal(%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(101)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('read the proposals',format('select public.pilot_agent_list_proposals(%L,%L)',pg_temp.b(),pg_temp.v()),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('search the catalog',format('select public.pilot_agent_catalog_candidates(%L,%L,array[''synthetic''],5)',pg_temp.b(),pg_temp.v()),'42501 AGENT_CATALOG_SEARCH_FORBIDDEN','42501 AGENT_CATALOG_SEARCH_FORBIDDEN');

select public.pilot_agent_conversation_begin(pg_temp.b(),pg_temp.v(),pg_temp.k(50),pg_temp.k(53),1,repeat('a',64),'Synthetic question');
select pg_temp.add_call('finish a conversation turn',format('select public.pilot_agent_conversation_complete(%L,%L,%L,1,%L,''answered'',''Synthetic answer'',''answer'',null)',pg_temp.b(),pg_temp.v(),pg_temp.k(50),repeat('a',64)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('forget a conversation',format('select public.pilot_agent_conversation_forget(%L,%L,%L)',pg_temp.b(),pg_temp.v(),pg_temp.k(50)),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('read proposals of one kind',format('select public.pilot_agent_list_proposals_by_kind(%L,%L,array[''receive.commit''])',pg_temp.b(),pg_temp.v()),'42501 STOCK_PERMISSION_DENIED','42501 STOCK_PERMISSION_DENIED');
select pg_temp.add_call('add wines in setup',format('select public.pilot_setup_add_wines(%L,%L,%L,%L::jsonb)',pg_temp.k(51),pg_temp.b(),pg_temp.v(),'[{"producer":"Synthetic","wine":"Third","vintageKind":"year","vintageYear":2022,"volumeMl":750}]'),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('create a restaurant',format('select public.pilot_setup_create_restaurant(%L,''Synthetic second'',''Bar'',null)',pg_temp.k(52)),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('rename a venue',format('select public.pilot_setup_update_venue(%L,%L,''Synthetic renamed'',null)',pg_temp.b(),pg_temp.v()),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('give a person access',format('select public.pilot_team_set_access(%L,%L,''setup-182@example.test'',''server'')',pg_temp.b(),pg_temp.v()),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
select pg_temp.add_call('take access away',format('select public.pilot_team_revoke(%L,%L)',pg_temp.b(),pg_temp.other_grant()),'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED');
-- Two valid calls have an honest answer of their own: person 1 already owns a business, and the draft is already prepared.
update calls set when_on='23505 SETUP_ALREADY_OWNS' where name='create a restaurant';
update calls set when_on='23505 STOCK_OPERATION_CONFLICT' where name='draft a delivery with a cost';
-- A normal account: every command is valid, and every read answers.
select is(pg_temp.try(call),when_on,'normal account: '||name) from calls order by n;
select is(pg_temp.rows_seen(),'6 3 3 1 2 1','normal account: row security shows bottles, deliveries, approvals, settings, venues and itself');
insert into kept values('summary',public.pilot_stock_summary(pg_temp.b(),pg_temp.v(),null,50));
select ok(jsonb_array_length(pg_temp.r('summary')->'rows')>0 and (pg_temp.r('summary')->>'total')::integer>0,'normal account: the stock summary has rows');
select is(pg_temp.disabled(1),null,'normal account: the actor is on');

-- An ordinary sign-in changes the account and does not write the actor row at all: its place in the table is the same.
reset role;
insert into kept select 'actor row',jsonb_build_object('ctid',ctid::text) from public.actors where id=pg_temp.person(1);
update auth.users set last_sign_in_at=now(),updated_at=now() where id=pg_temp.account(1);
select is(pg_temp.disabled(1),null,'a sign-in leaves the actor on');
select is((select ctid::text from public.actors where id=pg_temp.person(1)),pg_temp.r('actor row')->>'ctid','a sign-in does not write the actor row');

-- Deleted. The refusals are the ones each writer already gives. Setup, team, list and price functions check the account
-- themselves (0175), so for them only the restored account below shows what 0182 does.
update auth.users set deleted_at=now() where id=pg_temp.account(1);
select is(pg_temp.disabled(1),now(),'deleting the account turns the actor off in the same transaction');
set local role authenticated;
select is(pg_temp.try(call),when_gone,'deleted account: '||name) from calls order by n;
select is(pg_temp.rows_seen(),'0 0 0 0 0 0','deleted account: row security shows nothing');
select is(public.pilot_stock_summary(pg_temp.b(),pg_temp.v(),null,50),jsonb_build_object('rows','[]'::jsonb,'next',null,'total',0,'fingerprint',md5('')),'deleted account: the stock summary is empty');

-- Every change in this file has the same now(), so the actor gets an older time first: a later write to it would show.
reset role;
update public.actors set disabled_at=pg_temp.long_ago() where id=pg_temp.person(1);
update auth.users set updated_at=now() where id=pg_temp.account(1);
select is(pg_temp.disabled(1),pg_temp.long_ago(),'another change to a deleted account does not write the actor again');
-- Restored. The actor stays off until a database administrator turns it on.
update auth.users set deleted_at=null where id=pg_temp.account(1);
select is(pg_temp.disabled(1),pg_temp.long_ago(),'restoring the account leaves the actor off, with its own time');
set local role authenticated;
select is(pg_temp.try(call),when_off,'restored account: '||name) from calls order by n;
select is(pg_temp.rows_seen(),'0 0 0 0 0 0','restored account: row security shows nothing');
select is(public.pilot_stock_summary(pg_temp.b(),pg_temp.v(),null,50),jsonb_build_object('rows','[]'::jsonb,'next',null,'total',0,'fingerprint',md5('')),'restored account: the stock summary is empty');
select is(public.pilot_setup_status()->>'actor','disabled','restored account: the setup status says the actor is off');
reset role;
update public.actors set disabled_at=null where auth_user_id=pg_temp.account(1);
select is(pg_temp.disabled(1),null,'an administrator turns the actor on for a restored account');
set local role authenticated;
select is(pg_temp.try(call),when_on,'turned on again by an administrator: '||name) from calls order by n;

-- Anonymous.
reset role;
update auth.users set is_anonymous=true where id=pg_temp.account(1);
select is(pg_temp.disabled(1),now(),'an account that becomes anonymous turns the actor off');
set local role authenticated;
select is(pg_temp.try(call),when_gone,'anonymous account: '||name) from calls order by n;
select is(pg_temp.rows_seen(),'0 0 0 0 0 0','anonymous account: row security shows nothing');
select is(public.pilot_stock_summary(pg_temp.b(),pg_temp.v(),null,50),jsonb_build_object('rows','[]'::jsonb,'next',null,'total',0,'fingerprint',md5('')),'anonymous account: the stock summary is empty');
-- An actor cannot be turned on while the account is unusable: the row is written, with a new time.
reset role;
update public.actors set disabled_at=pg_temp.long_ago() where id=pg_temp.person(1);
update public.actors set disabled_at=null where id=pg_temp.person(1);
select is(pg_temp.disabled(1),now(),'an actor turned on too early stays off');
update public.actors set disabled_at=pg_temp.long_ago() where id=pg_temp.person(1);
update auth.users set is_anonymous=false where id=pg_temp.account(1);
select is(pg_temp.disabled(1),pg_temp.long_ago(),'and stays off, with its own time, when the account is no longer anonymous');

-- Already disabled, and everyone else.
update auth.users set deleted_at=now() where id=pg_temp.account(3);
select is(pg_temp.disabled(3),pg_temp.long_ago(),'an actor that was already off keeps its own time');
select is((select count(*)::integer from public.actors where id in (pg_temp.person(2),pg_temp.person(4),pg_temp.person(5)) and disabled_at is null),3,'other people are not touched');
set local role authenticated;
select pg_temp.as_user(4);
select lives_ok($$select public.pilot_read_venue_settings(pg_temp.b(),pg_temp.v())$$,'another person at the venue still reads');
reset role;

-- A failure stops the deletion.
create function pg_temp.refuse() returns trigger language plpgsql as $$begin raise exception using errcode='55000',message='SYNTHETIC_ACTOR_FAILURE';end$$;
create trigger synthetic_refuse before update on public.actors for each row execute function pg_temp.refuse();
select throws_ok($$update auth.users set deleted_at=now() where id='f1531000-0000-4000-8000-000000000004'$$,'55000','SYNTHETIC_ACTOR_FAILURE','when the actor cannot be turned off the deletion fails');
select is((select deleted_at from auth.users where id=pg_temp.account(4)),null,'and the account is not deleted');
drop trigger synthetic_refuse on public.actors;

select ok((select p.prosecdef and p.proconfig=array['search_path=""'] and pg_get_userbyid(p.proowner)='postgres' from pg_proc p where p.oid='setup_internal.disable_actor_with_account()'::regprocedure),
 'the trigger function runs as its owner with an empty search path');
select ok(not has_function_privilege(r,'setup_internal.disable_actor_with_account()','EXECUTE'),r||' cannot call the trigger function') from unnest(array['anon','authenticated','service_role']) r;
select is((select tgenabled::text from pg_trigger where tgrelid='auth.users'::regclass and tgname='on_auth_account_unusable'),'O','the trigger is on');

-- The older restaurant screens: memberships, not actors.
create temporary table old_calls(n integer generated always as identity,name text,call text,when_gone text);
grant all on old_calls to authenticated;
insert into auth.users(id,aud,role,email,created_at,updated_at) values('f1821000-0000-4000-9000-000000000001','authenticated','authenticated','older-182@example.test',now(),now());
insert into kept select 'older',jsonb_build_object('restaurant',restaurant_id) from public.memberships where user_id='f1821000-0000-4000-9000-000000000001';
insert into public.wines(id,restaurant_id,producer,name) values(pg_temp.k(200),(pg_temp.r('older')->>'restaurant')::uuid,'Synthetic producer','Synthetic older wine');
insert into public.inventory_items(restaurant_id,wine_id,quantity,unit_cost) values((pg_temp.r('older')->>'restaurant')::uuid,pg_temp.k(200),2,10);
select is((select count(*)::integer from public.actors where auth_user_id='f1821000-0000-4000-9000-000000000001'),0,'older screens: this account has no actor');
insert into old_calls(name,call,when_gone) values
('add a wine',format('insert into public.wines(restaurant_id,producer,name) values(%L,''Synthetic producer'',''Synthetic second'')',pg_temp.r('older')->>'restaurant'),'42501 new row violates row-level security policy for table "wines"'),
('add stock',format('insert into public.inventory_items(restaurant_id,wine_id,quantity,unit_cost) values(%L,%L,3,10)',pg_temp.r('older')->>'restaurant',pg_temp.k(200)),'42501 new row violates row-level security policy for table "inventory_items"'),
('add a wine list',format('insert into public.wine_lists(restaurant_id,name) values(%L,''Synthetic list'')',pg_temp.r('older')->>'restaurant'),'42501 new row violates row-level security policy for table "wine_lists"'),
('add a bin',format('insert into public.bins(restaurant_id,code) values(%L,''R4-S3'')',pg_temp.r('older')->>'restaurant'),'42501 new row violates row-level security policy for table "bins"'),
('mark a wine unavailable',format('select public.set_wine_availability(%L,''eightysixed'',null)',pg_temp.k(200)),'P0001 owner or manager role required to set availability'),
('record a pour',format('select public.record_pour(%L,150,''pour'',null)',pg_temp.k(200)),'42501 forbidden');
create function pg_temp.old_rows() returns text language sql as $$ select concat_ws(' ',(select count(*) from public.wines where restaurant_id=(pg_temp.r('older')->>'restaurant')::uuid),
 (select count(*) from public.memberships where restaurant_id=(pg_temp.r('older')->>'restaurant')::uuid),(select count(*) from public.restaurants where id=(pg_temp.r('older')->>'restaurant')::uuid)) $$;
select set_config('request.jwt.claims','{"sub":"f1821000-0000-4000-9000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is(pg_temp.try(call),'accepted','older screens, normal account: '||name) from old_calls order by n;
select is(pg_temp.old_rows(),'1 1 1','older screens, normal account: its rows are there');
reset role; update auth.users set deleted_at=now() where id='f1821000-0000-4000-9000-000000000001'; set local role authenticated;
select is(pg_temp.try(call),when_gone,'older screens, deleted account: '||name) from old_calls order by n;
select is(pg_temp.old_rows(),'0 0 0','older screens, deleted account: nothing is shown, not even its own membership');
reset role; update auth.users set deleted_at=null,is_anonymous=true where id='f1821000-0000-4000-9000-000000000001'; set local role authenticated;
select is(pg_temp.try(call),when_gone,'older screens, anonymous account: '||name) from old_calls order by n;
select is(pg_temp.old_rows(),'0 0 0','older screens, anonymous account: nothing is shown, not even its own membership');
reset role; update auth.users set is_anonymous=false where id='f1821000-0000-4000-9000-000000000001'; set local role authenticated;
select is(pg_temp.try(call),'accepted','older screens, restored account: '||name) from old_calls order by n;
select is(pg_temp.old_rows(),'1 1 1','older screens, restored account: its rows are back');
reset role;

-- Tasting notes: person A owns the older restaurant, person B works there, and each wrote one note. The statements name
-- no column, so only the UPDATE or DELETE policy decides which rows they reach.
create function pg_temp.reached(p_call text) returns text language plpgsql as $$
declare n bigint;
begin
 execute p_call;get diagnostics n=row_count;
 raise exception using errcode='ZZ182',message=n::text;
exception when others then
 if sqlstate='ZZ182' then return sqlerrm;end if;
 return sqlstate||' '||sqlerrm;
end $$;
create function pg_temp.notes_reached() returns text language sql as $$ select 'update '||pg_temp.reached('update public.wine_notes set body=''Synthetic change''')||', delete '||pg_temp.reached('delete from public.wine_notes') $$;
insert into auth.users(id,aud,role,email,created_at,updated_at) values('f1821000-0000-4000-9000-000000000002','authenticated','authenticated','notes-182@example.test',now(),now());
insert into public.memberships(user_id,restaurant_id,role) values('f1821000-0000-4000-9000-000000000002',(pg_temp.r('older')->>'restaurant')::uuid,'staff');
insert into public.wine_notes(restaurant_id,wine_id,author_user_id,body) select (pg_temp.r('older')->>'restaurant')::uuid,pg_temp.k(200),a,'Synthetic note'
 from unnest(array['f1821000-0000-4000-9000-000000000001','f1821000-0000-4000-9000-000000000002']::uuid[]) a;
set local role authenticated;
select is(pg_temp.notes_reached(),'update 1, delete 2','notes: an owner changes their own note and deletes any note');
select set_config('request.jwt.claims','{"sub":"f1821000-0000-4000-9000-000000000002","role":"authenticated"}',true);
select is(pg_temp.notes_reached(),'update 1, delete 1','notes: a live author changes and deletes their own note only');
reset role; update auth.users set deleted_at=now() where id='f1821000-0000-4000-9000-000000000002'; set local role authenticated;
select is(pg_temp.notes_reached(),'update 0, delete 0','notes: a deleted author reaches none');
reset role; update auth.users set deleted_at=null,is_anonymous=true where id='f1821000-0000-4000-9000-000000000002'; set local role authenticated;
select is(pg_temp.notes_reached(),'update 0, delete 0','notes: an anonymous author reaches none');
reset role; update auth.users set is_anonymous=false where id='f1821000-0000-4000-9000-000000000002'; set local role authenticated;
select is(pg_temp.notes_reached(),'update 1, delete 1','notes: a restored author reaches their own note again');
reset role; delete from public.memberships where user_id='f1821000-0000-4000-9000-000000000002' and restaurant_id=(pg_temp.r('older')->>'restaurant')::uuid; set local role authenticated;
select is(pg_temp.notes_reached(),'update 0, delete 0','notes: an author who left the restaurant reaches none');
reset role;
select is((select string_agg(p.oid::regprocedure::text,' ' order by p.oid::regprocedure::text collate "C") from pg_proc p where p.pronamespace='public'::regnamespace
 and p.proname in ('is_member','is_member_with_role','member_restaurant_ids','member_restaurant_ids_with_role')),
 'is_member(uuid) is_member_with_role(uuid,membership_role) member_restaurant_ids() member_restaurant_ids_with_role(membership_role)','the four membership functions exist once each, with the same arguments');
select ok(p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=public'] and not has_function_privilege('public',p.oid,'EXECUTE') and pg_get_userbyid(p.proowner)='postgres' and has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE'),p.proname||' keeps its owner and grants')
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('is_member','is_member_with_role','member_restaurant_ids','member_restaurant_ids_with_role');
select * from finish();
