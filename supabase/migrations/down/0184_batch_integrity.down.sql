-- Down 0184: refuse while any key is given up. Without its row a late request for that key could run after all.
-- Then the exact checks of 0178 return. They accept every batch row that the stricter ones accept, so those rows need no guard.
-- The row guard must see rows that commit while this file waits for its locks. In another isolation level it would read an older
-- picture, find no row and drop the table, so such a transaction is refused before the first query.
do $isolation$begin
 if current_setting('transaction_isolation')<>'read committed' then
 raise exception using errcode='25001',message='GIVEN_UP_KEYS_DOWN_REQUIRES_READ_COMMITTED';end if;
end $isolation$;
select scope_internal.grant_membership_gate(true);
lock table public.stock_operations,public.pilot_given_up_keys in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_given_up_keys) then
 raise exception using errcode='55000',message='GIVEN_UP_KEYS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_settle_batch(uuid,uuid,uuid,jsonb);
drop trigger stock_given_up_key on public.stock_operations;
drop function stock_internal.guard_given_up_key();
drop table public.pilot_given_up_keys;
drop index public.stock_operations_batch_setup_lots_idx;
drop index public.stock_operations_single_setup_lot_idx;
create or replace function stock_internal.check_setup_batch(o public.stock_operations) returns void language plpgsql set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;begin
 perform stock_internal.setup_batch_command(c);
 if o.venue_id is null or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 then raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
 if jsonb_typeof(o.result->'lots') is distinct from 'array' then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 if c->'lotIds' is distinct from (select jsonb_agg(item.value->'lotId' order by item.position) from jsonb_array_elements(o.result->'lots') with ordinality item(value,position))
 or exists(select 1 from jsonb_array_elements(o.result->'lots') item where item is distinct from
 jsonb_build_object('lotId',item->'lotId','bottleCount',(item->>'bottleCount')::integer,'created',(item->>'created')::boolean)
 or (item->>'bottleCount')::integer<1 or (item->>'bottleCount')::integer>(select count(*) from public.physical_bottles b
 where b.lot_id=(item->>'lotId')::uuid and b.owner_tenant_id=o.owner_tenant_id and b.venue_id=o.venue_id))
 or o.result is distinct from jsonb_build_object('version',1,'kind',o.kind,'operationKey',o.operation_key,'actorId',o.actor_id,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'command',c,'lots',o.result->'lots','createdBottles',(select coalesce(sum((item->>'bottleCount')::integer) filter(where (item->>'created')::boolean),0)
 from jsonb_array_elements(o.result->'lots') item),'replayed',false)
 then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';
end $$;
create or replace function stock_internal.check_batch_move(o public.stock_operations) returns void language plpgsql set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;moved jsonb;wanted integer;bound integer;ordinals integer;bottles integer;begin
 perform stock_internal.batch_move_command(c);wanted:=(c->>'quantity')::integer;
 if o.venue_id is null or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)
 or exists(select 1 from public.stock_conversions conversion join public.stock_movements movement on movement.id=conversion.movement_id where movement.operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>wanted
 or (select count(*) from public.stock_movements where operation_id=o.id)<>wanted
 or (select count(*) from public.stock_postings posting join public.stock_movements movement on movement.id=posting.movement_id where movement.operation_id=o.id)<>wanted*2
 then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_EFFECT';end if;
 -- Each event with its own bottle, lot, movement, receipt and pair of postings. All of them must bind.
 select count(*),count(distinct e.entry_ordinal),count(distinct e.bottle_id),
 jsonb_agg(jsonb_build_object('bottleId',e.bottle_id,'lotId',e.lot_id,'eventId',e.id,'movementId',e.movement_id) order by e.entry_ordinal)
 into bound,ordinals,bottles,moved
 from public.physical_stock_events e
 join public.physical_bottles b on b.id=e.bottle_id and b.lot_id=e.lot_id and b.owner_tenant_id=o.owner_tenant_id and b.venue_id=o.venue_id
 join public.stock_lots lot on lot.id=e.lot_id and lot.owner_tenant_id=o.owner_tenant_id and lot.package_id=(c->>'packageId')::uuid
 join public.receipt_line_dispositions disposition on disposition.id=lot.origin_disposition_id and disposition.owner_tenant_id=o.owner_tenant_id
 join public.receipt_lines line on line.id=disposition.receipt_line_id and line.owner_tenant_id=o.owner_tenant_id and line.venue_id=o.venue_id and line.received_package_id=lot.package_id
 join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=o.owner_tenant_id and receipt.venue_id=o.venue_id
 join public.stock_movements m on m.id=e.movement_id and m.operation_id=o.id and m.kind='move' and m.receipt_id=receipt.id
 and m.occurred_at=o.committed_at and m.source_ref=c->>'reason' and m.reverses_movement_id is null and m.reason_code is null
 where e.operation_id=o.id and e.event_kind='move' and e.entry_ordinal between 0 and wanted-1 and e.reverses_event_id is null and e.occurred_at=o.committed_at
 and e.custody_location_id=(c->>'destinationPlaceId')::uuid
 and e.before_state=jsonb_build_object('tenantId',o.owner_tenant_id,'venueId',o.venue_id,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,
 'remainingMl',b.captured_capacity_ml,'stateVersion',(e.before_state->>'stateVersion')::bigint,'status','sealed','custodyLocationId',c->'sourcePlaceId')
 and e.after_state=e.before_state||jsonb_build_object('stateVersion',(e.before_state->>'stateVersion')::bigint+1,'custodyLocationId',c->'destinationPlaceId')
 and (select count(*) from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=m.id and p.owner_tenant_id=o.owner_tenant_id
 and p.lot_id=e.lot_id and p.unit_kind='package' and a.owner_tenant_id=o.owner_tenant_id and a.kind='available_sealed' and a.unit_kind='package'
 and (p.posting_ordinal=1 and p.quantity_delta=-1 and a.custody_location_id=(c->>'sourcePlaceId')::uuid
 or p.posting_ordinal=2 and p.quantity_delta=1 and a.custody_location_id=(c->>'destinationPlaceId')::uuid))=2;
 if bound<>wanted or ordinals<>wanted or bottles<>wanted then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_BINDING';end if;
 if o.result is distinct from jsonb_build_object('version',1,'kind',o.kind,'operationKey',o.operation_key,'actorId',o.actor_id,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'command',c,'movedCount',wanted,'moved',moved,'replayed',false) then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_RECEIPT';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='VENUE_BATCH_MOVE_BINDING';
end $$;

revoke all on function stock_internal.check_setup_batch(public.stock_operations),stock_internal.check_batch_move(public.stock_operations)
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
