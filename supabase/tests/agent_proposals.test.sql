-- 0170 agent receiving proposals. Run as postgres against the bootstrapped candidate; rollback-only.
-- Actors (fixtures/0153 + 0154): 1 full receive/cost/correct + personal context, 2 costless receiver,
-- 3 correct-only, 4 catalog read-only, 5 legacy membership only. Business A venue A1 holds every grant.
-- One session cannot hold a second committed transaction, so true two-session concurrency is proved in
-- e2e/pilot-proposal-receiving.test.ts (parallel confirms); this file proves the replay branch it lands on.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(91);
\ir fixtures/0154_physical_stock.sql
set constraints all deferred;
update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.pid(i integer) returns uuid language sql immutable as $$ select ('f1700000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1701000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.payload(k integer,pkg integer default 1,n text default '2') returns jsonb language sql immutable as $$
 select jsonb_build_object('approvalId','f1537400-0000-4000-8000-'||lpad(pkg::text,12,'0'),'packageId','f1537300-0000-4000-8000-'||lpad(pkg::text,12,'0'),
 'packageCount',n,'sourceRef','Synthetic agent delivery','operationKey',pg_temp.key(k)) $$;
create function pg_temp.propose(i integer,k integer,pkg integer default 1) returns jsonb language sql as $$
 select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),'receive.commit',pg_temp.payload(k,pkg),'agent','receiving_agent') $$;
create function pg_temp.digest(i integer) returns text language sql security definer as $$ select digest from public.agent_proposals where id=pg_temp.pid(i) $$;
create function pg_temp.status(i integer) returns text language sql security definer as $$ select status||'/'||undo_state from public.agent_proposals where id=pg_temp.pid(i) $$;
create function pg_temp.ops(k integer) returns bigint language sql security definer as $$ select count(*) from public.stock_operations where operation_key=pg_temp.key(k) $$;
create function pg_temp.confirm(i integer,d text default null) returns jsonb language sql as $$
 select public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),coalesce(d,pg_temp.digest(i))) $$;
create function pg_temp.undo(i integer,k integer) returns jsonb language sql as $$
 select public.pilot_agent_undo('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(i),pg_temp.digest(i),pg_temp.key(k),'Synthetic undo') $$;
create temporary table agent_results(key text primary key,value jsonb);
grant all on agent_results to authenticated;

-- Field-level grants: no direct read of raw proposal or event rows.
select ok(not has_table_privilege('authenticated','public.agent_proposals','SELECT') and not has_table_privilege('authenticated','public.agent_proposal_events','SELECT'),'field grants: authenticated has no table SELECT on proposals or events');
select ok(not has_column_privilege('authenticated','public.agent_proposals','binding','SELECT'),'field grants: the cost-bearing binding column is not readable');
select ok(not has_table_privilege('service_role','public.agent_proposals','SELECT,INSERT,UPDATE,DELETE'),'field grants: service_role has no proposal table ACL');
select ok(not has_function_privilege('anon','public.pilot_agent_confirm(uuid,uuid,uuid,text)','EXECUTE') and not has_function_privilege('service_role','public.pilot_agent_confirm(uuid,uuid,uuid,text)','EXECUTE'),'field grants: anon and service_role cannot confirm');
select is((select count(*)::integer from pg_policies where schemaname='public' and tablename in ('agent_proposals','agent_proposal_events')),2,'policies: one scope read policy per table');

-- Lock order: each writer, and each internal count writer a wrapper dispatches to, takes 0164's grant gate
-- (lock_venue_authority -> lock_receiving_authority, then tenant and venue) before its first row lock, and the
-- count writers reach the 0168 writers (grant gate, grants, then stock) only after that.
select ok((select bool_and(strpos(p.prosrc,'lock_venue_authority')>0 and strpos(p.prosrc,'lock_venue_authority')<strpos(p.prosrc,'for update')
  and (strpos(p.prosrc,'pilot_begin_count')=0 or (strpos(p.prosrc,'for update')<strpos(p.prosrc,'pilot_begin_count')
   and strpos(p.prosrc,'pilot_begin_count')<strpos(p.prosrc,'pilot_commit_count'))))
 and (select strpos(prosrc,'lock_receiving_authority')>0 and strpos(prosrc,'lock_receiving_authority')<strpos(prosrc,'public.tenants')
  from pg_proc where oid='agent_internal.lock_venue_authority(uuid,uuid)'::regprocedure)
 from pg_proc p where p.oid in ('public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text)'::regprocedure,'public.pilot_agent_confirm(uuid,uuid,uuid,text)'::regprocedure,
 'public.pilot_agent_reject(uuid,uuid,uuid,text,text)'::regprocedure,'public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text)'::regprocedure,
 'agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)'::regprocedure,'agent_internal.count_confirm(uuid,uuid,uuid,text)'::regprocedure,
 'agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)'::regprocedure,'agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)'::regprocedure,
 'agent_internal.count_reject(uuid,uuid,uuid,text,text)'::regprocedure,'agent_internal.count_undo(uuid,uuid,uuid,text,uuid,text)'::regprocedure)),'lock order: grant gate precedes every proposal row lock');
select ok((select strpos(prosrc,'grant_membership_gate(false)')>0 and strpos(prosrc,'grant_membership_gate(false)')<strpos(prosrc,'for share')
 from pg_proc where oid='stock_internal.lock_receiving_authority(uuid,uuid)'::regprocedure),'lock order: the shared gate precedes actor SHARE and grant UPDATE');

set local role authenticated;
select pg_temp.as_actor(1);
select throws_ok($$select * from public.agent_proposals$$,'42501',null,'field grants: a direct proposal read is refused');
select throws_ok($$select * from public.agent_proposal_events$$,'42501',null,'field grants: a direct event read is refused');

-- Proposal-only: proposing writes a pending proposal and its event, never a ledger row.
insert into agent_results values('p1',pg_temp.propose(1,1));
select is((select value->>'status' from agent_results where key='p1'),'pending','proposal-only: propose leaves the proposal pending');
select is(pg_temp.ops(1),0::bigint,'proposal-only: propose writes no ledger operation');
select is((select value->'events'->0->>'kind' from agent_results where key='p1'),'proposed','proposal-only: the proposed event is recorded');
select is(pg_temp.propose(1,1),(select value from agent_results where key='p1'),'proposal-only: an identical propose replays the same view');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(1),'receive.commit',pg_temp.payload(1,1,'3'),'agent','receiving_agent')$$,
 '23505','STOCK_OPERATION_CONFLICT','proposal-only: the same proposal id with a different payload conflicts');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(1),'receive.commit',pg_temp.payload(99,1,'2'),'agent','receiving_agent')$$,
 '23505','STOCK_OPERATION_CONFLICT','proposal-only: the same proposal id with a different operationKey conflicts');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(1),'receive.commit',jsonb_set(pg_temp.payload(1,1,'2'),'{operationKey}','null'::jsonb),'agent','receiving_agent')$$,
 '22023','STOCK_COMMAND_INVALID','proposal-only: retry with null operationKey is refused');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(98),'receive.commit',jsonb_set(pg_temp.payload(98,1,'2'),'{operationKey}','null'::jsonb),'agent','receiving_agent')$$,
 '22023','STOCK_COMMAND_INVALID','proposal-only: fresh propose with null operationKey is refused');
select ok((select (value->'summary'->>'producerName') is not null and (value->'summary'->>'wineName') is not null and (value->'summary'->>'volumeMl') is not null and (value->'summary'->>'venueName') is not null from agent_results where key='p1'),
 'proposal-only: summary carries authoritative wine identity, volume and venue name');
select pg_temp.as_actor(4);
select throws_ok($$select pg_temp.propose(9,9)$$,'42501','STOCK_PERMISSION_DENIED','proposal-only: a catalog-only actor cannot propose a receive');

-- A wrong hash is refused, before anything else changes.
select pg_temp.as_actor(1);
select throws_ok($$select pg_temp.confirm(1,repeat('0',64))$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','wrong hash: a different digest is refused');
select is(pg_temp.ops(1),0::bigint,'wrong hash: no ledger row');
reset role;
update public.agent_proposals set binding=jsonb_set(binding,'{package_count}','"9"') where id=pg_temp.pid(1);
set local role authenticated;
select throws_ok($$select pg_temp.confirm(1)$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','wrong hash: a stored binding that no longer matches its digest is refused');
reset role;
update public.agent_proposals set binding=jsonb_set(binding,'{package_count}','"2"') where id=pg_temp.pid(1);
set local role authenticated;

-- Confirm executes once; a second confirm (the path a concurrent confirm takes after the row lock) returns the same result.
insert into agent_results values('c1',pg_temp.confirm(1));
select is((select value->>'status' from agent_results where key='c1'),'executed','confirm: the proposal executes');
select is(pg_temp.ops(1),1::bigint,'confirm: exactly one ledger operation');
select is(pg_temp.confirm(1)->'result',(select value->'result' from agent_results where key='c1'),'confirm: a repeated confirm returns the same stored result');
select is(pg_temp.ops(1),1::bigint,'confirm: the repeat writes no second ledger operation');
select is((select count(*) from public.stock_cellar where receipt_id=((select value->'result'->>'receipt_id' from agent_results where key='c1'))::uuid),1::bigint,'confirm: the receipt is in the cellar');

-- Authorize before replay: actor, scope, capability and digest are all checked before an executed result is returned.
select pg_temp.as_actor(5);
select throws_ok($$select pg_temp.confirm(1)$$,'42501','STOCK_PERMISSION_DENIED','authorize before replay: a legacy-only actor gets no stored result');
select pg_temp.as_actor(4);
select throws_ok($$select pg_temp.confirm(1)$$,'42501','STOCK_PERMISSION_DENIED','authorize before replay: an actor without can_receive gets no stored result');
select pg_temp.as_actor(1);
select throws_ok($$select public.pilot_agent_confirm('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.pid(1),pg_temp.digest(1))$$,'42501','STOCK_PERMISSION_DENIED','authorize before replay: another venue scope gets no stored result');
select throws_ok($$select pg_temp.confirm(1,repeat('a',64))$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','authorize before replay: a wrong digest gets no stored result');
select pg_temp.as_actor(2);
insert into agent_results values('p2',pg_temp.propose(2,2,3));
insert into agent_results values('c2',pg_temp.confirm(2));
select is((select value->>'status' from agent_results where key='c2'),'executed','authorize before replay: the costless receiver executes its own proposal');
reset role;
update public.scope_grants set revoked_at=now(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1536000-0000-4000-8000-000000000002';
set local role authenticated;
select throws_ok($$select pg_temp.confirm(2)$$,'42501','STOCK_PERMISSION_DENIED','authorize before replay: a revoked grant gets no stored result');

-- A changed basis gives stale, with no ledger row.
select pg_temp.as_actor(1);
insert into agent_results values('p3',pg_temp.propose(3,3,2));
reset role;
update public.pilot_catalog_approvals set withdrawn_at=now(),withdrawn_by='f1531000-0000-4000-8000-000000000001' where id='f1537400-0000-4000-8000-000000000002';
set local role authenticated;
select is(pg_temp.confirm(3)->>'status','stale','stale: a withdrawn approval makes the proposal stale');
select is(pg_temp.ops(3),0::bigint,'stale: no ledger row');
select is(pg_temp.confirm(3)->>'status','stale','stale: a repeated confirm returns the stale outcome, still with no ledger row');
select is(pg_temp.propose(3,3,2)->>'status','stale','propose replay: a retried propose returns its proposal after the basis changed');

-- Lock order and retries: transient errors are rethrown and leave the proposal pending; only a real refusal fails it.
reset role;
create schema agent_test;
create function agent_test.raise_configured() returns trigger language plpgsql as $$
begin if coalesce(current_setting('agent_test.sqlstate',true),'')<>'' then
 raise exception using errcode=current_setting('agent_test.sqlstate'),message='SYNTHETIC_TRANSIENT';end if;return new;end $$;
create trigger agent_test_transient before insert on public.stock_operations for each row execute function agent_test.raise_configured();
set local role authenticated;
insert into agent_results values('p4',pg_temp.propose(4,4,3));
select set_config('agent_test.sqlstate','40001',true);
select throws_ok($$select pg_temp.confirm(4)$$,'40001','SYNTHETIC_TRANSIENT','retries: 40001 serialization failure is rethrown');
select set_config('agent_test.sqlstate','40P01',true);
select throws_ok($$select pg_temp.confirm(4)$$,'40P01','SYNTHETIC_TRANSIENT','retries: 40P01 deadlock is rethrown');
select set_config('agent_test.sqlstate','55P03',true);
select throws_ok($$select pg_temp.confirm(4)$$,'55P03','SYNTHETIC_TRANSIENT','retries: 55P03 lock unavailable is rethrown');
select set_config('agent_test.sqlstate','23505',true);
select throws_ok($$select pg_temp.confirm(4)$$,'23505','SYNTHETIC_TRANSIENT','retries: a 23505 without a ledger code is rethrown, not taken as a refusal');
select set_config('agent_test.sqlstate','',true);
select is(pg_temp.status(4),'pending/not_undone','retries: a transient error leaves the proposal pending');
select is(pg_temp.ops(4),0::bigint,'retries: a transient error leaves no ledger row');
-- A real refusal: the key was used directly with different details.
select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(4),
 jsonb_build_object('version',1,'kind','receive','approval_id','f1537400-0000-4000-8000-000000000003','package_id','f1537300-0000-4000-8000-000000000003','package_count','5','source_ref','Direct entry','cost',null));
select is(pg_temp.confirm(4)->>'failureCode','STOCK_OPERATION_CONFLICT','retries: a real refusal marks the proposal failed with its code');
select is(pg_temp.status(4),'failed/not_undone','retries: the refused proposal is failed');
select is(pg_temp.confirm(4)->>'failureCode','STOCK_OPERATION_CONFLICT','retries: a repeated confirm returns the same failed outcome');
select is(pg_temp.ops(4),1::bigint,'retries: only the direct entry exists for that key');

-- Prepared cost is bound to the creator's own frozen draft.
create function pg_temp.cost_draft(draft_id uuid,k uuid) returns jsonb language sql as $$
 select jsonb_build_object('version',2,'scope',jsonb_build_object('actorUserId',auth.uid(),'businessId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001'),
 'query','synthetic','packageCount','4','sourceRef','Synthetic costed delivery','costAmount','12.50','costCurrency','EUR','costConfirmed',true,
 'attempt',jsonb_build_object('operationKey',k,'candidate',jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003',
 'producerName','Synthetic producer','wineName','Synthetic wine','vintageKind','year','vintageYear',2020,'packageKind','bottle','volumeMl',1500,'countryCode',null,'canonicalIdentity','synthetic 2020 1500 ml'))) $$;
create function pg_temp.cost_submission(k uuid) returns jsonb language sql as $$
 select jsonb_build_object('operationKey',k,'approvalId','f1537400-0000-4000-8000-000000000003','packageId','f1537300-0000-4000-8000-000000000003','packageCount',4,
 'packageVolumeMl',1500,'sourceRef','Synthetic costed delivery','expectedActorUserId',auth.uid(),'cost',jsonb_build_object('costMinor','1250','currency','EUR','basis','per_package')) $$;
select pg_temp.as_actor(1);
select public.pilot_write_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000001',0,'save',pg_temp.cost_draft('f1702000-0000-4000-8000-000000000001',pg_temp.key(5)));
select public.pilot_write_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000001',1,'prepare',pg_temp.cost_submission(pg_temp.key(5)));
select throws_ok($$select public.pilot_write_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000002',0,'save',pg_temp.cost_draft('f1702000-0000-4000-8000-000000000002',pg_temp.key(6)))$$,
 '23505',null,'prepared cost: one active cost draft per actor and venue');
insert into agent_results values('p5',public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(5),'receive.commit_prepared_cost',
 '{"draftId":"f1702000-0000-4000-8000-000000000001","revision":2}','agent','receiving_agent'));
select is((select value->>'operationKey' from agent_results where key='p5'),pg_temp.key(5)::text,'prepared cost: the proposal key is the draft''s own operation key');
select is((select value->'summary'->>'hasCost' from agent_results where key='p5'),'true','prepared cost: the summary says a cost exists');
select ok((select value::text not like '%1250%' from agent_results where key='p5'),'prepared cost: the non-cost view carries no amount');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(6),'receive.commit_prepared_cost','{"draftId":"f1702000-0000-4000-8000-000000000001","revision":2}','agent','receiving_agent')$$,
 '23505','STOCK_OPERATION_CONFLICT','prepared cost: one pending proposal per draft');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(6),'receive.commit_prepared_cost','{"draftId":"f1702000-0000-4000-8000-000000000001","revision":1}','agent','receiving_agent')$$,
 '23505','STOCK_OPERATION_CONFLICT','prepared cost: a stale draft revision cannot be bound');
select is((public.pilot_agent_read_proposal_cost('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(5))->'cost'->>'costMinor'),'1250','prepared cost: the creator reads cost through the cost-gated path');
reset role;
update public.scope_grants set can_receive=true,enter_cost=true,view_cost=true where id='f1536000-0000-4000-8000-000000000003';
set local role authenticated;
select pg_temp.as_actor(3);
select throws_ok($$select public.pilot_agent_read_proposal_cost('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(5))$$,'42501','STOCK_PERMISSION_DENIED','prepared cost: another cost-capable actor cannot read the cost');
select throws_ok($$select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(7),'receive.commit_prepared_cost','{"draftId":"f1702000-0000-4000-8000-000000000001","revision":2}','agent','receiving_agent')$$,
 '42501','STOCK_PERMISSION_DENIED','prepared cost: another actor cannot bind someone else''s draft');
select throws_ok($$select pg_temp.confirm(5)$$,'42501','STOCK_PERMISSION_DENIED','prepared cost: only the creator can confirm');
select is((select count(*)::integer from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(5)::text),0,'prepared cost: the proposal is private to its creator');
select pg_temp.as_actor(1);
insert into agent_results values('c5',pg_temp.confirm(5));
select is((select value->>'status' from agent_results where key='c5'),'executed','prepared cost: the creator confirms and it executes');
select is((select amount_minor from public.stock_receipt_costs where receipt_id=((select value->'result'->>'receipt_id' from agent_results where key='c5'))::uuid),1250::bigint,'prepared cost: the frozen cost is recorded');
select is(public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(5),'receive.commit_prepared_cost',
 '{"draftId":"f1702000-0000-4000-8000-000000000001","revision":2}','agent','receiving_agent')->>'status','executed','propose replay: a retried prepared-cost propose returns its proposal after the draft was recorded');
select is(public.pilot_read_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000001')->>'state','recorded','prepared cost: the draft is recorded');
-- Prepared-cost proposal freezes authoritative wine identity and turns stale if the catalog wine metadata changes before confirm.
select public.pilot_write_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000009',0,'save',pg_temp.cost_draft('f1702000-0000-4000-8000-000000000009',pg_temp.key(45)));
select public.pilot_write_receiving_cost_draft('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1702000-0000-4000-8000-000000000009',1,'prepare',pg_temp.cost_submission(pg_temp.key(45)));
insert into agent_results values('p45',public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(45),'receive.commit_prepared_cost',
 '{"draftId":"f1702000-0000-4000-8000-000000000009","revision":2}','agent','receiving_agent'));
reset role;
update public.pilot_wines set name='Renamed Synthetic Wine' where id=(select r.wine_id from public.pilot_packages p join public.pilot_releases r on r.id=p.release_id where p.id='f1537300-0000-4000-8000-000000000003');
set local role authenticated;
select pg_temp.as_actor(1);
select is((select e->'summary'->>'wineName' from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(45)::text),
 (select value->'summary'->>'wineName' from agent_results where key='p45'),'prepared cost: view returns the frozen wine name reviewed at propose time');
select is(pg_temp.confirm(45)->>'status','stale','prepared cost: catalog metadata change turns confirm stale with no ledger write');
select is(pg_temp.ops(45),0::bigint,'prepared cost: stale catalog identity writes zero ledger operations');

-- Undo invariants.
select pg_temp.as_actor(4);
select ok((select (e->>'undoEligible')::boolean and not (e->>'canUndo')::boolean from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(1)::text),
 'undo: actor without can_correct sees undoEligible true and canUndo false');
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.undo(1,20)$$,'42501','STOCK_PERMISSION_DENIED','undo: an actor without can_correct cannot undo');
select pg_temp.as_actor(1);
insert into agent_results values('u1',pg_temp.undo(1,21));
select is(pg_temp.status(1),'executed/undone','undo: the proposal is executed and undone');
select is((select count(*) from public.stock_cellar where receipt_id=((select value->'result'->>'receipt_id' from agent_results where key='c1'))::uuid),0::bigint,'undo: the real reversal removed the available stock');
select is((select count(*) from public.receipts where id=((select value->'result'->>'receipt_id' from agent_results where key='c1'))::uuid),1::bigint,'undo: the original receipt is kept');
select is((select value->'events'->-1->>'kind' from agent_results where key='u1'),'undone','undo: the undo event is written');
select is(pg_temp.undo(1,21),(select value from agent_results where key='u1'),'undo: the same undo key replays');
select throws_ok($$select pg_temp.undo(1,22)$$,'23505','AGENT_PROPOSAL_ALREADY_UNDONE','undo: a second undo is refused');
-- A prior reversal outside the proposal.
insert into agent_results values('p8',pg_temp.propose(8,8,3));
insert into agent_results values('c8',pg_temp.confirm(8));
select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(23),
 jsonb_build_object('version',1,'kind','reverse','receipt_id',(select value->'result'->>'receipt_id' from agent_results where key='c8'),'source_ref','Direct correction','reason','Synthetic direct reversal'));
select throws_ok($$select pg_temp.undo(8,24)$$,'23505','STOCK_ALREADY_REVERSED','undo: refused after a prior reversal');
select is(pg_temp.status(8),'executed/not_undone','undo: a refused undo leaves the proposal as it was');
-- A bottle that left the original account (0167 sealed move to a room).
insert into agent_results values('p9',pg_temp.propose(10,10,3));
insert into agent_results values('c9',pg_temp.confirm(10));
create temporary table agent_lot as select l.id,l.package_id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=((select value->'result'->>'receipt_id' from agent_results where key='c9'))::uuid;
grant select on agent_lot to authenticated;
select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(25),jsonb_build_object('version',1,'lotId',(select id from agent_lot)));
select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(26),jsonb_build_object('version',1,'kind','create',
 'placeId','f1703000-0000-4000-8000-000000000001','parentId',(select c.id from public.custody_locations c where c.venue_id='f1535000-0000-4000-8000-000000000001' and c.kind='venue' and c.parent_location_id is null),'placeKind','room','name','Synthetic room'));
create temporary table agent_bottle as select b.* from public.physical_bottles b where b.lot_id=(select id from agent_lot) and not b.retired order by b.id limit 1;
grant select on agent_bottle to authenticated;
select public.pilot_commit_venue_place('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(27),(select jsonb_build_object('version',1,'kind','move',
 'bottleId',b.id,'lotId',b.lot_id,'packageId',(select package_id from agent_lot),'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,
 'expectedRemainingMl',b.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',b.custody_location_id,'destinationPlaceId','f1703000-0000-4000-8000-000000000001',
 'reason','Synthetic move','confirmsSameBottlePresent',true) from agent_bottle b));
select throws_ok($$select pg_temp.undo(10,28)$$,'22023','STOCK_REVERSAL_UNAVAILABLE','undo: refused when a bottle left the original account');
select is(pg_temp.ops(28),0::bigint,'undo: the refused undo wrote no reversal');
select is((select (e->>'undoEligible')::boolean from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(10)::text),false,'undo: undoEligible becomes false once a bottle leaves the original account');
-- Opening a materialized bottle from a receipt also makes undoEligible false (0155 sealed-bottle guard).
insert into agent_results values('p46',pg_temp.propose(46,46,1));
insert into agent_results values('c46',pg_temp.confirm(46));
create temporary table agent_lot_open as select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=((select value->'result'->>'receipt_id' from agent_results where key='c46'))::uuid;
grant select on agent_lot_open to authenticated;
select public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.key(47),jsonb_build_object('version',1,'lotId',(select id from agent_lot_open)));
reset role;
update public.physical_bottles set status='open',remaining_ml=200 where id=(select b.id from public.physical_bottles b where b.lot_id=(select id from agent_lot_open) and not b.retired order by b.id limit 1);
set local role authenticated;
select pg_temp.as_actor(1);
select is((select (e->>'undoEligible')::boolean from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(46)::text),false,'undo: undoEligible becomes false when a bottle from the receipt is opened');

-- Reject.
insert into agent_results values('p11',pg_temp.propose(11,11,3));
select throws_ok($$select public.pilot_agent_reject('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(11),repeat('0',64),'No')$$,'22023','AGENT_PROPOSAL_DIGEST_MISMATCH','reject: a wrong hash is refused');
select is(public.pilot_agent_reject('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.pid(11),pg_temp.digest(11),'Wrong delivery')->>'status','rejected','reject: the person rejects the proposal');
select throws_ok($$select pg_temp.confirm(11)$$,'23505','AGENT_PROPOSAL_CLOSED','reject: a rejected proposal cannot be confirmed');
select is(pg_temp.ops(11),0::bigint,'reject: no ledger row');

-- A personal scope kind: a personal proposal is readable only by its owner, and never through a venue scope.
reset role;
insert into public.agent_proposals(id,scope_kind,owner_tenant_id,tenant_kind,venue_id,kind,proposer,agent_role,created_by_actor_id,created_by_auth_user_id,operation_key,binding,basis,digest,created_at)
values(pg_temp.pid(30),'personal','f1544000-0000-4000-8000-000000000001','personal',null,'receive.commit','agent','collection_agent','f1532000-0000-4000-8000-000000000001',
 'f1531000-0000-4000-8000-000000000001',pg_temp.key(30),'{"note":"synthetic"}','{}',repeat('b',64),now());
set local role authenticated;
select pg_temp.as_actor(1);
select is((select count(*)::integer from jsonb_array_elements(public.pilot_agent_list_proposals('f1544000-0000-4000-8000-000000000001',null)) e where e->>'scopeKind'='personal'),1,'personal scope: the owner reads the personal proposal');
select is((select count(*)::integer from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')) e where e->>'id'=pg_temp.pid(30)::text),0,'personal scope: the venue scope never shows a personal proposal');
select is((select count(*)::integer from jsonb_array_elements(public.pilot_agent_list_proposals('f1544000-0000-4000-8000-000000000001',null)) e where e->>'scopeKind'='venue'),0,'personal scope: the personal scope never shows a venue proposal');
select pg_temp.as_actor(4);
select throws_ok($$select public.pilot_agent_list_proposals('f1544000-0000-4000-8000-000000000001',null)$$,'42501','STOCK_PERMISSION_DENIED','personal scope: another actor cannot read it');
select ok((select count(*)>0 from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001'))),'personal scope: that actor still reads the venue proposals');
select pg_temp.as_actor(5);
select throws_ok($$select public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001')$$,'42501','STOCK_PERMISSION_DENIED','personal scope: a legacy-only actor reads no venue proposal');
select pg_temp.as_actor(1);
select throws_ok($$select public.pilot_agent_propose('f1544000-0000-4000-8000-000000000001',null,pg_temp.pid(31),'receive.commit',pg_temp.payload(31),'agent','collection_agent')$$,'22023','AGENT_PROPOSAL_SCOPE_UNSUPPORTED','personal scope: no receiving kind writes in a personal scope');

-- Events are append-only for every role.
reset role;
select throws_ok($$update public.agent_proposal_events set detail='{}' where proposal_id='f1700000-0000-4000-8000-000000000001'$$,'55000','AGENT_EVENT_IMMUTABLE','events: history is immutable for the owner role');
select * from finish();
