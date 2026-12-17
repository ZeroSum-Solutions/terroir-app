-- 0170: agent receiving proposals. An agent PROPOSES a receiving commit; a person confirms, rejects or undoes it.
-- Additive. Requires 0164 (grant gate, private cost drafts); applies after 0169. No existing function or table is changed.
-- Kinds: receive.commit -> public.pilot_commit_receipt (costless receive);
--        receive.commit_prepared_cost -> public.pilot_commit_prepared_receiving_cost (the creator's own prepared draft).
-- Lock order for every writer here: 0164's lock_receiving_authority (shared grant gate, actor SHARE, covering grants
-- FOR UPDATE), then tenant and venue FOR UPDATE, then the proposal row FOR UPDATE, then the delegated writer.
-- Transient errors (40001, 40P01, 55P03 and any other non-refusal) are rethrown; only 42501/22023/23505 carrying a
-- STOCK_/PHYSICAL_ code from the delegated writer mark a proposal failed. A repeated confirm returns the first outcome. Tables have no API-role privileges: every read is an auth-rechecked RPC.
do $$begin
 if to_regprocedure('stock_internal.lock_receiving_authority(uuid,uuid)') is null
 or to_regprocedure('public.pilot_commit_prepared_receiving_cost(uuid,uuid,uuid,integer,jsonb)') is null then
 raise exception using errcode='55000',message='AGENT_PROPOSALS_REQUIRE_0164';end if;
end $$;

create schema agent_internal;
revoke all on schema agent_internal from public,anon,authenticated,service_role;

create table public.agent_proposals (
 id uuid primary key,
 scope_kind text not null check(scope_kind in ('venue','personal')),
 owner_tenant_id uuid not null,tenant_kind text not null,venue_id uuid,
 kind text not null check(kind in ('receive.commit','receive.commit_prepared_cost')),
 proposer text not null check(proposer in ('agent','person')),
 agent_role text not null check(agent_role ~ '^[a-z][a-z0-9_]{0,63}$'),
 created_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_by_auth_user_id uuid not null,
 operation_key uuid not null,
 -- The exact command (receive.commit) or frozen draft binding (prepared cost). May hold cost: never returned raw.
 binding jsonb not null check(jsonb_typeof(binding)='object' and octet_length(binding::text)<=32768),
 basis jsonb not null check(jsonb_typeof(basis)='object'),
 digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 cost_draft_id uuid,cost_draft_revision integer,
 status text not null default 'pending' check(status in ('pending','executed','rejected','failed','stale')),
 result jsonb,failure_code text check(failure_code is null or char_length(failure_code) between 1 and 200),
 decided_by_actor_id uuid references public.actors(id) on delete restrict,decided_at timestamptz,
 undo_state text not null default 'not_undone' check(undo_state in ('not_undone','undone')),
 undo_operation_key uuid,undo_result jsonb,undone_by_actor_id uuid references public.actors(id) on delete restrict,undone_at timestamptz,
 created_at timestamptz not null,
 unique(id,owner_tenant_id),
 foreign key(owner_tenant_id,tenant_kind) references public.tenants(id,kind) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 check((scope_kind='venue' and tenant_kind='business' and venue_id is not null)
  or (scope_kind='personal' and tenant_kind='personal' and venue_id is null)),
 check((kind='receive.commit_prepared_cost')=(cost_draft_id is not null and cost_draft_revision is not null)),
 check((status='executed')=(result is not null)),
 check((status='failed')=(failure_code is not null)),
 check((status='pending')=(decided_at is null)),
 check((undo_state='undone')=(undo_result is not null and undo_operation_key is not null and undone_at is not null)),
 check(undo_state='not_undone' or status='executed')
);
create unique index agent_proposals_live_key_idx on public.agent_proposals(owner_tenant_id,venue_id,operation_key) where status in ('pending','executed');
create unique index agent_proposals_pending_draft_idx on public.agent_proposals(cost_draft_id) where status='pending' and cost_draft_id is not null;
create index agent_proposals_scope_idx on public.agent_proposals(owner_tenant_id,venue_id,created_at desc);
create index agent_proposals_creator_idx on public.agent_proposals(created_by_actor_id);

create table public.agent_proposal_events (
 id uuid primary key default gen_random_uuid(),
 proposal_id uuid not null,owner_tenant_id uuid not null,
 event_kind text not null check(event_kind in ('proposed','executed','rejected','failed','stale','undone')),
 actor_id uuid not null references public.actors(id) on delete restrict,auth_user_id uuid not null,
 detail jsonb not null default '{}'::jsonb check(jsonb_typeof(detail)='object'),
 occurred_at timestamptz not null,
 foreign key(proposal_id,owner_tenant_id) references public.agent_proposals(id,owner_tenant_id) on delete restrict
);
create index agent_proposal_events_proposal_idx on public.agent_proposal_events(proposal_id,occurred_at);
create index agent_proposal_events_actor_idx on public.agent_proposal_events(actor_id);
create function agent_internal.immutable_event() returns trigger language plpgsql set search_path='' as $$
begin raise exception using errcode='55000',message='AGENT_EVENT_IMMUTABLE';end $$;
create trigger agent_proposal_events_immutable before update or delete on public.agent_proposal_events
 for each row execute function agent_internal.immutable_event();
create trigger agent_proposal_events_no_truncate before truncate on public.agent_proposal_events
 for each statement execute function agent_internal.immutable_event();

-- One visibility rule for both scope kinds, used by the policies and by every read RPC.
-- venue: an active covering business grant; personal: the owner's personal grant. A prepared-cost
-- proposal is private to its creator, as its 0164 draft is.
create function agent_internal.proposal_visible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select case
  when p.kind='receive.commit_prepared_cost' then p.created_by_actor_id=scope_internal.current_actor_id()
   and p.created_by_auth_user_id=auth.uid() and scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  when p.scope_kind='venue' then scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  else scope_internal.scope_visible(p.owner_tenant_id,null) end $$;
alter table public.agent_proposals enable row level security;
alter table public.agent_proposal_events enable row level security;
create policy agent_proposals_scope_read on public.agent_proposals for select to authenticated
 using(agent_internal.proposal_visible(agent_proposals));
create policy agent_proposal_events_scope_read on public.agent_proposal_events for select to authenticated
 using(exists(select 1 from public.agent_proposals p where p.id=proposal_id and agent_internal.proposal_visible(p)));
revoke all on public.agent_proposals,public.agent_proposal_events from public,anon,authenticated,service_role;

-- Basis: what a person reviewed. Confirm recomputes it; any difference is 'stale' and writes no ledger row.
create function agent_internal.receive_basis(t uuid,v uuid,approval uuid,package uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object(
  'approvalId',a.id,'packageId',p.id,'packageKind',p.package_kind,'volumeMl',p.volume_ml,'releaseId',p.release_id,
  'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year,'wineName',w.name,'producerName',pr.name,'venueName',vn.name,
  'effectiveFrom',a.effective_from,'effectiveTo',a.effective_to,'withdrawn',a.withdrawn_at is not null)
  from public.pilot_catalog_approvals a
  join public.pilot_packages p on p.id=a.package_id
  join public.pilot_releases r on r.id=p.release_id
  join public.pilot_wines w on w.id=r.wine_id
  join public.pilot_producers pr on pr.id=w.producer_id
  join public.venues vn on vn.id=a.venue_id and vn.business_id=a.business_id
  where a.id=approval and a.package_id=package and a.business_id=t and a.venue_id=v),'{"available":false}'::jsonb) $$;
create function agent_internal.draft_basis(d public.pilot_receiving_cost_drafts) returns jsonb
language sql stable security definer set search_path='' as $$
 select agent_internal.receive_basis(d.owner_tenant_id,d.venue_id,(d.submission->>'approvalId')::uuid,(d.submission->>'packageId')::uuid)
  || jsonb_build_object('draftId',d.id,'revision',d.revision,'state',d.state,'submissionMd5',md5(coalesce(d.submission::text,''))) $$;
create function agent_internal.digest(p public.agent_proposals) returns text
language sql immutable set search_path='' as $$
 select encode(pg_catalog.sha256(convert_to(jsonb_build_array(1,p.id,p.kind,p.scope_kind,p.owner_tenant_id,p.venue_id,
  p.created_by_actor_id,p.created_by_auth_user_id,p.operation_key,p.binding,p.basis,p.cost_draft_id,p.cost_draft_revision)::text,'UTF8')),'hex') $$;
create function agent_internal.undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select p.status='executed' and p.undo_state='not_undone' and (p.result->>'receipt_id') is not null
  and not exists(select 1 from public.stock_movements m join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id)
  and not exists(select 1 from public.stock_movements m join public.stock_postings ps on ps.movement_id=m.id and ps.owner_tenant_id=m.owner_tenant_id
   left join public.stock_balances bl on bl.account_id=ps.account_id and bl.lot_id=ps.lot_id and bl.owner_tenant_id=ps.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id
    and ps.quantity_delta>0 and coalesce(bl.quantity,0)<ps.quantity_delta)
  and not exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
   where b.owner_tenant_id=p.owner_tenant_id and b.venue_id=p.venue_id and not b.retired and b.status<>'sealed'
    and rl.owner_tenant_id=p.owner_tenant_id and rl.receipt_id=(p.result->>'receipt_id')::uuid) $$;
create function agent_internal.can_undo(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select agent_internal.undo_eligible(p) and p.scope_kind='venue' and p.venue_id is not null
  and exists(select 1 from public.scope_grants g where g.actor_id=scope_internal.current_actor_id()
   and g.tenant_id=p.owner_tenant_id and g.tenant_kind='business' and g.revoked_at is null and g.can_correct
   and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=p.venue_id)))
  and (p.kind<>'receive.commit_prepared_cost' or (
   p.created_by_actor_id=scope_internal.current_actor_id() and p.created_by_auth_user_id=auth.uid()
   and exists(select 1 from public.scope_grants g where g.actor_id=scope_internal.current_actor_id()
    and g.tenant_id=p.owner_tenant_id and g.tenant_kind='business' and g.revoked_at is null and g.can_receive and g.enter_cost and g.view_cost
    and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=p.venue_id))))) $$;
-- The non-cost view. Authoritative identity comes strictly from the frozen basis; cost never leaves through here.
create function agent_internal.view(p public.agent_proposals) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('version',1,'id',p.id,'kind',p.kind,'scopeKind',p.scope_kind,'businessId',p.owner_tenant_id,'venueId',p.venue_id,
  'proposer',p.proposer,'agentRole',p.agent_role,'operationKey',p.operation_key,'digest',p.digest,'status',p.status,
  'undoState',p.undo_state,'undoEligible',agent_internal.undo_eligible(p),'canUndo',agent_internal.can_undo(p),
  'failureCode',p.failure_code,'result',p.result,'undoResult',p.undo_result,'createdAt',p.created_at,
  'decidedAt',p.decided_at,'createdByMe',p.created_by_actor_id=scope_internal.current_actor_id(),
  'summary',jsonb_build_object(
   'approvalId',case when p.kind='receive.commit' then p.binding->>'approval_id' else p.binding->'submission'->>'approvalId' end,
   'packageId',case when p.kind='receive.commit' then p.binding->>'package_id' else p.binding->'submission'->>'packageId' end,
   'packageCount',case when p.kind='receive.commit' then p.binding->>'package_count' else p.binding->'submission'->>'packageCount' end,
   'sourceRef',case when p.kind='receive.commit' then p.binding->>'source_ref' else p.binding->'submission'->>'sourceRef' end,
   'hasCost',case when p.kind='receive.commit' then false else p.binding->'submission'->'cost' is distinct from 'null'::jsonb end,
   'producerName',p.basis->>'producerName',
   'wineName',p.basis->>'wineName',
   'vintageKind',p.basis->>'vintageKind',
   'vintageYear',(p.basis->>'vintageYear')::integer,
   'packageKind',p.basis->>'packageKind',
   'volumeMl',(p.basis->>'volumeMl')::integer,
   'venueName',p.basis->>'venueName'),
  'events',coalesce((select jsonb_agg(jsonb_build_object('kind',e.event_kind,'at',e.occurred_at) order by e.occurred_at,e.id)
   from public.agent_proposal_events e where e.proposal_id=p.id and e.owner_tenant_id=p.owner_tenant_id),'[]'::jsonb)) $$;
create function agent_internal.event(p public.agent_proposals,k text,a uuid,detail jsonb default '{}'::jsonb) returns void
language sql volatile security definer set search_path='' as $$
 insert into public.agent_proposal_events(proposal_id,owner_tenant_id,event_kind,actor_id,auth_user_id,detail,occurred_at)
 values(p.id,p.owner_tenant_id,k,a,auth.uid(),detail,clock_timestamp()) $$;

-- The writer prologue, in 0164's order. Returns the locked actor and whether a covering grant carries each capability.
create function agent_internal.lock_venue_authority(t uuid,v uuid,out actor_id uuid,out private_grant boolean,out can_receive boolean,out can_correct boolean)
language plpgsql volatile security definer set search_path='' as $$
declare pg uuid;
begin
 select x.actor_id,x.private_grant_id into actor_id,pg from stock_internal.lock_receiving_authority(t,v) x;
 private_grant:=pg is not null;
 -- The covering grants are already locked FOR UPDATE by lock_receiving_authority.
 select coalesce(bool_or(g.can_receive),false),coalesce(bool_or(g.can_correct),false) into can_receive,can_correct
 from public.scope_grants g where g.actor_id=lock_venue_authority.actor_id and g.tenant_id=t and g.tenant_kind='business' and g.revoked_at is null
 and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v));
 perform 1 from public.tenants x join public.businesses b on b.id=x.id where x.id=t and x.kind='business' and x.archived_at is null for update of x;
 if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 perform 1 from public.venues x where x.id=v and x.business_id=t and x.archived_at is null for update;
 if not found or actor_id is distinct from scope_internal.current_actor_id() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
end $$;
-- Authorize a decision BEFORE any replay: scope, actor, capability, digest.
create function agent_internal.authorize(p public.agent_proposals,t uuid,v uuid,a uuid,private_grant boolean,can_receive boolean,p_digest text)
returns void language plpgsql stable security definer set search_path='' as $$
begin
 if p.id is null or p.scope_kind<>'venue' or p.owner_tenant_id<>t or p.venue_id is distinct from v then
  raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p.kind='receive.commit' and not can_receive then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p.kind='receive.commit_prepared_cost' and (not private_grant or p.created_by_actor_id<>a or p.created_by_auth_user_id is distinct from auth.uid()) then
  raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p_digest is null or p_digest is distinct from p.digest or p.digest is distinct from agent_internal.digest(p) then
  raise exception using errcode='22023',message='AGENT_PROPOSAL_DIGEST_MISMATCH';end if;
end $$;
create function agent_internal.is_refusal(state text,msg text) returns boolean language sql immutable set search_path='' as $$
 select state in ('42501','22023','23505') and coalesce(msg,'')~'^(STOCK|PHYSICAL)_[A-Z_]+$' $$;

-- A retried propose returns its proposal whatever happened since, if the request is the same one.
create function agent_internal.replay_proposal(prior public.agent_proposals,p public.agent_proposals,p_draft uuid,p_revision integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if prior.owner_tenant_id<>p.owner_tenant_id or prior.venue_id is distinct from p.venue_id or prior.created_by_actor_id<>p.created_by_actor_id
 or prior.created_by_auth_user_id is distinct from p.created_by_auth_user_id or prior.kind<>p.kind or prior.proposer<>p.proposer
 or prior.agent_role<>p.agent_role or (p.kind='receive.commit' and (prior.operation_key is distinct from p.operation_key or prior.binding<>p.binding))
 or (p.kind<>'receive.commit' and (prior.cost_draft_id is distinct from p_draft or prior.cost_draft_revision is distinct from p_revision)) then
  raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 return agent_internal.view(prior);
end $$;

-- Propose. The proposer acts for the signed-in person and needs the capability a confirm needs.
-- receive.commit payload: {approvalId, packageId, packageCount, sourceRef, operationKey}; costless.
-- receive.commit_prepared_cost payload: {draftId, revision}; binds the caller's own PREPARED 0164 draft.
create function public.pilot_agent_propose(p_business_id uuid,p_venue_id uuid,p_id uuid,p_kind text,p_payload jsonb,p_proposer text,p_agent_role text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;prior public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;src text;n bigint;
begin
 if p_venue_id is null then raise exception using errcode='22023',message='AGENT_PROPOSAL_SCOPE_UNSUPPORTED';end if;
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 if p_id is null or p_kind is null or p_kind not in ('receive.commit','receive.commit_prepared_cost') or p_proposer is null or p_proposer not in ('agent','person')
 or p_agent_role is null or p_agent_role!~'^[a-z][a-z0-9_]{0,63}$' or jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 p.id:=p_id;p.scope_kind:='venue';p.owner_tenant_id:=p_business_id;p.tenant_kind:='business';p.venue_id:=p_venue_id;p.kind:=p_kind;
 p.proposer:=p_proposer;p.agent_role:=p_agent_role;p.created_by_actor_id:=au.actor_id;p.created_by_auth_user_id:=auth.uid();
 p.status:='pending';p.undo_state:='not_undone';p.created_at:=clock_timestamp();
 if p_kind='receive.commit' then
  if not au.can_receive then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if (select count(*) from jsonb_object_keys(p_payload))<>5 or not(p_payload ?& array['approvalId','packageId','packageCount','sourceRef','operationKey'])
  or jsonb_typeof(p_payload->'approvalId') is distinct from 'string' or jsonb_typeof(p_payload->'packageId') is distinct from 'string'
  or jsonb_typeof(p_payload->'operationKey') is distinct from 'string'
  or jsonb_typeof(p_payload->'packageCount') is distinct from 'string' or (p_payload->>'packageCount')!~'^[1-9][0-9]{0,9}$'
  or jsonb_typeof(p_payload->'sourceRef') is distinct from 'string' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  src:=p_payload->>'sourceRef';n:=(p_payload->>'packageCount')::bigint;
  if src<>btrim(src) or char_length(src) not between 1 and 400 or src~'[[:cntrl:]]' or n>2147483647 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  p.operation_key:=(p_payload->>'operationKey')::uuid;
  p.binding:=jsonb_build_object('version',1,'kind','receive','approval_id',(p_payload->>'approvalId')::uuid,'package_id',(p_payload->>'packageId')::uuid,
   'package_count',n::text,'source_ref',src,'cost',null);
  select * into prior from public.agent_proposals where id=p_id for update;
  if found then return agent_internal.replay_proposal(prior,p,null,null);end if;
  p.basis:=agent_internal.receive_basis(p_business_id,p_venue_id,(p_payload->>'approvalId')::uuid,(p_payload->>'packageId')::uuid);
  if p.basis->>'withdrawn' is distinct from 'false' then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE';end if;
 else
  if not au.private_grant then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if (select count(*) from jsonb_object_keys(p_payload))<>2 or not(p_payload ?& array['draftId','revision'])
  or jsonb_typeof(p_payload->'draftId') is distinct from 'string'
  or jsonb_typeof(p_payload->'revision') is distinct from 'number' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  select * into prior from public.agent_proposals where id=p_id for update;
  if found then return agent_internal.replay_proposal(prior,p,(p_payload->>'draftId')::uuid,(p_payload->>'revision')::integer);end if;
  select * into d from public.pilot_receiving_cost_drafts x where x.id=(p_payload->>'draftId')::uuid and x.actor_id=au.actor_id
  and x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id for update;
  if not found or (d.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if d.state<>'prepared' or d.revision<>(p_payload->>'revision')::integer then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
  p.cost_draft_id:=d.id;p.cost_draft_revision:=d.revision;p.operation_key:=(d.submission->>'operationKey')::uuid;
  p.binding:=jsonb_build_object('draftId',d.id,'revision',d.revision,'authUserId',auth.uid(),'submission',d.submission);
  p.basis:=agent_internal.draft_basis(d);
  if p.basis->>'withdrawn' is distinct from 'false' then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE';end if;
 end if;
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p.operation_key) then
  raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 p.digest:=agent_internal.digest(p);
 insert into public.agent_proposals select (p).*;
 perform agent_internal.event(p,'proposed',au.actor_id,jsonb_build_object('proposer',p.proposer,'agentRole',p.agent_role));
 return agent_internal.view(p);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
 when unique_violation then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end $$;

-- Read without cost. venue scope: the venue's visible proposals; personal scope: the owner's own.
create function public.pilot_agent_list_proposals(p_tenant_id uuid,p_venue_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_tenant_id is null or not scope_internal.scope_visible(p_tenant_id,p_venue_id) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return coalesce((select jsonb_agg(v order by v->>'createdAt' desc,v->>'id') from (
  select agent_internal.view(p) v from public.agent_proposals p where p.owner_tenant_id=p_tenant_id and p.venue_id is not distinct from p_venue_id
  and p.scope_kind=case when p_venue_id is null then 'personal' else 'venue' end and agent_internal.proposal_visible(p)
  order by p.created_at desc limit 100) x),'[]'::jsonb);
end $$;
-- Cost-gated read: the 0164 private grant (enter_cost and view_cost) and the creator's own account only.
create function public.pilot_agent_read_proposal_cost(p_business_id uuid,p_venue_id uuid,p_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;p public.agent_proposals%rowtype;
begin
 a:=stock_internal.lock_receiving_cost_scope(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id and owner_tenant_id=p_business_id and venue_id=p_venue_id;
 if not found or p.created_by_actor_id<>a or p.created_by_auth_user_id is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return jsonb_build_object('version',1,'id',p.id,'cost',case when p.kind='receive.commit' then p.binding->'cost' else p.binding->'submission'->'cost' end);
end $$;

-- Confirm: authorize, then replay, then basis, then dispatch exactly once.
create function public.pilot_agent_confirm(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;b jsonb;res jsonb;st text;msg text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,au.can_receive,p_digest);
 -- A repeat sees the outcome the first confirm produced; only a rejection closes it to confirm.
 if p.status in ('executed','stale','failed') then return agent_internal.view(p);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p.kind='receive.commit' then
  b:=agent_internal.receive_basis(p_business_id,p_venue_id,(p.binding->>'approval_id')::uuid,(p.binding->>'package_id')::uuid);
 else
  select * into d from public.pilot_receiving_cost_drafts x where x.id=p.cost_draft_id and x.actor_id=p.created_by_actor_id
  and x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id for update;
  b:=case when found then agent_internal.draft_basis(d) else '{"available":false}'::jsonb end;
 end if;
 if b is distinct from p.basis then
  update public.agent_proposals set status='stale',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
  perform agent_internal.event(p,'stale',au.actor_id);
  return agent_internal.view(p);
 end if;
 begin
  if p.kind='receive.commit' then res:=public.pilot_commit_receipt(p_business_id,p_venue_id,p.operation_key,p.binding);
  else res:=public.pilot_commit_prepared_receiving_cost(p_business_id,p_venue_id,p.cost_draft_id,p.cost_draft_revision,p.binding->'submission');end if;
 exception when others then
  get stacked diagnostics st=returned_sqlstate,msg=message_text;
  if not agent_internal.is_refusal(st,msg) then raise;end if;
  update public.agent_proposals set status='failed',failure_code=left(msg,200),decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
  perform agent_internal.event(p,'failed',au.actor_id,jsonb_build_object('sqlstate',st,'code',left(msg,200)));
  return agent_internal.view(p);
 end;
 update public.agent_proposals set status='executed',result=res,decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'executed',au.actor_id,jsonb_build_object('operationId',res->>'operation_id'));
 return agent_internal.view(p);
end $$;

create function public.pilot_agent_reject(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,au.can_receive,p_digest);
 if p.status='rejected' then return agent_internal.view(p);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p_reason is null or p_reason<>btrim(p_reason) or char_length(p_reason) not between 1 and 1000 or p_reason~'[[:cntrl:]]' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.agent_proposals set status='rejected',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'rejected',au.actor_id,jsonb_build_object('reason',p_reason));
 return agent_internal.view(p);
end $$;

-- Undo: the real 0153 reversal under its own key. The original receipt stays; a second undo is refused.
create function public.pilot_agent_undo(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_undo_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;receipt uuid;res jsonb;src text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,true,p_digest);
 if not au.can_correct then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p_undo_key is null then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p.undo_state='undone' then
  if p.undo_operation_key=p_undo_key then return agent_internal.view(p);end if;
  raise exception using errcode='23505',message='AGENT_PROPOSAL_ALREADY_UNDONE';end if;
 if p.status<>'executed' then raise exception using errcode='23505',message='AGENT_PROPOSAL_NOT_EXECUTED';end if;
 receipt:=(p.result->>'receipt_id')::uuid;
 if exists(select 1 from public.stock_movements m join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
  where m.receipt_id=receipt and m.kind='receive' and m.owner_tenant_id=p_business_id) then
  raise exception using errcode='23505',message='STOCK_ALREADY_REVERSED';end if;
 -- Every bottle must still sit in the account the receipt posted it to.
 if exists(select 1 from public.stock_movements m join public.stock_postings ps on ps.movement_id=m.id and ps.owner_tenant_id=m.owner_tenant_id
  left join public.stock_balances bl on bl.account_id=ps.account_id and bl.lot_id=ps.lot_id and bl.owner_tenant_id=ps.owner_tenant_id
  where m.receipt_id=receipt and m.kind='receive' and m.owner_tenant_id=p_business_id and ps.quantity_delta>0 and coalesce(bl.quantity,0)<ps.quantity_delta) then
  raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 src:=coalesce(p.binding->>'source_ref',p.binding->'submission'->>'sourceRef');
 res:=public.pilot_commit_receipt(p_business_id,p_venue_id,p_undo_key,
  jsonb_build_object('version',1,'kind','reverse','receipt_id',receipt,'source_ref',src,'reason',coalesce(p_reason,'Undo of agent proposal')));
 update public.agent_proposals set undo_state='undone',undo_operation_key=p_undo_key,undo_result=res,undone_by_actor_id=au.actor_id,undone_at=clock_timestamp()
  where id=p.id returning * into p;
 perform agent_internal.event(p,'undone',au.actor_id,jsonb_build_object('operationId',res->>'operation_id'));
 return agent_internal.view(p);
end $$;

revoke all on all functions in schema agent_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text),public.pilot_agent_list_proposals(uuid,uuid),
 public.pilot_agent_read_proposal_cost(uuid,uuid,uuid),public.pilot_agent_confirm(uuid,uuid,uuid,text),
 public.pilot_agent_reject(uuid,uuid,uuid,text,text),public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text),public.pilot_agent_list_proposals(uuid,uuid),
 public.pilot_agent_read_proposal_cost(uuid,uuid,uuid),public.pilot_agent_confirm(uuid,uuid,uuid,text),
 public.pilot_agent_reject(uuid,uuid,uuid,text,text),public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text) to authenticated;
comment on table public.agent_proposals is 'Agent receiving proposals. Private: no API-role table access; binding may hold cost. Reads through pilot_agent_list_proposals (no cost) and pilot_agent_read_proposal_cost (creator, private cost grant).';
comment on table public.agent_proposal_events is 'Append-only proposal history; immutable for every role.';
notify pgrst,'reload schema';
