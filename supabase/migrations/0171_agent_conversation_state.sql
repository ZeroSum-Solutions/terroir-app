-- 0171: agent conversation state. The server, not the browser, holds each conversation's turns and their order.
-- Additive. Requires 0170 (agent proposals) and 0152 (scope helpers). No existing function or table is changed.
-- Admission (pilot_agent_conversation_begin), under a row lock on the conversation, mirrors
-- src/domains/agents/conversation/conversation-state.ts decideAdmission:
--   turn = last_turn+1 -> admitted (a pending row); turn > last_turn+1 -> skipped;
--   a stored turn with another request hash -> changed; an earlier turn that is not stored -> stale;
--   the same hash: pending -> in_progress, or admitted again once its attempt is 2 minutes old; otherwise replay.
-- Owner: every function re-derives the caller from auth.uid() (authenticated role, the enabled ledger actor, a
-- covering venue grant with the catalog capability) and checks it against the stored owner tuple. A conversation
-- write never changes stock, so it does not take 0170's venue write locks. Lock order: conversation row, then turn row.
-- turns.proposal_id has no foreign key: 0170's down drops agent_proposals without cascade. complete checks instead
-- that the proposal is the caller's own in this venue. Tables: owner SELECT through RLS; no API-role writes.
do $$begin
 if to_regclass('public.agent_proposals') is null
 or to_regprocedure('scope_internal.current_actor_id()') is null
 or to_regprocedure('scope_internal.scope_capability(uuid,uuid,text)') is null then
 raise exception using errcode='55000',message='AGENT_CONVERSATIONS_REQUIRE_0170';end if;
end $$;

create schema conversation_internal;
revoke all on schema conversation_internal from public,anon,authenticated,service_role;

create table public.agent_conversations (
 id uuid primary key,
 auth_user_id uuid not null,
 actor_id uuid not null references public.actors(id) on delete cascade,
 business_id uuid not null,
 venue_id uuid not null,
 start_key uuid not null,
 last_turn integer not null default 0 check(last_turn between 0 and 10000),
 created_at timestamptz not null default clock_timestamp(),
 unique(auth_user_id,actor_id,business_id,venue_id,start_key),
 foreign key(venue_id,business_id) references public.venues(id,business_id) on delete cascade
);
create index agent_conversations_actor_idx on public.agent_conversations(actor_id);
create index agent_conversations_venue_idx on public.agent_conversations(venue_id,business_id);

create table public.agent_conversation_turns (
 conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
 turn integer not null check(turn between 1 and 10000),
 request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 status text not null default 'pending' check(status in ('pending','answered','failed')),
 person_text text not null check(char_length(person_text) between 1 and 4000),
 reply_text text check(reply_text is null or char_length(reply_text) between 1 and 8000),
 result_kind text check(result_kind is null or result_kind in ('answer','proposal','refused','failed')),
 proposal_id uuid,
 created_at timestamptz not null default clock_timestamp(),
 admitted_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz,
 primary key(conversation_id,turn),
 check((status='pending')=(completed_at is null)),
 check(status<>'pending' or (reply_text is null and result_kind is null and proposal_id is null)),
 check(status<>'answered' or (reply_text is not null and result_kind in ('answer','proposal','refused'))),
 check(status<>'failed' or result_kind is null or result_kind='failed'),
 check((proposal_id is not null)=coalesce(result_kind='proposal',false))
);

alter table public.agent_conversations enable row level security;
alter table public.agent_conversation_turns enable row level security;
-- The owner: the signed-in user, the same ledger actor, and a live covering grant with the catalog capability.
create policy agent_conversations_owner_read on public.agent_conversations for select to authenticated
 using(auth_user_id=(select auth.uid()) and actor_id=(select scope_internal.current_actor_id())
  and scope_internal.scope_capability(business_id,venue_id,'catalog'));
create policy agent_conversation_turns_owner_read on public.agent_conversation_turns for select to authenticated
 using(exists(select 1 from public.agent_conversations c where c.id=conversation_id));
revoke all on public.agent_conversations,public.agent_conversation_turns from public,anon,authenticated,service_role;
grant select on public.agent_conversations,public.agent_conversation_turns to authenticated;

-- The caller's ledger actor for a venue they hold the catalog capability in; raises otherwise.
create function conversation_internal.owner_actor(p_business_id uuid,p_venue_id uuid) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare a uuid;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 a:=scope_internal.current_actor_id();
 if a is null or p_business_id is null or p_venue_id is null or not scope_internal.scope_capability(p_business_id,p_venue_id,'catalog') then
  raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return a;
end $$;
-- The conversation, locked, if it belongs to exactly this owner tuple.
create function conversation_internal.lock_owned(p_id uuid,p_business_id uuid,p_venue_id uuid,p_actor uuid)
returns public.agent_conversations language plpgsql volatile security definer set search_path='' as $$
declare c public.agent_conversations%rowtype;
begin
 select * into c from public.agent_conversations where id=p_id for update;
 if not found or c.auth_user_id is distinct from auth.uid() or c.actor_id<>p_actor or c.business_id<>p_business_id or c.venue_id<>p_venue_id then
  raise exception using errcode='42501',message='AGENT_CONVERSATION_UNAVAILABLE';end if;
 return c;
end $$;
create function conversation_internal.turn_json(t public.agent_conversation_turns) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object('turn',t.turn,'status',t.status,'personText',t.person_text,'replyText',t.reply_text,
  'resultKind',t.result_kind,'proposalId',t.proposal_id) $$;

-- Begin a turn. Turn 1 with a start key creates the conversation, idempotently for the same owner and start key.
create function public.pilot_agent_conversation_begin(p_business_id uuid,p_venue_id uuid,p_conversation_id uuid,p_start_key uuid,
 p_turn integer,p_request_hash text,p_person_text text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;c public.agent_conversations%rowtype;t public.agent_conversation_turns%rowtype;
begin
 a:=conversation_internal.owner_actor(p_business_id,p_venue_id);
 if p_conversation_id is null or p_turn is null or p_turn not between 1 and 10000 or p_request_hash is null or p_request_hash!~'^[0-9a-f]{64}$'
 or p_person_text is null or char_length(p_person_text) not between 1 and 4000 or (p_start_key is not null and p_turn<>1) then
  raise exception using errcode='22023',message='AGENT_CONVERSATION_INVALID';end if;
 if p_start_key is not null then
  insert into public.agent_conversations(id,auth_user_id,actor_id,business_id,venue_id,start_key)
  values(p_conversation_id,auth.uid(),a,p_business_id,p_venue_id,p_start_key) on conflict do nothing;
 end if;
 select * into c from conversation_internal.lock_owned(p_conversation_id,p_business_id,p_venue_id,a);
 if p_start_key is not null and c.start_key<>p_start_key then
  raise exception using errcode='42501',message='AGENT_CONVERSATION_UNAVAILABLE';end if;
 if p_turn>c.last_turn+1 then return jsonb_build_object('outcome','skipped','conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn);end if;
 if p_turn=c.last_turn+1 then
  insert into public.agent_conversation_turns(conversation_id,turn,request_hash,person_text) values(c.id,p_turn,p_request_hash,p_person_text);
  update public.agent_conversations set last_turn=p_turn where id=c.id;
  return jsonb_build_object('outcome','admitted','readmitted',false,'conversationId',c.id,'turn',p_turn,'lastTurn',p_turn);
 end if;
 select * into t from public.agent_conversation_turns where conversation_id=c.id and turn=p_turn for update;
 if not found then return jsonb_build_object('outcome','stale','conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn);end if;
 if t.request_hash<>p_request_hash then return jsonb_build_object('outcome','changed','conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn);end if;
 if t.status<>'pending' then
  return jsonb_build_object('outcome','replay','conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn,'stored',conversation_internal.turn_json(t));
 end if;
 if clock_timestamp()-t.admitted_at>=interval '2 minutes' then
  update public.agent_conversation_turns set admitted_at=clock_timestamp() where conversation_id=c.id and turn=p_turn;
  return jsonb_build_object('outcome','admitted','readmitted',true,'conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn);
 end if;
 return jsonb_build_object('outcome','in_progress','conversationId',c.id,'turn',p_turn,'lastTurn',c.last_turn);
end $$;

-- Complete a turn: only from pending, only by its owner, only once, only for the request that was admitted.
create function public.pilot_agent_conversation_complete(p_business_id uuid,p_venue_id uuid,p_conversation_id uuid,p_turn integer,
 p_request_hash text,p_status text,p_reply_text text,p_result_kind text,p_proposal_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;c public.agent_conversations%rowtype;t public.agent_conversation_turns%rowtype;
begin
 a:=conversation_internal.owner_actor(p_business_id,p_venue_id);
 if p_conversation_id is null or p_turn is null or p_request_hash is null or p_status is null or p_status not in ('answered','failed')
 or (p_reply_text is not null and char_length(p_reply_text) not between 1 and 8000)
 or (p_status='answered' and (p_reply_text is null or p_result_kind is null or p_result_kind not in ('answer','proposal','refused')))
 or (p_status='failed' and p_result_kind is not null and p_result_kind<>'failed')
 or ((p_proposal_id is not null) is distinct from coalesce(p_result_kind='proposal',false)) then
  raise exception using errcode='22023',message='AGENT_CONVERSATION_INVALID';end if;
 select * into c from conversation_internal.lock_owned(p_conversation_id,p_business_id,p_venue_id,a);
 select * into t from public.agent_conversation_turns where conversation_id=c.id and turn=p_turn for update;
 if not found or t.status<>'pending' or t.request_hash<>p_request_hash then
  raise exception using errcode='23505',message='AGENT_TURN_CLOSED';end if;
 if p_proposal_id is not null and not exists(select 1 from public.agent_proposals p where p.id=p_proposal_id
  and p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.created_by_actor_id=a and p.created_by_auth_user_id=auth.uid()) then
  raise exception using errcode='22023',message='AGENT_CONVERSATION_INVALID';end if;
 update public.agent_conversation_turns set status=p_status,reply_text=p_reply_text,result_kind=p_result_kind,proposal_id=p_proposal_id,
  completed_at=clock_timestamp() where conversation_id=c.id and turn=p_turn returning * into t;
 return jsonb_build_object('conversationId',c.id,'turn',t.turn,'status',t.status);
end $$;

-- Forget: the owner's conversation and, by cascade, its turns. Proposals and stock are not touched.
create function public.pilot_agent_conversation_forget(p_business_id uuid,p_venue_id uuid,p_conversation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;n integer;
begin
 a:=conversation_internal.owner_actor(p_business_id,p_venue_id);
 if p_conversation_id is null then raise exception using errcode='22023',message='AGENT_CONVERSATION_INVALID';end if;
 delete from public.agent_conversations where id=p_conversation_id and auth_user_id=auth.uid() and actor_id=a
  and business_id=p_business_id and venue_id=p_venue_id;
 get diagnostics n=row_count;
 return jsonb_build_object('forgotten',n>0);
end $$;

revoke all on all functions in schema conversation_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_agent_conversation_begin(uuid,uuid,uuid,uuid,integer,text,text),
 public.pilot_agent_conversation_complete(uuid,uuid,uuid,integer,text,text,text,text,uuid),
 public.pilot_agent_conversation_forget(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_agent_conversation_begin(uuid,uuid,uuid,uuid,integer,text,text),
 public.pilot_agent_conversation_complete(uuid,uuid,uuid,integer,text,text,text,text,uuid),
 public.pilot_agent_conversation_forget(uuid,uuid,uuid) to authenticated;
comment on table public.agent_conversations is 'Agent conversations, one per owner tuple and start key. Owner SELECT through RLS; written only by the pilot_agent_conversation_* functions.';
comment on table public.agent_conversation_turns is 'Turns of an agent conversation in order, with each turn''s request hash and stored outcome. Owner SELECT through RLS; written only by the pilot_agent_conversation_* functions.';
notify pgrst,'reload schema';
