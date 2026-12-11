-- Non-null ownership FKs remain effective when personal venue is NULL.
alter table public.receipts add constraint receipts_location_owner_fk foreign key(destination_location_id,owner_tenant_id)
 references public.custody_locations(id,tenant_id) on delete restrict;
alter table public.receipt_lines add constraint receipt_lines_receipt_owner_fk foreign key(receipt_id,owner_tenant_id)
 references public.receipts(id,owner_tenant_id) on delete restrict;
alter table public.stock_movements add constraint stock_movements_operation_owner_fk foreign key(operation_id,owner_tenant_id)
 references public.stock_operations(id,owner_tenant_id) on delete restrict,
 add constraint stock_movements_receipt_owner_fk foreign key(receipt_id,owner_tenant_id)
 references public.receipts(id,owner_tenant_id) on delete restrict;
create function stock_internal.receipt_scope() returns trigger language plpgsql set search_path='' as $$
declare r public.receipts%rowtype;k text;begin
 if tg_table_name='receipts' then
 select kind into k from public.tenants where id=new.owner_tenant_id;
 if (k='personal' and (new.venue_id is not null or new.source_system<>'manual_personal'))
 or (k='business' and (new.venue_id is null or new.source_system<>'manual_pilot'))
 or not exists(select 1 from public.custody_locations c where c.id=new.destination_location_id and c.tenant_id=new.owner_tenant_id
 and c.venue_id is not distinct from new.venue_id) then raise exception using errcode='23514',message='STOCK_CUSTODY_SCOPE';end if;
 else
 select * into r from public.receipts where id=new.receipt_id and owner_tenant_id=new.owner_tenant_id;
 if not found or new.venue_id is distinct from r.venue_id or (r.venue_id is not null and new.approval_id is null)
 or (r.venue_id is null and (new.approval_id is not null or not exists(select 1 from public.pilot_packages p
 where p.id=new.received_package_id and p.private_owner_tenant_id=new.owner_tenant_id))) then
 raise exception using errcode='23514',message='STOCK_RECEIPT_SCOPE';end if;end if;return new;end $$;
create trigger receipts_scope before insert on public.receipts for each row execute function stock_internal.receipt_scope();
create trigger receipt_lines_scope before insert on public.receipt_lines for each row execute function stock_internal.receipt_scope();
create function stock_internal.movement_receipt_scope() returns trigger language plpgsql set search_path='' as $$begin
 if not exists(select 1 from public.receipts r where r.id=new.receipt_id and r.owner_tenant_id=new.owner_tenant_id
 and r.venue_id is not distinct from new.venue_id) then raise exception using errcode='23514',message='STOCK_RECEIPT_SCOPE';end if;return new;end $$;
create trigger stock_movements_receipt_scope before insert on public.stock_movements for each row execute function stock_internal.movement_receipt_scope();
create function stock_internal.physical_identity_immutable() returns trigger language plpgsql set search_path='' as $$ begin
 if tg_op='DELETE' or (to_jsonb(new)-'remaining_ml'-'status'-'state_version'-'custody_location_id'-'retired')
 is distinct from (to_jsonb(old)-'remaining_ml'-'status'-'state_version'-'custody_location_id'-'retired') then
 raise exception using errcode='23514',message='PHYSICAL_IDENTITY_IMMUTABLE';end if;return new;end $$;
create trigger physical_bottles_identity_immutable before update or delete on public.physical_bottles
 for each row execute function stock_internal.physical_identity_immutable();
create function stock_internal.private_identity_immutable() returns trigger language plpgsql set search_path='' as $$begin
 if new.private_owner_tenant_id is distinct from old.private_owner_tenant_id then raise exception using errcode='23514',message='COLLECTION_PRIVATE_IDENTITY';end if;return new;end $$;
create trigger pilot_packages_private_immutable before update on public.pilot_packages for each row execute function stock_internal.private_identity_immutable();

alter function stock_internal.check_operation(uuid) rename to check_extension_core;
create function stock_internal.assert_volume_effect(p_movement uuid,p_lot uuid,p_location uuid,p_delta bigint,p_destination text)
returns void language plpgsql set search_path='' as $$begin
 if p_delta=0 then
 if exists(select 1 from public.stock_postings where movement_id=p_movement) then raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 else
 if (select count(*) from public.stock_postings where movement_id=p_movement)<>2 or exists
 (select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=p_movement
 and (p.lot_id<>p_lot or p.unit_kind<>'volume_ml'
 or not ((a.kind='opened_volume' and a.custody_location_id=p_location and p.quantity_delta=p_delta)
 or (a.kind=p_destination and a.custody_location_id is not distinct from case when p_destination='external_receipt' then null::uuid else p_location end
 and p.quantity_delta=-p_delta)))) then raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 end if;end $$;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;c jsonb;e public.physical_stock_events%rowtype;expected jsonb;kind text;delta bigint;
 original public.physical_stock_events%rowtype;entry jsonb;session public.pilot_count_sessions%rowtype;r public.receipts%rowtype;rl public.receipt_lines%rowtype;
 result_value jsonb;ordinal integer;lot uuid;snap jsonb;postings integer;
begin
 perform stock_internal.check_extension_core(p_id);
 select * into o from public.stock_operations where id=p_id;if not found or o.kind in ('receive','reverse','replace') then return;end if;
 c:=o.canonical_payload->4;
 if o.kind='physical_service' then
 if (select count(*) from public.physical_stock_events where operation_id=o.id)<>1
 or (select count(*) from public.stock_movements where operation_id=o.id)<>1 then raise exception using errcode='23514',message='PHYSICAL_OPERATION_INCOMPLETE';end if;
 select * into e from public.physical_stock_events where operation_id=o.id;kind:=c->>'kind';
 if e.bottle_id is distinct from (c->>'bottleId')::uuid or e.lot_id is distinct from (c->>'lotId')::uuid
 or e.event_kind is distinct from kind or e.before_state is distinct from jsonb_build_object
 ('tenantId',o.owner_tenant_id,'venueId',o.venue_id,'bottleId',c->'bottleId','lotId',c->'lotId','wineId',c->'wineId',
 'capturedCapacityMl',c->'capturedCapacityMl','remainingMl',c->'expectedRemainingMl','stateVersion',c->'expectedVersion','status',c->'expectedStatus') then
 raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';end if;
 expected:=e.before_state||jsonb_build_object('stateVersion',(c->>'expectedVersion')::bigint+1);
 if kind='open' then
 expected:=expected||jsonb_build_object('status','open');
 if c->>'expectedStatus'<>'sealed' or (c->>'expectedRemainingMl')::integer<>(c->>'capturedCapacityMl')::integer
 or (select count(*) from public.stock_postings where movement_id=e.movement_id)<>4
 or not exists(select 1 from public.stock_conversions sc where sc.movement_id=e.movement_id and sc.bottle_id=e.bottle_id
 and sc.packages_opened=1 and sc.volume_per_package_ml=(c->>'capturedCapacityMl')::integer and sc.opened_volume_ml=(c->>'capturedCapacityMl')::bigint)
 or exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=e.movement_id
 and (p.lot_id<>e.lot_id or not ((a.kind='available_sealed' and p.unit_kind='package' and p.quantity_delta=-1 and a.custody_location_id=e.custody_location_id)
 or (a.kind='opened_packages' and p.unit_kind='package' and p.quantity_delta=1 and a.custody_location_id=e.custody_location_id)
 or (a.kind='external_receipt' and p.unit_kind='volume_ml' and p.quantity_delta=-(c->>'capturedCapacityMl')::bigint)
 or (a.kind='opened_volume' and p.unit_kind='volume_ml' and p.quantity_delta=(c->>'capturedCapacityMl')::bigint and a.custody_location_id=e.custody_location_id)))) then
 raise exception using errcode='23514',message='PHYSICAL_CONVERSION_BINDING';end if;
 elsif kind in ('pour','waste') then
 delta:=-(c->>'amountMl')::bigint;expected:=expected||jsonb_build_object('remainingMl',(c->>'expectedRemainingMl')::bigint+delta);
 if c->>'expectedStatus'<>'open' or delta>=0 or (c->>'expectedRemainingMl')::bigint+delta<0 then raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 perform stock_internal.assert_volume_effect(e.movement_id,e.lot_id,e.custody_location_id,delta,case kind when 'pour' then 'consumption' else 'waste' end);
 elsif kind='close' then
 expected:=expected||jsonb_build_object('status','closed');
 if c->>'expectedStatus'<>'open' or (c->>'expectedRemainingMl')::bigint<>0 then raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 perform stock_internal.assert_volume_effect(e.movement_id,e.lot_id,e.custody_location_id,0,'external_receipt');
 else
 select * into original from public.physical_stock_events where id=e.reverses_event_id;
 delta:=(c->>'restoreMl')::bigint;
 if original.id is null or original.bottle_id<>e.bottle_id or original.owner_tenant_id<>e.owner_tenant_id
 or original.venue_id is distinct from e.venue_id or original.event_kind not in ('pour','waste') or delta<1
 or delta<>(original.before_state->>'remainingMl')::bigint-(original.after_state->>'remainingMl')::bigint
 or not exists(select 1 from public.stock_operations so where so.id=original.operation_id and so.operation_key=(c->>'reversalOfOperationKey')::uuid)
 or exists((select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=e.movement_id
 except all select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=original.movement_id)
 union all (select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=original.movement_id
 except all select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=e.movement_id)) then
 raise exception using errcode='23514',message='PHYSICAL_REVERSAL_INVALID';end if;
 expected:=expected||jsonb_build_object('remainingMl',(c->>'expectedRemainingMl')::bigint+delta);
 end if;
 if e.after_state<>expected or o.result is distinct from jsonb_build_object('version',1,'kind','physical_service','actorId',o.actor_id,
 'tenantId',o.owner_tenant_id,'venueId',o.venue_id,'operationKey',o.operation_key,'canonicalPayload',stock_internal.service_canonical(c),
 'eventId',e.id,'postState',expected,'replayed',false) then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 elsif o.kind='physical_count' then
 select * into session from public.pilot_count_sessions where id=(c->>'sessionId')::uuid;
 if jsonb_typeof(c->'entries') is distinct from 'array' or (c->'version'='2'::jsonb and jsonb_typeof(c->'sealedEntries') is distinct from 'array')
 or not found or session.owner_tenant_id<>o.owner_tenant_id or session.venue_id is distinct from o.venue_id or session.actor_ref<>o.actor_id
 or not exists(select 1 from public.pilot_count_reconciliations cr where cr.session_id=session.id and cr.operation_id=o.id)
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>jsonb_array_length(c->'entries')+jsonb_array_length(coalesce(c->'sealedEntries','[]')) then
 raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;
 ordinal:=0;
 for entry in select x from jsonb_array_elements(c->'entries') x order by x->>'bottleId' loop
 select * into e from public.physical_stock_events where operation_id=o.id and entry_ordinal=ordinal;
 select s.snapshot into snap from public.pilot_count_bottle_snapshots s where s.session_id=session.id and s.bottle_id=(entry->>'bottleId')::uuid;
 expected:=snap||jsonb_build_object('remainingMl',(entry->>'targetRemainingMl')::bigint,'stateVersion',(entry->>'expectedVersion')::bigint+1);
 if e.before_state is distinct from snap or e.after_state is distinct from expected or e.bottle_id is distinct from (entry->>'bottleId')::uuid
 or e.event_kind<>'count' or e.occurred_at<>session.cutoff or o.result->'entries'->ordinal is distinct from
 jsonb_build_object('entryOrdinal',ordinal,'eventId',e.id,'postState',expected) then raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;
 delta:=(entry->>'targetRemainingMl')::bigint-(entry->>'expectedRemainingMl')::bigint;
 perform stock_internal.assert_volume_effect(e.movement_id,e.lot_id,e.custody_location_id,delta,'external_receipt');ordinal:=ordinal+1;end loop;
 for entry in select x from jsonb_array_elements(coalesce(c->'sealedEntries','[]')) x order by x->>'lotId',x->>'custodyLocationId' loop
 select * into e from public.physical_stock_events where operation_id=o.id and entry_ordinal=ordinal;
 select s.snapshot into snap from public.pilot_count_lot_snapshots s where s.session_id=session.id and s.lot_id=(entry->>'lotId')::uuid and s.custody_location_id=(entry->>'custodyLocationId')::uuid;
 delta:=(entry->>'targetPackages')::bigint-(snap->>'packageCount')::bigint;
 expected:=jsonb_build_object('packageCount',(entry->>'targetPackages')::bigint,'postingVersion',(snap->>'postingVersion')::bigint+case when delta=0 then 0 else 1 end);
 if e.before_state is distinct from snap or e.after_state is distinct from expected or e.event_kind<>'sealed_count'
 or e.lot_id is distinct from (entry->>'lotId')::uuid or e.custody_location_id is distinct from (entry->>'custodyLocationId')::uuid
 or e.occurred_at<>session.cutoff or o.result->'sealedEntries'->(ordinal-jsonb_array_length(c->'entries')) is distinct from
 jsonb_build_object('entryOrdinal',ordinal-jsonb_array_length(c->'entries'),'eventId',e.id,'lotId',e.lot_id,
 'custodyLocationId',e.custody_location_id,'packageCount',expected->'packageCount','postingVersion',expected->'postingVersion') then
 raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;
 if (select count(*) from public.stock_postings where movement_id=e.movement_id)<>(case when delta=0 then 0 else 2 end)
 or exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=e.movement_id
 and (p.lot_id<>e.lot_id or p.unit_kind<>'package' or not ((a.kind='available_sealed' and a.custody_location_id=e.custody_location_id and p.quantity_delta=delta)
 or (a.kind='external_receipt' and p.quantity_delta=-delta)))) then raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;ordinal:=ordinal+1;end loop;
 if o.result->>'canonicalPayload' is distinct from stock_internal.count_canonical(c) or o.result->>'sessionId' is distinct from session.id::text
 or o.result->'version' is distinct from c->'version' or o.result->>'operationKey' is distinct from o.operation_key::text then
 raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 elsif o.kind='personal_receive' then
 select * into r from public.receipts where operation_id=o.id;select * into rl from public.receipt_lines where receipt_id=r.id;
 if r.id is null or r.owner_tenant_id<>o.owner_tenant_id or r.venue_id is not null or r.source_system<>'manual_personal'
 or rl.approval_id is not null or rl.received_package_id is distinct from (c->>'packageId')::uuid
 or rl.received_packages is distinct from (c->>'packageCount')::bigint or r.destination_location_id is distinct from (c->>'locationId')::uuid
 or r.source_ref is distinct from c->>'sourceRef' or rl.identity_snapshot is distinct from (select a.identity_snapshot from public.collection_identity_assertions a
 where a.owner_tenant_id=o.owner_tenant_id and a.package_id=rl.received_package_id)
 or (select count(*) from public.stock_movements where operation_id=o.id)<>1
 or o.result->>'receiptId' is distinct from r.id::text or not exists(select 1 from public.collection_consents where operation_id=o.id and owner_tenant_id=o.owner_tenant_id and actor_ref=o.actor_id)
 then raise exception using errcode='23514',message='COLLECTION_RECEIPT_BINDING';end if;
 elsif o.kind in ('pos_observe','pos_link') then
 if exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id) or o.result->>'stockEffect' is distinct from 'none' then
 raise exception using errcode='23514',message='POS_STOCK_EFFECT_FORBIDDEN';end if;
 end if;
end $$;
create function stock_internal.check_conversion_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare op uuid;begin select operation_id into op from public.stock_movements where id=new.movement_id;perform stock_internal.check_operation(op);return null;end $$;
create constraint trigger stock_conversions_integrity after insert on public.stock_conversions deferrable initially deferred for each row execute function stock_internal.check_conversion_changed();
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;

create view public.pilot_receipt_history with(security_invoker=true,security_barrier=true) as
 select r.id receipt_id,r.owner_tenant_id,r.venue_id,r.source_ref,r.received_at,r.corrects_receipt_id,
 rl.received_package_id package_id,rl.received_packages package_count,rl.package_volume_ml,rl.identity_snapshot,
 (m.id is not null) reversed,m.occurred_at reversed_at,m.id correction_event_id
 from public.receipts r join public.receipt_lines rl on rl.receipt_id=r.id
 left join public.stock_movements m on m.receipt_id=r.id and m.kind='reverse';
revoke all on public.pilot_receipt_history from public,anon,authenticated,service_role;
grant select on public.pilot_receipt_history to authenticated;
