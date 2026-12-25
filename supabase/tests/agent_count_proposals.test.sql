-- 0172 agent exact-count proposals. Run as postgres against the bootstrapped candidate; rollback-only.
-- Actors (fixtures/0153 + 0154): 1 full receive/cost/correct/count, 2 costless receiver (no count),
-- 3 correct-only (given count here, catalog removed), 4 catalog read-only, 5 legacy membership only.
-- The agent proposes an exact count; a person confirms, rejects or undoes it through the 0168 writers.
-- Deferred 0168 integrity triggers are flushed with SET CONSTRAINTS ALL IMMEDIATE after each direct writer call.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.pid(i integer) returns uuid language sql immutable as $$ select ('f1720000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1721000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.skey(i integer) returns uuid language sql immutable as $$ select ('f1722000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary table count_results(key text primary key,value jsonb);
grant all on count_results to authenticated;
create function pg_temp.got(k text) returns jsonb language sql security definer as $$ select value from count_results where key=k $$;
create function pg_temp.lot_of(receipt uuid) returns uuid language sql security definer as $$
 select lot_id from public.stock_cellar where receipt_id=receipt limit 1 $$;
create function pg_temp.loc(lot uuid) returns uuid language sql security definer as $$
 select a.custody_location_id from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=lot and a.kind='available_sealed' and a.unit_kind='package' limit 1 $$;
create function pg_temp.balance(lot uuid) returns bigint language sql security definer as $$
 select sb.quantity from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=lot and a.kind='available_sealed' and a.unit_kind='package' limit 1 $$;
create function pg_temp.live_sealed(lot uuid) returns bigint language sql security definer as $$
 select count(*) from public.physical_bottles where lot_id=lot and status='sealed' and not retired $$;
create function pg_temp.all_bottles(lot uuid) returns bigint language sql security definer as $$ select count(*) from public.physical_bottles where lot_id=lot $$;
create function pg_temp.remaining(b uuid) returns integer language sql security definer as $$ select remaining_ml from public.physical_bottles where id=b $$;
create function pg_temp.ops(k uuid) returns bigint language sql security definer as $$ select count(*) from public.stock_operations where operation_key=k $$;
create function pg_temp.payload_of(k uuid) returns jsonb language sql security definer as $$ select canonical_payload from public.stock_operations where operation_key=k $$;
create function pg_temp.sessions() returns bigint language sql security definer as $$ select count(*) from public.pilot_count_sessions where owner_tenant_id='f1534000-0000-4000-8000-000000000001' $$;
create function pg_temp.digest(i integer) returns text language sql security definer as $$ select digest from public.agent_proposals where id=pg_temp.pid(i) $$;
create function pg_temp.status(i integer) returns text language sql security definer as $$ select status||'/'||undo_state from public.agent_proposals where id=pg_temp.pid(i) $$;
create function pg_temp.lot1() returns uuid language sql security definer as $$ select (value->>'lot')::uuid from count_results where key='receive' $$;
create function pg_temp.bottle1() returns uuid language sql security definer as $$ select (value->'bottleIds'->>0)::uuid from count_results where key='materialize' $$;
create function pg_temp.sealed(lot uuid,n integer) returns jsonb language sql as $$
 select jsonb_build_object('kind','sealed','lotId',lot,'custodyLocationId',pg_temp.loc(lot),'countedPackages',n) $$;
create function pg_temp.bottle(b uuid,ml integer) returns jsonb language sql as $$
 select jsonb_build_object('kind','bottle','bottleId',b,'countedRemainingMl',ml) $$;
create function pg_temp.propose(i integer,k integer,items jsonb,venue uuid default 'f1535000-0000-4000-8000-000000000001',proposer text default 'agent') returns jsonb language sql as $$
 select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001',venue,pg_temp.pid(i),'count.commit',
 jsonb_build_object('items',items,'operationKey',pg_temp.key(k)),proposer,'count_agent') $$;
create function pg_temp.confirm(i integer,d text default null) returns jsonb language sql as $$
 select public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),coalesce(d,pg_temp.digest(i))) $$;
create function pg_temp.reject(i integer,reason text) returns jsonb language sql as $$
 select public.pilot_agent_reject('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),pg_temp.digest(i),reason) $$;
create function pg_temp.undo(i integer,k integer) returns jsonb language sql as $$
 select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),pg_temp.digest(i),
 case when k is null then null else pg_temp.key(k) end,'Synthetic count undo') $$;
create function pg_temp.sorted(a text[]) returns text[] language sql immutable as $$ select array(select x from unnest(a) x order by x collate "C") $$;
create function pg_temp.keys(j jsonb) returns text[] language sql immutable as $$ select array(select k from jsonb_object_keys(j) k order by k collate "C") $$;
create function pg_temp.view(i integer) returns jsonb language sql as $$
 select public.pilot_agent_view_proposal('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i)) $$;
create function pg_temp.counts() returns jsonb language sql as $$
 select public.pilot_agent_list_proposals_by_kind('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',array['count.commit']) $$;
create function pg_temp.physical_command(n integer,b uuid,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 jsonb_build_object('version',1,'operationKey',pg_temp.skey(n),'actorId','f1532000-0000-4000-8000-000000000001',
 'tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001','bottleId',b,
 'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,
 'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra from public.pilot_stock_bottles s where bottle_id=b$$;
create function pg_temp.physical(n integer,c jsonb) returns jsonb language sql as $$
 select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(n),c) $$;
-- A person's own zero-variance recount of exactly the selected items: begin v2, then commit every item at its counted value.
create function pg_temp.recount(n integer,sel jsonb) returns jsonb language plpgsql as $$
declare b jsonb;
begin
 b:=public.pilot_begin_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(n),sel);
 return public.pilot_commit_count('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(n+1),
  jsonb_build_object('version',2,'kind','physical_count','actorId',b->'scope'->'actorId','tenantId','f1534000-0000-4000-8000-000000000001',
  'venueId','f1535000-0000-4000-8000-000000000001','operationKey',pg_temp.skey(n+1),'sessionId',b->'sessionId',
  'entries',coalesce((select jsonb_agg(jsonb_build_object('bottleId',s->'bottleId','lotId',s->'lotId','wineId',s->'wineId','capturedCapacityMl',s->'capturedCapacityMl',
   'expectedVersion',s->'stateVersion','expectedRemainingMl',s->'remainingMl','expectedStatus','open','targetRemainingMl',s->'remainingMl','note',null) order by s->>'bottleId')
   from jsonb_array_elements(b->'bottles') s),'[]'),
  'sealedEntries',coalesce((select jsonb_agg(jsonb_build_object('lotId',s->'lotId','custodyLocationId',s->'custodyLocationId','expectedPostingVersion',s->'postingVersion',
   'expectedPackages',s->'packageCount','targetPackages',s->'packageCount','note',null) order by s->>'lotId',s->>'custodyLocationId')
   from jsonb_array_elements(b->'lots') s),'[]')));
end $$;

-- Grants: the two new reads are for signed-in people only; the internal schema stays closed.
select ok(has_function_privilege('authenticated','public.pilot_agent_view_proposal(uuid,uuid,uuid)','EXECUTE')
 and has_function_privilege('authenticated','public.pilot_agent_list_proposals_by_kind(uuid,uuid,text[])','EXECUTE'),'grants: authenticated can read count proposals through the RPCs');
select ok(not has_function_privilege('anon','public.pilot_agent_view_proposal(uuid,uuid,uuid)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_agent_list_proposals_by_kind(uuid,uuid,text[])','EXECUTE'),'grants: anon and service_role cannot read count proposals');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='agent_internal'
 and (has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE'))),
 'grants: no API role can execute an agent_internal function');
select ok(exists(select 1 from pg_constraint where conrelid='public.agent_proposals'::regclass and conname='agent_proposals_kind_check'
 and pg_get_constraintdef(oid) like '%count.commit%'),'schema: the kind check admits count.commit');
-- Lock order: every count path takes the grant gate and grant rows (lock_venue_authority) before its proposal row lock and before the count writers.
select ok((select bool_and(strpos(p.prosrc,'lock_venue_authority')>0 and strpos(p.prosrc,'lock_venue_authority')<strpos(p.prosrc,'for update')
 and (strpos(p.prosrc,'pilot_begin_count')=0 or strpos(p.prosrc,'for update')<strpos(p.prosrc,'pilot_begin_count')))
 from pg_proc p where p.oid in ('agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)'::regprocedure,'agent_internal.count_confirm(uuid,uuid,uuid,text)'::regprocedure,
 'agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)'::regprocedure,'agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)'::regprocedure,
 'agent_internal.count_reject(uuid,uuid,uuid,text,text)'::regprocedure,'agent_internal.count_undo(uuid,uuid,uuid,text,uuid,text)'::regprocedure)),
 'lock order: grant gate, then the proposal row, then the count writers');
select ok((select strpos(prosrc,'grant_membership_gate(false)')>0 and strpos(prosrc,'grant_membership_gate(false)')<strpos(prosrc,'for share')
 and strpos(prosrc,'for share')<strpos(prosrc,'for update') and strpos(prosrc,'for update')<strpos(prosrc,'lock_physical_scope')
 from pg_proc where oid='stock_internal.lock_exact_count_scope(uuid,uuid)'::regprocedure),'lock order: the count writers take the gate, actor, grants, then stock');

set local role authenticated;
select pg_temp.as_actor(1);
-- Stock to count: three sealed 375 ml packages, materialized; one bottle opened.
insert into count_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic count fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"3","cost":null}'));
update count_results set value=value||jsonb_build_object('lot',pg_temp.lot_of((value->>'receipt_id')::uuid)) where key='receive';
insert into count_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(2),
 jsonb_build_object('version',1,'lotId',pg_temp.lot1())));
select pg_temp.physical(3,pg_temp.physical_command(3,pg_temp.bottle1(),'open','{"preservationMethod":"none"}'));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.balance(pg_temp.lot1()),2::bigint,'setup: two sealed packages remain after one bottle opened');

-- Propose: a pending proposal with a frozen basis, no ledger row, no count session.
insert into count_results values('p1',pg_temp.propose(1,1,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),3),pg_temp.bottle(pg_temp.bottle1(),300))));
select is(pg_temp.got('p1')->>'status','pending','propose: the count proposal is pending');
select is(pg_temp.got('p1')->>'kind','count.commit','propose: the kind is count.commit');
select is(pg_temp.ops(pg_temp.key(1)),0::bigint,'propose: no ledger operation');
select is(pg_temp.sessions(),0::bigint,'propose: no count session is opened');
select is(jsonb_array_length(pg_temp.got('p1')->'items'),2,'propose: the view carries both counted items');
select is((select i->>'expectedRemainingMl' from jsonb_array_elements(pg_temp.got('p1')->'items') i where i->>'kind'='bottle'),'375','propose: the basis freezes the bottle''s current volume');
select is((select i->>'expectedPackages' from jsonb_array_elements(pg_temp.got('p1')->'items') i where i->>'kind'='sealed'),'2','propose: the basis freezes the sealed package count');
select ok(not (pg_temp.got('p1')::text ~* 'cost|price|amount|currency'),'propose: the view carries no cost field');
select is(pg_temp.propose(1,1,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),300),pg_temp.sealed(pg_temp.lot1(),3))),pg_temp.got('p1'),'propose: the same request in another order replays the same view');
select throws_ok($$select pg_temp.propose(1,1,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),4)))$$,'23505','STOCK_OPERATION_CONFLICT','propose: the same id with other counts conflicts');
select throws_ok($$select pg_temp.propose(2,1,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),4)))$$,'23505','STOCK_OPERATION_CONFLICT','propose: a live operation key cannot be proposed twice');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),4)),null)$$,'22023','AGENT_PROPOSAL_SCOPE_UNSUPPORTED','propose: personal scope is refused');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),4)),'f1535000-0000-4000-8000-000000000001','person')$$,'22023','STOCK_COMMAND_INVALID','propose: only the agent proposes a count');
select throws_ok($$select pg_temp.propose(2,2,(select jsonb_agg(pg_temp.bottle(gen_random_uuid(),1)) from generate_series(1,101)))$$,'22023','STOCK_COMMAND_INVALID','propose: more than 100 items is refused');
select throws_ok($$select pg_temp.propose(2,2,(select jsonb_agg(pg_temp.bottle(gen_random_uuid(),1)||jsonb_build_object('pad',repeat('x',200))) from generate_series(1,200)))$$,'22023','STOCK_COMMAND_INVALID','propose: an oversized payload is refused before insert');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),300),pg_temp.bottle(pg_temp.bottle1(),200)))$$,'22023','STOCK_COMMAND_INVALID','propose: a repeated item is refused');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),400)))$$,'22023','STOCK_COMMAND_INVALID','propose: more than the bottle holds is refused');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.bottle('f1729000-0000-4000-8000-000000000001',100)))$$,'22023','AGENT_COUNT_ITEM_UNAVAILABLE','propose: an item that cannot be counted here is refused');
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(jsonb_build_object('kind','sealed','lotId',pg_temp.lot1(),'countedPackages',1)))$$,'22023','STOCK_COMMAND_INVALID','propose: an incomplete item is refused');
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),1)))$$,'42501','STOCK_PERMISSION_DENIED','propose: an actor without can_count cannot propose a count');
reset role;
update public.scope_grants set can_count=true,can_view_catalog=false where id='f1536000-0000-4000-8000-000000000003';
set local role authenticated;
select pg_temp.as_actor(3);
select throws_ok($$select pg_temp.propose(2,2,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),1)))$$,'42501','STOCK_PERMISSION_DENIED','propose: can_count without can_view_catalog cannot propose');

-- Visibility: count proposals and their basis need can_view_catalog; the receiving list never carries them.
select is(jsonb_array_length(pg_temp.counts()),0,'visibility: without can_view_catalog the count list is empty');
select throws_ok($$select pg_temp.view(1)$$,'42501','STOCK_PERMISSION_DENIED','visibility: without can_view_catalog the basis is not readable');
select pg_temp.as_actor(4);
select is(jsonb_array_length(pg_temp.counts()),1,'visibility: a catalog reader sees the count proposal');
select ok(not (pg_temp.counts()->0 ? 'items'),'visibility: the list returns a summary without basis items');
select is((pg_temp.counts()->0->'summary'->>'itemCount')::integer,2,'visibility: the summary counts the items');
select is(jsonb_array_length(pg_temp.view(1)->'items'),2,'visibility: the view call returns the basis items');
-- Shape pins: the app parses these strictly, so the exact keys and the number types are part of the contract.
select is(pg_temp.keys(pg_temp.counts()->0),pg_temp.sorted(array['version','id','kind','scopeKind','businessId','venueId','proposer','agentRole',
 'operationKey','digest','status','undoState','undoEligible','canUndo','failureCode','result','undoResult','createdAt','decidedAt','createdByMe','summary','events']),
 'shape: the count summary has the receiving view keys');
select is(pg_temp.keys(pg_temp.counts()->0->'summary'),pg_temp.sorted(array['itemCount','bottleCount','sealedCount','venueName','undoRestoresWithNewBottles']),
 'shape: the count summary block');
select is(pg_temp.keys(pg_temp.view(1)),pg_temp.sorted(pg_temp.keys(pg_temp.counts()->0)||array['items']),'shape: the view is the summary plus items');
select is(pg_temp.keys(pg_temp.view(1)->'items'->0),pg_temp.sorted(array['kind','bottleId','lotId','wineName','locationLabel','capturedCapacityMl',
 'expectedRemainingMl','countedRemainingMl','stateVersion']),'shape: a bottle item');
select is(pg_temp.keys(pg_temp.view(1)->'items'->1),pg_temp.sorted(array['kind','lotId','custodyLocationId','wineName','locationLabel',
 'expectedPackages','countedPackages','postingVersion']),'shape: a sealed item');
select ok((select bool_and(jsonb_typeof(pg_temp.view(1)->'items'->0->k)='number') from unnest(array['capturedCapacityMl','expectedRemainingMl','countedRemainingMl','stateVersion']) k)
 and (select bool_and(jsonb_typeof(pg_temp.view(1)->'items'->1->k)='number') from unnest(array['expectedPackages','countedPackages','postingVersion']) k)
 and (select bool_and(jsonb_typeof(pg_temp.view(1)->'summary'->k)='number') from unnest(array['itemCount','bottleCount','sealedCount']) k),
 'shape: counts, volumes and versions are JSON numbers');
select pg_temp.as_actor(1);
select is((select count(*)::integer from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) x where x->>'kind'='count.commit'),0,
 'visibility: the receiving list carries no count proposal');
select throws_ok($$select public.pilot_agent_list_proposals_by_kind('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',array['stock.anything'])$$,'22023','STOCK_COMMAND_INVALID','visibility: an unknown kind filter is refused');

-- Confirm: authority and digest first, then begin v2 + commit as the confirming person.
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.confirm(1)$$,'42501','STOCK_PERMISSION_DENIED','confirm: an actor without can_count cannot confirm');
select pg_temp.as_actor(1);
select throws_ok($$select pg_temp.confirm(1,repeat('0',64))$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','confirm: a wrong digest is refused');
insert into count_results values('c1',pg_temp.confirm(1));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.got('c1')->>'status','executed','confirm: the count executes');
select is(pg_temp.keys(pg_temp.got('c1')->'result'),pg_temp.sorted(array['sessionId','cutoff','beginOperationKey','commitOperationKey']),'shape: the result block hides the raw writer result');
select is(pg_temp.ops(pg_temp.key(1)),1::bigint,'confirm: exactly one count operation under the proposal key');
select is(pg_temp.balance(pg_temp.lot1()),3::bigint,'confirm: the sealed balance is the counted three');
select is(pg_temp.live_sealed(pg_temp.lot1()),3::bigint,'confirm: a count-up adds a sealed bottle');
select is(pg_temp.remaining(pg_temp.bottle1()),300,'confirm: the open bottle holds the counted volume');
select is(pg_temp.confirm(1)->'result',pg_temp.got('c1')->'result','confirm: a repeated confirm returns the stored result');
select is(pg_temp.ops(pg_temp.key(1)),1::bigint,'confirm: the repeat writes nothing');
select ok((pg_temp.got('c1')->>'canUndo')::boolean and (pg_temp.got('c1')->>'undoEligible')::boolean,'confirm: the executed count can be undone');
select is(pg_temp.got('c1')->'summary'->>'undoRestoresWithNewBottles','false','confirm: undoing a count-up retires bottles, it creates none');

-- Undo: a compensating exact count back to the frozen pre-count quantities, as the undoing person.
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.undo(1,11)$$,'42501','STOCK_PERMISSION_DENIED','undo: an actor without can_count cannot undo');
select pg_temp.as_actor(1);
select throws_ok($$select pg_temp.undo(1,null)$$,'22023','STOCK_COMMAND_INVALID','undo: an undo key is required');
insert into count_results values('u1',pg_temp.undo(1,11));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.got('u1')->>'undoState','undone','undo: the proposal is undone');
select is(pg_temp.balance(pg_temp.lot1()),2::bigint,'undo: the sealed balance is back to two');
select is(pg_temp.live_sealed(pg_temp.lot1()),2::bigint,'undo: the added sealed bottle is retired');
select is(pg_temp.remaining(pg_temp.bottle1()),375,'undo: the open bottle is back to its pre-count volume');
select is(pg_temp.ops(pg_temp.key(11)),1::bigint,'undo: one compensating count operation under the undo key');
select ok(pg_temp.payload_of(pg_temp.key(11))::text like '%Undo of agent proposal '||pg_temp.pid(1)||'%','undo: the compensating count names the proposal it undoes');
select is(pg_temp.undo(1,11),pg_temp.got('u1'),'undo: the same undo key replays');
select throws_ok($$select pg_temp.undo(1,12)$$,'23505','AGENT_PROPOSAL_ALREADY_UNDONE','undo: a second undo is refused');

-- Any later touch blocks undo: a zero-variance recount of the bottle, then of the sealed lot.
insert into count_results values('p2',pg_temp.propose(2,2,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),250))));
insert into count_results values('c2',pg_temp.confirm(2));
select pg_temp.recount(20,jsonb_build_object('version',2,'bottleIds',jsonb_build_array(pg_temp.bottle1()),'lotLocations','[]'::jsonb));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.remaining(pg_temp.bottle1()),250,'blocked undo: the recount changed no volume');
select is(pg_temp.view(2)->>'undoEligible','false','blocked undo: the view says the count can no longer be undone');
select throws_ok($$select pg_temp.undo(2,13)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','blocked undo: a zero-variance bottle recount blocks undo');
select is(pg_temp.remaining(pg_temp.bottle1()),250,'blocked undo: nothing changed');
insert into count_results values('p3',pg_temp.propose(3,3,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),2))));
insert into count_results values('c3',pg_temp.confirm(3));
select pg_temp.recount(22,jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.lot1(),'custodyLocationId',pg_temp.loc(pg_temp.lot1())))));
set constraints all immediate;
set constraints all deferred;
select throws_ok($$select pg_temp.undo(3,14)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','blocked undo: a zero-variance sealed recount blocks undo');

-- A count-down undo restores the balance with new sealed bottle rows, and the view says so.
insert into count_results values('p4',pg_temp.propose(4,4,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),1))));
select is(pg_temp.got('p4')->'summary'->>'undoRestoresWithNewBottles','true','count-down: the view says an undo would add new bottle rows');
insert into count_results values('c4',pg_temp.confirm(4));
insert into count_results values('before-undo-4',jsonb_build_object('n',pg_temp.all_bottles(pg_temp.lot1())));
select is(pg_temp.balance(pg_temp.lot1()),1::bigint,'count-down: the balance is the counted one');
select is(pg_temp.live_sealed(pg_temp.lot1()),1::bigint,'count-down: a sealed bottle is retired');
insert into count_results values('u4',pg_temp.undo(4,15));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.balance(pg_temp.lot1()),2::bigint,'count-down undo: the balance is restored');
select is(pg_temp.live_sealed(pg_temp.lot1()),2::bigint,'count-down undo: two live sealed bottles again');
select is(pg_temp.all_bottles(pg_temp.lot1()),(pg_temp.got('before-undo-4')->>'n')::bigint+1,'count-down undo: the restored bottle is a new row; the retired one stays retired');

-- Stale: the counted bottle changed after the proposal; confirm writes nothing and opens no session.
insert into count_results values('p5',pg_temp.propose(5,5,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),200))));
select pg_temp.physical(30,pg_temp.physical_command(30,pg_temp.bottle1(),'pour','{"amountMl":25}'));
insert into count_results values('sessions-before-5',jsonb_build_object('n',pg_temp.sessions()));
select is(pg_temp.confirm(5)->>'status','stale','stale: a changed bottle makes the proposal stale');
select is(pg_temp.ops(pg_temp.key(5)),0::bigint,'stale: no count operation');
select is(pg_temp.sessions(),(pg_temp.got('sessions-before-5')->>'n')::bigint,'stale: the begin is rolled back');
select is(pg_temp.confirm(5)->>'status','stale','stale: a repeated confirm returns the stale outcome');
select throws_ok($$select pg_temp.undo(5,16)$$,'23505','AGENT_COUNT_NOT_EXECUTED','stale: a stale count cannot be undone, with the count refusal');

-- Failed: the commit key was used directly with other details; the writer's refusal is stored.
insert into count_results values('p6',pg_temp.propose(6,6,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),200))));
select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(6),
 '{"version":1,"kind":"receive","source_ref":"Synthetic key collision","approval_id":"f1537400-0000-4000-8000-000000000003","package_id":"f1537300-0000-4000-8000-000000000003","package_count":"1","cost":null}');
insert into count_results values('c6',pg_temp.confirm(6));
select is(pg_temp.got('c6')->>'status','failed','failed: a refused commit marks the proposal failed');
select ok(pg_temp.got('c6')->>'failureCode' ~ '^(STOCK|PHYSICAL)_','failed: the refusal code is stored');
select is(pg_temp.remaining(pg_temp.bottle1()),225,'failed: the bottle is unchanged');

-- Reject: can_count, a plain reason; a rejected proposal is closed.
insert into count_results values('p7',pg_temp.propose(7,7,jsonb_build_array(pg_temp.bottle(pg_temp.bottle1(),100))));
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.reject(7,'Wrong shelf')$$,'42501','STOCK_PERMISSION_DENIED','reject: an actor without can_count cannot reject');
select pg_temp.as_actor(1);
select throws_ok($$select pg_temp.reject(7,' padded ')$$,'22023','STOCK_COMMAND_INVALID','reject: a reason must be plain text');
select is(pg_temp.reject(7,'Wrong shelf')->>'status','rejected','reject: the proposal is rejected');
select is(pg_temp.reject(7,'Wrong shelf')->>'status','rejected','reject: a repeat returns the same outcome');
select throws_ok($$select pg_temp.confirm(7)$$,'23505','AGENT_PROPOSAL_CLOSED','reject: a rejected proposal cannot be confirmed');
select throws_ok($$select pg_temp.undo(7,17)$$,'23505','AGENT_COUNT_NOT_EXECUTED','reject: a rejected count cannot be undone, with the count refusal');

-- Receiving undo after an agent count-up on the same lot is refused until the count is undone.
reset role;
update public.scope_grants set can_count=true where id='f1536000-0000-4000-8000-000000000001';
set local role authenticated;
insert into count_results values('r1',public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(20),'receive.commit',
 jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000002','packageId','f1537300-0000-4000-8000-000000000002','packageCount','2','sourceRef','Synthetic count delivery','operationKey',pg_temp.key(20)),
 'agent','receiving_agent'));
select throws_ok($$select pg_temp.undo(20,24)$$,'23505','AGENT_PROPOSAL_NOT_EXECUTED','receiving: a pending receiving undo keeps the 0170 refusal code');
insert into count_results values('rc1',pg_temp.confirm(20));
update count_results set value=value||jsonb_build_object('lot',pg_temp.lot_of((value->'result'->>'receipt_id')::uuid)) where key='rc1';
select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.skey(40),
 jsonb_build_object('version',1,'lotId',pg_temp.got('rc1')->'lot'));
set constraints all immediate;
set constraints all deferred;
insert into count_results values('p8',pg_temp.propose(8,8,jsonb_build_array(pg_temp.sealed((pg_temp.got('rc1')->>'lot')::uuid,3))));
insert into count_results values('c8',pg_temp.confirm(8));
select is(pg_temp.balance((pg_temp.got('rc1')->>'lot')::uuid),3::bigint,'receiving guard: the agent counted the delivery up to three');
select is(public.pilot_agent_view_proposal('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(20))->>'undoEligible','false',
 'receiving guard: the receiving view says the delivery can no longer be undone');
select throws_ok($$select pg_temp.undo(20,21)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','receiving guard: a receiving undo after an agent count-up is refused');
select is(pg_temp.balance((pg_temp.got('rc1')->>'lot')::uuid),3::bigint,'receiving guard: nothing was reversed');
insert into count_results values('u8',pg_temp.undo(8,22));
set constraints all immediate;
set constraints all deferred;
insert into count_results values('ru1',pg_temp.undo(20,23));
select is(pg_temp.got('ru1')->>'undoState','undone','receiving guard: once the count is undone the delivery can be undone');
select is(pg_temp.balance((pg_temp.got('rc1')->>'lot')::uuid),0::bigint,'receiving guard: the balance is zero');
select is(pg_temp.live_sealed((pg_temp.got('rc1')->>'lot')::uuid),0::bigint,'receiving guard: no live bottle is left behind');

-- History: every decision left an event; the event rows stay immutable.
reset role;
select is((select array_agg(event_kind order by occurred_at,id) from public.agent_proposal_events where proposal_id=pg_temp.pid(1)),array['proposed','executed','undone'],'history: propose, execute and undo are recorded');
select is((select detail->>'reason' from public.agent_proposal_events where proposal_id=pg_temp.pid(1) and event_kind='undone'),'Synthetic count undo','history: the undo reason is kept');
select is((select count(*)::integer from public.agent_proposal_events where proposal_id=pg_temp.pid(5) and event_kind='stale'),1,'history: one stale event');
-- Count undo refusals from the 0168 writers: a permission refusal stays a permission refusal; only a stale or
-- binding refusal means the counted items changed. The writer's command builder is stubbed; the suite rolls back.
set local role authenticated;
select pg_temp.as_actor(1);
insert into count_results values('p9',pg_temp.propose(9,9,jsonb_build_array(pg_temp.sealed(pg_temp.lot1(),(pg_temp.balance(pg_temp.lot1())+1)::integer))));
insert into count_results values('c9',pg_temp.confirm(9));
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.status(9),'executed/not_undone','writer refusals: the count ran');
reset role;
create or replace function agent_internal.count_command(t uuid,v uuid,a uuid,k uuid,b jsonb,bt jsonb,st jsonb,note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$begin raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end $$;
set local role authenticated;
select throws_ok($$select pg_temp.undo(9,25)$$,'42501','STOCK_PERMISSION_DENIED','writer refusals: a writer permission refusal is the permission refusal');
reset role;
create or replace function agent_internal.count_command(t uuid,v uuid,a uuid,k uuid,b jsonb,bt jsonb,st jsonb,note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$begin raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end $$;
set local role authenticated;
select throws_ok($$select pg_temp.undo(9,26)$$,'22023','AGENT_COUNT_UNDO_UNAVAILABLE','writer refusals: a binding refusal means the items changed');
reset role;
create or replace function agent_internal.count_command(t uuid,v uuid,a uuid,k uuid,b jsonb,bt jsonb,st jsonb,note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$begin raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;
set local role authenticated;
select throws_ok($$select pg_temp.undo(9,27)$$,'22023','PHYSICAL_COMMAND_INVALID','writer refusals: any other writer refusal is not reported as a changed item');
reset role;
create or replace function agent_internal.count_command(t uuid,v uuid,a uuid,k uuid,b jsonb,bt jsonb,st jsonb,note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$begin raise exception using errcode='42501',message='Synthetic native privilege fault';end $$;
set local role authenticated;
select throws_ok($$select pg_temp.undo(9,28)$$,'42501','Synthetic native privilege fault','writer refusals: a native privilege fault stays a fault, not a refusal');
reset role;
select is(pg_temp.status(9),'executed/not_undone','writer refusals: a refused undo leaves the count in place');
select * from finish();
