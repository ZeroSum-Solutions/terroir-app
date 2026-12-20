-- 0172: agent count proposals. An agent PROPOSES an exact count from chat; a person confirms, rejects or undoes it.
-- Additive over 0170. Requires 0168 (exact count v2) and applies after 0171. Receiving proposals behave exactly as before,
-- except that a receiving undo is refused while an executed, not undone agent count covers the receipt's lots.
-- Kind count.commit, venue scope only, proposer 'agent' only. Authority: can_count and can_view_catalog on a covering grant.
-- Confirm runs 0168 pilot_begin_count v2 over the frozen selector, then pilot_commit_count, as the confirming person.
-- Undo is a compensating exact count back to the frozen pre-count quantities, under the caller's undo key, allowed only
-- while no later history row touches any counted item. Undoing a count-down restores the balance with NEW sealed bottles.
-- Lock order for every count writer: 0164's lock_receiving_authority (grant gate, actor SHARE, covering grants FOR UPDATE),
-- tenant and venue FOR UPDATE, the proposal row FOR UPDATE, then the 0168 writers (grant gate, grants, then stock).
do $$begin
 if to_regprocedure('public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text)') is null
 or to_regprocedure('stock_internal.exact_count_selector(jsonb)') is null
 or to_regclass('public.agent_conversations') is null then
 raise exception using errcode='55000',message='AGENT_COUNT_PROPOSALS_REQUIRE_0171';end if;
end $$;

-- Re-runnable: a down on a stack that holds count rows keeps both constraints, so each is dropped if it exists first.
alter table public.agent_proposals drop constraint if exists agent_proposals_kind_check;
alter table public.agent_proposals add constraint agent_proposals_kind_check check(kind in ('receive.commit','receive.commit_prepared_cost','count.commit'));
alter table public.agent_proposals drop constraint if exists agent_proposals_count_shape_check;
alter table public.agent_proposals add constraint agent_proposals_count_shape_check check(kind<>'count.commit' or (scope_kind='venue' and proposer='agent'));

-- Count state as the writers report it, sorted bytewise so two reads of the same rows compare equal.
create function agent_internal.count_state(bottles jsonb,lots jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object(
  'bottles',(select coalesce(jsonb_agg(x order by x->>'bottleId' collate "C"),'[]'::jsonb) from jsonb_array_elements(coalesce(bottles,'[]'::jsonb)) x),
  'lots',(select coalesce(jsonb_agg(jsonb_build_object('lotId',x->'lotId','custodyLocationId',x->'custodyLocationId','packageCount',x->'packageCount','postingVersion',x->'postingVersion')
   order by x->>'lotId' collate "C",x->>'custodyLocationId' collate "C"),'[]'::jsonb) from jsonb_array_elements(coalesce(lots,'[]'::jsonb)) x)) $$;
-- Every immutable history row that touches a counted item: physical events on its bottles or lot places, and sealed postings.
-- History is append-only, so any later touch (a zero-variance recount included) raises this number.
create function agent_internal.count_touches(t uuid,sel jsonb) returns bigint
language sql stable security definer set search_path='' as $$
 select (select count(*) from public.physical_stock_events e where e.owner_tenant_id=t
   and (e.bottle_id in (select x::uuid from jsonb_array_elements_text(sel->'bottleIds') x)
    or exists(select 1 from jsonb_array_elements(sel->'lotLocations') x where e.lot_id=(x->>'lotId')::uuid and e.custody_location_id=(x->>'custodyLocationId')::uuid)))
  +(select count(*) from public.stock_postings ps join public.stock_accounts a on a.id=ps.account_id and a.owner_tenant_id=ps.owner_tenant_id
   join jsonb_array_elements(sel->'lotLocations') x on ps.lot_id=(x->>'lotId')::uuid and a.custody_location_id=(x->>'custodyLocationId')::uuid
   where ps.owner_tenant_id=t and a.kind='available_sealed' and a.unit_kind='package') $$;
-- Counting and seeing a count need both capabilities on a covering business grant.
create function agent_internal.count_authorized(t uuid,v uuid,a uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(bool_or(g.can_count) and bool_or(g.can_view_catalog),false) from public.scope_grants g
 where g.actor_id=a and g.tenant_id=t and g.tenant_kind='business' and g.revoked_at is null
 and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v)) $$;
create function agent_internal.count_visible(t uuid,v uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select v is not null and scope_internal.scope_visible(t,v) and exists(select 1 from public.scope_grants g
  where g.actor_id=scope_internal.current_actor_id() and g.tenant_id=t and g.tenant_kind='business' and g.revoked_at is null and g.can_view_catalog
  and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v))) $$;
-- The frozen basis: the 0168 selector and the state its capture would read now, without taking its locks.
create function agent_internal.count_basis(t uuid,v uuid,c jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 with b as (select x r,x.id,x.custody_location_id,x.lot_id from public.physical_bottles x where x.id in (select y::uuid from jsonb_array_elements_text(c->'bottleIds') y)
  and x.owner_tenant_id=t and x.venue_id is not distinct from v and not x.retired and x.status='open'),
 l as (select l.id lot_id,a.custody_location_id,sb.quantity,sb.posting_version,cl.name,rl.identity_snapshot->>'wine_name' wine_name
  from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts rc on rc.id=rl.receipt_id
  join public.stock_balances sb on sb.lot_id=l.id join public.stock_accounts a on a.id=sb.account_id
  join public.custody_locations cl on cl.id=a.custody_location_id
  join jsonb_array_elements(c->'lotLocations') x on l.id=(x->>'lotId')::uuid and a.custody_location_id=(x->>'custodyLocationId')::uuid
  where l.owner_tenant_id=t and rc.venue_id is not distinct from v and a.owner_tenant_id=t
  and a.kind='available_sealed' and a.unit_kind='package' and a.active and sb.owner_tenant_id=t and sb.unit_kind='package' and sb.quantity between 0 and 1000
  and sb.posting_version between 0 and 9007199254740990 and cl.tenant_id=t and cl.venue_id is not distinct from v
  and exists(select 1 from public.physical_bottles pb where pb.lot_id=l.id))
 select jsonb_build_object('version',1,'selector',c,
  'bottles',(select coalesce(jsonb_agg(stock_internal.bottle_state(b.r) order by b.id),'[]'::jsonb) from b),
  'lots',(select coalesce(jsonb_agg(jsonb_build_object('lotId',l.lot_id,'custodyLocationId',l.custody_location_id,'packageCount',l.quantity,'postingVersion',l.posting_version)
   order by l.lot_id,l.custody_location_id),'[]'::jsonb) from l),
  'display',jsonb_build_object(
   'bottles',(select coalesce(jsonb_agg(jsonb_build_object('bottleId',b.id,'locationLabel',cl.name,'wineName',rl.identity_snapshot->>'wine_name') order by b.id),'[]'::jsonb)
    from b left join public.custody_locations cl on cl.id=b.custody_location_id and cl.tenant_id=t
    left join public.stock_lots sl on sl.id=b.lot_id left join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id
    left join public.receipt_lines rl on rl.id=d.receipt_line_id),
   'lots',(select coalesce(jsonb_agg(jsonb_build_object('lotId',l.lot_id,'custodyLocationId',l.custody_location_id,'locationLabel',l.name,'wineName',l.wine_name)
    order by l.lot_id,l.custody_location_id),'[]'::jsonb) from l)),
  'venueName',(select vn.name from public.venues vn where vn.id=v and vn.business_id=t)) $$;
-- A 0168 v2 commit command over a begin result. Targets are keyed by bottle id and by "lot/place".
create function agent_internal.count_command(t uuid,v uuid,a uuid,k uuid,b jsonb,bt jsonb,st jsonb,note text) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object('version',2,'kind','physical_count','actorId',a,'tenantId',t,'venueId',v,'operationKey',k,'sessionId',b->'sessionId',
  'entries',(select coalesce(jsonb_agg(jsonb_build_object('bottleId',s->'bottleId','lotId',s->'lotId','wineId',s->'wineId','capturedCapacityMl',s->'capturedCapacityMl',
   'expectedVersion',s->'stateVersion','expectedRemainingMl',s->'remainingMl','expectedStatus','open','targetRemainingMl',bt->(s->>'bottleId'),'note',note)
   order by s->>'bottleId'),'[]'::jsonb) from jsonb_array_elements(b->'bottles') s),
  'sealedEntries',(select coalesce(jsonb_agg(jsonb_build_object('lotId',s->'lotId','custodyLocationId',s->'custodyLocationId','expectedPostingVersion',s->'postingVersion',
   'expectedPackages',s->'packageCount','targetPackages',st->((s->>'lotId')||'/'||(s->>'custodyLocationId')),'note',note)
   order by s->>'lotId',s->>'custodyLocationId'),'[]'::jsonb) from jsonb_array_elements(b->'lots') s)) $$;
-- Undo only while every counted item is exactly as the count left it and nothing has touched it since.
create function agent_internal.count_undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select p.kind='count.commit' and p.status='executed' and p.undo_state='not_undone' and p.result is not null
  and agent_internal.count_touches(p.owner_tenant_id,p.basis->'selector') is not distinct from (p.result->>'touches')::bigint
  and not exists(select 1 from jsonb_array_elements(p.result->'commit'->'entries') e
   left join public.physical_bottles b on b.id=(e->'postState'->>'bottleId')::uuid and b.owner_tenant_id=p.owner_tenant_id
   where b.id is null or b.retired or stock_internal.bottle_state(b) is distinct from e->'postState')
  and not exists(select 1 from jsonb_array_elements(coalesce(p.result->'commit'->'sealedEntries','[]'::jsonb)) e
   left join (public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id and a.kind='available_sealed' and a.unit_kind='package')
    on sb.lot_id=(e->>'lotId')::uuid and a.custody_location_id=(e->>'custodyLocationId')::uuid and sb.owner_tenant_id=p.owner_tenant_id
   where sb.lot_id is null or sb.quantity<>(e->>'packageCount')::bigint or sb.posting_version<>(e->>'postingVersion')::bigint) $$;
create function agent_internal.count_can_undo(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select agent_internal.count_undo_eligible(p) and agent_internal.count_authorized(p.owner_tenant_id,p.venue_id,scope_internal.current_actor_id()) $$;
-- The count view: the receiving view's keys with a count summary; detailed adds the frozen basis per item.
-- Undoing a count-down restores the balance with NEW sealed bottle rows (the retired ones stay retired).
create function agent_internal.count_view(p public.agent_proposals,detailed boolean) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('version',1,'id',p.id,'kind',p.kind,'scopeKind',p.scope_kind,'businessId',p.owner_tenant_id,'venueId',p.venue_id,
  'proposer',p.proposer,'agentRole',p.agent_role,'operationKey',p.operation_key,'digest',p.digest,'status',p.status,
  'undoState',p.undo_state,'undoEligible',agent_internal.count_undo_eligible(p),'canUndo',agent_internal.count_can_undo(p),
  'failureCode',p.failure_code,
  'result',case when p.result is null then null else jsonb_build_object('sessionId',p.result->'sessionId','cutoff',p.result->'cutoff',
   'beginOperationKey',p.result->'beginOperationKey','commitOperationKey',p.result->'commitOperationKey') end,
  'undoResult',case when p.undo_result is null then null else jsonb_build_object('sessionId',p.undo_result->'sessionId','cutoff',p.undo_result->'cutoff',
   'beginOperationKey',p.undo_result->'beginOperationKey','commitOperationKey',p.undo_result->'commitOperationKey') end,
  'createdAt',p.created_at,'decidedAt',p.decided_at,'createdByMe',p.created_by_actor_id=scope_internal.current_actor_id(),
  'summary',jsonb_build_object(
   'itemCount',jsonb_array_length(p.binding->'bottles')+jsonb_array_length(p.binding->'sealed'),
   'bottleCount',jsonb_array_length(p.binding->'bottles'),
   'sealedCount',jsonb_array_length(p.binding->'sealed'),
   'venueName',p.basis->>'venueName',
   'undoRestoresWithNewBottles',exists(select 1 from jsonb_array_elements(p.binding->'sealed') s join jsonb_array_elements(p.basis->'lots') l
    on l->>'lotId'=s->>'lotId' and l->>'custodyLocationId'=s->>'custodyLocationId' where (s->>'countedPackages')::bigint<(l->>'packageCount')::bigint)),
  'events',coalesce((select jsonb_agg(jsonb_build_object('kind',e.event_kind,'at',e.occurred_at) order by e.occurred_at,e.id)
   from public.agent_proposal_events e where e.proposal_id=p.id and e.owner_tenant_id=p.owner_tenant_id),'[]'::jsonb))
 ||case when not detailed then '{}'::jsonb else jsonb_build_object('items',
  (select coalesce(jsonb_agg(jsonb_build_object('kind','bottle','bottleId',b->'bottleId','lotId',b->'lotId','wineName',d->'wineName','locationLabel',d->'locationLabel',
    'capturedCapacityMl',b->'capturedCapacityMl','expectedRemainingMl',b->'remainingMl','countedRemainingMl',x->'countedRemainingMl','stateVersion',b->'stateVersion')
    order by b->>'bottleId'),'[]'::jsonb)
   from jsonb_array_elements(p.basis->'bottles') b join jsonb_array_elements(p.binding->'bottles') x on x->>'bottleId'=b->>'bottleId'
   left join jsonb_array_elements(p.basis->'display'->'bottles') d on d->>'bottleId'=b->>'bottleId')
  ||(select coalesce(jsonb_agg(jsonb_build_object('kind','sealed','lotId',l->'lotId','custodyLocationId',l->'custodyLocationId','wineName',d->'wineName',
    'locationLabel',d->'locationLabel','expectedPackages',l->'packageCount','countedPackages',x->'countedPackages','postingVersion',l->'postingVersion')
    order by l->>'lotId',l->>'custodyLocationId'),'[]'::jsonb)
   from jsonb_array_elements(p.basis->'lots') l join jsonb_array_elements(p.binding->'sealed') x
    on x->>'lotId'=l->>'lotId' and x->>'custodyLocationId'=l->>'custodyLocationId'
   left join jsonb_array_elements(p.basis->'display'->'lots') d on d->>'lotId'=l->>'lotId' and d->>'custodyLocationId'=l->>'custodyLocationId')) end $$;
-- Authorize a count decision BEFORE any replay: kind and scope, can_count with can_view_catalog, digest.
create function agent_internal.count_authorize(p public.agent_proposals,t uuid,v uuid,a uuid,p_digest text)
returns void language plpgsql stable security definer set search_path='' as $$
begin
 if p.id is null or p.kind<>'count.commit' or p.scope_kind<>'venue' or p.owner_tenant_id<>t or p.venue_id is distinct from v then
  raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if not agent_internal.count_authorized(t,v,a) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p_digest is null or p_digest is distinct from p.digest or p.digest is distinct from agent_internal.digest(p) then
  raise exception using errcode='22023',message='AGENT_PROPOSAL_DIGEST_MISMATCH';end if;
end $$;
-- A receipt whose lots carry an executed, not undone agent count cannot be reversed by its receiving undo:
-- the reversal would retire the bottles the count added and leave their balance behind.
create function agent_internal.receipt_counted(t uuid,receipt uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.agent_proposals c where c.owner_tenant_id=t and c.kind='count.commit' and c.status='executed' and c.undo_state='not_undone'
  and exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
   join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=receipt and l.owner_tenant_id=t
   and l.id in (select (x->>'lotId')::uuid from jsonb_array_elements(c.basis->'bottles') x
    union select (x->>'lotId')::uuid from jsonb_array_elements(c.basis->'lots') x))) $$;

-- 0170 functions, replaced in place (same OIDs, ACLs and policies): count rows dispatch to the count functions.
create or replace function agent_internal.proposal_visible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select case
  when p.kind='count.commit' then agent_internal.count_visible(p.owner_tenant_id,p.venue_id)
  when p.kind='receive.commit_prepared_cost' then p.created_by_actor_id=scope_internal.current_actor_id()
   and p.created_by_auth_user_id=auth.uid() and scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  when p.scope_kind='venue' then scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  else scope_internal.scope_visible(p.owner_tenant_id,null) end $$;
create or replace function agent_internal.undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select case when p.kind='count.commit' then agent_internal.count_undo_eligible(p) else p.status='executed' and p.undo_state='not_undone' and (p.result->>'receipt_id') is not null
  and not exists(select 1 from public.stock_movements m join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id)
  and not exists(select 1 from public.stock_movements m join public.stock_postings ps on ps.movement_id=m.id and ps.owner_tenant_id=m.owner_tenant_id
   left join public.stock_balances bl on bl.account_id=ps.account_id and bl.lot_id=ps.lot_id and bl.owner_tenant_id=ps.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id
    and ps.quantity_delta>0 and coalesce(bl.quantity,0)<ps.quantity_delta)
  and not exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
   where b.owner_tenant_id=p.owner_tenant_id and b.venue_id=p.venue_id and not b.retired and b.status<>'sealed'
    and rl.owner_tenant_id=p.owner_tenant_id and rl.receipt_id=(p.result->>'receipt_id')::uuid)
  and not agent_internal.receipt_counted(p.owner_tenant_id,(p.result->>'receipt_id')::uuid) end $$;
create or replace function agent_internal.view(p public.agent_proposals) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when p.kind='count.commit' then agent_internal.count_view(p,false) else jsonb_build_object('version',1,'id',p.id,'kind',p.kind,'scopeKind',p.scope_kind,'businessId',p.owner_tenant_id,'venueId',p.venue_id,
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
   from public.agent_proposal_events e where e.proposal_id=p.id and e.owner_tenant_id=p.owner_tenant_id),'[]'::jsonb)) end $$;

-- Propose. payload: {items, operationKey}; items: {kind:'bottle',bottleId,countedRemainingMl} or
-- {kind:'sealed',lotId,custodyLocationId,countedPackages}. Only the agent proposes; nothing is counted yet.
create function agent_internal.count_propose(p_business_id uuid,p_venue_id uuid,p_id uuid,p_payload jsonb,p_proposer text,p_agent_role text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;prior public.agent_proposals%rowtype;e jsonb;bottles jsonb;sealed jsonb;sel jsonb;
 id_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 if not agent_internal.count_authorized(p_business_id,p_venue_id,au.actor_id) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p_id is null or p_proposer is distinct from 'agent' or p_agent_role is null or p_agent_role!~'^[a-z][a-z0-9_]{0,63}$'
 or jsonb_typeof(p_payload) is distinct from 'object' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if octet_length(p_payload::text)>32768 or (select count(*) from jsonb_object_keys(p_payload))<>2 or not(p_payload ?& array['items','operationKey'])
 or jsonb_typeof(p_payload->'operationKey') is distinct from 'string' or jsonb_typeof(p_payload->'items') is distinct from 'array' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p_payload->>'operationKey'!~id_re or jsonb_array_length(p_payload->'items') not between 1 and 100 then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 for e in select x from jsonb_array_elements(p_payload->'items') x loop
  if jsonb_typeof(e) is distinct from 'object' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  if e->>'kind'='bottle' then
   if (select count(*) from jsonb_object_keys(e))<>3 or not(e ?& array['kind','bottleId','countedRemainingMl'])
   or jsonb_typeof(e->'bottleId') is distinct from 'string' or jsonb_typeof(e->'countedRemainingMl') is distinct from 'number' then
    raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
   if e->>'bottleId'!~id_re or e->>'countedRemainingMl'!~'^(0|[1-9][0-9]{0,8})$' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  elsif e->>'kind'='sealed' then
   if (select count(*) from jsonb_object_keys(e))<>4 or not(e ?& array['kind','lotId','custodyLocationId','countedPackages'])
   or jsonb_typeof(e->'lotId') is distinct from 'string' or jsonb_typeof(e->'custodyLocationId') is distinct from 'string'
   or jsonb_typeof(e->'countedPackages') is distinct from 'number' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
   if e->>'lotId'!~id_re or e->>'custodyLocationId'!~id_re or e->>'countedPackages'!~'^(0|[1-9][0-9]{0,3})$' or (e->>'countedPackages')::integer>1000 then
    raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  else raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 end loop;
 select coalesce(jsonb_agg(jsonb_build_object('bottleId',x->>'bottleId','countedRemainingMl',(x->>'countedRemainingMl')::integer) order by x->>'bottleId' collate "C"),'[]'::jsonb)
 into bottles from jsonb_array_elements(p_payload->'items') x where x->>'kind'='bottle';
 select coalesce(jsonb_agg(jsonb_build_object('lotId',x->>'lotId','custodyLocationId',x->>'custodyLocationId','countedPackages',(x->>'countedPackages')::integer)
  order by x->>'lotId' collate "C",x->>'custodyLocationId' collate "C"),'[]'::jsonb)
 into sealed from jsonb_array_elements(p_payload->'items') x where x->>'kind'='sealed';
 if (select count(distinct x->>'bottleId') from jsonb_array_elements(bottles) x)<>jsonb_array_length(bottles)
 or (select count(distinct (x->>'lotId',x->>'custodyLocationId')) from jsonb_array_elements(sealed) x)<>jsonb_array_length(sealed) then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 p.binding:=jsonb_build_object('version',1,'bottles',bottles,'sealed',sealed);
 if octet_length(p.binding::text)>32768 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 sel:=stock_internal.exact_count_selector(jsonb_build_object('version',2,'bottleIds',(select coalesce(jsonb_agg(x->'bottleId'),'[]'::jsonb) from jsonb_array_elements(bottles) x),
  'lotLocations',(select coalesce(jsonb_agg(jsonb_build_object('lotId',x->'lotId','custodyLocationId',x->'custodyLocationId')),'[]'::jsonb) from jsonb_array_elements(sealed) x)));
 p.id:=p_id;p.scope_kind:='venue';p.owner_tenant_id:=p_business_id;p.tenant_kind:='business';p.venue_id:=p_venue_id;p.kind:='count.commit';
 p.proposer:=p_proposer;p.agent_role:=p_agent_role;p.created_by_actor_id:=au.actor_id;p.created_by_auth_user_id:=auth.uid();
 p.operation_key:=(p_payload->>'operationKey')::uuid;p.status:='pending';p.undo_state:='not_undone';p.created_at:=clock_timestamp();
 select * into prior from public.agent_proposals where id=p_id for update;
 if found then
  if prior.owner_tenant_id<>p.owner_tenant_id or prior.venue_id is distinct from p.venue_id or prior.created_by_actor_id<>p.created_by_actor_id
  or prior.created_by_auth_user_id is distinct from p.created_by_auth_user_id or prior.kind<>p.kind or prior.proposer<>p.proposer
  or prior.agent_role<>p.agent_role or prior.operation_key is distinct from p.operation_key or prior.binding<>p.binding then
   raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
  return agent_internal.count_view(prior,true);
 end if;
 p.basis:=agent_internal.count_basis(p_business_id,p_venue_id,sel);
 if jsonb_array_length(p.basis->'bottles')<>jsonb_array_length(bottles) or jsonb_array_length(p.basis->'lots')<>jsonb_array_length(sealed) then
  raise exception using errcode='22023',message='AGENT_COUNT_ITEM_UNAVAILABLE';end if;
 if exists(select 1 from jsonb_array_elements(bottles) x join jsonb_array_elements(p.basis->'bottles') b on b->>'bottleId'=x->>'bottleId'
  where (x->>'countedRemainingMl')::bigint>(b->>'capturedCapacityMl')::bigint) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p.operation_key) then
  raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 p.digest:=agent_internal.digest(p);
 insert into public.agent_proposals select (p).*;
 perform agent_internal.event(p,'proposed',au.actor_id,jsonb_build_object('proposer',p.proposer,'agentRole',p.agent_role));
 return agent_internal.count_view(p,true);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
 when unique_violation then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end $$;

-- Confirm: the confirming person runs 0168 begin v2 over the frozen selector, then the exact commit.
-- A read that differs from the basis, a stale cutoff, a lost identity or a broken binding is 'stale' and writes nothing.
create function agent_internal.count_confirm(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;b jsonb;res jsonb;bkey uuid:=gen_random_uuid();st text;msg text;op uuid;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.count_authorize(p,p_business_id,p_venue_id,au.actor_id,p_digest);
 if p.status in ('executed','stale','failed') then return agent_internal.count_view(p,true);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 begin
  b:=public.pilot_begin_count(p_business_id,p_venue_id,bkey,p.basis->'selector');
  if agent_internal.count_state(b->'bottles',b->'lots') is distinct from agent_internal.count_state(p.basis->'bottles',p.basis->'lots') then
   raise exception using errcode='22023',message='AGENT_COUNT_BASIS_CHANGED';end if;
  res:=public.pilot_commit_count(p_business_id,p_venue_id,p.operation_key,agent_internal.count_command(p_business_id,p_venue_id,au.actor_id,p.operation_key,b,
   (select jsonb_object_agg(x->>'bottleId',x->'countedRemainingMl') from jsonb_array_elements(p.binding->'bottles') x),
   (select jsonb_object_agg((x->>'lotId')||'/'||(x->>'custodyLocationId'),x->'countedPackages') from jsonb_array_elements(p.binding->'sealed') x),
   'Agent proposal '||p.id::text));
  set constraints public.pilot_count_exact_selectors_integrity,public.pilot_count_exact_bottle_integrity,
   public.pilot_count_exact_lot_integrity,public.pilot_count_exact_reconciliation_integrity immediate;
  set constraints public.pilot_count_exact_selectors_integrity,public.pilot_count_exact_bottle_integrity,
   public.pilot_count_exact_lot_integrity,public.pilot_count_exact_reconciliation_integrity deferred;
 exception when others then
  get stacked diagnostics st=returned_sqlstate,msg=message_text;
  if st='PT409' or msg in ('AGENT_COUNT_BASIS_CHANGED','PHYSICAL_COUNT_STALE_CUTOFF','PHYSICAL_IDENTITY_MISMATCH','PHYSICAL_EXACT_COUNT_BINDING') then
   update public.agent_proposals set status='stale',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
   perform agent_internal.event(p,'stale',au.actor_id,jsonb_build_object('sqlstate',st,'code',left(msg,200)));
   return agent_internal.count_view(p,true);
  end if;
  if not agent_internal.is_refusal(st,msg) then raise;end if;
  update public.agent_proposals set status='failed',failure_code=left(msg,200),decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
  perform agent_internal.event(p,'failed',au.actor_id,jsonb_build_object('sqlstate',st,'code',left(msg,200)));
  return agent_internal.count_view(p,true);
 end;
 select o.id into op from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p.operation_key;
 res:=jsonb_build_object('version',1,'beginOperationKey',bkey,'sessionId',b->'sessionId','cutoff',b->'cutoff','commitOperationKey',p.operation_key,
  'commitOperationId',op,'touches',agent_internal.count_touches(p_business_id,p.basis->'selector'),'commit',res);
 update public.agent_proposals set status='executed',result=res,decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'executed',au.actor_id,jsonb_build_object('operationId',op));
 return agent_internal.count_view(p,true);
end $$;

create function agent_internal.count_reject(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_reason text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.count_authorize(p,p_business_id,p_venue_id,au.actor_id,p_digest);
 if p.status='rejected' then return agent_internal.count_view(p,true);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p_reason is null or p_reason<>btrim(p_reason) or char_length(p_reason) not between 1 and 1000 or p_reason~'[[:cntrl:]]' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.agent_proposals set status='rejected',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'rejected',au.actor_id,jsonb_build_object('reason',p_reason));
 return agent_internal.count_view(p,true);
end $$;

-- Undo: a compensating exact count by the undoing person, back to the frozen pre-count quantities over the same
-- selector, under the caller's undo key. Refused unless every counted item is still exactly as the count left it.
create function agent_internal.count_undo(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_undo_key uuid,p_reason text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;b jsonb;res jsonb;bkey uuid:=gen_random_uuid();st text;msg text;op uuid;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.count_authorize(p,p_business_id,p_venue_id,au.actor_id,p_digest);
 if p_undo_key is null or (p_reason is not null and (p_reason<>btrim(p_reason) or char_length(p_reason) not between 1 and 1000 or p_reason~'[[:cntrl:]]')) then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p.undo_state='undone' then
  if p.undo_operation_key=p_undo_key then return agent_internal.count_view(p,true);end if;
  raise exception using errcode='23505',message='AGENT_PROPOSAL_ALREADY_UNDONE';end if;
 if p.status<>'executed' then raise exception using errcode='23505',message='AGENT_COUNT_NOT_EXECUTED';end if;
 if not agent_internal.count_undo_eligible(p) then raise exception using errcode='22023',message='AGENT_COUNT_UNDO_UNAVAILABLE';end if;
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p_undo_key) then
  raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 begin
  b:=public.pilot_begin_count(p_business_id,p_venue_id,bkey,p.basis->'selector');
  if agent_internal.count_state(b->'bottles',b->'lots') is distinct from agent_internal.count_state(
   (select coalesce(jsonb_agg(x->'postState'),'[]'::jsonb) from jsonb_array_elements(p.result->'commit'->'entries') x),
   coalesce(p.result->'commit'->'sealedEntries','[]'::jsonb)) then
   raise exception using errcode='22023',message='AGENT_COUNT_UNDO_UNAVAILABLE';end if;
  res:=public.pilot_commit_count(p_business_id,p_venue_id,p_undo_key,agent_internal.count_command(p_business_id,p_venue_id,au.actor_id,p_undo_key,b,
   (select jsonb_object_agg(x->>'bottleId',x->'remainingMl') from jsonb_array_elements(p.basis->'bottles') x),
   (select jsonb_object_agg((x->>'lotId')||'/'||(x->>'custodyLocationId'),x->'packageCount') from jsonb_array_elements(p.basis->'lots') x),
   'Undo of agent proposal '||p.id::text));
  set constraints public.pilot_count_exact_selectors_integrity,public.pilot_count_exact_bottle_integrity,
   public.pilot_count_exact_lot_integrity,public.pilot_count_exact_reconciliation_integrity immediate;
  set constraints public.pilot_count_exact_selectors_integrity,public.pilot_count_exact_bottle_integrity,
   public.pilot_count_exact_lot_integrity,public.pilot_count_exact_reconciliation_integrity deferred;
 exception when others then
  get stacked diagnostics st=returned_sqlstate,msg=message_text;
  -- A writer's permission refusal stays a permission refusal; only a stale or binding refusal means an item changed.
  if st='42501' and agent_internal.is_refusal(st,msg) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if st='PT409' or msg in ('AGENT_COUNT_UNDO_UNAVAILABLE','PHYSICAL_COUNT_STALE_CUTOFF','PHYSICAL_IDENTITY_MISMATCH','PHYSICAL_EXACT_COUNT_BINDING') then
   raise exception using errcode='22023',message='AGENT_COUNT_UNDO_UNAVAILABLE';end if;
  raise;
 end;
 select o.id into op from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p_undo_key;
 res:=jsonb_build_object('version',1,'beginOperationKey',bkey,'sessionId',b->'sessionId','cutoff',b->'cutoff','commitOperationKey',p_undo_key,
  'commitOperationId',op,'commit',res);
 update public.agent_proposals set undo_state='undone',undo_operation_key=p_undo_key,undo_result=res,undone_by_actor_id=au.actor_id,undone_at=clock_timestamp()
  where id=p.id returning * into p;
 perform agent_internal.event(p,'undone',au.actor_id,jsonb_build_object('operationId',op,'reason',p_reason));
 return agent_internal.count_view(p,true);
end $$;

create or replace function public.pilot_agent_propose(p_business_id uuid,p_venue_id uuid,p_id uuid,p_kind text,p_payload jsonb,p_proposer text,p_agent_role text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;prior public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;src text;n bigint;
begin
 if p_venue_id is null then raise exception using errcode='22023',message='AGENT_PROPOSAL_SCOPE_UNSUPPORTED';end if;
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 if p_kind='count.commit' then return agent_internal.count_propose(p_business_id,p_venue_id,p_id,p_payload,p_proposer,p_agent_role);end if;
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
create or replace function public.pilot_agent_list_proposals(p_tenant_id uuid,p_venue_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_tenant_id is null or not scope_internal.scope_visible(p_tenant_id,p_venue_id) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return coalesce((select jsonb_agg(v order by v->>'createdAt' desc,v->>'id') from (
  select agent_internal.view(p) v from public.agent_proposals p where p.owner_tenant_id=p_tenant_id and p.venue_id is not distinct from p_venue_id
  and p.scope_kind=case when p_venue_id is null then 'personal' else 'venue' end and p.kind in ('receive.commit','receive.commit_prepared_cost') and agent_internal.proposal_visible(p)
  order by p.created_at desc limit 100) x),'[]'::jsonb);
end $$;
create or replace function public.pilot_agent_confirm(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;b jsonb;res jsonb;st text;msg text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 if p.kind='count.commit' then return agent_internal.count_confirm(p_business_id,p_venue_id,p_id,p_digest);end if;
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
create or replace function public.pilot_agent_reject(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 if p.kind='count.commit' then return agent_internal.count_reject(p_business_id,p_venue_id,p_id,p_digest,p_reason);end if;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,au.can_receive,p_digest);
 if p.status='rejected' then return agent_internal.view(p);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p_reason is null or p_reason<>btrim(p_reason) or char_length(p_reason) not between 1 and 1000 or p_reason~'[[:cntrl:]]' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.agent_proposals set status='rejected',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'rejected',au.actor_id,jsonb_build_object('reason',p_reason));
 return agent_internal.view(p);
end $$;
create or replace function public.pilot_agent_undo(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_undo_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;receipt uuid;res jsonb;src text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 if p.kind='count.commit' then return agent_internal.count_undo(p_business_id,p_venue_id,p_id,p_digest,p_undo_key,p_reason);end if;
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
 -- An agent count on these lots must be undone first, or the reversal would strand the bottles it added.
 if agent_internal.receipt_counted(p_business_id,receipt) then raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 src:=coalesce(p.binding->>'source_ref',p.binding->'submission'->>'sourceRef');
 res:=public.pilot_commit_receipt(p_business_id,p_venue_id,p_undo_key,
  jsonb_build_object('version',1,'kind','reverse','receipt_id',receipt,'source_ref',src,'reason',coalesce(p_reason,'Undo of agent proposal')));
 update public.agent_proposals set undo_state='undone',undo_operation_key=p_undo_key,undo_result=res,undone_by_actor_id=au.actor_id,undone_at=clock_timestamp()
  where id=p.id returning * into p;
 perform agent_internal.event(p,'undone',au.actor_id,jsonb_build_object('operationId',res->>'operation_id'));
 return agent_internal.view(p);
end $$;

-- Read by kind, without the per-item basis. The receiving list above stays receiving-only.
create function public.pilot_agent_list_proposals_by_kind(p_tenant_id uuid,p_venue_id uuid,p_kinds text[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_kinds is null or cardinality(p_kinds) not between 1 and 3 or array_position(p_kinds,null) is not null
 or not(p_kinds <@ array['receive.commit','receive.commit_prepared_cost','count.commit']) then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p_tenant_id is null or not scope_internal.scope_visible(p_tenant_id,p_venue_id) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return coalesce((select jsonb_agg(v order by v->>'createdAt' desc,v->>'id') from (
  select agent_internal.view(p) v from public.agent_proposals p where p.owner_tenant_id=p_tenant_id and p.venue_id is not distinct from p_venue_id
  and p.scope_kind=case when p_venue_id is null then 'personal' else 'venue' end and p.kind=any(p_kinds) and agent_internal.proposal_visible(p)
  order by p.created_at desc limit 100) x),'[]'::jsonb);
end $$;
-- One proposal with its full basis (a count lists each counted item). Never returns cost.
create function public.pilot_agent_view_proposal(p_business_id uuid,p_venue_id uuid,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.agent_proposals%rowtype;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_business_id is null or p_venue_id is null or p_id is null then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 select * into p from public.agent_proposals x where x.id=p_id and x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id and x.scope_kind='venue';
 if not found or not agent_internal.proposal_visible(p) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return case when p.kind='count.commit' then agent_internal.count_view(p,true) else agent_internal.view(p) end;
end $$;

revoke all on all functions in schema agent_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_agent_list_proposals_by_kind(uuid,uuid,text[]),public.pilot_agent_view_proposal(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_agent_list_proposals_by_kind(uuid,uuid,text[]),public.pilot_agent_view_proposal(uuid,uuid,uuid) to authenticated;
comment on table public.agent_proposals is 'Agent proposals: receiving (0170) and exact counts (0172). Private: no API-role table access; binding may hold cost. Reads through pilot_agent_list_proposals (receiving, no cost), pilot_agent_list_proposals_by_kind, pilot_agent_view_proposal and pilot_agent_read_proposal_cost (creator, private cost grant).';
notify pgrst,'reload schema';
