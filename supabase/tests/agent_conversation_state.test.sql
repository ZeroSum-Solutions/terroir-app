-- 0171 agent conversation state. Run as postgres against the bootstrapped candidate; rollback-only.
-- Actors (fixtures/0153 + 0154): 1 full receive/cost/correct, 2 costless receiver, 3 correct-only, 4 catalog read-only,
-- 5 legacy membership only. Business A venue A1 holds every grant; each grant carries the catalog capability.
-- The admission rows follow src/domains/agents/conversation/conversation-state.test.ts in the same order.
-- One session cannot hold a second committed transaction, so two parallel begins are proved in
-- src/adapters/agents/conversation-store-live.test.ts; this file proves the branch the second one lands on.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(78);
\ir fixtures/0154_physical_stock.sql
set constraints all deferred;

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.h(i integer) returns text language sql immutable as $$ select lpad(to_hex(i),64,'0') $$;
create function pg_temp.cid(i integer) returns uuid language sql immutable as $$ select ('f1710000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.sk(i integer) returns uuid language sql immutable as $$ select ('f1711000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.venue(i integer) returns uuid language sql immutable as $$ select ('f1535000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
-- admit(conversation, start key or null, turn, hash, venue): business A unless the venue is B1 (3).
create function pg_temp.admit(c integer,k integer,t integer,h integer,v integer default 1) returns jsonb language sql as $$
 select public.pilot_agent_conversation_begin(case when v=3 then 'f1534000-0000-4000-8000-000000000002'::uuid else 'f1534000-0000-4000-8000-000000000001'::uuid end,
  pg_temp.venue(v),pg_temp.cid(c),case when k is null then null else pg_temp.sk(k) end,t,pg_temp.h(h),'Synthetic question '||t) $$;
create function pg_temp.complete(c integer,t integer,h integer,st text default 'answered',kind text default 'answer',proposal uuid default null) returns jsonb language sql as $$
 select public.pilot_agent_conversation_complete('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.cid(c),t,pg_temp.h(h),st,
  'Synthetic reply '||t,kind,proposal) $$;
create function pg_temp.forget(c integer) returns jsonb language sql as $$
 select public.pilot_agent_conversation_forget('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.cid(c)) $$;
create function pg_temp.pid(i integer) returns uuid language sql immutable as $$ select ('f1712000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.propose(i integer) returns jsonb language sql as $$
 select public.pilot_agent_propose('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.pid(i),'receive.commit',
  jsonb_build_object('approvalId','f1537400-0000-4000-8000-000000000001','packageId','f1537300-0000-4000-8000-000000000001','packageCount','2',
   'sourceRef','Synthetic conversation delivery','operationKey',('f1713000-0000-4000-8000-'||lpad(i::text,12,'0'))),'agent','receiving_agent') $$;
create function pg_temp.turns(c integer) returns bigint language sql security definer as $$ select count(*) from public.agent_conversation_turns where conversation_id=pg_temp.cid(c) $$;
create function pg_temp.row_of(c integer,t integer) returns text language sql security definer as $$
 select status||'/'||coalesce(result_kind,'-')||'/'||coalesce(proposal_id::text,'-') from public.agent_conversation_turns where conversation_id=pg_temp.cid(c) and turn=t $$;
create function pg_temp.proposals() returns bigint language sql security definer as $$ select count(*) from public.agent_proposals where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002') $$;
create function pg_temp.operations() returns bigint language sql security definer as $$ select count(*) from public.stock_operations where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002') $$;

-- Grants: the owner reads through RLS; no API role writes a table; only authenticated runs the functions.
select ok(has_table_privilege('authenticated','public.agent_conversations','SELECT') and has_table_privilege('authenticated','public.agent_conversation_turns','SELECT'),'grants: authenticated may SELECT, under RLS');
select ok(not has_table_privilege('authenticated','public.agent_conversations','INSERT,UPDATE,DELETE,TRUNCATE') and not has_table_privilege('authenticated','public.agent_conversation_turns','INSERT,UPDATE,DELETE,TRUNCATE'),'grants: authenticated has no table write');
select ok(not has_table_privilege('anon','public.agent_conversations','SELECT,INSERT,UPDATE,DELETE') and not has_table_privilege('anon','public.agent_conversation_turns','SELECT,INSERT,UPDATE,DELETE'),'grants: anon has no table access');
select ok(not has_table_privilege('service_role','public.agent_conversations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') and not has_table_privilege('service_role','public.agent_conversation_turns','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),'grants: service_role has no table ACL');
select ok((select bool_and(relrowsecurity) from pg_class where oid in ('public.agent_conversations'::regclass,'public.agent_conversation_turns'::regclass)),'grants: row-level security is on for both tables');
select is((select count(*)::integer from pg_policies where schemaname='public' and tablename in ('agent_conversations','agent_conversation_turns')),2,'grants: one owner read policy per table');
select ok((select bool_and(has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE') and not has_function_privilege('service_role',f,'EXECUTE'))
 from unnest(array['public.pilot_agent_conversation_begin(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure,
  'public.pilot_agent_conversation_complete(uuid,uuid,uuid,integer,text,text,text,text,uuid)'::regprocedure,'public.pilot_agent_conversation_forget(uuid,uuid,uuid)'::regprocedure]) f),
 'grants: only authenticated runs begin, complete and forget');
select ok((select bool_and(p.prosecdef and array_to_string(p.proconfig,',') ~ '^search_path=(""|)$') from pg_proc p
 where p.oid in ('public.pilot_agent_conversation_begin(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure,
  'public.pilot_agent_conversation_complete(uuid,uuid,uuid,integer,text,text,text,text,uuid)'::regprocedure,'public.pilot_agent_conversation_forget(uuid,uuid,uuid)'::regprocedure)),
 'grants: every writer is SECURITY DEFINER with an empty search_path');
select ok(not has_schema_privilege('authenticated','conversation_internal','USAGE'),'grants: the internal schema is closed');

set local role authenticated;
select pg_temp.as_actor(1);

-- Direct table writes are refused for the owner too.
select throws_ok($$insert into public.agent_conversations(id,auth_user_id,actor_id,business_id,venue_id,start_key)
 values(pg_temp.cid(90),'f1531000-0000-4000-8000-000000000001','f1532000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.sk(90))$$,
 '42501',null,'direct writes: an insert into conversations is refused');
select throws_ok($$insert into public.agent_conversation_turns(conversation_id,turn,request_hash,person_text) values(pg_temp.cid(90),1,pg_temp.h(1),'x')$$,'42501',null,'direct writes: an insert into turns is refused');

-- Admission, in the order of the pure table.
select is(pg_temp.admit(1,1,1,1)->>'outcome','admitted','admission: turn 1 with a start key creates the conversation and is admitted');
select is((select last_turn from public.agent_conversations where id=pg_temp.cid(1)),1,'admission: the owner reads the conversation through RLS at last turn 1');
select throws_ok($$update public.agent_conversations set last_turn=0 where id=pg_temp.cid(1)$$,'42501',null,'direct writes: an update is refused');
select throws_ok($$delete from public.agent_conversation_turns where conversation_id=pg_temp.cid(1)$$,'42501',null,'direct writes: a delete is refused');
select is(pg_temp.admit(1,1,1,1)->>'outcome','in_progress','admission: the same first turn while pending is in progress (the second of two parallel begins)');
select is(pg_temp.turns(1),1::bigint,'admission: a repeated begin adds no turn');
select is(pg_temp.admit(1,1,1,2)->>'outcome','changed','admission: the same turn with another request is changed');
select is(pg_temp.admit(1,null,3,3)->>'outcome','skipped','admission: a turn after the next one is skipped');
select is(pg_temp.admit(1,null,40,3)->>'outcome','skipped','admission: a far later turn is skipped');
select is(pg_temp.complete(1,1,1)->>'status','answered','complete: the pending turn is answered');
select throws_ok($$select pg_temp.complete(1,1,1)$$,'23505','AGENT_TURN_CLOSED','complete: a second complete is refused');
select throws_ok($$select pg_temp.complete(1,1,1,'failed',null)$$,'23505','AGENT_TURN_CLOSED','complete: an answered turn cannot be marked failed');
select is(pg_temp.admit(1,1,1,1)->>'outcome','replay','admission: the same first turn after it is answered replays');
select is(pg_temp.admit(1,1,1,1)->'stored'->>'replyText','Synthetic reply 1','admission: a replay returns the stored reply');
select is(pg_temp.admit(1,null,1,1)->>'outcome','replay','admission: the same turn sent by conversation id replays');
select is((pg_temp.admit(1,null,2,2)->>'lastTurn')::integer,2,'admission: the next turn is admitted and moves the last turn');
select throws_ok($$select pg_temp.complete(1,2,9)$$,'23505','AGENT_TURN_CLOSED','complete: a complete for another request is refused');
select is(pg_temp.admit(1,null,2,2)->>'outcome','in_progress','admission: a pending turn under two minutes is in progress');
reset role;
update public.agent_conversation_turns set admitted_at=clock_timestamp()-interval '119 seconds' where conversation_id=pg_temp.cid(1) and turn=2;
set local role authenticated;
select is(pg_temp.admit(1,null,2,2)->>'outcome','in_progress','admission: a pending turn just under the window is in progress');
reset role;
update public.agent_conversation_turns set admitted_at=clock_timestamp()-interval '2 minutes 1 second' where conversation_id=pg_temp.cid(1) and turn=2;
set local role authenticated;
select is(pg_temp.admit(1,null,2,2)::text,jsonb_build_object('outcome','admitted','readmitted',true,'conversationId',pg_temp.cid(1),'turn',2,'lastTurn',2)::text,
 'admission: a pending turn past the window is admitted again with the same request');
select is(pg_temp.admit(1,null,2,2)->>'outcome','in_progress','admission: the re-admitted turn is in progress again');
reset role;
update public.agent_conversation_turns set admitted_at=clock_timestamp()-interval '10 minutes' where conversation_id=pg_temp.cid(1) and turn=2;
set local role authenticated;
select is(pg_temp.admit(1,null,2,7)->>'outcome','changed','admission: a pending turn past the window with another request is changed');
select is(pg_temp.complete(1,2,2,'failed',null)->>'status','failed','complete: a thrown turn is marked failed');
select is(pg_temp.admit(1,null,2,2)->'stored'->>'status','failed','admission: a failed turn replays its stored failure');
select is(pg_temp.admit(1,null,1,5)->>'outcome','changed','admission: an earlier turn with another request is changed');

-- Invalid requests.
select throws_ok($$select pg_temp.admit(1,null,0,1)$$,'22023','AGENT_CONVERSATION_INVALID','invalid: turn 0');
select throws_ok($$select public.pilot_agent_conversation_begin('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.cid(1),null,3,'ABC','x')$$,'22023','AGENT_CONVERSATION_INVALID','invalid: a malformed request hash');
select throws_ok($$select pg_temp.admit(1,1,2,1)$$,'22023','AGENT_CONVERSATION_INVALID','invalid: a start key after turn 1');
select throws_ok($$select pg_temp.admit(77,null,1,1)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','invalid: an unknown conversation without a start key');

-- Complete with a proposal: only the caller's own proposal in this venue, and only with the proposal kind.
select is(pg_temp.admit(1,null,3,3)->>'outcome','admitted','proposal: turn 3 is admitted');
select pg_temp.as_actor(2);
select is(pg_temp.propose(2)->>'status','pending','proposal: another receiver proposes in the venue');
select pg_temp.as_actor(1);
select is(pg_temp.propose(1)->>'status','pending','proposal: the owner proposes in the venue');
select throws_ok($$select pg_temp.complete(1,3,3,'answered','proposal',pg_temp.pid(2))$$,'22023','AGENT_CONVERSATION_INVALID','proposal: another person''s proposal is refused');
select throws_ok($$select pg_temp.complete(1,3,3,'answered','proposal',null)$$,'22023','AGENT_CONVERSATION_INVALID','proposal: the proposal kind needs a proposal id');
select throws_ok($$select pg_temp.complete(1,3,3,'answered','answer',pg_temp.pid(1))$$,'22023','AGENT_CONVERSATION_INVALID','proposal: a proposal id needs the proposal kind');
select throws_ok($$select public.pilot_agent_conversation_complete('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1),pg_temp.cid(1),3,pg_temp.h(3),'answered',null,'answer',null)$$,
 '22023','AGENT_CONVERSATION_INVALID','proposal: an answer needs reply text');
select is(pg_temp.complete(1,3,3,'answered','proposal',pg_temp.pid(1))->>'status','answered','proposal: the owner''s own proposal is recorded');
select is(pg_temp.row_of(1,3),'answered/proposal/'||pg_temp.pid(1)::text,'proposal: the turn stores the result kind and the proposal id');

-- Owner isolation: another person, another ledger actor, another venue, another business, no grant, no session.
select pg_temp.as_actor(2);
select throws_ok($$select pg_temp.admit(1,null,4,4)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','isolation: another person cannot continue the conversation');
select throws_ok($$select pg_temp.admit(1,1,1,1)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','isolation: another person cannot reuse its id and start key');
select throws_ok($$select pg_temp.complete(1,3,3)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','isolation: another person cannot complete its turn');
select is(pg_temp.forget(1)->>'forgotten','false','isolation: another person cannot forget it');
select is((select count(*)::integer from public.agent_conversations where id=pg_temp.cid(1)),0,'isolation: another person reads no conversation row');
select is((select count(*)::integer from public.agent_conversation_turns where conversation_id=pg_temp.cid(1)),0,'isolation: another person reads no turn row');
select pg_temp.as_actor(1);
select is((select count(*)::integer from public.agent_conversation_turns where conversation_id=pg_temp.cid(1)),3,'isolation: the owner still reads its three turns');
select is(pg_temp.admit(2,2,1,1)->>'outcome','admitted','isolation: the owner starts a second conversation');
reset role;
update public.agent_conversations set actor_id='f1532000-0000-4000-8000-000000000002' where id=pg_temp.cid(2);
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,granted_by_actor_id)
values('f1716000-0000-4000-8000-000000000001','f1532000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000001','business','venue',
 pg_temp.venue(2),'staff',true,'f1532000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok($$select pg_temp.admit(2,null,1,1)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','isolation: a conversation stored for another ledger actor is refused');
select is((select count(*)::integer from public.agent_conversations where id=pg_temp.cid(2)),0,'isolation: the same account reads no row stored for another ledger actor');
select throws_ok($$select pg_temp.admit(1,null,4,4,2)$$,'42501','AGENT_CONVERSATION_UNAVAILABLE','isolation: the conversation is refused in another venue the person holds');
select throws_ok($$select pg_temp.admit(1,null,4,4,3)$$,'42501','STOCK_PERMISSION_DENIED','isolation: another business without a grant is refused');
select pg_temp.as_actor(5);
select throws_ok($$select pg_temp.admit(5,5,1,1)$$,'42501','STOCK_PERMISSION_DENIED','isolation: an actor without a venue grant is refused');
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select throws_ok($$select pg_temp.admit(6,6,1,1)$$,'42501','STOCK_AUTH_REQUIRED','isolation: a session without a user is refused');
reset role;
set local role anon;
select throws_ok($$select pg_temp.admit(7,7,1,1)$$,'42501',null,'isolation: anon cannot run begin');
reset role;
set local role authenticated;
select pg_temp.as_actor(3);
select is(pg_temp.admit(3,3,1,1)->>'outcome','admitted','isolation: a correct-only actor with catalog starts a conversation');
reset role;
update public.scope_grants set revoked_at=now(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001' where id='f1536000-0000-4000-8000-000000000003';
set local role authenticated;
select is((select count(*)::integer from public.agent_conversations where id=pg_temp.cid(3)),0,'isolation: a revoked grant hides the conversation');
select throws_ok($$select pg_temp.admit(3,3,1,1)$$,'42501','STOCK_PERMISSION_DENIED','isolation: a revoked grant cannot continue it');

-- Stale: an earlier turn that is not stored.
select pg_temp.as_actor(1);
select is(pg_temp.admit(9,9,1,1)->>'outcome','admitted','stale: turn 1 admitted');
select is(pg_temp.complete(9,1,1)->>'status','answered','stale: turn 1 answered');
select is(pg_temp.admit(9,null,2,2)->>'outcome','admitted','stale: turn 2 admitted');
reset role;
delete from public.agent_conversation_turns where conversation_id=pg_temp.cid(9) and turn=1;
set local role authenticated;
select is(pg_temp.admit(9,null,1,1)->>'outcome','stale','stale: an earlier turn that is not stored is stale');

-- Forget: cascades to the turns, never touches proposals or stock.
reset role;
create temporary table before_forget as select pg_temp.proposals() as proposals,pg_temp.operations() as operations;
grant select on before_forget to authenticated;
set local role authenticated;
select is(pg_temp.forget(1)->>'forgotten','true','forget: the owner forgets the conversation');
select is(pg_temp.turns(1),0::bigint,'forget: its turns are deleted with it');
select is(pg_temp.proposals(),(select proposals from before_forget),'forget: no proposal is touched');
select is((select e->>'status' from jsonb_array_elements(public.pilot_agent_list_proposals('f1534000-0000-4000-8000-000000000001',pg_temp.venue(1))) e
 where e->>'id'=pg_temp.pid(1)::text),'pending','forget: the turn''s proposal stays pending');
select is(pg_temp.operations(),(select operations from before_forget),'forget: no stock operation is written');
select is(pg_temp.forget(1)->>'forgotten','false','forget: a second forget finds nothing');
select is(pg_temp.admit(1,1,1,1)->>'outcome','admitted','forget: the same start key starts afresh');

select * from finish();
