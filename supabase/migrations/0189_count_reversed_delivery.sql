-- 0189: a count cannot put stock back on a delivery that was taken back.
-- A reversed delivery keeps its retired bottle records, so a count begun after the reversal could name it and raise it
-- from 0 to any number. So could one begun before it at a second place the bottles had left, which the reversal does not
-- touch. A database already in use may hold such stock, sealed or open.
-- The count is checked after it has written, on what it wrote: any bottle or ml it added to a lot whose own receipt was
-- reversed refuses the whole count and nothing of it stays. Everything the count writes is rows of this transaction.
-- So a number that stays or goes down is recorded, a delivery that stands can be counted up, a replacement is a lot of its
-- own, and an answered key, a stale count, a wrong venue and a bad command get the answer they had before.
-- Undoing an assistant count that lowered a reversed delivery would raise it again: that undo is no longer offered, and
-- the view says so in "undoBlock", a key it has only then. Rights are unchanged; the two new checks are for the owner only.
-- Count reads what it needs to know about the venue's deliveries from one new function, for a signed-in person with stock access.

-- The lot's own receipt, found through the line it came in on, was reversed.
create function stock_internal.lot_delivery_reversed(p_lot_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id
  join public.stock_movements received on received.receipt_id=rl.receipt_id and received.kind='receive'
  join public.stock_movements undone on undone.reverses_movement_id=received.id and undone.kind='reverse' where l.id=p_lot_id) $$;
revoke execute on function stock_internal.lot_delivery_reversed(uuid) from public,anon,authenticated,service_role;
-- Undoing this assistant count would put more on a reversed delivery than is there now.
create function agent_internal.count_undo_reversed(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from jsonb_array_elements(p.basis->'bottles') b join jsonb_array_elements(p.binding->'bottles') x on x->>'bottleId'=b->>'bottleId'
   where (b->>'remainingMl')::bigint>(x->>'countedRemainingMl')::bigint and stock_internal.lot_delivery_reversed((b->>'lotId')::uuid))
  or exists(select 1 from jsonb_array_elements(p.basis->'lots') l join jsonb_array_elements(p.binding->'sealed') x
   on x->>'lotId'=l->>'lotId' and x->>'custodyLocationId'=l->>'custodyLocationId'
   where (l->>'packageCount')::bigint>(x->>'countedPackages')::bigint and stock_internal.lot_delivery_reversed((l->>'lotId')::uuid)) $$;
revoke execute on function agent_internal.count_undo_reversed(public.agent_proposals) from public,anon,authenticated,service_role;

-- 0168's count command, with the check after its writer.
create or replace function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;g public.scope_grants%rowtype;res jsonb;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_command->'version'='2'::jsonb then perform stock_internal.assert_exact_count_command(p_command,p_tenant_id,p_venue_id,g.actor_id,p_operation_key);end if;
 select * into x from public.pilot_count_exact_selectors where session_id=(p_command->>'sessionId')::uuid;
 if found and (x.owner_tenant_id is distinct from p_tenant_id or x.auth_user_id is distinct from auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 res:=stock_internal.pilot_commit_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);
 -- 0189: nothing this count wrote may add to a delivery that was taken back. The raise undoes all of it.
 if res->'replayed' is distinct from 'true'::jsonb and exists(select 1 from public.pilot_count_reconciliations c
 join public.stock_movements m on m.operation_id=c.operation_id join public.stock_postings p on p.movement_id=m.id and p.quantity_delta>0
 join public.stock_accounts a on a.id=p.account_id and a.kind<>'external_receipt'
 where c.session_id=(res->>'sessionId')::uuid and stock_internal.lot_delivery_reversed(p.lot_id)) then
 raise exception using errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED';end if;
 return res;
exception when invalid_text_representation then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;
-- 0172's undo rule, with one more condition.
create or replace function agent_internal.count_undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select p.kind='count.commit' and p.status='executed' and p.undo_state='not_undone' and p.result is not null
  and not agent_internal.count_undo_reversed(p)
  and agent_internal.count_touches(p.owner_tenant_id,p.basis->'selector') is not distinct from (p.result->>'touches')::bigint
  and not exists(select 1 from jsonb_array_elements(p.result->'commit'->'entries') e
   left join public.physical_bottles b on b.id=(e->'postState'->>'bottleId')::uuid and b.owner_tenant_id=p.owner_tenant_id
   where b.id is null or b.retired or stock_internal.bottle_state(b) is distinct from e->'postState')
  and not exists(select 1 from jsonb_array_elements(coalesce(p.result->'commit'->'sealedEntries','[]'::jsonb)) e
   left join (public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id and a.kind='available_sealed' and a.unit_kind='package')
    on sb.lot_id=(e->>'lotId')::uuid and a.custody_location_id=(e->>'custodyLocationId')::uuid and sb.owner_tenant_id=p.owner_tenant_id
   where sb.lot_id is null or sb.quantity<>(e->>'packageCount')::bigint or sb.posting_version<>(e->>'postingVersion')::bigint) $$;
-- 0172's count view, with the reason when that condition is why.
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
 ||case when p.status='executed' and p.undo_state='not_undone' and agent_internal.count_undo_reversed(p)
  then '{"undoBlock":"delivery_reversed"}'::jsonb else '{}'::jsonb end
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
-- For Count, one venue's deliveries in one read: those taken back or replaced, on which nothing more can be counted, and
-- those set up before that hold nothing now, sealed or opened, which can be counted again. Lot ids only; it writes nothing.
create function public.pilot_read_count_deliveries(p_tenant_id uuid,p_venue_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare res jsonb;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_tenant_id is null or p_venue_id is null
 or not coalesce(scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog'),false) then
 raise exception using errcode='42501',message='COUNT_DELIVERIES_DENIED';end if;
 with lots as (
  select sb.lot_id,rl.receipt_id,sum(sb.quantity)=0 as is_empty from public.custody_locations c
  join public.stock_accounts a on a.custody_location_id=c.id and a.kind in ('available_sealed','opened_packages') and a.unit_kind='package'
  join public.stock_balances sb on sb.account_id=a.id join public.stock_lots l on l.id=sb.lot_id
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
  where c.tenant_id=p_tenant_id and c.venue_id=p_venue_id and rl.owner_tenant_id=p_tenant_id and rl.venue_id=p_venue_id group by sb.lot_id,rl.receipt_id
 ),facts as (
  select lots.lot_id,lots.is_empty,exists(select 1 from public.stock_movements received join public.stock_movements undone
   on undone.reverses_movement_id=received.id and undone.kind='reverse' where received.receipt_id=lots.receipt_id and received.kind='receive') as reversed from lots)
 select jsonb_build_object('version',1,'tenantId',p_tenant_id,'venueId',p_venue_id,
  'reversed',coalesce(jsonb_agg(f.lot_id order by f.lot_id) filter (where f.reversed),'[]'::jsonb),
  'countedToZero',coalesce(jsonb_agg(f.lot_id order by f.lot_id) filter (where f.is_empty and not f.reversed
   and exists(select 1 from public.physical_bottles b where b.lot_id=f.lot_id)),'[]'::jsonb)) into res from facts f;
 return res;
end $$;
revoke all on function public.pilot_read_count_deliveries(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_read_count_deliveries(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
