-- Down of 0227: 0226 as it was. It stops while anybody took a bottle out: ledger history is never deleted, and the older
-- checks can't read these rows. The other new rows, movements and events, always belong to such an operation.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.stock_operations in access exclusive mode;
lock table public.stock_movements,public.physical_stock_events in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.stock_operations where kind='collection_take_out') then
  raise exception using errcode='55000',message='PERSONAL_BOTTLE_OUT_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.take_out_personal_bottle(uuid,jsonb);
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
create or replace function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_count_correction(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind in ('count_set_aside','count_carry') then perform stock_internal.check_count_restated(o);end if;
end $$;
drop function stock_internal.check_take_out(public.stock_operations),stock_internal.take_out_command_ok(jsonb);
alter table public.physical_stock_events drop constraint physical_stock_events_event_kind_check;
alter table public.physical_stock_events add constraint physical_stock_events_event_kind_check check(event_kind in
 ('open','pour','waste','close','undo','count','move','sealed_count','write_off'));
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in
 ('receive','reverse','open','pour','waste','close','undo','count','move','write_off'));
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='write_off' and reverses_movement_id is null and reason_code is not null
  and reason_code in ('broken','corked','spoiled','spilled','other'))
 or (kind='undo' and reverses_movement_id is not null));
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move','count_set_aside','count_carry'));
notify pgrst,'reload schema';
