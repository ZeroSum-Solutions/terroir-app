-- 0178: set up to 50 received lots in one step, and move 1 to 100 sealed bottles of one wine between two places in one step.
-- Both commands are all or nothing and replay by operation key. The lot rules are those of pilot_materialize_bottles (0155),
-- and a batch move writes what the single move of 0167 writes for each bottle: one movement, two postings, one 'move' event.
-- Setting up bottles needs service, count or place-sealed access, so people who receive and count can do it. Pouring does not change.
-- Lock order: grant, tenant, venue, lots by id, bottles by id, then places. The single commands use the same order.
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move'));

-- lock_venue_place_scope (0167) with the wider capability rule of bottle set-up.
create function stock_internal.lock_setup_scope(t uuid,v uuid) returns public.scope_grants language plpgsql security definer set search_path='' as $$
declare actor_ref uuid;g public.scope_grants%rowtype;begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or t is null or v is null
 or current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform scope_internal.grant_membership_gate(false);
 select a.id into actor_ref from public.actors a where a.id=scope_internal.current_actor_id() and a.auth_user_id=auth.uid() and a.disabled_at is null for share;
 if actor_ref is null then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 select sg.* into g from public.scope_grants sg where sg.actor_id=actor_ref and sg.tenant_id=t and sg.tenant_kind='business' and sg.revoked_at is null
 and (sg.scope_kind='business_all' or sg.scope_kind='venue' and sg.venue_id=v) and sg.can_view_catalog
 and (sg.can_service or sg.can_count or sg.can_place_sealed) order by sg.id limit 1 for no key update;
 if g.id is null then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform 1 from public.tenants tenant join public.businesses business on business.id=tenant.id where tenant.id=t and tenant.kind='business' and tenant.archived_at is null for no key update of tenant;
 if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform 1 from public.venues venue where venue.id=v and venue.business_id=t and venue.archived_at is null for no key update;
 if not found or scope_internal.current_actor_id() is distinct from actor_ref then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return g;
end $$;

-- Strict JSON validation, shared by the commands and the deferred checks.
create function stock_internal.setup_batch_command(c jsonb) returns void language plpgsql immutable set search_path='' as $$begin
 if jsonb_typeof(c) is distinct from 'object' or c->'version' is distinct from '1'::jsonb or jsonb_typeof(c->'lotIds') is distinct from 'array'
 then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if (select count(*) from jsonb_object_keys(c))<>2 or jsonb_array_length(c->'lotIds') not between 1 and 50
 or exists(select 1 from jsonb_array_elements(c->'lotIds') item where jsonb_typeof(item) is distinct from 'string'
 or item#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 -- The same lots always have one spelling: sorted, each once.
 or c->'lotIds' is distinct from (select jsonb_agg(named.lot_ref order by named.lot_ref) from
 (select distinct (item#>>'{}') collate "C" as lot_ref from jsonb_array_elements(c->'lotIds') item) named)
 then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
end $$;
create function stock_internal.batch_move_command(c jsonb) returns void language plpgsql immutable set search_path='' as $$
declare field_name text;expected_keys text[]:=array['version','kind','packageId','sourcePlaceId','destinationPlaceId','quantity','expectedSourceCount','reason','confirmsBottlesPresent'];begin
 if jsonb_typeof(c) is distinct from 'object' or c->'version' is distinct from '1'::jsonb or c->'kind' is distinct from '"batch_move"'::jsonb
 then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;
 if (select count(*) from jsonb_object_keys(c))<>cardinality(expected_keys) or exists(select 1 from jsonb_object_keys(c) supplied(k) where k<>all(expected_keys))
 then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;
 foreach field_name in array array['packageId','sourcePlaceId','destinationPlaceId'] loop
 if jsonb_typeof(c->field_name) is distinct from 'string' or c->>field_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;end loop;
 foreach field_name in array array['quantity','expectedSourceCount'] loop
 if jsonb_typeof(c->field_name) is distinct from 'number' or c->>field_name !~ '^[1-9][0-9]{0,8}$'
 then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;end loop;
 if (c->>'quantity')::integer>100 or (c->>'quantity')::integer>(c->>'expectedSourceCount')::integer
 or c->'sourcePlaceId'=c->'destinationPlaceId' or c->'confirmsBottlesPresent' is distinct from 'true'::jsonb
 or jsonb_typeof(c->'reason') is distinct from 'string' or not stock_internal.venue_place_name(c->>'reason')
 then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;
end $$;

create function public.pilot_materialize_bottles_batch(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;lot public.stock_lots%rowtype;cellar record;payload jsonb;result_value jsonb;lots_value jsonb:='[]';
 new_operation uuid:=gen_random_uuid();at_time timestamptz;lot_ref uuid;bottles integer;is_new boolean;new_total integer:=0;
begin
 perform stock_internal.setup_batch_command(p_command);
 if p_operation_key is null then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 g:=stock_internal.lock_setup_scope(p_tenant_id,p_venue_id);
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then return result_value;end if;
 -- The command lists the lots in id order, so this loop takes the row locks in id order.
 for lot_ref in select item.value::uuid from jsonb_array_elements_text(p_command->'lotIds') with ordinality item(value,position) order by item.position loop
 select * into lot from public.stock_lots where id=lot_ref and owner_tenant_id=p_tenant_id for update;
 if not found then raise exception using errcode='22023',message='PHYSICAL_LOT_UNAVAILABLE';end if;
 select a.custody_location_id,b.quantity,rl.identity_snapshot into cellar
 from public.receipt_line_dispositions d join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.receipts r on r.id=rl.receipt_id join public.stock_balances b on b.lot_id=lot.id
 join public.stock_accounts a on a.id=b.account_id where d.id=lot.origin_disposition_id
 and r.venue_id=p_venue_id and a.kind='available_sealed' and b.quantity>0
 order by a.id limit 1;
 if not found or cellar.quantity>1000 then raise exception using errcode='22023',message='PHYSICAL_LOT_UNAVAILABLE';end if;
 -- A lot that someone else set up in the meantime keeps its bottles. It is reported, not refused.
 is_new:=not exists(select 1 from public.physical_bottles where lot_id=lot.id);
 if is_new then
 new_total:=new_total+cellar.quantity::integer;
 if new_total>1000 then raise exception using errcode='22023',message='PHYSICAL_BATCH_TOO_LARGE';end if;
 insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status)
 select p_tenant_id,p_venue_id,lot.id,(cellar.identity_snapshot->>'wine_id')::uuid,cellar.custody_location_id,n,lot.package_volume_ml,lot.package_volume_ml,'sealed'
 from generate_series(1,cellar.quantity::integer) n;
 end if;
 select count(*) into bottles from public.physical_bottles where lot_id=lot.id and not retired;
 lots_value:=lots_value||jsonb_build_array(jsonb_build_object('lotId',lot.id,'bottleCount',bottles,'created',is_new));
 end loop;
 at_time:=clock_timestamp();
 result_value:=jsonb_build_object('version',1,'kind','physical_materialize_batch','operationKey',p_operation_key,'actorId',g.actor_id,
 'tenantId',p_tenant_id,'venueId',p_venue_id,'command',p_command,'lots',lots_value,'createdBottles',new_total,'replayed',false);
 perform stock_internal.save_physical_operation(new_operation,p_tenant_id,p_venue_id,p_operation_key,g,'physical_materialize_batch',payload,result_value,at_time);
 perform stock_internal.check_operation(new_operation);return result_value;
end $$;

create function public.pilot_commit_batch_move(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;result_value jsonb;locked_bottles uuid[];moved jsonb;written integer;
 package_ref uuid;source_ref uuid;destination_ref uuid;move_count integer;old_account uuid;new_account uuid;
 new_operation uuid:=gen_random_uuid();at_time timestamptz;
begin
 perform stock_internal.batch_move_command(p_command);
 if p_operation_key is null then raise exception using errcode='22023',message='VENUE_BATCH_COMMAND_INVALID';end if;
 g:=stock_internal.lock_venue_place_scope(p_tenant_id,p_venue_id,'place');
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 -- A replay is answered before the count is compared: the first commit changed that count.
 if result_value is not null then return result_value;end if;
 perform stock_internal.venue_place_gate(p_tenant_id,p_venue_id);
 package_ref:=(p_command->>'packageId')::uuid;source_ref:=(p_command->>'sourcePlaceId')::uuid;
 destination_ref:=(p_command->>'destinationPlaceId')::uuid;move_count:=(p_command->>'quantity')::integer;
 perform 1 from public.stock_lots lot where lot.owner_tenant_id=p_tenant_id and lot.package_id=package_ref
 and exists(select 1 from public.physical_bottles b where b.lot_id=lot.id and b.owner_tenant_id=p_tenant_id and b.venue_id=p_venue_id
 and b.custody_location_id=source_ref and b.status='sealed' and not b.retired) order by lot.id for update of lot;
 select array_agg(held.id) into locked_bottles from (select b.id from public.physical_bottles b join public.stock_lots lot on lot.id=b.lot_id
 where lot.owner_tenant_id=p_tenant_id and lot.package_id=package_ref and b.owner_tenant_id=p_tenant_id and b.venue_id=p_venue_id
 and b.custody_location_id=source_ref and b.status='sealed' and not b.retired order by b.id for update of b) held;
 -- Lots and bottles precede the path share locks, as in 0167.
 perform stock_internal.venue_place_path(p_tenant_id,p_venue_id,source_ref,true);
 perform stock_internal.venue_place_path(p_tenant_id,p_venue_id,destination_ref,true);
 if coalesce(cardinality(locked_bottles),0)<>(p_command->>'expectedSourceCount')::integer then
 raise exception using errcode='PT409',message='VENUE_BATCH_REVIEW_REQUIRED';end if;
 at_time:=clock_timestamp();
 -- Lot order: the oldest delivery first, then the bottles of a lot in their own order.
 select jsonb_agg(jsonb_build_object('bottleId',picked.id,'lotId',picked.lot_id,'eventId',gen_random_uuid(),'movementId',gen_random_uuid()) order by picked.position)
 into moved from (select b.id,b.lot_id,row_number() over(order by lot.created_at,lot.id,b.lot_ordinal) as position
 from public.physical_bottles b join public.stock_lots lot on lot.id=b.lot_id where b.id=any(locked_bottles)
 order by lot.created_at,lot.id,b.lot_ordinal limit move_count) picked;
 result_value:=jsonb_build_object('version',1,'kind','venue_sealed_batch_move','operationKey',p_operation_key,'actorId',g.actor_id,
 'tenantId',p_tenant_id,'venueId',p_venue_id,'command',p_command,'movedCount',move_count,'moved',moved,'replayed',false);
 perform stock_internal.save_physical_operation(new_operation,p_tenant_id,p_venue_id,p_operation_key,g,'venue_sealed_batch_move',payload,result_value,at_time);
 old_account:=stock_internal.account(p_tenant_id,source_ref,'available_sealed','package');
 new_account:=stock_internal.account(p_tenant_id,destination_ref,'available_sealed','package');
 insert into public.stock_movements select (item->>'movementId')::uuid,p_tenant_id,p_venue_id,new_operation,receipt.id,'move',g.actor_id,g.id,g.scope_kind,at_time,p_command->>'reason',null,null
 from jsonb_array_elements(moved) item join public.stock_lots lot on lot.id=(item->>'lotId')::uuid and lot.owner_tenant_id=p_tenant_id
 join public.receipt_line_dispositions disposition on disposition.id=lot.origin_disposition_id and disposition.owner_tenant_id=p_tenant_id
 join public.receipt_lines line on line.id=disposition.receipt_line_id and line.owner_tenant_id=p_tenant_id and line.venue_id=p_venue_id and line.received_package_id=lot.package_id
 join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=p_tenant_id and receipt.venue_id=p_venue_id;
 get diagnostics written=row_count;
 if written<>move_count then raise exception using errcode='23514',message='VENUE_BOTTLE_IDENTITY_INVALID';end if;
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal)
 select (item->>'movementId')::uuid,p_tenant_id,(item->>'lotId')::uuid,side.account_id,'package',side.delta,side.position
 from jsonb_array_elements(moved) item cross join (values(old_account,-1,1),(new_account,1,2)) side(account_id,delta,position);
 -- project_movement (0154) for the whole operation: one balance change per lot and account instead of one per bottle.
 insert into public.stock_balances as balance select posting.owner_tenant_id,posting.lot_id,posting.account_id,posting.unit_kind,sum(posting.quantity_delta)::bigint,count(*),at_time
 from public.stock_postings posting join public.stock_movements movement on movement.id=posting.movement_id where movement.operation_id=new_operation
 group by posting.owner_tenant_id,posting.lot_id,posting.account_id,posting.unit_kind order by posting.account_id,posting.lot_id
 on conflict on constraint stock_balances_pkey do update set quantity=balance.quantity+excluded.quantity,
 posting_version=balance.posting_version+excluded.posting_version,updated_at=excluded.updated_at;
 insert into public.physical_stock_events select (item.value->>'eventId')::uuid,new_operation,p_tenant_id,p_venue_id,b.id,b.lot_id,destination_ref,(item.value->>'movementId')::uuid,'move',(item.position-1)::integer,g.actor_id,
 stock_internal.bottle_state(b)||jsonb_build_object('custodyLocationId',source_ref),
 stock_internal.bottle_state(b)||jsonb_build_object('stateVersion',b.state_version+1,'custodyLocationId',destination_ref),at_time,at_time,null
 from jsonb_array_elements(moved) with ordinality item(value,position) join public.physical_bottles b on b.id=(item.value->>'bottleId')::uuid;
 update public.physical_bottles b set custody_location_id=destination_ref,state_version=b.state_version+1
 where b.id in (select (item->>'bottleId')::uuid from jsonb_array_elements(moved) item);
 perform stock_internal.check_operation(new_operation);return result_value;
end $$;

-- Integrity. Every deferred ledger check reaches these through check_operation.
create function stock_internal.check_setup_batch(o public.stock_operations) returns void language plpgsql set search_path='' as $$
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
create function stock_internal.check_batch_move(o public.stock_operations) returns void language plpgsql set search_path='' as $$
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
alter function stock_internal.check_operation(uuid) rename to check_operation_before_batches;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_batches(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind='physical_materialize_batch' then perform stock_internal.check_setup_batch(o);
 elsif o.kind='venue_sealed_batch_move' then perform stock_internal.check_batch_move(o);end if;
end $$;

revoke all on function stock_internal.lock_setup_scope(uuid,uuid),stock_internal.setup_batch_command(jsonb),stock_internal.batch_move_command(jsonb),
 stock_internal.check_setup_batch(public.stock_operations),stock_internal.check_batch_move(public.stock_operations),
 stock_internal.check_operation_before_batches(uuid),stock_internal.check_operation(uuid),
 public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
