-- Puts the 0168 count command and the 0172 undo rule and view back, word for word, then drops the two checks and
-- Count's read.
-- Rights never changed and no stored row does.
create or replace function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;g public.scope_grants%rowtype;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_command->'version'='2'::jsonb then perform stock_internal.assert_exact_count_command(p_command,p_tenant_id,p_venue_id,g.actor_id,p_operation_key);end if;
 select * into x from public.pilot_count_exact_selectors where session_id=(p_command->>'sessionId')::uuid;
 if found and (x.owner_tenant_id is distinct from p_tenant_id or x.auth_user_id is distinct from auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return stock_internal.pilot_commit_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when invalid_text_representation then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;
create or replace function agent_internal.count_undo_eligible(p public.agent_proposals) returns boolean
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
create or replace function agent_internal.count_view(p public.agent_proposals,detailed boolean) returns jsonb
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
drop function agent_internal.count_undo_reversed(public.agent_proposals);
drop function stock_internal.lot_delivery_reversed(uuid);
drop function public.pilot_read_count_deliveries(uuid,uuid);
notify pgrst,'reload schema';
