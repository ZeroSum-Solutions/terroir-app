-- 0177: guards on the 0176 write-offs. Signatures, access rights and stored history stay as they are.
-- 1. A write-off or whole-bottle sale of a sealed bottle cannot be undone after a later sealed count of its lot and place,
--    or after a later sealed count anywhere in the venue that found more of its lot than the records held.
-- 2. The integrity check refuses stray conversion rows and binds the event time, movement time and receipt, as 0167 does.
-- 3. A note needs a character that is not a space, tab or line break. The rule holds for new comp rows; stored ones are immutable.
create or replace function stock_internal.reason_note_valid(p_command jsonb,p_reasons text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p_command->'reason')='string' and p_command->>'reason'=any(p_reasons)
 and ((jsonb_typeof(p_command->'note')='null' and p_command->>'reason'<>'other')
 or (jsonb_typeof(p_command->'note')='string' and p_command->>'note' ~ '[^[:space:]]' and char_length(p_command->>'note')<=500)),false) $$;
alter table public.pilot_pour_comps drop constraint pilot_pour_comps_note_check;
alter table public.pilot_pour_comps add constraint pilot_pour_comps_note_check
 check(note is null or (note ~ '[^[:space:]]' and char_length(note)<=500)) not valid;

create or replace function public.pilot_commit_write_off(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;b public.physical_bottles%rowtype;old_b public.physical_bottles%rowtype;
 original public.physical_stock_events%rowtype;payload jsonb;result_value jsonb;command_kind text;effect_kind text;amount bigint;
 event_id uuid:=gen_random_uuid();new_operation uuid:=gen_random_uuid();movement uuid:=gen_random_uuid();at_time timestamptz;
 receipt uuid;destination uuid;
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'service');at_time:=clock_timestamp();
 command_kind:=case when jsonb_typeof(p_command)='object' then p_command->>'kind' end;
 if command_kind is null or command_kind not in ('write_off','sell_bottle','undo') then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 perform stock_internal.assert_disposal_shape(p_command,stock_internal.disposal_fields(command_kind),
 array['bottleId','lotId','wineId']||case when command_kind='undo' then array['reversalOfOperationKey'] else array[]::text[] end,
 array['capturedCapacityMl','expectedVersion','expectedRemainingMl']||case when command_kind='undo' then array['restoreMl'] else array[]::text[] end,
 p_tenant_id,p_venue_id,p_operation_key,g.actor_id);
 if (command_kind='write_off' and not stock_internal.reason_note_valid(p_command,array['broken','corked','spoiled','spilled','other']))
 or (command_kind='undo' and (p_command->'confirmsSameBottlePresent' is distinct from 'true'::jsonb
 or jsonb_typeof(p_command->'restoreStatus') is distinct from 'string' or p_command->>'restoreStatus' not in ('sealed','open'))) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then return result_value;end if;
 perform 1 from public.stock_lots where id=(p_command->>'lotId')::uuid and owner_tenant_id=p_tenant_id for update;
 select * into b from public.physical_bottles where id=(p_command->>'bottleId')::uuid
 and owner_tenant_id=p_tenant_id and venue_id=p_venue_id and not retired for update;
 if not found or b.lot_id<>(p_command->>'lotId')::uuid or b.wine_id<>(p_command->>'wineId')::uuid
 or b.captured_capacity_ml<>(p_command->>'capturedCapacityMl')::integer then
 raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH';end if;
 -- PT409 is a final conflict. PostgREST retries 40001 without end (0162).
 if b.state_version<>(p_command->>'expectedVersion')::bigint or b.remaining_ml<>(p_command->>'expectedRemainingMl')::integer
 or to_jsonb(b.status) is distinct from p_command->'expectedStatus' then
 raise exception using errcode='PT409',message='PHYSICAL_STALE_STATE';end if;
 old_b:=b;
 if command_kind='undo' then
 select e.* into original from public.physical_stock_events e join public.stock_operations so on so.id=e.operation_id
 where so.owner_tenant_id=p_tenant_id and so.venue_id=p_venue_id and so.kind='bottle_disposal'
 and so.operation_key=(p_command->>'reversalOfOperationKey')::uuid and e.bottle_id=b.id
 and e.event_kind in ('write_off','pour') for update of e;
 -- The disposal must still be the bottle's last word: its after state is the state being undone.
 if not found or b.status<>'closed' or original.after_state is distinct from stock_internal.bottle_state(b)
 or original.before_state->'remainingMl' is distinct from p_command->'restoreMl'
 or original.before_state->'status' is distinct from p_command->'restoreStatus'
 or exists(select 1 from public.physical_stock_events where reverses_event_id=original.id)
 -- A later sealed count of this lot and place already settled how many bottles stand there. If it found this one, it put a
 -- replacement in stock, and an undo would add the same bottle twice. The bottle may also have stood in another place: a later
 -- count there that found more than the records held may have found this one. A count is recorded when it is committed, under
 -- the same tenant lock as this command, so recorded_at orders the two. A tie refuses.
 or (original.before_state->>'status'='sealed' and exists(select 1 from public.physical_stock_events counted
 where counted.owner_tenant_id=p_tenant_id and counted.venue_id=p_venue_id and counted.event_kind='sealed_count'
 and counted.lot_id=original.lot_id and counted.recorded_at>=original.recorded_at
 and (counted.custody_location_id=original.custody_location_id
 or (counted.after_state->>'packageCount')::bigint>(counted.before_state->>'packageCount')::bigint))) then
 raise exception using errcode='22023',message='PHYSICAL_REVERSAL_INVALID';end if;
 effect_kind:='undo';b.status:=p_command->>'restoreStatus';b.remaining_ml:=(p_command->>'restoreMl')::integer;
 else
 -- An empty open bottle has nothing to write off: closing it is the existing service command.
 if b.status='closed' or b.remaining_ml=0 or (command_kind='sell_bottle' and b.status<>'sealed') then
 raise exception using errcode='22023',message='WRITE_OFF_UNAVAILABLE';end if;
 effect_kind:=case command_kind when 'write_off' then 'write_off' else 'pour' end;
 amount:=b.remaining_ml;b.status:='closed';b.remaining_ml:=0;
 end if;
 b.state_version:=b.state_version+1;
 result_value:=jsonb_build_object('version',1,'kind','bottle_disposal','actorId',g.actor_id,'tenantId',p_tenant_id,
 'venueId',p_venue_id,'operationKey',p_operation_key,
 'canonicalPayload',stock_internal.compact_fields(p_command,stock_internal.disposal_fields(command_kind)),
 'eventId',event_id,'postState',stock_internal.bottle_state(b),'replayed',false);
 perform stock_internal.save_physical_operation(new_operation,p_tenant_id,p_venue_id,p_operation_key,g,'bottle_disposal',payload,result_value,at_time);
 select r.id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where l.id=b.lot_id;
 insert into public.stock_movements values(movement,p_tenant_id,p_venue_id,new_operation,receipt,effect_kind,g.actor_id,g.id,g.scope_kind,
 at_time,'Bottle write-off or sale',case when command_kind='undo' then original.movement_id end,
 case when command_kind='write_off' then p_command->>'reason' end);
 if command_kind='undo' then
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal)
 select movement,p_tenant_id,p.lot_id,p.account_id,p.unit_kind,-p.quantity_delta,p.posting_ordinal
 from public.stock_postings p where p.movement_id=original.movement_id;
 else
 destination:=stock_internal.account(p_tenant_id,b.custody_location_id,case command_kind when 'write_off' then 'waste' else 'consumption' end,'volume_ml');
 if old_b.status='sealed' then
 -- The package leaves sealed stock and its wine leaves in the same step. No wine passes through opened volume,
 -- so there is no conversion row: that row belongs to the open command and is unique per bottle.
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,stock_internal.account(p_tenant_id,b.custody_location_id,'available_sealed','package'),'package',-1,1),
 (movement,p_tenant_id,b.lot_id,stock_internal.account(p_tenant_id,b.custody_location_id,'opened_packages','package'),'package',1,2),
 (movement,p_tenant_id,b.lot_id,stock_internal.account(p_tenant_id,null,'external_receipt','volume_ml'),'volume_ml',-amount,3),
 (movement,p_tenant_id,b.lot_id,destination,'volume_ml',amount,4);
 else
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,stock_internal.account(p_tenant_id,b.custody_location_id,'opened_volume','volume_ml'),'volume_ml',-amount,1),
 (movement,p_tenant_id,b.lot_id,destination,'volume_ml',amount,2);
 end if;end if;
 perform stock_internal.project_movement(movement,at_time);
 update public.physical_bottles set remaining_ml=b.remaining_ml,status=b.status,state_version=b.state_version where id=b.id;
 insert into public.physical_stock_events values(event_id,new_operation,p_tenant_id,p_venue_id,b.id,b.lot_id,b.custody_location_id,movement,
 effect_kind,0,g.actor_id,stock_internal.bottle_state(old_b),stock_internal.bottle_state(b),at_time,at_time,
 case when command_kind='undo' then original.id end);
 perform stock_internal.check_operation(new_operation);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;

create or replace function stock_internal.check_bottle_disposal(o public.stock_operations) returns void language plpgsql security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;command_kind text;e public.physical_stock_events%rowtype;m public.stock_movements%rowtype;
 original public.physical_stock_events%rowtype;expected jsonb;amount bigint;destination text;lineage uuid;
begin
 command_kind:=c->>'kind';
 if command_kind is null or command_kind not in ('write_off','sell_bottle','undo')
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>1
 or (select count(*) from public.stock_movements where operation_id=o.id)<>1
 or exists(select 1 from public.pilot_pour_comps where operation_id=o.id)
 or exists(select 1 from public.stock_conversions sc join public.stock_movements sm on sm.id=sc.movement_id where sm.operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_OPERATION_INCOMPLETE';end if;
 perform stock_internal.assert_disposal_shape(c,stock_internal.disposal_fields(command_kind),array['bottleId','lotId','wineId'],
 array['capturedCapacityMl','expectedVersion','expectedRemainingMl'],o.owner_tenant_id,o.venue_id,o.operation_key,o.actor_id);
 select * into e from public.physical_stock_events where operation_id=o.id;
 select * into m from public.stock_movements where id=e.movement_id;
 select r.id into lineage from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where l.id=e.lot_id;
 if m.operation_id is distinct from o.id or lineage is null or m.receipt_id is distinct from lineage
 or m.occurred_at is distinct from o.committed_at or e.occurred_at is distinct from o.committed_at
 or e.event_kind is distinct from (case command_kind when 'sell_bottle' then 'pour' else command_kind end)
 or e.bottle_id is distinct from (c->>'bottleId')::uuid or e.lot_id is distinct from (c->>'lotId')::uuid
 or m.reason_code is distinct from (case when command_kind='write_off' then c->>'reason' end)
 or (command_kind='write_off' and not stock_internal.reason_note_valid(c,array['broken','corked','spoiled','spilled','other']))
 or e.before_state is distinct from jsonb_build_object('tenantId',o.owner_tenant_id,'venueId',o.venue_id,'bottleId',c->'bottleId',
 'lotId',c->'lotId','wineId',c->'wineId','capturedCapacityMl',c->'capturedCapacityMl','remainingMl',c->'expectedRemainingMl',
 'stateVersion',c->'expectedVersion','status',c->'expectedStatus') then
 raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';end if;
 expected:=e.before_state||jsonb_build_object('stateVersion',(c->>'expectedVersion')::bigint+1);
 if command_kind='undo' then
 select * into original from public.physical_stock_events where id=e.reverses_event_id;
 if original.id is null or original.owner_tenant_id<>o.owner_tenant_id or original.venue_id is distinct from o.venue_id
 or original.event_kind not in ('write_off','pour') or original.after_state is distinct from e.before_state
 or c->>'expectedStatus' is distinct from 'closed'
 or original.before_state->'remainingMl' is distinct from c->'restoreMl' or original.before_state->'status' is distinct from c->'restoreStatus'
 or c->'confirmsSameBottlePresent' is distinct from 'true'::jsonb
 or not exists(select 1 from public.stock_operations so where so.id=original.operation_id and so.kind='bottle_disposal'
 and so.operation_key::text=c->>'reversalOfOperationKey')
 or exists((select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=e.movement_id
 except all select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=original.movement_id)
 union all (select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=original.movement_id
 except all select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=e.movement_id)) then
 raise exception using errcode='23514',message='PHYSICAL_REVERSAL_INVALID';end if;
 expected:=expected||jsonb_build_object('status',c->'restoreStatus','remainingMl',c->'restoreMl');
 else
 amount:=(c->>'expectedRemainingMl')::bigint;destination:=case command_kind when 'write_off' then 'waste' else 'consumption' end;
 if e.reverses_event_id is not null or amount<1 or coalesce(c->>'expectedStatus','') not in ('sealed','open')
 or (command_kind='sell_bottle' and c->>'expectedStatus'<>'sealed') then
 raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 if c->>'expectedStatus'='open' then
 perform stock_internal.assert_volume_effect(e.movement_id,e.lot_id,e.custody_location_id,-amount,destination);
 elsif amount<>(c->>'capturedCapacityMl')::bigint
 or (select count(*) from public.stock_postings where movement_id=e.movement_id)<>4
 or (select count(distinct p.account_id) from public.stock_postings p where p.movement_id=e.movement_id)<>4
 or exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=e.movement_id
 and (p.lot_id<>e.lot_id or not coalesce((a.kind='external_receipt' and p.unit_kind='volume_ml' and p.quantity_delta=-amount)
 or (a.custody_location_id=e.custody_location_id and ((a.kind='available_sealed' and p.unit_kind='package' and p.quantity_delta=-1)
 or (a.kind='opened_packages' and p.unit_kind='package' and p.quantity_delta=1)
 or (a.kind=destination and p.unit_kind='volume_ml' and p.quantity_delta=amount))),false))) then
 raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 expected:=expected||jsonb_build_object('status','closed','remainingMl',0);
 end if;
 if e.after_state is distinct from expected or o.result is distinct from jsonb_build_object('version',1,'kind','bottle_disposal',
 'actorId',o.actor_id,'tenantId',o.owner_tenant_id,'venueId',o.venue_id,'operationKey',o.operation_key,
 'canonicalPayload',stock_internal.compact_fields(c,stock_internal.disposal_fields(command_kind)),
 'eventId',e.id,'postState',expected,'replayed',false) then
 raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';
end $$;
