-- 0187: a pour or waste is not undone once a later standing count of the same bottle set its level.
-- The count already says what is there, so putting the older amount back would add wine nobody counted.
-- Replaces the 0155 service command (behind the 0162 transport wrapper) with one more check and nothing else: the same
-- locks in the same order, the same refusal as any other undo that is not allowed, and a replayed key is still answered
-- first. Signature, access rights and stored history stay as they are. 0177 holds the same rule for whole bottles.
-- Install with callers quiesced.
create or replace function stock_internal.pilot_commit_physical_service_0155_transport(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype; b public.physical_bottles%rowtype; old_b public.physical_bottles%rowtype;
 payload jsonb; result_value jsonb; event_id uuid:=gen_random_uuid(); op uuid:=gen_random_uuid();
 movement uuid:=gen_random_uuid(); at_time timestamptz:=clock_timestamp(); kind text; amount bigint;
 sealed_account uuid; destination uuid; opened uuid; boundary uuid; original public.physical_stock_events%rowtype;
 receipt uuid; old_event uuid; canonical text; allowed text[];
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'service');at_time:=clock_timestamp();kind:=p_command->>'kind';
 allowed:=array['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl',
 'expectedVersion','expectedRemainingMl','expectedStatus','kind']||case kind when 'open' then array['preservationMethod']
 when 'pour' then array['amountMl'] when 'waste' then array['amountMl','reason']
 when 'undo' then array['reversalOfOperationKey','restoreMl','confirmsSameBottlePresent'] else array[]::text[] end;
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command->'version' is distinct from '1'::jsonb
 or kind not in ('open','pour','waste','close','undo') or kind is null
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(allowed)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(allowed))
 or exists(select 1 from unnest(array['operationKey','actorId','tenantId','bottleId','lotId','wineId']) k where jsonb_typeof(p_command->k) is distinct from 'string')
 or (p_venue_id is not null and jsonb_typeof(p_command->'venueId') is distinct from 'string')
 or (p_venue_id is null and p_command->'venueId' is distinct from 'null'::jsonb)
 or exists(select 1 from unnest(array['operationKey','actorId','tenantId','bottleId','lotId','wineId']
 ||case when p_venue_id is not null then array['venueId'] else array[]::text[] end
 ||case when kind='undo' then array['reversalOfOperationKey'] else array[]::text[] end) k
 where (p_command->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 or (p_command->>'operationKey')::uuid<>p_operation_key or (p_command->>'actorId')::uuid<>g.actor_id
 or (p_command->>'tenantId')::uuid<>p_tenant_id or (p_command->>'venueId')::uuid is distinct from p_venue_id
 or (kind='open' and (jsonb_typeof(p_command->'preservationMethod') is distinct from 'string' or p_command->>'preservationMethod' not in ('coravin','argon','vacuum','none')))
 or (kind='undo' and (p_command->'confirmsSameBottlePresent' is distinct from 'true'::jsonb or jsonb_typeof(p_command->'reversalOfOperationKey') is distinct from 'string'))
 or (kind='waste' and (jsonb_typeof(p_command->'reason') is distinct from 'string' or char_length(btrim(p_command->>'reason')) not between 1 and 500))
 or exists(select 1 from unnest(array['capturedCapacityMl','expectedVersion','expectedRemainingMl']
 ||case when kind in ('pour','waste') then array['amountMl'] when kind='undo' then array['restoreMl'] else array[]::text[] end) k
 where jsonb_typeof(p_command->k) is distinct from 'number' or (p_command->>k)!~'^(0|[1-9][0-9]*)$') then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then return result_value; end if;
 perform 1 from public.stock_lots where id=(p_command->>'lotId')::uuid and owner_tenant_id=p_tenant_id for update;
 select * into b from public.physical_bottles where id=(p_command->>'bottleId')::uuid
 and owner_tenant_id=p_tenant_id and venue_id is not distinct from p_venue_id and not retired for update;
 if not found or b.lot_id<>(p_command->>'lotId')::uuid or b.wine_id<>(p_command->>'wineId')::uuid
 or b.captured_capacity_ml<>(p_command->>'capturedCapacityMl')::integer then
 raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH'; end if;
 if b.state_version<>(p_command->>'expectedVersion')::bigint or b.remaining_ml<>(p_command->>'expectedRemainingMl')::integer
 or b.status is distinct from p_command->>'expectedStatus' then
 raise exception using errcode='40001',message='PHYSICAL_STALE_STATE'; end if;
 old_b:=b;
 if kind='open' then
 if b.status<>'sealed' then raise exception using errcode='22023',message='PHYSICAL_BOTTLE_NOT_SEALED'; end if;
 b.status:='open';
 else
 if b.status<>'open' then raise exception using errcode='22023',message='PHYSICAL_BOTTLE_NOT_OPEN'; end if;
 if kind in ('pour','waste') then
 amount:=(p_command->>'amountMl')::bigint;
 if amount<1 or amount>b.remaining_ml then raise exception using errcode='22023',message='PHYSICAL_INSUFFICIENT_VOLUME'; end if;
 b.remaining_ml:=b.remaining_ml-amount;
 elsif kind='close' then
 if b.remaining_ml<>0 then raise exception using errcode='22023',message='PHYSICAL_EXPLICIT_WASTE_REQUIRED'; end if;
 b.status:='closed';
 else
 select e.* into original from public.physical_stock_events e join public.stock_operations so on so.id=e.operation_id
 where so.owner_tenant_id=p_tenant_id and so.venue_id is not distinct from p_venue_id
 and so.operation_key=(p_command->>'reversalOfOperationKey')::uuid and e.bottle_id=b.id and e.event_kind in ('pour','waste') for update of e;
 amount:=(p_command->>'restoreMl')::bigint;
 if not found or amount<1 or amount<>(original.before_state->>'remainingMl')::bigint-(original.after_state->>'remainingMl')::bigint
 or b.remaining_ml+amount>b.captured_capacity_ml or exists(select 1 from public.physical_stock_events where reverses_event_id=original.id)
 or (p_command->>'reversalOfOperationKey')::uuid=p_operation_key then
 raise exception using errcode='22023',message='PHYSICAL_REVERSAL_INVALID'; end if;
 -- 0187: a later count of this bottle set its level, unless that count was itself undone. An undone count and the
 -- count that put its level back both stop covering. Order is the bottle's version chain, never a clock time.
 if exists(select 1 from public.physical_stock_events counted join public.stock_operations co on co.id=counted.operation_id
 where counted.bottle_id=b.id and counted.event_kind='count'
 and (counted.after_state->>'stateVersion')::bigint>(original.after_state->>'stateVersion')::bigint
 and not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=p_tenant_id and p_venue_id is not null and ap.venue_id=p_venue_id
 and ap.kind='count.commit' and ap.undo_state='undone' and co.operation_key in (ap.operation_key,ap.undo_operation_key))) then
 raise exception using errcode='22023',message='PHYSICAL_REVERSAL_INVALID'; end if;
 old_event:=original.id; b.remaining_ml:=b.remaining_ml+amount;
 end if; end if;
 b.state_version:=b.state_version+1; canonical:=stock_internal.service_canonical(p_command);
 result_value:=jsonb_build_object('version',1,'kind','physical_service','actorId',g.actor_id,'tenantId',p_tenant_id,
 'venueId',p_venue_id,'operationKey',p_operation_key,'canonicalPayload',canonical,'eventId',event_id,
 'postState',stock_internal.bottle_state(b),'replayed',false);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'physical_service',payload,result_value,at_time);
 select r.id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where l.id=b.lot_id;
 insert into public.stock_movements values(movement,p_tenant_id,p_venue_id,op,receipt,kind,g.actor_id,g.id,g.scope_kind,
 at_time,'Physical service',case when kind='undo' then original.movement_id end,case when kind='waste' then p_command->>'reason' end);
 if kind='open' then
 sealed_account:=stock_internal.account(p_tenant_id,b.custody_location_id,'available_sealed','package');
 destination:=stock_internal.account(p_tenant_id,b.custody_location_id,'opened_packages','package');
 opened:=stock_internal.account(p_tenant_id,b.custody_location_id,'opened_volume','volume_ml');
 boundary:=stock_internal.account(p_tenant_id,null,'external_receipt','volume_ml');
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,sealed_account,'package',-1,1),(movement,p_tenant_id,b.lot_id,destination,'package',1,2),
 (movement,p_tenant_id,b.lot_id,boundary,'volume_ml',-b.captured_capacity_ml,3),(movement,p_tenant_id,b.lot_id,opened,'volume_ml',b.captured_capacity_ml,4);
 insert into public.stock_conversions values(movement,b.id,1,b.captured_capacity_ml,b.captured_capacity_ml);
 elsif kind in ('pour','waste') then
 opened:=stock_internal.account(p_tenant_id,b.custody_location_id,'opened_volume','volume_ml');
 destination:=stock_internal.account(p_tenant_id,b.custody_location_id,case kind when 'pour' then 'consumption' else 'waste' end,'volume_ml');
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,opened,'volume_ml',-amount,1),(movement,p_tenant_id,b.lot_id,destination,'volume_ml',amount,2);
 elsif kind='undo' then
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal)
 select movement,p_tenant_id,lot_id,account_id,unit_kind,-quantity_delta,posting_ordinal from public.stock_postings where movement_id=original.movement_id;
 end if;
 perform stock_internal.project_movement(movement,at_time);
 update public.physical_bottles set remaining_ml=b.remaining_ml,status=b.status,state_version=b.state_version where id=b.id;
 insert into public.physical_stock_events values(event_id,op,p_tenant_id,p_venue_id,b.id,b.lot_id,b.custody_location_id,movement,
 kind,0,g.actor_id,stock_internal.bottle_state(old_b),stock_internal.bottle_state(b),at_time,at_time,old_event);
 perform stock_internal.check_operation(op); return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;
