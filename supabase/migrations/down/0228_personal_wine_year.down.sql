-- Down 0228: 0227 as it was. It stops while a year was corrected: a correction is history, and the older ledger can't hold it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
-- A lock on a view also locks the tables that it reads.
lock table public.stock_operations in access exclusive mode;
lock table public.collection_year_corrections,public.actors,public.collection_identity_assertions,public.collection_wines,
 public.pilot_stock_bottles,public.stock_cellar,public.pilot_receipt_history in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.collection_year_corrections) or exists(select 1 from public.stock_operations where kind='collection_year') then
  raise exception using errcode='55000',message='PERSONAL_WINE_YEAR_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace view public.pilot_receipt_history with(security_invoker=true,security_barrier=true) as
 select r.id receipt_id,r.owner_tenant_id,r.venue_id,r.source_ref,r.received_at,r.corrects_receipt_id,
 rl.received_package_id package_id,rl.received_packages package_count,rl.package_volume_ml,rl.identity_snapshot,
 (m.id is not null) reversed,m.occurred_at reversed_at,m.id correction_event_id
 from public.receipts r join public.receipt_lines rl on rl.receipt_id=r.id
 left join public.stock_movements m on m.receipt_id=r.id and m.kind='reverse';
create or replace view public.stock_cellar with(security_invoker=true,security_barrier=true) as
select l.id as lot_id,r.id as receipt_id,r.owner_tenant_id,r.venue_id,a.custody_location_id,
  l.package_id,l.package_volume_ml,rl.identity_snapshot,l.condition_state,b.quantity as package_count,
  b.posting_version,r.received_at,r.source_ref
from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id
join public.stock_balances b on b.lot_id=l.id join public.stock_accounts a on a.id=b.account_id
where a.kind='available_sealed' and b.quantity>0;
create or replace view public.pilot_stock_bottles with(security_invoker=true,security_barrier=true) as
 select b.id bottle_id,b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,l.package_id,b.captured_capacity_ml,
 b.remaining_ml,b.state_version,b.status,b.custody_location_id,c.name location_label,rl.identity_snapshot
 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.custody_locations c on c.id=b.custody_location_id where not b.retired;
create or replace function member_internal.bottle_lines(b public.physical_bottles) returns table(n bigint,entry jsonb) language sql stable security definer set search_path='' as $$
 with lines as (
  select 0::bigint version,0 slot,r.received_at at,0 placed,r.id,jsonb_build_object('kind','added','count',l.received_packages,'place',member_internal.bottle_place(b.owner_tenant_id,r.destination_location_id),'note',r.source_ref) entry
  from public.stock_lots k join public.receipt_line_dispositions d on d.id=k.origin_disposition_id and d.owner_tenant_id=k.owner_tenant_id
   join public.receipt_lines l on l.id=d.receipt_line_id and l.owner_tenant_id=k.owner_tenant_id and l.venue_id is null
   join public.receipts r on r.id=l.receipt_id and r.owner_tenant_id=k.owner_tenant_id and r.venue_id is null
  where k.id=b.lot_id and k.owner_tenant_id=b.owner_tenant_id
  union all
  select x.version,0,e.recorded_at,0,e.id,jsonb_build_object('kind',e.event_kind,'version',x.version)||case when o.id is null then null
    when e.event_kind='open' then jsonb_build_object('preservation',x.command->'preservationMethod')
    when e.event_kind in ('pour','waste') then jsonb_build_object('amountMl',x.was-x.is_now,'remainingMl',x.is_now,'operationKey',o.operation_key,
     'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id))||case e.event_kind when 'waste' then jsonb_build_object('reason',x.command->'reason') else '{}' end
    when e.event_kind='take_out' then jsonb_build_object('operationKey',o.operation_key,'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id),'reason',x.command->'reason','note',x.command->'note')
    when e.event_kind='undo' and x.command->>'kind'='put_back' then jsonb_build_object('kind','put_back','undoes',e.reverses_event_id)
    when e.event_kind='undo' then jsonb_build_object('amountMl',x.is_now-x.was,'remainingMl',x.is_now,'undoes',e.reverses_event_id)
    when e.event_kind='close' then '{}'
    when e.event_kind='count' then jsonb_build_object('remainingMl',x.is_now)
    when e.event_kind='move' then jsonb_build_object('from',member_internal.bottle_place(b.owner_tenant_id,(e.before_state->>'custodyLocationId')::uuid),
     'to',member_internal.bottle_place(b.owner_tenant_id,(e.after_state->>'custodyLocationId')::uuid)) end
  from public.physical_stock_events e left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=b.owner_tenant_id and o.venue_id is null
   cross join lateral (select (e.after_state->>'stateVersion')::bigint version,(e.before_state->>'remainingMl')::integer was,(e.after_state->>'remainingMl')::integer is_now,o.canonical_payload->4 command) x
  where e.bottle_id=b.id
  union all
  select s.bottle_version,1,s.at,(s.kind='placed')::integer,s.event_id,jsonb_build_object('kind',s.kind,'version',s.bottle_version,'unitId',s.unit_id,'unitName',s.unit_name,'slotName',s.slot_name)
   ||case s.kind when 'left' then jsonb_build_object('reason',s.reason) else '{}' end
  from public.slot_events s where s.bottle_id=b.id)
 select row_number() over(order by l.version,l.slot,l.at,l.placed,l.id),l.entry||jsonb_build_object('entryId',l.id,'at',member_internal.moment(l.at)) from lines l $$;
drop view public.collection_wines;
drop function public.corrected_years();
drop function public.correct_personal_wine_year(uuid,jsonb);
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_before_wine_years(uuid) rename to check_operation;
drop function stock_internal.check_wine_year(public.stock_operations);
drop table public.collection_year_corrections;
drop function stock_internal.wine_year_changed();
drop function stock_internal.wine_year_ok(jsonb);
drop function stock_internal.vintage_ok(jsonb,jsonb);
drop function stock_internal.vintage_begun(smallint,timestamptz);
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move','count_set_aside','count_carry','collection_take_out'));
notify pgrst,'reload schema';
