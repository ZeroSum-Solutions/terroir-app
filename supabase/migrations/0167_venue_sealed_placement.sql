-- Canonical business venue places and one exact sealed physical bottle move.
-- Requires 0164's neutral membership gate; no receiving-cost or personal writer.
do $$begin if to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null then raise exception using errcode='55000',message='VENUE_PLACES_REQUIRES_MEMBERSHIP_GATE';end if;end $$;
alter table public.scope_grants add column can_manage_places boolean not null default false,
 add column can_place_sealed boolean not null default false;
alter table public.scope_grants add constraint scope_grants_venue_place_flags check(
 (not can_manage_places and not can_place_sealed) or (tenant_kind='business' and scope_kind in ('business_all','venue')));
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session','collection_identity','collection_location',
 'collection_move','collection_photo','personal_receive','pos_observe','pos_link','pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move'));
create table public.pilot_venue_place_creations (
 place_id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,operation_id uuid not null unique,parent_place_id uuid not null,
 kind text not null check(kind in ('room','bin')),name text not null,actor_id uuid not null references public.actors(id) on delete restrict,recorded_at timestamptz not null,
 foreign key(place_id,owner_tenant_id,venue_id) references public.custody_locations(id,tenant_id,venue_id) on delete restrict,
 foreign key(parent_place_id,owner_tenant_id,venue_id) references public.custody_locations(id,tenant_id,venue_id) on delete restrict,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create table public.pilot_venue_sealed_moves (
 operation_id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,bottle_id uuid not null,lot_id uuid not null,
 package_id uuid not null references public.pilot_packages(id) on delete restrict,source_place_id uuid not null,destination_place_id uuid not null,
 before_state jsonb not null check(jsonb_typeof(before_state)='object'),after_state jsonb not null check(jsonb_typeof(after_state)='object'),
 event_id uuid not null unique references public.physical_stock_events(id) on delete restrict,movement_id uuid not null unique,
 actor_id uuid not null references public.actors(id) on delete restrict,recorded_at timestamptz not null,
 check(source_place_id<>destination_place_id),
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict,
 foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
 foreign key(source_place_id,owner_tenant_id,venue_id) references public.custody_locations(id,tenant_id,venue_id) on delete restrict,
 foreign key(destination_place_id,owner_tenant_id,venue_id) references public.custody_locations(id,tenant_id,venue_id) on delete restrict,
 foreign key(movement_id,owner_tenant_id) references public.stock_movements(id,owner_tenant_id) on delete restrict
);
create index pilot_venue_place_creations_scope_idx on public.pilot_venue_place_creations(owner_tenant_id,venue_id,place_id);
create index pilot_venue_place_creations_parent_idx on public.pilot_venue_place_creations(parent_place_id,owner_tenant_id,venue_id);
create index pilot_venue_place_creations_actor_idx on public.pilot_venue_place_creations(actor_id);
create index pilot_venue_sealed_moves_bottle_idx on public.pilot_venue_sealed_moves(bottle_id,owner_tenant_id);
create index pilot_venue_sealed_moves_lot_idx on public.pilot_venue_sealed_moves(lot_id,owner_tenant_id);
create index pilot_venue_sealed_moves_package_idx on public.pilot_venue_sealed_moves(package_id);
create index pilot_venue_sealed_moves_source_idx on public.pilot_venue_sealed_moves(source_place_id,owner_tenant_id,venue_id);
create index pilot_venue_sealed_moves_destination_idx on public.pilot_venue_sealed_moves(destination_place_id,owner_tenant_id,venue_id);
create index pilot_venue_sealed_moves_actor_idx on public.pilot_venue_sealed_moves(actor_id);
create trigger pilot_venue_place_creations_immutable before update or delete on public.pilot_venue_place_creations for each row execute function stock_internal.immutable_history();
create trigger pilot_venue_sealed_moves_immutable before update or delete on public.pilot_venue_sealed_moves for each row execute function stock_internal.immutable_history();
alter table public.pilot_venue_place_creations enable row level security;
alter table public.pilot_venue_sealed_moves enable row level security;
create policy pilot_venue_place_creations_read on public.pilot_venue_place_creations for select to authenticated using(scope_internal.scope_capability(owner_tenant_id,venue_id,'catalog'));
create policy pilot_venue_sealed_moves_read on public.pilot_venue_sealed_moves for select to authenticated using(scope_internal.scope_capability(owner_tenant_id,venue_id,'catalog'));
revoke all on public.pilot_venue_place_creations,public.pilot_venue_sealed_moves from public,anon,authenticated,service_role;
-- Audit state JSON stays private. The existing stock/history DTOs supply safe reads.
grant select(place_id,owner_tenant_id,venue_id,parent_place_id,kind,name,actor_id,recorded_at) on public.pilot_venue_place_creations to authenticated;
grant select(owner_tenant_id,venue_id,bottle_id,lot_id,package_id,source_place_id,destination_place_id,event_id,actor_id,recorded_at) on public.pilot_venue_sealed_moves to authenticated;

create function stock_internal.venue_place_name(p text) returns boolean language sql immutable set search_path='' as $$
 select p is not null and char_length(p) between 1 and 200 and p !~ ('['||chr(1)||'-'||chr(31)||chr(127)||'-'||chr(159)||']')
 and p=btrim(p,' '||chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(160)||chr(5760)||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279))
$$;
create function stock_internal.venue_place_gate(t uuid,v uuid) returns void language plpgsql set search_path='' as $$begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='25001',message='VENUE_PLACES_READ_COMMITTED_REQUIRED';end if;
 if not pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('venue_places',t,v)::text,167)) then raise exception using errcode='40001',message='VENUE_PLACES_RETRY_TRANSACTION';end if;
end $$;
create function stock_internal.lock_venue_place_scope(t uuid,v uuid,capability text) returns public.scope_grants language plpgsql security definer set search_path='' as $$
declare actor_ref uuid;g public.scope_grants%rowtype;begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or t is null or v is null or capability not in ('manage','place')
 or current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='42501',message='VENUE_PLACES_DENIED';end if;
 perform scope_internal.grant_membership_gate(false);
 select a.id into actor_ref from public.actors a where a.id=scope_internal.current_actor_id() and a.auth_user_id=auth.uid() and a.disabled_at is null for share;
 if actor_ref is null then raise exception using errcode='42501',message='VENUE_PLACES_DENIED';end if;
 select sg.* into g from public.scope_grants sg where sg.actor_id=actor_ref and sg.tenant_id=t and sg.tenant_kind='business' and sg.revoked_at is null
 and (sg.scope_kind='business_all' or sg.scope_kind='venue' and sg.venue_id=v) and sg.can_view_catalog
 and case capability when 'manage' then sg.can_manage_places when 'place' then sg.can_place_sealed else false end order by sg.id limit 1 for no key update;
 if g.id is null then raise exception using errcode='42501',message='VENUE_PLACES_DENIED';end if;
 perform 1 from public.tenants tenant join public.businesses business on business.id=tenant.id where tenant.id=t and tenant.kind='business' and tenant.archived_at is null for no key update of tenant;
 if not found then raise exception using errcode='42501',message='VENUE_PLACES_DENIED';end if;
 perform 1 from public.venues venue where venue.id=v and venue.business_id=t and venue.archived_at is null for no key update;
 if not found or scope_internal.current_actor_id() is distinct from actor_ref then raise exception using errcode='42501',message='VENUE_PLACES_DENIED';end if;
 return g;
end $$;
create function stock_internal.venue_place_path(t uuid,v uuid,p uuid,lock_active boolean) returns integer language plpgsql set search_path='' as $$
declare node public.custody_locations%rowtype;parent_kind text;seen uuid[]:='{}';next_id uuid:=p;depth integer:=0;begin
 loop
 if next_id is null or next_id=any(seen) or depth>=32 then raise exception using errcode='23514',message='VENUE_PLACE_HIERARCHY_INVALID';end if;
 if lock_active then select * into node from public.custody_locations c where c.id=next_id and c.tenant_id=t and c.venue_id=v for share;
 else select * into node from public.custody_locations c where c.id=next_id and c.tenant_id=t and c.venue_id=v;end if;
 if node.id is null or node.kind not in ('venue','room','bin') or lock_active and not node.active then raise exception using errcode='23514',message='VENUE_PLACE_HIERARCHY_INVALID';end if;
 depth:=depth+1;seen:=array_append(seen,node.id);
 if node.kind='venue' then if node.parent_location_id is not null then raise exception using errcode='23514',message='VENUE_PLACE_HIERARCHY_INVALID';end if;return depth;end if;
 select c.kind into parent_kind from public.custody_locations c where c.id=node.parent_location_id and c.tenant_id=t and c.venue_id=v;
 if parent_kind is null or node.kind='room' and parent_kind not in ('venue','room') or node.kind='bin' and parent_kind not in ('venue','room','bin') then raise exception using errcode='23514',message='VENUE_PLACE_HIERARCHY_INVALID';end if;
 next_id:=node.parent_location_id;
 end loop;
end $$;
create function stock_internal.venue_place_row_guard() returns trigger language plpgsql security definer set search_path='' as $$begin
 -- No personal metadata rule changes. Business mutation must serialize before
 -- deferred graph reads, including privileged DML and multi-row statements.
 if tg_op<>'INSERT' and old.venue_id is not null then perform stock_internal.venue_place_gate(old.tenant_id,old.venue_id);end if;
 if tg_op<>'DELETE' and new.venue_id is not null then perform stock_internal.venue_place_gate(new.tenant_id,new.venue_id);end if;
 if tg_op<>'INSERT' and exists(select 1 from public.pilot_venue_place_creations created where created.place_id=old.id)
 and (tg_op='DELETE' or to_jsonb(new)-'active' is distinct from to_jsonb(old)-'active') then raise exception using errcode='23514',message='VENUE_PLACE_IDENTITY_IMMUTABLE';end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
create trigger venue_place_row_guard before insert or update or delete on public.custody_locations for each row execute function stock_internal.venue_place_row_guard();
create function stock_internal.venue_place_hierarchy_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare p record;begin
 if tg_op='UPDATE' and old.venue_id is not null and (old.tenant_id,old.venue_id) is distinct from (new.tenant_id,new.venue_id) then
 for p in select c.id from public.custody_locations c where c.tenant_id=old.tenant_id and c.venue_id=old.venue_id loop perform stock_internal.venue_place_path(old.tenant_id,old.venue_id,p.id,false);end loop;end if;
 if new.venue_id is null then return null;end if;
 for p in select c.id from public.custody_locations c where c.tenant_id=new.tenant_id and c.venue_id=new.venue_id loop perform stock_internal.venue_place_path(new.tenant_id,new.venue_id,p.id,false);end loop;
 return null;
end $$;
create constraint trigger venue_place_hierarchy_integrity after insert or update on public.custody_locations deferrable initially deferred for each row execute function stock_internal.venue_place_hierarchy_changed();

-- Strict JSON validation is shared by RPC and deferred privileged-DML checks.
create function stock_internal.venue_place_command(c jsonb) returns void language plpgsql set search_path='' as $$
declare field_name text;expected_keys text[];begin
 if jsonb_typeof(c) is distinct from 'object' or c->'version' is distinct from '1'::jsonb or coalesce(c->>'kind','') not in ('create','move') then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;
 expected_keys:=case c->>'kind' when 'create' then array['version','kind','placeId','parentId','placeKind','name'] else array['version','kind','bottleId','lotId','packageId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','expectedRetired','sourcePlaceId','destinationPlaceId','reason','confirmsSameBottlePresent'] end;
 if (select count(*) from jsonb_object_keys(c))<>cardinality(expected_keys) or exists(select 1 from jsonb_object_keys(c) supplied(k) where k<>all(expected_keys)) then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;
 foreach field_name in array case c->>'kind' when 'create' then array['placeId','parentId'] else array['bottleId','lotId','packageId','wineId','sourcePlaceId','destinationPlaceId'] end loop
 if jsonb_typeof(c->field_name) is distinct from 'string' or c->>field_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;end loop;
 if c->>'kind'='create' then
 if coalesce(c->>'placeKind','') not in ('room','bin') or jsonb_typeof(c->'name') is distinct from 'string' or not stock_internal.venue_place_name(c->>'name') then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;
 else
 foreach field_name in array array['capturedCapacityMl','expectedVersion','expectedRemainingMl'] loop
 if jsonb_typeof(c->field_name) is distinct from 'number' or c->>field_name !~ '^(0|[1-9][0-9]*)$' or length(c->>field_name)>16 then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;end loop;
 if (c->>'capturedCapacityMl')::numeric not between 50 and 30000 or c->'expectedRemainingMl' is distinct from c->'capturedCapacityMl'
 or (c->>'expectedVersion')::numeric not between 0 and 9007199254740989 or c->'expectedStatus' is distinct from '"sealed"'::jsonb or c->'expectedRetired' is distinct from 'false'::jsonb
 or c->'confirmsSameBottlePresent' is distinct from 'true'::jsonb or c->'sourcePlaceId'=c->'destinationPlaceId'
 or jsonb_typeof(c->'reason') is distinct from 'string' or not stock_internal.venue_place_name(c->>'reason') then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;
 end if;
end $$;
create function public.pilot_commit_venue_place(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare grant_row public.scope_grants%rowtype;original_bottle public.physical_bottles%rowtype;moved_bottle public.physical_bottles%rowtype;
 lot_row public.stock_lots%rowtype;parent_row public.custody_locations%rowtype;payload jsonb;result_value jsonb;replay_value jsonb;
 op uuid:=gen_random_uuid();event_ref uuid:=gen_random_uuid();movement_ref uuid:=gen_random_uuid();at_time timestamptz:=clock_timestamp();receipt_ref uuid;old_account uuid;new_account uuid;kind_value text;begin
 perform stock_internal.venue_place_command(p_command);
 if p_operation_key is null then raise exception using errcode='22023',message='VENUE_PLACE_COMMAND_INVALID';end if;
 grant_row:=stock_internal.lock_venue_place_scope(p_tenant_id,p_venue_id,case p_command->>'kind' when 'create' then 'manage' else 'place' end);
 kind_value:=case p_command->>'kind' when 'create' then 'venue_place_create' else 'venue_sealed_move' end;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,grant_row.actor_id,p_command);
 if exists(select 1 from public.stock_operations prior where prior.owner_tenant_id=p_tenant_id and prior.venue_id=p_venue_id and prior.operation_key=p_operation_key and prior.kind<>kind_value) then raise exception using errcode='23505',message='VENUE_PLACE_KEY_CONFLICT';end if;
 replay_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);if replay_value is not null then return replay_value;end if;
 perform stock_internal.venue_place_gate(p_tenant_id,p_venue_id);
 result_value:=jsonb_build_object('version',1,'kind',kind_value,'operationKey',p_operation_key,'actorId',grant_row.actor_id,'tenantId',p_tenant_id,'venueId',p_venue_id,'command',p_command,'replayed',false);
 if p_command->>'kind'='create' then
 if stock_internal.venue_place_path(p_tenant_id,p_venue_id,(p_command->>'parentId')::uuid,true)>=32 then raise exception using errcode='22023',message='VENUE_PLACE_DEPTH_LIMIT';end if;
 select * into parent_row from public.custody_locations place_parent where place_parent.id=(p_command->>'parentId')::uuid and place_parent.tenant_id=p_tenant_id and place_parent.venue_id=p_venue_id;
 if p_command->>'placeKind'='room' and parent_row.kind not in ('venue','room') then raise exception using errcode='22023',message='VENUE_PLACE_PARENT_INVALID';end if;
 result_value:=result_value||jsonb_build_object('place',jsonb_build_object('placeId',p_command->'placeId','parentId',p_command->'parentId','kind',p_command->'placeKind','name',p_command->'name','active',true));
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,grant_row,kind_value,payload,result_value,at_time);
 insert into public.custody_locations(id,tenant_id,venue_id,parent_location_id,kind,name,active) values((p_command->>'placeId')::uuid,p_tenant_id,p_venue_id,parent_row.id,p_command->>'placeKind',p_command->>'name',true);
 insert into public.pilot_venue_place_creations values((p_command->>'placeId')::uuid,p_tenant_id,p_venue_id,op,parent_row.id,p_command->>'placeKind',p_command->>'name',grant_row.actor_id,at_time);
 else
 select * into lot_row from public.stock_lots lot where lot.id=(p_command->>'lotId')::uuid and lot.owner_tenant_id=p_tenant_id for update;
 select * into original_bottle from public.physical_bottles bottle where bottle.id=(p_command->>'bottleId')::uuid and bottle.owner_tenant_id=p_tenant_id and bottle.venue_id=p_venue_id for update;
 -- Lot/bottle precede path SHARE: privileged lot holders must reach the
 -- nonwaiting hierarchy row guard without waiting on our path tuple locks.
 perform stock_internal.venue_place_path(p_tenant_id,p_venue_id,(p_command->>'sourcePlaceId')::uuid,true);
 perform stock_internal.venue_place_path(p_tenant_id,p_venue_id,(p_command->>'destinationPlaceId')::uuid,true);
 if original_bottle.id is null or lot_row.id is null or original_bottle.lot_id<>lot_row.id or lot_row.package_id<>(p_command->>'packageId')::uuid
 or original_bottle.wine_id<>(p_command->>'wineId')::uuid or original_bottle.captured_capacity_ml<>(p_command->>'capturedCapacityMl')::integer
 or original_bottle.remaining_ml<>(p_command->>'expectedRemainingMl')::integer or original_bottle.state_version<>(p_command->>'expectedVersion')::bigint
 or original_bottle.custody_location_id<>(p_command->>'sourcePlaceId')::uuid or original_bottle.status<>'sealed' or original_bottle.retired then raise exception using errcode='PT409',message='VENUE_BOTTLE_REVIEW_REQUIRED';end if;
 moved_bottle:=original_bottle;moved_bottle.custody_location_id:=(p_command->>'destinationPlaceId')::uuid;moved_bottle.state_version:=original_bottle.state_version+1;
 result_value:=result_value||jsonb_build_object('eventId',event_ref,'movementId',movement_ref,'packageId',lot_row.package_id,'before',stock_internal.bottle_state(original_bottle)||jsonb_build_object('custodyLocationId',original_bottle.custody_location_id),'after',stock_internal.bottle_state(moved_bottle)||jsonb_build_object('custodyLocationId',moved_bottle.custody_location_id));
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,grant_row,kind_value,payload,result_value,at_time);
 select receipt.id into receipt_ref from public.receipt_line_dispositions disposition join public.receipt_lines line on line.id=disposition.receipt_line_id and line.owner_tenant_id=disposition.owner_tenant_id join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=line.owner_tenant_id and receipt.venue_id=line.venue_id where disposition.id=lot_row.origin_disposition_id and disposition.owner_tenant_id=p_tenant_id and line.venue_id=p_venue_id and line.received_package_id=lot_row.package_id;
 if receipt_ref is null then raise exception using errcode='23514',message='VENUE_BOTTLE_IDENTITY_INVALID';end if;
 old_account:=stock_internal.account(p_tenant_id,original_bottle.custody_location_id,'available_sealed','package');new_account:=stock_internal.account(p_tenant_id,moved_bottle.custody_location_id,'available_sealed','package');
 insert into public.stock_movements values(movement_ref,p_tenant_id,p_venue_id,op,receipt_ref,'move',grant_row.actor_id,grant_row.id,grant_row.scope_kind,at_time,p_command->>'reason',null,null);
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values(movement_ref,p_tenant_id,lot_row.id,old_account,'package',-1,1),(movement_ref,p_tenant_id,lot_row.id,new_account,'package',1,2);
 perform stock_internal.project_movement(movement_ref,at_time);
 update public.physical_bottles set custody_location_id=moved_bottle.custody_location_id,state_version=moved_bottle.state_version where id=original_bottle.id;
 insert into public.physical_stock_events values(event_ref,op,p_tenant_id,p_venue_id,original_bottle.id,lot_row.id,moved_bottle.custody_location_id,movement_ref,'move',0,grant_row.actor_id,result_value->'before',result_value->'after',at_time,at_time,null);
 insert into public.pilot_venue_sealed_moves values(op,p_tenant_id,p_venue_id,original_bottle.id,lot_row.id,lot_row.package_id,original_bottle.custody_location_id,moved_bottle.custody_location_id,result_value->'before',result_value->'after',event_ref,movement_ref,grant_row.actor_id,at_time);
 end if;
 perform stock_internal.check_operation(op);return result_value;
end $$;

alter function stock_internal.check_operation(uuid) rename to check_operation_0166;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare operation_row public.stock_operations%rowtype;creation public.pilot_venue_place_creations%rowtype;move_row public.pilot_venue_sealed_moves%rowtype;
 event_row public.physical_stock_events%rowtype;movement_row public.stock_movements%rowtype;bottle_row public.physical_bottles%rowtype;
 command_value jsonb;expected_result jsonb;expected_before jsonb;expected_after jsonb;lineage_receipt uuid;begin
 perform stock_internal.check_operation_0166(p_id);
 select * into operation_row from public.stock_operations where id=p_id;if not found then return;end if;
 if operation_row.kind not in ('venue_place_create','venue_sealed_move') then
 if exists(select 1 from public.pilot_venue_place_creations audit where audit.operation_id=p_id) or exists(select 1 from public.pilot_venue_sealed_moves audit where audit.operation_id=p_id) then raise exception using errcode='23514',message='VENUE_PLACE_AUDIT_PARENT';end if;return;end if;
 command_value:=operation_row.canonical_payload->4;perform stock_internal.venue_place_command(command_value);
 if operation_row.canonical_payload is distinct from stock_internal.command_payload(operation_row.owner_tenant_id,operation_row.venue_id,operation_row.actor_id,command_value)
 or operation_row.venue_id is null
 or exists(select 1 from public.stock_conversions conversion join public.stock_movements movement on movement.id=conversion.movement_id where movement.operation_id=p_id)
 or exists(select 1 from public.receipts receipt where receipt.operation_id=p_id)
 or exists(select 1 from public.pilot_pos_observations observation where observation.operation_id=p_id)
 or exists(select 1 from public.pilot_venue_place_creations audit where audit.operation_id=p_id and operation_row.kind<>'venue_place_create')
 or exists(select 1 from public.pilot_venue_sealed_moves audit where audit.operation_id=p_id and operation_row.kind<>'venue_sealed_move') then raise exception using errcode='23514',message='VENUE_PLACE_EXTRA_EFFECT';end if;
 expected_result:=jsonb_build_object('version',1,'kind',operation_row.kind,'operationKey',operation_row.operation_key,'actorId',operation_row.actor_id,'tenantId',operation_row.owner_tenant_id,'venueId',operation_row.venue_id,'command',command_value,'replayed',false);
 if operation_row.kind='venue_place_create' then
 select * into creation from public.pilot_venue_place_creations audit where audit.operation_id=p_id;
 if creation.place_id is null or command_value->>'kind'<>'create' or creation.owner_tenant_id<>operation_row.owner_tenant_id or creation.venue_id<>operation_row.venue_id
 or creation.actor_id<>operation_row.actor_id or creation.recorded_at<>operation_row.committed_at or command_value is distinct from jsonb_build_object('version',1,'kind','create','placeId',creation.place_id,'parentId',creation.parent_place_id,'placeKind',creation.kind,'name',creation.name)
 or not exists(select 1 from public.custody_locations location where location.id=creation.place_id and location.tenant_id=creation.owner_tenant_id and location.venue_id=creation.venue_id and location.parent_location_id=creation.parent_place_id and location.kind=creation.kind and location.name=creation.name)
 or exists(select 1 from public.stock_movements movement where movement.operation_id=p_id) or exists(select 1 from public.physical_stock_events event where event.operation_id=p_id)
 then raise exception using errcode='23514',message='VENUE_PLACE_CREATE_BINDING';end if;
 expected_result:=expected_result||jsonb_build_object('place',jsonb_build_object('placeId',creation.place_id,'parentId',creation.parent_place_id,'kind',creation.kind,'name',creation.name,'active',true));
 else
 select * into move_row from public.pilot_venue_sealed_moves audit where audit.operation_id=p_id;
 select * into event_row from public.physical_stock_events event where event.id=move_row.event_id;
 select * into movement_row from public.stock_movements movement where movement.id=move_row.movement_id;
 select * into bottle_row from public.physical_bottles bottle where bottle.id=move_row.bottle_id;
 expected_before:=jsonb_build_object('tenantId',operation_row.owner_tenant_id,'venueId',operation_row.venue_id,'bottleId',command_value->'bottleId','lotId',command_value->'lotId','wineId',command_value->'wineId','capturedCapacityMl',command_value->'capturedCapacityMl','remainingMl',command_value->'expectedRemainingMl','stateVersion',command_value->'expectedVersion','status','sealed','custodyLocationId',command_value->'sourcePlaceId');
 expected_after:=expected_before||jsonb_build_object('stateVersion',(command_value->>'expectedVersion')::bigint+1,'custodyLocationId',command_value->'destinationPlaceId');
 select receipt.id into lineage_receipt from public.stock_lots lot join public.receipt_line_dispositions disposition on disposition.id=lot.origin_disposition_id and disposition.owner_tenant_id=lot.owner_tenant_id join public.receipt_lines line on line.id=disposition.receipt_line_id and line.owner_tenant_id=disposition.owner_tenant_id join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=line.owner_tenant_id and receipt.venue_id=line.venue_id where lot.id=move_row.lot_id and lot.owner_tenant_id=operation_row.owner_tenant_id and line.venue_id=operation_row.venue_id and lot.package_id=move_row.package_id and line.received_package_id=move_row.package_id;
 if move_row.operation_id is null or command_value->>'kind'<>'move' or move_row.owner_tenant_id<>operation_row.owner_tenant_id or move_row.venue_id<>operation_row.venue_id or move_row.actor_id<>operation_row.actor_id or move_row.recorded_at<>operation_row.committed_at
 or move_row.bottle_id::text<>command_value->>'bottleId' or move_row.lot_id::text<>command_value->>'lotId' or move_row.package_id::text<>command_value->>'packageId' or move_row.source_place_id::text<>command_value->>'sourcePlaceId' or move_row.destination_place_id::text<>command_value->>'destinationPlaceId'
 or move_row.before_state is distinct from expected_before or move_row.after_state is distinct from expected_after
 or bottle_row.id is null or bottle_row.owner_tenant_id<>operation_row.owner_tenant_id or bottle_row.venue_id is distinct from operation_row.venue_id or bottle_row.lot_id<>move_row.lot_id or bottle_row.wine_id::text<>command_value->>'wineId' or bottle_row.captured_capacity_ml<>(command_value->>'capturedCapacityMl')::integer
 or event_row.id is null or event_row.operation_id<>p_id or event_row.event_kind<>'move' or event_row.entry_ordinal<>0 or event_row.bottle_id is distinct from move_row.bottle_id or event_row.lot_id<>move_row.lot_id or event_row.custody_location_id<>move_row.destination_place_id or event_row.movement_id is distinct from move_row.movement_id or event_row.reverses_event_id is not null or event_row.before_state is distinct from expected_before or event_row.after_state is distinct from expected_after or event_row.occurred_at<>operation_row.committed_at
 or (select count(*) from public.physical_stock_events event where event.operation_id=p_id)<>1
 or movement_row.id is null or movement_row.operation_id<>p_id or movement_row.kind<>'move' or movement_row.receipt_id is distinct from lineage_receipt or lineage_receipt is null or movement_row.occurred_at<>operation_row.committed_at or movement_row.source_ref is distinct from command_value->>'reason' or movement_row.reverses_movement_id is not null or movement_row.reason_code is not null
 or (select count(*) from public.stock_movements movement where movement.operation_id=p_id)<>1
 or (select count(*) from public.stock_postings posting where posting.movement_id=move_row.movement_id)<>2
 or (select count(*) from public.stock_postings posting join public.stock_accounts account on account.id=posting.account_id where posting.movement_id=move_row.movement_id and posting.owner_tenant_id=operation_row.owner_tenant_id and posting.lot_id=move_row.lot_id and posting.unit_kind='package' and account.owner_tenant_id=operation_row.owner_tenant_id and account.kind='available_sealed' and account.unit_kind='package' and ((posting.posting_ordinal=1 and posting.quantity_delta=-1 and account.custody_location_id=move_row.source_place_id) or (posting.posting_ordinal=2 and posting.quantity_delta=1 and account.custody_location_id=move_row.destination_place_id)))<>2
 then raise exception using errcode='23514',message='VENUE_SEALED_MOVE_BINDING';end if;
 expected_result:=expected_result||jsonb_build_object('eventId',move_row.event_id,'movementId',move_row.movement_id,'packageId',move_row.package_id,'before',expected_before,'after',expected_after);
 end if;
 if operation_row.result is distinct from expected_result then raise exception using errcode='23514',message='VENUE_PLACE_RECEIPT_BINDING';end if;
end $$;
create function stock_internal.venue_place_audit_changed() returns trigger language plpgsql security definer set search_path='' as $$begin perform stock_internal.check_operation(new.operation_id);return null;end $$;
create constraint trigger venue_place_creation_integrity after insert on public.pilot_venue_place_creations deferrable initially deferred for each row execute function stock_internal.venue_place_audit_changed();
create constraint trigger venue_sealed_move_integrity after insert on public.pilot_venue_sealed_moves deferrable initially deferred for each row execute function stock_internal.venue_place_audit_changed();
revoke all on function stock_internal.venue_place_name(text),stock_internal.venue_place_gate(uuid,uuid),stock_internal.lock_venue_place_scope(uuid,uuid,text),stock_internal.venue_place_path(uuid,uuid,uuid,boolean),stock_internal.venue_place_row_guard(),stock_internal.venue_place_hierarchy_changed(),stock_internal.venue_place_command(jsonb),stock_internal.check_operation(uuid),stock_internal.check_operation_0166(uuid),stock_internal.venue_place_audit_changed(),public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb) to authenticated;
