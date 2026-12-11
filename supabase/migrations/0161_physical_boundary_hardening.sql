-- Forward hardening after actual disposable-target proof; prior executors stay intact.
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='undo' and reverses_movement_id is not null));
create unique index physical_events_bottle_version_key on public.physical_stock_events(bottle_id,((after_state->>'stateVersion')::bigint)) where bottle_id is not null;
create function stock_internal.assert_physical_event_chain() returns trigger language plpgsql security definer set search_path='' as $$
declare m public.stock_movements%rowtype;previous public.physical_stock_events%rowtype;b public.physical_bottles%rowtype;version_before bigint;
begin
 select * into m from public.stock_movements where id=new.movement_id;
 if not found or m.operation_id is distinct from new.operation_id or m.kind is distinct from (case when new.event_kind='sealed_count' then 'count' else new.event_kind end)
 then raise exception using errcode='23514',message='PHYSICAL_MOVEMENT_BINDING';end if;
 if new.event_kind='undo' and m.reverses_movement_id is distinct from (select movement_id from public.physical_stock_events where id=new.reverses_event_id)
 then raise exception using errcode='23514',message='PHYSICAL_MOVEMENT_BINDING';end if;
 if new.bottle_id is not null then
 select * into b from public.physical_bottles where id=new.bottle_id and owner_tenant_id=new.owner_tenant_id;
 if not found or b.lot_id is distinct from new.lot_id or b.venue_id is distinct from new.venue_id
 or jsonb_typeof(new.before_state->'stateVersion') is distinct from 'number' or jsonb_typeof(new.after_state->'stateVersion') is distinct from 'number'
 then raise exception using errcode='23514',message='PHYSICAL_EVENT_CHAIN';end if;
 version_before:=(new.before_state->>'stateVersion')::bigint;
 if (new.after_state->>'stateVersion')::bigint<>version_before+1 or version_before<0
 or (new.after_state ? 'custodyLocationId' and new.after_state->>'custodyLocationId' is distinct from new.custody_location_id::text)
 then raise exception using errcode='23514',message='PHYSICAL_EVENT_CHAIN';end if;
 select * into previous from public.physical_stock_events where bottle_id=new.bottle_id order by (after_state->>'stateVersion')::bigint desc limit 1;
 if found then
 if new.before_state-'custodyLocationId' is distinct from previous.after_state-'custodyLocationId'
 or (new.event_kind='move' and new.before_state->>'custodyLocationId' is distinct from previous.custody_location_id::text)
 or (new.event_kind<>'move' and new.custody_location_id is distinct from previous.custody_location_id)
 then raise exception using errcode='23514',message='PHYSICAL_EVENT_CHAIN';end if;
 elsif new.before_state-'custodyLocationId' is distinct from ((stock_internal.bottle_state(b)||jsonb_build_object('stateVersion',0,'status','sealed','remainingMl',b.captured_capacity_ml))-'custodyLocationId')
 or (new.event_kind<>'move' and new.custody_location_id is distinct from b.custody_location_id)
 then raise exception using errcode='23514',message='PHYSICAL_EVENT_CHAIN';end if;
 end if;return new;
end $$;
create trigger physical_events_chain before insert on public.physical_stock_events for each row execute function stock_internal.assert_physical_event_chain();

-- Public count protocol is numeric version1/2 only, including direct RPC callers.
alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_0156;
revoke all on function stock_internal.pilot_commit_count_0156(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$begin
 perform stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'count');
 if jsonb_typeof(p_command) is distinct from 'object' or p_command->>'version' is null or p_command->>'version' not in ('1','2')
 or jsonb_typeof(p_command->'version') is distinct from 'number' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if jsonb_typeof(p_command->'entries') is distinct from 'array' or (p_command->>'version'='2' and jsonb_typeof(p_command->'sealedEntries') is distinct from 'array') then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if exists(select 1 from unnest(array['actorId','tenantId','operationKey','sessionId']) k where jsonb_typeof(p_command->k) is distinct from 'string' or p_command->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 or (p_venue_id is not null and (jsonb_typeof(p_command->'venueId') is distinct from 'string' or p_command->>'venueId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
 or exists(select 1 from jsonb_array_elements(p_command->'entries') x cross join unnest(array['bottleId','lotId','wineId']) k where jsonb_typeof(x->k) is distinct from 'string' or x->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->>'version'='2' and exists(select 1 from jsonb_array_elements(p_command->'sealedEntries') x cross join unnest(array['lotId','custodyLocationId']) k where jsonb_typeof(x->k) is distinct from 'string' or x->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 return stock_internal.pilot_commit_count_0156(p_tenant_id,p_venue_id,p_operation_key,p_command);
end $$;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;

alter function stock_internal.check_operation(uuid) rename to check_physical_0159;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;c jsonb;entry jsonb;snap jsonb;expected jsonb;selected_session_id uuid;
begin
 select * into o from public.stock_operations where id=p_id;if not found then perform stock_internal.check_physical_0159(p_id);return;end if;c:=o.canonical_payload->4;
 if o.kind='physical_count' then
 if jsonb_typeof(c->'version') is distinct from 'number' or c->>'version' is null or c->>'version' not in ('1','2')
 or jsonb_typeof(c->'entries') is distinct from 'array' or jsonb_typeof(o.result->'entries') is distinct from 'array'
 or (c->>'version'='2' and (jsonb_typeof(c->'sealedEntries') is distinct from 'array' or jsonb_typeof(o.result->'sealedEntries') is distinct from 'array'))
 then raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;
 if jsonb_array_length(o.result->'entries')<>jsonb_array_length(c->'entries')
 or (c->>'version'='2' and jsonb_array_length(o.result->'sealedEntries')<>jsonb_array_length(c->'sealedEntries'))
 or (select count(distinct (x->>'bottleId')::uuid) from jsonb_array_elements(c->'entries') x)<>jsonb_array_length(c->'entries')
 or (select count(distinct ((x->>'lotId')::uuid,(x->>'custodyLocationId')::uuid)) from jsonb_array_elements(coalesce(c->'sealedEntries','[]')) x)<>jsonb_array_length(coalesce(c->'sealedEntries','[]'))
 then raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;
 selected_session_id:=(c->>'sessionId')::uuid;
 for entry in select x from jsonb_array_elements(c->'entries') x loop
 select s.snapshot into snap from public.pilot_count_bottle_snapshots s where s.session_id=selected_session_id and s.bottle_id=(entry->>'bottleId')::uuid;
 if snap is null or entry->'expectedVersion' is distinct from snap->'stateVersion' or entry->'expectedRemainingMl' is distinct from snap->'remainingMl'
 or entry->'expectedStatus' is distinct from snap->'status' or entry->'lotId' is distinct from snap->'lotId'
 or entry->'wineId' is distinct from snap->'wineId' or entry->'capturedCapacityMl' is distinct from snap->'capturedCapacityMl'
 then raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;end loop;
 for entry in select x from jsonb_array_elements(coalesce(c->'sealedEntries','[]')) x loop
 select s.snapshot into snap from public.pilot_count_lot_snapshots s where s.session_id=selected_session_id and s.lot_id=(entry->>'lotId')::uuid and s.custody_location_id=(entry->>'custodyLocationId')::uuid;
 if snap is null or entry->'expectedPackages' is distinct from snap->'packageCount' or entry->'expectedPostingVersion' is distinct from snap->'postingVersion'
 then raise exception using errcode='23514',message='PHYSICAL_COUNT_BINDING';end if;end loop;
 expected:=jsonb_build_object('version',c->'version','kind','physical_count','actorId',o.actor_id,'tenantId',o.owner_tenant_id,'venueId',o.venue_id,
 'operationKey',o.operation_key,'sessionId',selected_session_id,'canonicalPayload',stock_internal.count_canonical(c),'entries',o.result->'entries','replayed',false);
 if c->>'version'='2' then expected:=expected||jsonb_build_object('sealedEntries',o.result->'sealedEntries');end if;
 if o.result is distinct from expected then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 elsif o.kind in ('collection_identity','collection_location','collection_photo','count_session','physical_materialize') then
 if exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 then raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
 end if;
 perform stock_internal.check_physical_0159(p_id);
end $$;
-- Normalize malformed owner assertions before unchanged original executors.
alter function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_pos(uuid,uuid,uuid,jsonb) rename to pilot_commit_pos_0158;
revoke all on function stock_internal.pilot_commit_pos_0158(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_pos(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$declare occurred timestamptz;begin
 perform stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');
 if jsonb_typeof(p_command) is distinct from 'object' or jsonb_typeof(p_command->'version') is distinct from 'number' or p_command->>'version' is distinct from '1' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->>'kind'='link' then
 if exists(select 1 from unnest(array['observationId','physicalEventId']) k where jsonb_typeof(p_command->k) is distinct from 'string' or p_command->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 -- Authority is locked before this check. Preserve old-key hash-bound replay after a later undo.
 if not exists(select 1 from public.stock_operations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and operation_key=p_operation_key)
 and exists(select 1 from public.physical_stock_events where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and event_kind='undo' and reverses_event_id=(p_command->>'physicalEventId')::uuid)
 then raise exception using errcode='22023',message='POS_MATCH_UNAVAILABLE';end if;
 end if;
 if p_command->>'kind'='observe' then
 if jsonb_typeof(p_command->'occurredAt') is distinct from 'string' or p_command->>'occurredAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
 or coalesce(p_command->>'sourceSystem','') not in ('manual_pos','synthetic_toast')
 or coalesce(p_command->>'provenance','') not in ('manual','synthetic') or coalesce(p_command->>'financialStatus','') not in ('sale','void','refund')
 or jsonb_typeof(p_command->'sourceEventId') is distinct from 'string' or char_length(p_command->>'sourceEventId') not between 1 and 200
 or jsonb_typeof(p_command->'sourceRevision') is distinct from 'string' or char_length(p_command->>'sourceRevision') not between 1 and 100
 or jsonb_typeof(p_command->'sourceRef') is distinct from 'string' or char_length(p_command->>'sourceRef') not between 1 and 200
 then raise exception using errcode='22023',message='POS_OBSERVATION_INVALID';end if;
 begin occurred:=(p_command->>'occurredAt')::timestamptz;
 exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then raise exception using errcode='22023',message='POS_OBSERVATION_INVALID';end;
 if not isfinite(occurred) or occurred>clock_timestamp() then raise exception using errcode='22023',message='POS_OBSERVATION_INVALID';end if;
 end if;
 return stock_internal.pilot_commit_pos_0158(p_tenant_id,p_venue_id,p_operation_key,p_command);
end $$;
revoke all on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) to authenticated;

alter function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_collection(uuid,uuid,uuid,jsonb) rename to pilot_commit_collection_0157;
revoke all on function stock_internal.pilot_commit_collection_0157(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_collection(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$declare captured timestamptz;begin
 perform stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'collection');
 if jsonb_typeof(p_command) is distinct from 'object' or jsonb_typeof(p_command->'version') is distinct from 'number' or p_command->>'version' is distinct from '1' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if (p_command->>'kind'='identity' and coalesce(p_command->>'vintageKind','') not in ('unknown','non_vintage','year'))
 or (p_command->>'kind'='location' and coalesce(p_command->>'locationKind','') not in ('personal_cellar','room','bin'))
 then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->>'kind'='photo' then
 if jsonb_typeof(p_command->'objectPath') is distinct from 'string' or jsonb_typeof(p_command->'mimeType') is distinct from 'string' or jsonb_typeof(p_command->'capturedAt') is distinct from 'string' or p_command->>'capturedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
 or jsonb_typeof(p_command->'sha256') is distinct from 'string' or p_command->>'sha256' !~ '^[0-9a-f]{64}$'
 or coalesce(p_command->>'semantics','') not in ('exact_bottle','label','representative')
 or not ((p_command->>'objectPath' like '%.png' and p_command->>'mimeType'='image/png')
 or (p_command->>'objectPath' like '%.jpg' and p_command->>'mimeType'='image/jpeg')
 or (p_command->>'objectPath' like '%.webp' and p_command->>'mimeType'='image/webp'))
 then raise exception using errcode='22023',message='COLLECTION_PHOTO_UNAVAILABLE';end if;
 begin captured:=(p_command->>'capturedAt')::timestamptz;
 exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then raise exception using errcode='22023',message='COLLECTION_PHOTO_UNAVAILABLE';end;
 if not isfinite(captured) or captured>clock_timestamp() then raise exception using errcode='22023',message='COLLECTION_PHOTO_UNAVAILABLE';end if;
 end if;
 return stock_internal.pilot_commit_collection_0157(p_tenant_id,p_venue_id,p_operation_key,p_command);
end $$;
revoke all on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) to authenticated;

revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
comment on column public.physical_stock_events.entry_ordinal is 'Operation-global event ordinal. Count receipt entries and sealedEntries use separate array-local ordinals; eventId is their stable join key.';
comment on column public.collection_photos.sha256 is 'Owner-supplied digest assertion; pilot server verifies actual uploaded and read-back bytes before metadata RPC.';
