-- Actual transaction/executor proof. All fixtures roll back. No external Auth claim.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table physical_test_results(key text primary key,result jsonb);
grant all on physical_test_results to authenticated;
create function pg_temp.physical_key(n integer) returns uuid language sql as $$select ('f1548000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.physical_call(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(n),c)$$;
create function pg_temp.physical_command(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 jsonb_build_object('version',1,'operationKey',pg_temp.physical_key(n),'actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','bottleId',b,
 'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,
 'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra from public.pilot_stock_bottles s where bottle_id=b$$;
create function pg_temp.collection_call(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_collection('f1544000-0000-4000-8000-000000000001',null,pg_temp.physical_key(n),c)$$;
select ok(not has_function_privilege('anon','public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb)','EXECUTE'),'anonymous physical executor denied');
select ok(not has_function_privilege('service_role','public.pilot_commit_collection(uuid,uuid,uuid,jsonb)','EXECUTE'),'service role cannot impersonate collection owner');
select ok(not has_table_privilege('authenticated','public.physical_bottles','INSERT,UPDATE,DELETE'),'physical projection mutation denied');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into physical_test_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic physical fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"2","cost":null}'));
update physical_test_results t set result=result||jsonb_build_object('testLotId',(select lot_id from public.stock_cellar where receipt_id=(t.result->>'receipt_id')::uuid)) where key='receive';
select is((select count(*) from public.pilot_stock_bottles),0::bigint,'read does not materialize bottles');
insert into physical_test_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(2),
 jsonb_build_object('version',1,'lotId',(select result->>'testLotId' from physical_test_results where key='receive'))));
select is((select count(*) from public.pilot_stock_bottles),2::bigint,'two exact bottles materialized');
select is((select sum(remaining_ml) from public.pilot_stock_bottles),750::bigint,'captured 375ml capacity conserved');
insert into physical_test_results values('open-command',pg_temp.physical_command(3,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'open','{"preservationMethod":"none"}'));
insert into physical_test_results values('open',pg_temp.physical_call(3,(select result from physical_test_results where key='open-command')));
select is((select result->'postState'->>'status' from physical_test_results where key='open'),'open','opening changes physical status');
select ok((pg_temp.physical_call(3,(select result from physical_test_results where key='open-command'))->>'replayed')::boolean,'lost acknowledgment replay returns exact receipt');
select throws_ok($$select pg_temp.physical_call(3,(select result||'{"preservationMethod":"argon"}'::jsonb from physical_test_results where key='open-command'))$$,'23505','PHYSICAL_OPERATION_CONFLICT','same operation key changed bytes denied');
select throws_ok($$select pg_temp.physical_call(4,(select jsonb_set(result,'{operationKey}',to_jsonb(pg_temp.physical_key(4))) from physical_test_results where key='open-command'))$$,'PT409','PHYSICAL_STALE_STATE','stale bottle prestate returns final conflict without PostgREST retry');
insert into physical_test_results values('pour',pg_temp.physical_call(5,pg_temp.physical_command(5,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":125}')));
select is((select result->'postState'->>'remainingMl' from physical_test_results where key='pour'),'250','physical pour depletes exact ml');
select throws_ok($$select pg_temp.physical_call(6,pg_temp.physical_command(6,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":251}'))$$,'22023','PHYSICAL_INSUFFICIENT_VOLUME','cannot pour beyond physical remainder');
insert into physical_test_results values('pos',public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(7),
 '{"version":1,"kind":"observe","sourceSystem":"synthetic_toast","sourceEventId":"sale-1","sourceRevision":"1","packageId":"f1537300-0000-4000-8000-000000000001","quantityMl":125,"financialStatus":"sale","occurredAt":"2026-10-11T00:00:00Z","sourceRef":"Synthetic sale","provenance":"synthetic"}'));
insert into physical_test_results values('pos-link',public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(8),
 jsonb_build_object('version',1,'kind','link','observationId',(select result->>'observationId' from physical_test_results where key='pos'),'physicalEventId',(select result->>'eventId' from physical_test_results where key='pour'))));
select is((select remaining_ml from public.pilot_stock_bottles where status='open'),250,'POS observation/link does not double deplete');
insert into physical_test_results values('undo',pg_temp.physical_call(9,pg_temp.physical_command(9,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.physical_key(5),'restoreMl',125,'confirmsSameBottlePresent',true))));
select is((select result->'postState'->>'remainingMl' from physical_test_results where key='undo'),'375','undo restores exact identified bottle');
select throws_ok($$select pg_temp.physical_call(10,pg_temp.physical_command(10,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.physical_key(5),'restoreMl',125,'confirmsSameBottlePresent',true)))$$,'22023','PHYSICAL_REVERSAL_INVALID','second reversal rejected');
insert into physical_test_results values('session',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(11),
 jsonb_build_object('version',1,'bottleIds',jsonb_build_array((select result->'bottleIds'->0 from physical_test_results where key='materialize')),'lotIds',jsonb_build_array((select result->'testLotId' from physical_test_results where key='receive')))));
select is((select result->>'operationKey' from physical_test_results where key='session'),pg_temp.physical_key(11)::text,'begin receipt binds operation key');
select ok((select result->'display'->'bottles'->0 ? 'wineName' from physical_test_results where key='session'),'cutoff labels persisted');
insert into physical_test_results values('count-command',(select jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.physical_key(12),'sessionId',result->'sessionId',
 'entries',jsonb_build_array(((result->'bottles'->0)-'tenantId'-'venueId'-'remainingMl'-'stateVersion'-'status')||jsonb_build_object('expectedVersion',result->'bottles'->0->'stateVersion','expectedRemainingMl',result->'bottles'->0->'remainingMl','expectedStatus','open','targetRemainingMl',350,'note',null)),
 'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',result->'lots'->0->'lotId','custodyLocationId',result->'lots'->0->'custodyLocationId','expectedPostingVersion',result->'lots'->0->'postingVersion','expectedPackages',result->'lots'->0->'packageCount','targetPackages',2,'note',null))) from physical_test_results where key='session'));
insert into physical_test_results values('count',public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(12),(select result from physical_test_results where key='count-command')));
select is((select remaining_ml from public.pilot_stock_bottles where status='open'),350,'open count variance persisted');
select is((select count(*) from public.pilot_stock_bottles where status='sealed'),2::bigint,'sealed count creates exact variance bottles');
select ok((public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(12),(select result from physical_test_results where key='count-command'))->>'replayed')::boolean,'count retry does not repeat variance');
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(13),
 jsonb_build_object('version',1,'kind','reverse','receipt_id',(select result->'receipt_id' from physical_test_results where key='receive'),'source_ref','Synthetic correction','reason','Synthetic count-created availability must not undo open bottle'))$$,
 '22023','STOCK_REVERSAL_UNAVAILABLE','correction cannot retire consumed lot even after positive sealed count variance');
insert into physical_test_results values('identity',pg_temp.collection_call(20,'{"version":1,"kind":"identity","producerName":"Synthetic collector producer","wineName":"Synthetic private wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Owner reviewed synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}'));
insert into physical_test_results values('location',pg_temp.collection_call(21,'{"version":1,"kind":"location","name":"Synthetic cellar","parentLocationId":null,"locationKind":"personal_cellar"}'));
insert into physical_test_results values('add-command',jsonb_build_object('version',1,'kind','add','packageId',(select result->'packageId' from physical_test_results where key='identity'),'packageCount',2,'locationId',(select result->'locationId' from physical_test_results where key='location'),'sourceRef','Synthetic personal acquisition','consent',true,'consentVersion','collection-v1'));
insert into physical_test_results values('add',pg_temp.collection_call(22,(select result from physical_test_results where key='add-command')));
select is((select count(*) from public.pilot_stock_bottles where venue_id is null),2::bigint,'personal scope has exact physical inventory without fake venue');
select ok((pg_temp.collection_call(22,(select result from physical_test_results where key='add-command'))->>'replayed')::boolean,'personal add lost acknowledgment is replay-safe');
insert into physical_test_results values('room',pg_temp.collection_call(23,jsonb_build_object('version',1,'kind','location','name','Synthetic rack','parentLocationId',(select result->'locationId' from physical_test_results where key='location'),'locationKind','bin')));
insert into physical_test_results values('move',pg_temp.collection_call(24,jsonb_build_object('version',1,'kind','move','bottleId',(select result->'bottleIds'->0 from physical_test_results where key='add'),'locationId',(select result->'locationId' from physical_test_results where key='room'),'expectedVersion',0)));
select is((select count(distinct custody_location_id) from public.pilot_stock_bottles where venue_id is null),2::bigint,'personal location move conserves exact inventory');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select count(*) from public.pilot_stock_bottles where venue_id is null),0::bigint,'another actor cannot read personal inventory');
select throws_ok($$select pg_temp.collection_call(25,(select result from physical_test_results where key='add-command'))$$,'42501','PHYSICAL_PERMISSION_DENIED','non-owner cannot add personal inventory');
select throws_ok($$select pg_temp.physical_call(3,(select result from physical_test_results where key='open-command'))$$,'42501','PHYSICAL_PERMISSION_DENIED','service replay still requires current capability');
reset role;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.pilot_wines where name='Synthetic private wine'),0::bigint,'owner private assertion is not publicly approved catalog data');
reset role;
create function pg_temp.physical_corrupt() returns trigger language plpgsql as $$begin
 if current_setting('physical_test.corruption',true)='result' and new.kind='physical_service' then
 new.result:=new.result-'postState';
 elsif current_setting('physical_test.corruption',true)='count_payload' and new.kind='physical_count' then
 new.canonical_payload:=jsonb_set(new.canonical_payload,'{4}',(new.canonical_payload->4)-'entries');
 new.payload_sha256:=pg_catalog.sha256(pg_catalog.convert_to(new.canonical_payload::text,'UTF8'));
 end if;return new;end $$;
create trigger physical_test_corrupt_operation before insert on public.stock_operations for each row execute function pg_temp.physical_corrupt();
select set_config('physical_test.corruption','result',true);
select throws_ok($$select pg_temp.physical_call(14,pg_temp.physical_command(14,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":1}'))$$,
 '23514','PHYSICAL_RESULT_BINDING','missing physical result key rejected transactionally');
select set_config('physical_test.corruption','',true);
insert into physical_test_results values('zero-session',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(14),
 jsonb_build_object('version',1,'bottleIds',jsonb_build_array((select result->'bottleIds'->0 from physical_test_results where key='materialize')),'lotIds',jsonb_build_array((select result->'testLotId' from physical_test_results where key='receive')))));
insert into physical_test_results values('zero-command',(select jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.physical_key(15),'sessionId',result->'sessionId',
 'entries',jsonb_build_array(((result->'bottles'->0)-'tenantId'-'venueId'-'remainingMl'-'stateVersion'-'status')||jsonb_build_object('expectedVersion',result->'bottles'->0->'stateVersion','expectedRemainingMl',result->'bottles'->0->'remainingMl','expectedStatus','open','targetRemainingMl',350,'note',null)),
 'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',result->'lots'->0->'lotId','custodyLocationId',result->'lots'->0->'custodyLocationId','expectedPostingVersion',result->'lots'->0->'postingVersion','expectedPackages',result->'lots'->0->'packageCount','targetPackages',2,'note',null))) from physical_test_results where key='zero-session'));
-- Forward0161 validates direct RPC protocol even before session reconciliation.
select throws_ok($$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(15),(select result||'{"version":null}'::jsonb from physical_test_results where key='zero-command'))$$,'22023','PHYSICAL_COMMAND_INVALID','null count protocol version rejected');
select throws_ok($$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(15),(select result||'{"version":"2"}'::jsonb from physical_test_results where key='zero-command'))$$,'22023','PHYSICAL_COMMAND_INVALID','string count protocol version rejected');
select throws_ok($$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(15),(select result||'{"version":2.0}'::jsonb from physical_test_results where key='zero-command'))$$,'22023','PHYSICAL_COMMAND_INVALID','noncanonical numeric count protocol version rejected');
select set_config('physical_test.corruption','count_payload',true);
select throws_ok($$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(15),(select result from physical_test_results where key='zero-command'))$$,
 '23514','PHYSICAL_EXACT_COUNT_BINDING','self-hashed count payload missing entries rejected');
select set_config('physical_test.corruption','',true);
drop trigger physical_test_corrupt_operation on public.stock_operations;
insert into physical_test_results values('zero-count',public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(15),(select result from physical_test_results where key='zero-command')));
select is((select result->'sealedEntries'->0->'postingVersion' from physical_test_results where key='zero-count'),
 (select result->'lots'->0->'postingVersion' from physical_test_results where key='zero-session'),'zero sealed variance keeps posting version');
select throws_ok($$update public.physical_bottles set state_version=state_version+1 where id=(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize');set constraints all immediate$$,
 '23514','PHYSICAL_EVENT_STATE_DRIFT','unrecorded physical state version cannot commit');
select throws_ok($$select pg_temp.collection_call(25,jsonb_build_object('version',1,'kind','photo','bottleId',(select result->'bottleIds'->0 from physical_test_results where key='add'),
 'objectPath','f1544000-0000-4000-8000-000000000001/'||(select result->'bottleIds'->>0 from physical_test_results where key='add')||'/f1549000-0000-4000-8000-000000000001.png',
 'sha256',repeat('a',64),'mimeType','image/png','byteSize',10,'capturedAt','2026-10-11T00:00:00Z','semantics','exact_bottle','rights','owner-created'))$$,
 '22023','COLLECTION_PHOTO_UNAVAILABLE','photo metadata cannot refer to an absent Storage object');
select throws_ok($$select public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(27),'{"version":1,"kind":"observe","sourceSystem":"synthetic_toast","sourceEventId":"sale-null","sourceRevision":"1","packageId":"f1537300-0000-4000-8000-000000000001","quantityMl":125,"financialStatus":"sale","occurredAt":null,"sourceRef":"Synthetic invalid sale","provenance":"synthetic"}')$$,'22023','POS_OBSERVATION_INVALID','null POS observation date is normalized and rejected');
select throws_ok($$select pg_temp.collection_call(28,'{"version":1,"kind":"identity","producerName":"Synthetic producer","wineName":"Synthetic null vintage","vintageKind":null,"vintageYear":null,"volumeMl":750,"sourceRef":"Synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}')$$,'22023','PHYSICAL_COMMAND_INVALID','null personal vintage kind rejected before admission');
select ok((select pg_get_constraintdef(oid) like '%reason_code IS NOT NULL%' from pg_constraint where conrelid='public.stock_movements'::regclass and conname='stock_movements_check'),'reverse movement requires an explicit reason');
select ok(exists(select 1 from pg_indexes where schemaname='public' and indexname='physical_events_bottle_version_key'),'physical history versions cannot fork');
select ok((public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(8),
 jsonb_build_object('version',1,'kind','link','observationId',(select result->>'observationId' from physical_test_results where key='pos'),'physicalEventId',(select result->>'eventId' from physical_test_results where key='pour')))->>'replayed')::boolean,'existing POS link replays its receipt after later physical undo');
insert into physical_test_results values('unlinked-pour',pg_temp.physical_call(30,pg_temp.physical_command(30,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":25}')));
insert into physical_test_results values('unlinked-undo',pg_temp.physical_call(31,pg_temp.physical_command(31,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.physical_key(30),'restoreMl',25,'confirmsSameBottlePresent',true))));
insert into physical_test_results values('unlinked-pos',public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(32),
 '{"version":1,"kind":"observe","sourceSystem":"manual_pos","sourceEventId":"undone-sale","sourceRevision":"1","packageId":"f1537300-0000-4000-8000-000000000001","quantityMl":25,"financialStatus":"sale","occurredAt":"2026-10-11T00:00:00Z","sourceRef":"Synthetic reviewed sale","provenance":"manual"}'));
select throws_ok($$select public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(33),
 jsonb_build_object('version',1,'kind','link','observationId',(select result->>'observationId' from physical_test_results where key='unlinked-pos'),'physicalEventId',(select result->>'eventId' from physical_test_results where key='unlinked-pour')))$$,'22023','POS_MATCH_UNAVAILABLE','new POS link cannot corroborate a previously undone pour');
insert into physical_test_results values('v1-session',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(34),
 jsonb_build_object('version',1,'bottleIds',jsonb_build_array((select result->'bottleIds'->0 from physical_test_results where key='materialize')))));
insert into physical_test_results values('v1-command',(select jsonb_build_object('version',1,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.physical_key(35),'sessionId',result->'sessionId',
 'entries',jsonb_build_array(((result->'bottles'->0)-'tenantId'-'venueId'-'remainingMl'-'stateVersion'-'status')||jsonb_build_object('expectedVersion',result->'bottles'->0->'stateVersion','expectedRemainingMl',result->'bottles'->0->'remainingMl','expectedStatus','open','targetRemainingMl',350,'note',null))) from physical_test_results where key='v1-session'));
insert into physical_test_results values('v1-count',public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(35),(select result from physical_test_results where key='v1-command')));
select is((select result->>'version' from physical_test_results where key='v1-count'),'1','v1 count remains compatible with forward cutoff binding');
select ok((public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(35),(select result from physical_test_results where key='v1-command'))->>'replayed')::boolean,'v1 count retry returns the unchanged receipt');
create function pg_temp.physical_corrupt_event() returns trigger language plpgsql as $$begin
 if current_setting('physical_test.event_corruption',true)='movement' then
 new.movement_id:=(select movement_id from public.physical_stock_events where id=(select (result->>'eventId')::uuid from physical_test_results where key='pour'));
 elsif current_setting('physical_test.event_corruption',true)='chain' then
 new.before_state:=jsonb_set(new.before_state,'{remainingMl}','349');
 end if;return new;end $$;
create trigger a_physical_test_corrupt_event before insert on public.physical_stock_events for each row execute function pg_temp.physical_corrupt_event();
select set_config('physical_test.event_corruption','movement',true);
select throws_ok($$select pg_temp.physical_call(36,pg_temp.physical_command(36,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":1}'))$$,'23514','PHYSICAL_MOVEMENT_BINDING','event cannot borrow another operation movement');
select set_config('physical_test.event_corruption','chain',true);
select throws_ok($$select pg_temp.physical_call(36,pg_temp.physical_command(36,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":1}'))$$,'23514','PHYSICAL_EVENT_CHAIN','event before state must equal previous immutable after state');
select set_config('physical_test.event_corruption','',true);
drop trigger a_physical_test_corrupt_event on public.physical_stock_events;
insert into physical_test_results values('stale-session',public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(40),
 jsonb_build_object('version',1,'bottleIds',jsonb_build_array((select result->'bottleIds'->0 from physical_test_results where key='materialize')))));
insert into physical_test_results values('stale-command',(select jsonb_build_object('version',2,'kind','physical_count','actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.physical_key(41),'sessionId',result->'sessionId',
 'entries',jsonb_build_array(((result->'bottles'->0)-'tenantId'-'venueId'-'remainingMl'-'stateVersion'-'status')||jsonb_build_object('expectedVersion',result->'bottles'->0->'stateVersion','expectedRemainingMl',result->'bottles'->0->'remainingMl','expectedStatus','open','targetRemainingMl',350,'note',null)), 'sealedEntries','[]'::jsonb) from physical_test_results where key='stale-session'));
insert into physical_test_results values('post-cutoff-pour',pg_temp.physical_call(42,pg_temp.physical_command(42,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='materialize'),'pour','{"amountMl":1}')));
select throws_ok($$select public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(41),(select result from physical_test_results where key='stale-command'))$$,'PT409','PHYSICAL_COUNT_STALE_CUTOFF','post-cutoff service blocks stale count with final HTTP conflict');
select throws_ok($$select pg_temp.collection_call(43,jsonb_build_object('version',1,'kind','move','bottleId',(select result->'bottleIds'->0 from physical_test_results where key='add'),'locationId',(select result->'locationId' from physical_test_results where key='location'),'expectedVersion',0))$$,'PT409','PHYSICAL_STALE_STATE','personal move stale prestate returns final HTTP conflict');
-- A refused bottle setup may be discarded on the device that sent it. That relies on two things: the exact refusal, and a used key replaying before it.
create function pg_temp.setup_call(n integer,lot uuid) returns jsonb language sql as $$select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(n),jsonb_build_object('version',1,'lotId',lot))$$;
create function pg_temp.received_lot(n integer,packages text) returns uuid language plpgsql as $$declare r jsonb;begin
 r:=public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.physical_key(n),
 jsonb_build_object('version',1,'kind','receive','source_ref','Synthetic setup fixture','approval_id','f1537400-0000-4000-8000-000000000001','package_id','f1537300-0000-4000-8000-000000000001','package_count',packages,'cost',null));
 return (select lot_id from public.stock_cellar where receipt_id=(r->>'receipt_id')::uuid);end $$;
insert into physical_test_results values('setup-lot',to_jsonb(pg_temp.received_lot(50,'1'))),('large-lot',to_jsonb(pg_temp.received_lot(51,'1001')));
select ok((select count(*)=2 from physical_test_results where key in ('setup-lot','large-lot') and jsonb_typeof(result)='string'),'both setup deliveries were received');
insert into physical_test_results values('setup',pg_temp.setup_call(52,(select (result#>>'{}')::uuid from physical_test_results where key='setup-lot')));
insert into physical_test_results values('setup-open',pg_temp.physical_call(53,pg_temp.physical_command(53,(select (result->'bottleIds'->>0)::uuid from physical_test_results where key='setup'),'open','{"preservationMethod":"none"}')));
select throws_ok($$select pg_temp.setup_call(54,'f1549000-0000-4000-8000-0000000000ff')$$,'22023','PHYSICAL_LOT_UNAVAILABLE','setup of a missing lot is refused');
select throws_ok($$select pg_temp.setup_call(55,(select (result#>>'{}')::uuid from physical_test_results where key='setup-lot'))$$,'22023','PHYSICAL_LOT_UNAVAILABLE','new setup of a lot with no sealed bottles left is refused');
select throws_ok($$select pg_temp.setup_call(56,(select (result#>>'{}')::uuid from physical_test_results where key='large-lot'))$$,'22023','PHYSICAL_LOT_UNAVAILABLE','setup of a 1,001-bottle lot is refused');
select is((select count(*) from public.stock_operations where operation_key in (pg_temp.physical_key(54),pg_temp.physical_key(55),pg_temp.physical_key(56))),0::bigint,'a refused setup records nothing under its key');
select is(pg_temp.setup_call(52,(select (result#>>'{}')::uuid from physical_test_results where key='setup-lot')),(select result||'{"replayed":true}'::jsonb from physical_test_results where key='setup'),'a recorded setup replays its receipt after its sealed bottles are gone');
-- Scope for the next two: the fixture's business and personal tenants, inserted by this transaction, so other runs' committed ledger rows never count.
-- Proves every exact package and ml movement this suite made conserves each lot.
select ok(not exists(select 1 from public.stock_postings where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002','f1544000-0000-4000-8000-000000000001') group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0),'all exact package and ml movements conserve');
-- Proves every balance this suite produced equals the sum of its immutable postings.
select ok(not exists(select 1 from public.stock_balances b where b.owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002','f1544000-0000-4000-8000-000000000001') and b.quantity<>(select sum(p.quantity_delta::numeric) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)),'all projections equal immutable postings');
select lives_ok('set constraints all immediate','complete actual executors pass deferred integrity');
select * from finish();
