-- 0184: stricter integrity checks for the two batch commands of 0178, and a way to settle a batch that never got its answer.
-- Neither command changes. New: one table of given-up operation keys, one guard on stock_operations and one function.
-- Set-up: counts must be numbers and 'created' a boolean, at most 1000 bottles, and a created lot must match the bottles it began with.
-- Move: every bottle has a movement of its own. Both checks run as their owner, like the other checks behind check_operation.
-- Known limits:
--  * A single set-up counts as earlier than a batch only by its wall-clock time. If the clock steps back between the two, a true
--    set-up record can be refused, or an untrue one can pass. Equal times count as later, which is allowed.
--  * A batch that made bottles but says 'created' false, or that reports too few bottles of a lot that was already set up, is not noticed.
--  * A move does not prove its expectedSourceCount, or that the oldest bottles were taken: the record keeps no picture of the source place.
--  * One move of 100 bottles still runs its check about 400 times, once for each deferred row (0153, 0154).

-- Both lookups below ask who else set up a lot. These two indexes answer them without reading all operations of the business.
create index stock_operations_batch_setup_lots_idx on public.stock_operations using gin ((result->'lots') jsonb_path_ops)
 where kind='physical_materialize_batch';
create index stock_operations_single_setup_lot_idx on public.stock_operations(owner_tenant_id,(result->>'lotId'),committed_at)
 where kind='physical_materialize';
create or replace function stock_internal.check_setup_batch(o public.stock_operations) returns void language plpgsql security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;begin
 perform stock_internal.setup_batch_command(c);
 if o.venue_id is null or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 then raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
 if jsonb_typeof(o.result->'lots') is distinct from 'array' then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 -- Types come first: a null or a text would turn the comparisons below into null, and null refuses nothing.
 if exists(select 1 from jsonb_array_elements(o.result->'lots') item where jsonb_typeof(item->'bottleCount') is distinct from 'number'
 or jsonb_typeof(item->'created') is distinct from 'boolean') or jsonb_typeof(o.result->'createdBottles') is distinct from 'number'
 then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 if (o.result->>'createdBottles')::integer not between 0 and 1000 then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 if c->'lotIds' is distinct from (select jsonb_agg(item.value->'lotId' order by item.position) from jsonb_array_elements(o.result->'lots') with ordinality item(value,position))
 or exists(select 1 from jsonb_array_elements(o.result->'lots') item where item is distinct from
 jsonb_build_object('lotId',item->'lotId','bottleCount',(item->>'bottleCount')::integer,'created',(item->>'created')::boolean)
 or (item->>'bottleCount')::integer<1 or (item->>'bottleCount')::integer>(select count(*) from public.physical_bottles b
 where b.lot_id=(item->>'lotId')::uuid and b.owner_tenant_id=o.owner_tenant_id and b.venue_id=o.venue_id))
 or o.result is distinct from jsonb_build_object('version',1,'kind',o.kind,'operationKey',o.operation_key,'actorId',o.actor_id,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'command',c,'lots',o.result->'lots','createdBottles',(select coalesce(sum((item->>'bottleCount')::integer) filter(where (item->>'created')::boolean),0)
 from jsonb_array_elements(o.result->'lots') item),'replayed',false)
 then raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 if o.result->'lots' @> '[{"created":true}]'::jsonb then
 -- A lot that this batch created had exactly these bottles. Retired bottles count, and bottles that a later sealed count found do not:
 -- such a count inserts one new bottle for each one it finds (0156).
 if exists(select 1 from jsonb_array_elements(o.result->'lots') item where item->'created'='true'::jsonb and (item->>'bottleCount')::bigint is distinct from
 (select count(*) from public.physical_bottles b where b.lot_id=(item->>'lotId')::uuid and b.owner_tenant_id=o.owner_tenant_id and b.venue_id=o.venue_id)
 -(select coalesce(sum(greatest((e.after_state->>'packageCount')::bigint-(e.before_state->>'packageCount')::bigint,0)),0)
 from public.physical_stock_events e where e.lot_id=(item->>'lotId')::uuid and e.owner_tenant_id=o.owner_tenant_id and e.venue_id=o.venue_id
 and e.event_kind='sealed_count'))
 -- It also had exactly the packages that were received. Before a lot is set up only its receipt can add sealed stock (0153), and a
 -- correction reverses that receipt with a movement of kind 'reverse', which closes the lot. The first posting never changes.
 or exists(select 1 from jsonb_array_elements(o.result->'lots') item where item->'created'='true'::jsonb and (item->>'bottleCount')::numeric is distinct from
 (select sum(p.quantity_delta) from public.stock_postings p join public.stock_movements m on m.id=p.movement_id and m.kind='receive'
 join public.stock_accounts a on a.id=p.account_id and a.kind='available_sealed' where p.lot_id=(item->>'lotId')::uuid
 and p.owner_tenant_id=o.owner_tenant_id and m.venue_id=o.venue_id and p.unit_kind='package' and p.quantity_delta>0))
 then raise exception using errcode='23514',message='PHYSICAL_SETUP_ORIGIN';end if;
 -- A lot is created once: no other batch says so, and no single set-up came before. A later single set-up adds no bottle and is allowed.
 if exists(select 1 from jsonb_array_elements(o.result->'lots') item where item->'created'='true'::jsonb and (
 exists(select 1 from public.stock_operations other where other.kind='physical_materialize_batch' and other.owner_tenant_id=o.owner_tenant_id and other.id<>o.id
 and other.result->'lots' @> jsonb_build_array(jsonb_build_object('lotId',item->'lotId','created',true)))
 or exists(select 1 from public.stock_operations single where single.kind='physical_materialize' and single.owner_tenant_id=o.owner_tenant_id
 and single.result->>'lotId'=item->>'lotId' and single.committed_at<o.committed_at)))
 then raise exception using errcode='23514',message='PHYSICAL_SETUP_ORIGIN';end if;
 end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';
end $$;
create or replace function stock_internal.check_batch_move(o public.stock_operations) returns void language plpgsql security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;moved jsonb;wanted integer;bound integer;ordinals integer;bottles integer;movements integer;begin
 perform stock_internal.batch_move_command(c);wanted:=(c->>'quantity')::integer;
 if o.venue_id is null or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)
 or exists(select 1 from public.stock_conversions conversion join public.stock_movements movement on movement.id=conversion.movement_id where movement.operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>wanted
 or (select count(*) from public.stock_movements where operation_id=o.id)<>wanted
 or (select count(*) from public.stock_postings posting join public.stock_movements movement on movement.id=posting.movement_id where movement.operation_id=o.id)<>wanted*2
 then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_EFFECT';end if;
 -- Each event with its own bottle, lot, movement, receipt and pair of postings. All of them must bind.
 select count(*),count(distinct e.entry_ordinal),count(distinct e.bottle_id),count(distinct e.movement_id),
 jsonb_agg(jsonb_build_object('bottleId',e.bottle_id,'lotId',e.lot_id,'eventId',e.id,'movementId',e.movement_id) order by e.entry_ordinal)
 into bound,ordinals,bottles,movements,moved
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
 -- A null version would equal itself in both comparisons.
 and case when jsonb_typeof(e.before_state->'stateVersion')='number' then (e.before_state->>'stateVersion')::numeric>=0 else false end
 and e.after_state=e.before_state||jsonb_build_object('stateVersion',(e.before_state->>'stateVersion')::bigint+1,'custodyLocationId',c->'destinationPlaceId')
 and (select count(*) from public.stock_postings p join public.stock_accounts a on a.id=p.account_id where p.movement_id=m.id and p.owner_tenant_id=o.owner_tenant_id
 and p.lot_id=e.lot_id and p.unit_kind='package' and a.owner_tenant_id=o.owner_tenant_id and a.kind='available_sealed' and a.unit_kind='package'
 and (p.posting_ordinal=1 and p.quantity_delta=-1 and a.custody_location_id=(c->>'sourcePlaceId')::uuid
 or p.posting_ordinal=2 and p.quantity_delta=1 and a.custody_location_id=(c->>'destinationPlaceId')::uuid))=2;
 if bound<>wanted or ordinals<>wanted or bottles<>wanted or movements<>wanted then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_BINDING';end if;
 if o.result is distinct from jsonb_build_object('version',1,'kind',o.kind,'operationKey',o.operation_key,'actorId',o.actor_id,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'command',c,'movedCount',wanted,'moved',moved,'replayed',false) then raise exception using errcode='23514',message='VENUE_BATCH_MOVE_RECEIPT';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='VENUE_BATCH_MOVE_BINDING';
end $$;

revoke all on function stock_internal.check_setup_batch(public.stock_operations),stock_internal.check_batch_move(public.stock_operations)
 from public,anon,authenticated,service_role;

-- Batch rows that exist already must pass. A bad one stops this migration here instead of blocking a later pour or count.
-- Lots that two batches both say they created are found once, for all rows together.
do $$begin
 if exists(select 1 from public.stock_operations o cross join lateral jsonb_array_elements(case when jsonb_typeof(o.result->'lots')='array'
 then o.result->'lots' else '[]'::jsonb end) item where o.kind='physical_materialize_batch' and item->'created'='true'::jsonb
 group by o.owner_tenant_id,item->>'lotId' having count(*)>1) then
 raise exception using errcode='23514',message='PHYSICAL_SETUP_ORIGIN';end if;
end $$;
do $$declare o public.stock_operations%rowtype;begin
 for o in select * from public.stock_operations where kind in ('physical_materialize_batch','venue_sealed_batch_move') order by committed_at,id loop
 if o.kind='physical_materialize_batch' then perform stock_internal.check_setup_batch(o);else perform stock_internal.check_batch_move(o);end if;
 end loop;
end $$;

-- A request can still arrive after its sender stopped waiting. Settling its key ends that doubt: either the batch happened and
-- its receipt comes back, or the key is given up and the batch can never run. One row for each given-up key; rows never change.
create table public.pilot_given_up_keys (
 owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
 venue_id uuid not null,
 operation_key uuid not null,
 actor_id uuid not null references public.actors(id) on delete restrict,
 canonical_payload jsonb not null,
 given_up_at timestamptz not null,
 primary key(owner_tenant_id,venue_id,operation_key,actor_id),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict
);
create index pilot_given_up_keys_actor_idx on public.pilot_given_up_keys(actor_id);
create index pilot_given_up_keys_venue_idx on public.pilot_given_up_keys(venue_id,owner_tenant_id);
create trigger pilot_given_up_keys_immutable before update or delete on public.pilot_given_up_keys for each row execute function stock_internal.immutable_history();
alter table public.pilot_given_up_keys enable row level security;
revoke all on public.pilot_given_up_keys from public,anon,authenticated,service_role;

-- Both batch commands insert their operation while they hold the tenant lock, and settling holds the same lock. So a batch either
-- commits before its key is settled, or finds the key given up here. A replay is answered before any insert and never comes here.
-- A key is only given up for the person who sent it: nobody can stop the batch of someone else.
create function stock_internal.guard_given_up_key() returns trigger language plpgsql security definer set search_path='' as $$begin
 if exists(select 1 from public.pilot_given_up_keys given where given.owner_tenant_id=new.owner_tenant_id and given.venue_id=new.venue_id
 and given.operation_key=new.operation_key and given.actor_id=new.actor_id) then
 raise exception using errcode='23514',message='STOCK_OPERATION_GIVEN_UP';end if;
 return new;
end $$;
-- Only the two batch kinds. Every other stock command stays as it is.
create trigger stock_given_up_key before insert on public.stock_operations for each row
 when (new.kind in ('physical_materialize_batch','venue_sealed_batch_move')) execute function stock_internal.guard_given_up_key();

-- The answer is the stored receipt, or an object of kind 'stock_key_given_up'. It needs no stock permission, because the sender may have
-- lost it since. It does need an active grant that covers this venue. A person whose access was revoked learns nothing here.
-- Locks as in lock_setup_scope (0178) and lock_venue_place_scope (0167): membership gate, actor, grant, tenant, venue. A grant that
-- changes at the same moment answers 40001 and the caller tries again. An archived business or venue can still be settled.
create function public.pilot_settle_batch(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor_ref uuid;payload jsonb;result_value jsonb;stored jsonb;given public.pilot_given_up_keys%rowtype;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_tenant_id is null or p_venue_id is null
 or current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 if p_operation_key is null then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->'kind' is not distinct from '"batch_move"'::jsonb then perform stock_internal.batch_move_command(p_command);
 else perform stock_internal.setup_batch_command(p_command);end if;
 perform scope_internal.grant_membership_gate(false);
 select a.id into actor_ref from public.actors a where a.id=scope_internal.current_actor_id() and a.auth_user_id=auth.uid() and a.disabled_at is null for share;
 if actor_ref is null then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform 1 from public.scope_grants sg where sg.actor_id=actor_ref and sg.tenant_id=p_tenant_id and sg.tenant_kind='business' and sg.revoked_at is null
 and (sg.scope_kind='business_all' or sg.scope_kind='venue' and sg.venue_id=p_venue_id) order by sg.id limit 1 for no key update;
 if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform 1 from public.tenants tenant where tenant.id=p_tenant_id and tenant.kind='business' for no key update;
 if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform 1 from public.venues venue where venue.id=p_venue_id and venue.business_id=p_tenant_id for no key update;
 if not found or scope_internal.current_actor_id() is distinct from actor_ref then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 -- From here no batch of this business can commit. The payload names the actor, so the receipt of someone else is a conflict.
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,actor_ref,p_command);
 result_value:=jsonb_build_object('version',1,'kind','stock_key_given_up','operationKey',p_operation_key,'actorId',actor_ref,
 'tenantId',p_tenant_id,'venueId',p_venue_id,'command',p_command,'replayed',false);
 -- The caller's own given-up key comes first. Someone else may have used the same key since, and that must not change this answer.
 select * into given from public.pilot_given_up_keys where owner_tenant_id=p_tenant_id and venue_id=p_venue_id
 and operation_key=p_operation_key and actor_id=actor_ref;
 if found then
 if given.canonical_payload<>payload then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
 return result_value||jsonb_build_object('replayed',true);end if;
 stored:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if stored is not null then return stored;end if;
 insert into public.pilot_given_up_keys values(p_tenant_id,p_venue_id,p_operation_key,actor_ref,payload,clock_timestamp());
 return result_value;
end $$;
revoke all on function stock_internal.guard_given_up_key(),public.pilot_settle_batch(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_settle_batch(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
