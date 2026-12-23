-- Down 0176: refuse while any write-off, whole-bottle sale, undo of one, or comp exists. Ledger history is never deleted,
-- and the older checks cannot read these rows. On a database without them the exact earlier definitions return.
select scope_internal.grant_membership_gate(true);
lock table public.pilot_pour_comps,public.stock_operations,public.stock_movements,public.physical_stock_events in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_pour_comps)
 or exists(select 1 from public.stock_operations where kind in ('bottle_disposal','pour_comp'))
 or exists(select 1 from public.stock_movements where kind='write_off')
 or exists(select 1 from public.physical_stock_events where event_kind='write_off') then
 raise exception using errcode='55000',message='WRITE_OFFS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_read_losses(uuid,uuid,timestamptz,timestamptz,integer);
drop function public.pilot_commit_pour_comp(uuid,uuid,uuid,jsonb);
drop function public.pilot_commit_write_off(uuid,uuid,uuid,jsonb);
drop trigger pilot_pos_links_not_comped on public.pilot_pos_links;
drop function stock_internal.refuse_comped_pour_link();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_before_write_offs(uuid) rename to check_operation;
drop trigger pilot_pour_comps_integrity on public.pilot_pour_comps;
drop function stock_internal.pour_comp_changed();
drop function stock_internal.check_pour_comp(public.stock_operations);
drop function stock_internal.check_bottle_disposal(public.stock_operations);
drop table public.pilot_pour_comps;
drop function stock_internal.assert_disposal_shape(jsonb,text[],text[],text[],uuid,uuid,uuid,uuid);
drop function stock_internal.reason_note_valid(jsonb,text[]);
drop function stock_internal.pour_comp_fields();
drop function stock_internal.disposal_fields(text);
alter table public.physical_stock_events drop constraint physical_stock_events_event_kind_check;
alter table public.physical_stock_events add constraint physical_stock_events_event_kind_check check(event_kind in
 ('open','pour','waste','close','undo','count','move','sealed_count'));
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in
 ('receive','reverse','open','pour','waste','close','undo','count','move'));
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='undo' and reverses_movement_id is not null));
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move'));
-- The exact 0165 bottle history.
create or replace function public.pilot_read_bottle_history(
 p_actor_id uuid,p_tenant_id uuid,p_venue_id uuid,p_bottle_id uuid,
 p_after_recorded_at text default null,p_after_event_id uuid default null,p_limit integer default 1000
) returns table (
 id uuid,owner_tenant_id uuid,venue_id uuid,bottle_id uuid,lot_id uuid,custody_location_id uuid,
 event_kind text,actor_ref uuid,before_state jsonb,after_state jsonb,
 occurred_at text,recorded_at text,reverses_event_id uuid,operation_key uuid
) language plpgsql stable security definer set search_path='' as $history$
declare b public.physical_bottles%rowtype; after_at timestamptz; event_count bigint;
 history_event record; physical_state jsonb;
begin
 -- Same business/catalog view authority as physical_bottles/events RLS. This is
 -- evaluated on EVERY page, including an empty page or a cursor continuation.
 if auth.role() is distinct from 'authenticated' or auth.uid() is null
 or p_actor_id is null or p_actor_id is distinct from scope_internal.current_actor_id()
 or p_tenant_id is null or p_venue_id is null or p_bottle_id is null
 or not scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog') then
  raise exception using errcode='42501',message='BOTTLE_HISTORY_DENIED';
 end if;
 if p_limit is null or p_limit not between 1 and 1000
 or (p_after_recorded_at is null)<>(p_after_event_id is null) then
  raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
 end if;
 if p_after_recorded_at is not null then
  if p_after_recorded_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$' then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end if;
  begin
   after_at:=p_after_recorded_at::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end;
  if pg_catalog.to_char(after_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')<>p_after_recorded_at then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end if;
 end if;
 select pb.* into b from public.physical_bottles pb
 where pb.id=p_bottle_id and pb.owner_tenant_id=p_tenant_id and pb.venue_id=p_venue_id;
 if not found then raise exception using errcode='42501',message='BOTTLE_HISTORY_DENIED';end if;
 -- Historical/retired bottles and inactive historical locations remain readable.
 -- Only active actor/business/venue parents determine view authority above.
 if not exists(
  select 1 from public.stock_lots l
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id and d.owner_tenant_id=l.owner_tenant_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id and rl.owner_tenant_id=d.owner_tenant_id
  join public.receipts r on r.id=rl.receipt_id and r.owner_tenant_id=rl.owner_tenant_id and r.venue_id=rl.venue_id
  join public.custody_locations c on c.id=b.custody_location_id and c.tenant_id=b.owner_tenant_id and c.venue_id=b.venue_id
  where l.id=b.lot_id and l.owner_tenant_id=p_tenant_id and rl.venue_id=p_venue_id
  and r.venue_id=p_venue_id and l.package_id=rl.received_package_id
  and l.package_volume_ml=rl.package_volume_ml and l.package_volume_ml=b.captured_capacity_ml
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- Do not silently omit malformed associations through inner joins. Count and
 -- validate ALL events for this globally unique bottle before slicing a page.
 select count(*) into event_count from public.physical_stock_events e where e.bottle_id=p_bottle_id;
 if event_count>10000 then raise exception using errcode='54000',message='BOTTLE_HISTORY_TOO_LARGE';end if;
 if exists(
  select 1 from public.physical_stock_events e
  left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=e.owner_tenant_id
   and o.venue_id=e.venue_id and o.actor_id=e.actor_ref
  left join public.custody_locations c on c.id=e.custody_location_id and c.tenant_id=e.owner_tenant_id and c.venue_id=e.venue_id
  left join public.physical_stock_events original on original.id=e.reverses_event_id
  where e.bottle_id=p_bottle_id and (e.owner_tenant_id is distinct from p_tenant_id
   or e.venue_id is distinct from p_venue_id or e.lot_id is distinct from b.lot_id
   or o.id is null or c.id is null or e.event_kind='sealed_count'
   or (e.event_kind='undo')<>(e.reverses_event_id is not null)
   or (e.reverses_event_id is not null and (original.id is null
    or original.owner_tenant_id is distinct from p_tenant_id or original.venue_id is distinct from p_venue_id
    or original.bottle_id is distinct from p_bottle_id or original.lot_id is distinct from b.lot_id
    or original.event_kind not in ('pour','waste'))))
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- A malformed inbound reversal must not be omitted merely because its own
 -- bottle/scope is outside this timeline. It can still consume the unique edge
 -- and prevent the canonical undo writer from accepting a legitimate reversal.
 if exists(
  select 1 from public.physical_stock_events original
  join public.physical_stock_events reversal on reversal.reverses_event_id=original.id
  where original.bottle_id=p_bottle_id and (reversal.event_kind<>'undo'
   or original.event_kind not in ('pour','waste')
   or reversal.owner_tenant_id is distinct from p_tenant_id or reversal.venue_id is distinct from p_venue_id
   or reversal.bottle_id is distinct from p_bottle_id or reversal.lot_id is distinct from b.lot_id)
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- Validate the entire history before slicing. A key allowlist alone would
 -- still permit a private JSON subtree inside an allowed key such as status.
 for history_event in select e.before_state,e.after_state from public.physical_stock_events e where e.bottle_id=p_bottle_id loop
  for physical_state in select s.value from (values(history_event.before_state),(history_event.after_state)) s(value) loop
   if pg_catalog.jsonb_typeof(physical_state) is distinct from 'object'
   or physical_state->'tenantId' is distinct from pg_catalog.to_jsonb(p_tenant_id)
   or physical_state->'venueId' is distinct from pg_catalog.to_jsonb(p_venue_id)
   or physical_state->'bottleId' is distinct from pg_catalog.to_jsonb(p_bottle_id)
   or physical_state->'lotId' is distinct from pg_catalog.to_jsonb(b.lot_id)
   or physical_state->'wineId' is distinct from pg_catalog.to_jsonb(b.wine_id)
   or physical_state->'capturedCapacityMl' is distinct from pg_catalog.to_jsonb(b.captured_capacity_ml)
   or pg_catalog.jsonb_typeof(physical_state->'status') is distinct from 'string'
   or coalesce(physical_state->>'status','') not in ('sealed','open','closed')
   or pg_catalog.jsonb_typeof(physical_state->'remainingMl') is distinct from 'number'
   or coalesce(physical_state->>'remainingMl','') !~ '^(0|[1-9][0-9]{0,9})$'
   or pg_catalog.jsonb_typeof(physical_state->'stateVersion') is distinct from 'number'
   or coalesce(physical_state->>'stateVersion','') !~ '^(0|[1-9][0-9]{0,15})$'
   then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
   -- Cast only after the bounded scalar checks above; malformed JSON always
   -- produces the same safe error, rather than an unexpected conversion error.
   if (physical_state->>'remainingMl')::bigint>b.captured_capacity_ml
   or (physical_state->>'stateVersion')::bigint>b.state_version
   or (physical_state->>'status'='sealed' and (physical_state->>'remainingMl')::bigint<>b.captured_capacity_ml)
   or (physical_state->>'status'='closed' and (physical_state->>'remainingMl')::bigint<>0)
   then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
  end loop;
  if (history_event.after_state->>'stateVersion')::bigint<>(history_event.before_state->>'stateVersion')::bigint+1
  then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 end loop;
 if p_after_event_id is not null and not exists(
  select 1 from public.physical_stock_events e where e.id=p_after_event_id
   and e.bottle_id=p_bottle_id and e.owner_tenant_id=p_tenant_id and e.venue_id=p_venue_id and e.recorded_at=after_at
 ) then raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';end if;
 return query
 select e.id,e.owner_tenant_id,e.venue_id,e.bottle_id,e.lot_id,e.custody_location_id,e.event_kind,e.actor_ref,
  -- Reconstruct typed scalars only. Unknown fields and nested values cannot
  -- cross the RPC wire, even under an otherwise allowed key.
  pg_catalog.jsonb_build_object('tenantId',p_tenant_id,'venueId',p_venue_id,
   'bottleId',p_bottle_id,'lotId',b.lot_id,'wineId',b.wine_id,
   'capturedCapacityMl',b.captured_capacity_ml,'remainingMl',(e.before_state->>'remainingMl')::bigint,
   'stateVersion',(e.before_state->>'stateVersion')::bigint,'status',e.before_state->>'status'),
  pg_catalog.jsonb_build_object('tenantId',p_tenant_id,'venueId',p_venue_id,
   'bottleId',p_bottle_id,'lotId',b.lot_id,'wineId',b.wine_id,
   'capturedCapacityMl',b.captured_capacity_ml,'remainingMl',(e.after_state->>'remainingMl')::bigint,
   'stateVersion',(e.after_state->>'stateVersion')::bigint,'status',e.after_state->>'status'),
  pg_catalog.to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  pg_catalog.to_char(e.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),e.reverses_event_id,o.operation_key
 from public.physical_stock_events e
 join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=e.owner_tenant_id
  and o.venue_id=e.venue_id and o.actor_id=e.actor_ref
 where e.bottle_id=p_bottle_id and e.owner_tenant_id=p_tenant_id and e.venue_id=p_venue_id
  and (after_at is null or (e.recorded_at,e.id)>(after_at,p_after_event_id))
 order by e.recorded_at,e.id limit p_limit;
end $history$;
notify pgrst,'reload schema';
