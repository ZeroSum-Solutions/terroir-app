-- Narrow authenticated executors; providers never run inside these transactions.
create function stock_internal.command_payload(p_tenant uuid,p_venue uuid,p_actor uuid,p_command jsonb)
returns jsonb language sql immutable set search_path='' as $$ select jsonb_build_array(1,p_tenant,p_venue,p_actor,p_command) $$;
create function stock_internal.replay_physical(p_tenant uuid,p_venue uuid,p_key uuid,p_payload jsonb)
returns jsonb language plpgsql set search_path='' as $$ declare o public.stock_operations%rowtype; begin
 select * into o from public.stock_operations where owner_tenant_id=p_tenant
 and venue_id is not distinct from p_venue and operation_key=p_key;
 if not found then return null; end if;
 if o.canonical_payload<>p_payload then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT'; end if;
 return o.result||jsonb_build_object('replayed',true); end $$;
create function stock_internal.save_physical_operation(p_id uuid,p_tenant uuid,p_venue uuid,p_key uuid,
 p_grant public.scope_grants,p_kind text,p_payload jsonb,p_result jsonb,p_time timestamptz)
returns void language sql set search_path='' as $$ insert into public.stock_operations values
 (p_id,p_tenant,p_venue,p_key,p_grant.actor_id,p_grant.id,p_grant.scope_kind,p_kind,1,p_payload,
 pg_catalog.sha256(pg_catalog.convert_to(p_payload::text,'UTF8')),p_result,p_time) $$;

create function public.pilot_materialize_bottles(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype; payload jsonb; result_value jsonb; lot public.stock_lots%rowtype;
 cellar record; ids uuid[]; op uuid:=gen_random_uuid(); at_time timestamptz:=clock_timestamp(); n integer;
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,case when p_venue_id is null then 'collection' else 'service' end);at_time:=clock_timestamp();
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object'
 or p_command->'version' is distinct from '1'::jsonb or jsonb_typeof(p_command->'lotId') is distinct from 'string'
 or (select count(*) from jsonb_object_keys(p_command))<>2 then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then return result_value; end if;
 select * into lot from public.stock_lots where id=(p_command->>'lotId')::uuid and owner_tenant_id=p_tenant_id for update;
 if not found then raise exception using errcode='22023',message='PHYSICAL_LOT_UNAVAILABLE'; end if;
 select r.venue_id,a.custody_location_id,b.quantity,rl.identity_snapshot into cellar
 from public.receipt_line_dispositions d join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.receipts r on r.id=rl.receipt_id join public.stock_balances b on b.lot_id=lot.id
 join public.stock_accounts a on a.id=b.account_id where d.id=lot.origin_disposition_id
 and r.venue_id is not distinct from p_venue_id and a.kind='available_sealed' and b.quantity>0
 order by a.id limit 1;
 if not found or cellar.quantity>1000 then raise exception using errcode='22023',message='PHYSICAL_LOT_UNAVAILABLE'; end if;
 if not exists(select 1 from public.physical_bottles where lot_id=lot.id) then
 for n in 1..cellar.quantity::integer loop
 insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,
 captured_capacity_ml,remaining_ml,status) values(p_tenant_id,p_venue_id,lot.id,
 (cellar.identity_snapshot->>'wine_id')::uuid,cellar.custody_location_id,n,lot.package_volume_ml,lot.package_volume_ml,'sealed');
 end loop; end if;
 select array_agg(id order by lot_ordinal) into ids from public.physical_bottles where lot_id=lot.id and not retired;
 result_value:=jsonb_build_object('version',1,'kind','physical_materialize','actorId',g.actor_id,'tenantId',p_tenant_id,
 'venueId',p_venue_id,'operationKey',p_operation_key,'lotId',lot.id,'bottleIds',to_jsonb(ids),'replayed',false);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'physical_materialize',payload,result_value,at_time);
 return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;

create function stock_internal.service_canonical(p_command jsonb) returns text language sql immutable set search_path='' as $$
 select stock_internal.compact_fields(p_command,array['version','operationKey','actorId','tenantId','venueId',
 'bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind']
 ||case p_command->>'kind' when 'open' then array['preservationMethod'] when 'pour' then array['amountMl']
 when 'waste' then array['amountMl','reason'] when 'undo' then array['reversalOfOperationKey','restoreMl','confirmsSameBottlePresent'] else array[]::text[] end) $$;
create function public.pilot_commit_physical_service(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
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

-- Preserve the old RPC body unchanged. Its correction locks and nonnegative
-- balances reject consumed/opened stock; this wrapper retires intact identities.
alter function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_receipt(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt_v1;
create function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$ declare r jsonb; begin
 r:=stock_internal.pilot_commit_receipt_v1(p_business_id,p_venue_id,p_operation_key,p_command);
 if p_command->>'kind' in ('reverse','replace') then
 if exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status<>'sealed'
 and rl.receipt_id=(p_command->>'receipt_id')::uuid) then
 raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 update public.physical_bottles b set retired=true where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.lot_id in
 (select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.owner_tenant_id=p_business_id and rl.receipt_id=(p_command->>'receipt_id')::uuid);
 end if; return r; end $$;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_materialize_bottles(uuid,uuid,uuid,jsonb),
 public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb),public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_materialize_bottles(uuid,uuid,uuid,jsonb),
 public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb),public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
