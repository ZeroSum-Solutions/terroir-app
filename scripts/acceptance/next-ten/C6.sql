-- SOURCE ONLY / UNEXECUTED. No psql metacommands. Root's private binder must
-- install actual fixture IDs and authenticated JWT claim GUCs in THIS session.
-- Required test.c6.fixture JSON: actorUserId,actorId,tenantId,venueId,rootId,
-- sourceId,destinationId,bottleId,lotId,packageId,wineId,capacityMl,stateVersion,
-- foreignVenueId,foreignParentId. Every identity must already exist as seeded.
begin;
do $$declare f jsonb;begin
 if current_setting('test.c6.owned_target',true) is distinct from 'reviewed_disposable' then raise exception 'C6_OWNED_DISPOSABLE_BINDER_REQUIRED';end if;
 f:=nullif(current_setting('test.c6.fixture',true),'')::jsonb;
 if f is null or auth.uid() is distinct from (f->>'actorUserId')::uuid or auth.role() is distinct from 'authenticated' then raise exception 'C6_EXACT_FIXTURE_AND_JWT_REQUIRED';end if;
 if not exists(select 1 from public.physical_bottles b join public.stock_lots lot on lot.id=b.lot_id where b.id=(f->>'bottleId')::uuid and b.owner_tenant_id=(f->>'tenantId')::uuid and b.venue_id=(f->>'venueId')::uuid and b.lot_id=(f->>'lotId')::uuid and lot.package_id=(f->>'packageId')::uuid and b.wine_id=(f->>'wineId')::uuid and b.captured_capacity_ml=(f->>'capacityMl')::integer and b.custody_location_id=(f->>'sourceId')::uuid and b.state_version=(f->>'stateVersion')::bigint and b.status='sealed' and not b.retired)
 or not exists(select 1 from public.custody_locations place where place.id=(f->>'foreignParentId')::uuid and place.venue_id=(f->>'foreignVenueId')::uuid and place.venue_id<>(f->>'venueId')::uuid) then raise exception 'C6_ACTUAL_SEEDED_FIXTURE_MISMATCH';end if;
 perform set_config('test.c6.room',gen_random_uuid()::text,true);perform set_config('test.c6.bin',gen_random_uuid()::text,true);perform set_config('test.c6.create_key',gen_random_uuid()::text,true);perform set_config('test.c6.move_key',gen_random_uuid()::text,true);
end $$;
select plan(27);
create function pg_temp.c6_run(c jsonb,k uuid default gen_random_uuid()) returns jsonb language sql as $$select public.pilot_commit_venue_place((current_setting('test.c6.fixture')::jsonb->>'tenantId')::uuid,(current_setting('test.c6.fixture')::jsonb->>'venueId')::uuid,k,c)$$;
create function pg_temp.c6_counts() returns jsonb language sql security definer set search_path='' as $$select jsonb_build_object('bottles',(select count(*) from public.physical_bottles),'volume',(select sum(remaining_ml) from public.physical_bottles),'movements',(select count(*) from public.stock_movements),'postings',(select count(*) from public.stock_postings),'events',(select count(*) from public.physical_stock_events),'operations',(select count(*) from public.stock_operations),'places',(select count(*) from public.custody_locations))$$;
revoke all on function pg_temp.c6_run(jsonb,uuid),pg_temp.c6_counts() from public,anon,service_role;
grant execute on function pg_temp.c6_run(jsonb,uuid),pg_temp.c6_counts() to authenticated;
select ok(not has_table_privilege('authenticated','public.pilot_venue_sealed_moves','INSERT,UPDATE,DELETE'),'1 no raw audit DML');
select ok(not has_table_privilege('authenticated','public.stock_operations','SELECT'),'2 operation payload stays private');
select ok(not has_function_privilege('service_role','public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb)','EXECUTE'),'3 service role cannot invoke business placement');
select ok(not has_function_privilege('anon','public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb)','EXECUTE'),'4 anonymous cannot invoke business placement');
select ok(not has_function_privilege('authenticated','stock_internal.lock_venue_place_scope(uuid,uuid,text)','EXECUTE'),'5 no private authority bypass');
select set_config('test.c6.initial_counts',pg_temp.c6_counts()::text,true);
select set_config('test.c6.create_command',jsonb_build_object('version',1,'kind','create','placeId',current_setting('test.c6.room')::uuid,'parentId',(current_setting('test.c6.fixture')::jsonb->>'rootId')::uuid,'placeKind','room','name','C6 duplicate name')::text,true);
set local role authenticated;
select lives_ok($$select set_config('test.c6.create_receipt',pg_temp.c6_run(current_setting('test.c6.create_command')::jsonb,current_setting('test.c6.create_key')::uuid)::text,true)$$,'6 create exact room');
select lives_ok($$select pg_temp.c6_run(jsonb_build_object('version',1,'kind','create','placeId',current_setting('test.c6.bin')::uuid,'parentId',current_setting('test.c6.room')::uuid,'placeKind','bin','name','C6 duplicate name'))$$,'7 create same-name bin under exact room');
select is((select count(*)::integer from public.custody_locations where id in(current_setting('test.c6.room')::uuid,current_setting('test.c6.bin')::uuid) and name='C6 duplicate name'),2,'8 duplicate labels preserve separate exact identities');
select is((pg_temp.c6_counts()->>'volume')::bigint,(current_setting('test.c6.initial_counts')::jsonb->>'volume')::bigint,'9 creation changes no physical volume');
select is((pg_temp.c6_counts()->>'movements')::bigint,(current_setting('test.c6.initial_counts')::jsonb->>'movements')::bigint,'10 creation posts no stock movement');
select is((pg_temp.c6_run(current_setting('test.c6.create_command')::jsonb,current_setting('test.c6.create_key')::uuid)-'replayed'),(current_setting('test.c6.create_receipt')::jsonb-'replayed'),'11 exact replay returns full original receipt');
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.create_command')::jsonb||jsonb_build_object('name','changed'),current_setting('test.c6.create_key')::uuid)$$,'23505',null,'12 changed-body same-key conflict');
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.create_command')::jsonb||jsonb_build_object('placeId',gen_random_uuid(),'parentId',(current_setting('test.c6.fixture')::jsonb->>'foreignParentId')::uuid))$$,'23514',null,'13 foreign parent is not a place in selected venue');
select set_config('test.c6.move_command',jsonb_build_object('version',1,'kind','move','bottleId',(current_setting('test.c6.fixture')::jsonb->>'bottleId')::uuid,'lotId',(current_setting('test.c6.fixture')::jsonb->>'lotId')::uuid,'packageId',(current_setting('test.c6.fixture')::jsonb->>'packageId')::uuid,'wineId',(current_setting('test.c6.fixture')::jsonb->>'wineId')::uuid,'capturedCapacityMl',(current_setting('test.c6.fixture')::jsonb->>'capacityMl')::integer,'expectedVersion',(current_setting('test.c6.fixture')::jsonb->>'stateVersion')::bigint,'expectedRemainingMl',(current_setting('test.c6.fixture')::jsonb->>'capacityMl')::integer,'expectedStatus','sealed','expectedRetired',false,'sourcePlaceId',(current_setting('test.c6.fixture')::jsonb->>'sourceId')::uuid,'destinationPlaceId',(current_setting('test.c6.fixture')::jsonb->>'destinationId')::uuid,'reason','C6 reviewed exact placement','confirmsSameBottlePresent',true)::text,true);
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.move_command')::jsonb||jsonb_build_object('confirmsSameBottlePresent',false))$$,'22023',null,'14 same-bottle physical confirmation mandatory');
select lives_ok($$select set_config('test.c6.move_receipt',pg_temp.c6_run(current_setting('test.c6.move_command')::jsonb,current_setting('test.c6.move_key')::uuid)::text,true)$$,'15 exact sealed bottle move');
select is((pg_temp.c6_counts()->>'bottles')::bigint,(current_setting('test.c6.initial_counts')::jsonb->>'bottles')::bigint,'16 no materialization or lot move');
select is((pg_temp.c6_counts()->>'volume')::bigint,(current_setting('test.c6.initial_counts')::jsonb->>'volume')::bigint,'17 total physical volume conserved');
select is((pg_temp.c6_counts()->>'postings')::bigint-(current_setting('test.c6.initial_counts')::jsonb->>'postings')::bigint,2::bigint,'18 exact two conserved package postings');
select is((pg_temp.c6_counts()->>'events')::bigint-(current_setting('test.c6.initial_counts')::jsonb->>'events')::bigint,1::bigint,'19 exact one physical move event');
select is((pg_temp.c6_run(current_setting('test.c6.move_command')::jsonb,current_setting('test.c6.move_key')::uuid)-'replayed'),(current_setting('test.c6.move_receipt')::jsonb-'replayed'),'20 lost acknowledgement replays complete original move');
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.move_command')::jsonb)$$,'PT409',null,'21 stale source/version cannot supersede current movement');
set constraints all immediate;
set constraints all deferred;
reset role;
select is((select state_version from public.physical_bottles where id=(current_setting('test.c6.fixture')::jsonb->>'bottleId')::uuid),(current_setting('test.c6.fixture')::jsonb->>'stateVersion')::bigint+1,'22 version advances once despite replay');
-- Privileged graph regressions: complete valid parent facts, not ACL-only tests.
create function pg_temp.c6_forge_conversion() returns void language plpgsql as $$declare f jsonb:=current_setting('test.c6.fixture')::jsonb;begin
 insert into public.stock_conversions(movement_id,bottle_id,packages_opened,volume_per_package_ml,opened_volume_ml)
 select audit.movement_id,audit.bottle_id,1,(f->>'capacityMl')::integer,(f->>'capacityMl')::bigint from public.pilot_venue_sealed_moves audit join public.stock_operations operation on operation.id=audit.operation_id where operation.operation_key=current_setting('test.c6.move_key')::uuid and operation.owner_tenant_id=(f->>'tenantId')::uuid and operation.venue_id=(f->>'venueId')::uuid;
 if not found then raise exception 'C6_MOVE_CONVERSION_FIXTURE_MISSING';end if;
 set constraints all immediate;
end $$;
create function pg_temp.c6_forge_payload_envelope() returns void language plpgsql as $$
declare original_op public.stock_operations%rowtype;original_audit public.pilot_venue_place_creations%rowtype;new_op uuid:=gen_random_uuid();new_key uuid:=gen_random_uuid();new_place uuid:=gen_random_uuid();command_value jsonb;payload jsonb;result_value jsonb;begin
 select * into original_op from public.stock_operations operation where operation.operation_key=current_setting('test.c6.create_key')::uuid and operation.owner_tenant_id=(current_setting('test.c6.fixture')::jsonb->>'tenantId')::uuid and operation.venue_id=(current_setting('test.c6.fixture')::jsonb->>'venueId')::uuid;
 select * into original_audit from public.pilot_venue_place_creations audit where audit.operation_id=original_op.id;
 if original_audit.place_id is null then raise exception 'C6_PAYLOAD_FIXTURE_MISSING';end if;
 command_value:=(original_op.canonical_payload->4)||jsonb_build_object('placeId',new_place);
 payload:=stock_internal.command_payload(original_op.owner_tenant_id,original_op.venue_id,original_op.actor_id,command_value)||jsonb_build_array('extra');
 result_value:=original_op.result||jsonb_build_object('operationKey',new_key,'command',command_value,'place',(original_op.result->'place')||jsonb_build_object('placeId',new_place));
 insert into public.stock_operations select (jsonb_populate_record(null::public.stock_operations,to_jsonb(original_op)||jsonb_build_object('id',new_op,'operation_key',new_key,'canonical_payload',payload,'payload_sha256',pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8')),'result',result_value))).*;
 insert into public.custody_locations(id,tenant_id,venue_id,parent_location_id,kind,name) values(new_place,original_audit.owner_tenant_id,original_audit.venue_id,original_audit.parent_place_id,original_audit.kind,original_audit.name);
 insert into public.pilot_venue_place_creations select (jsonb_populate_record(null::public.pilot_venue_place_creations,to_jsonb(original_audit)||jsonb_build_object('place_id',new_place,'operation_id',new_op))).*;
 set constraints all immediate;
end $$;
revoke all on function pg_temp.c6_forge_conversion(),pg_temp.c6_forge_payload_envelope() from public,anon,authenticated,service_role;
select throws_ok($$select pg_temp.c6_forge_conversion()$$,'23514',null,'26 sealed move cannot acquire a package-opening conversion');
select throws_ok($$select pg_temp.c6_forge_payload_envelope()$$,'23514',null,'27 whole canonical envelope must remain replayable exactly');
savepoint c6_revoked;
update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=(current_setting('test.c6.fixture')::jsonb->>'actorId')::uuid where actor_id=(current_setting('test.c6.fixture')::jsonb->>'actorId')::uuid and tenant_id=(current_setting('test.c6.fixture')::jsonb->>'tenantId')::uuid and revoked_at is null;
set local role authenticated;
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.move_command')::jsonb,current_setting('test.c6.move_key')::uuid)$$,'42501',null,'23 fresh revocation denies committed replay');
rollback to savepoint c6_revoked;
savepoint c6_disabled;
update public.actors set disabled_at=clock_timestamp() where id=(current_setting('test.c6.fixture')::jsonb->>'actorId')::uuid;
set local role authenticated;
select throws_ok($$select pg_temp.c6_run(current_setting('test.c6.create_command')::jsonb,current_setting('test.c6.create_key')::uuid)$$,'42501',null,'24 disabled authenticated actor denied before replay');
rollback to savepoint c6_disabled;
select throws_ok($$update public.custody_locations set parent_location_id=current_setting('test.c6.bin')::uuid where id=current_setting('test.c6.room')::uuid$$,'23514',null,'25 canonical place identity cannot be reparented into cycle');
select * from finish();
rollback;
-- Root still executes actual Auth/PostgREST/HTTP/mobile/capability matrix and
-- controlled parallel schedules. This source fixture is not their evidence.
