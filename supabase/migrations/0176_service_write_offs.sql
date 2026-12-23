-- 0176: one-step write-off of a bottle, one-step sale of a whole sealed bottle, their undo, and comps on pours.
-- A write-off is its own event and movement kind. A whole-bottle sale is recorded as an ordinary pour of the full
-- capacity, so POS matching (0158) and reconciliation read it unchanged; only its operation kind is new.
-- A comp annotates a pour and never moves stock.
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp'));
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in
 ('receive','reverse','open','pour','waste','close','undo','count','move','write_off'));
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='write_off' and reverses_movement_id is null and reason_code is not null
  and reason_code in ('broken','corked','spoiled','spilled','other'))
 or (kind='undo' and reverses_movement_id is not null));
alter table public.physical_stock_events drop constraint physical_stock_events_event_kind_check;
alter table public.physical_stock_events add constraint physical_stock_events_event_kind_check check(event_kind in
 ('open','pour','waste','close','undo','count','move','sealed_count','write_off'));

-- One comp per pour. An undone pour keeps its row (history is immutable); every reader ignores it.
create table public.pilot_pour_comps (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,operation_id uuid not null unique,
 pour_event_id uuid not null unique references public.physical_stock_events(id) on delete restrict,
 reason_code text not null check(reason_code in ('guest','staff','tasting','other')),
 note text check(note is null or (char_length(btrim(note))>0 and char_length(note)<=500)),
 recorded_at timestamptz not null,
 check(reason_code<>'other' or note is not null),
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict
);
create index pilot_pour_comps_operation_idx on public.pilot_pour_comps(operation_id,owner_tenant_id);
create index pilot_pour_comps_scope_idx on public.pilot_pour_comps(owner_tenant_id,venue_id,recorded_at,id);
create index pilot_pour_comps_venue_idx on public.pilot_pour_comps(venue_id,owner_tenant_id);
create trigger pilot_pour_comps_immutable before update or delete on public.pilot_pour_comps
 for each row execute function stock_internal.immutable_history();
alter table public.pilot_pour_comps enable row level security;
create policy pilot_pour_comps_read on public.pilot_pour_comps for select to authenticated
 using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pour_comps from public,anon,authenticated,service_role;
grant select on public.pilot_pour_comps to authenticated;

-- A comped pour was not sold: a sale linked to it would explain the same wine twice.
create function stock_internal.refuse_comped_pour_link() returns trigger language plpgsql security definer set search_path='' as $$begin
 if exists(select 1 from public.pilot_pour_comps where pour_event_id=new.physical_event_id) then
 raise exception using errcode='22023',message='POS_MATCH_UNAVAILABLE';end if;
 return new;end $$;
create trigger pilot_pos_links_not_comped before insert on public.pilot_pos_links
 for each row execute function stock_internal.refuse_comped_pour_link();

-- The keys of each command, in the order the receipt repeats them.
create function stock_internal.disposal_fields(p_kind text) returns text[] language sql immutable set search_path='' as $$
 select array['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl',
 'expectedVersion','expectedRemainingMl','expectedStatus','kind']||case p_kind when 'write_off' then array['reason','note']
 when 'undo' then array['reversalOfOperationKey','restoreMl','restoreStatus','confirmsSameBottlePresent'] else array[]::text[] end $$;
create function stock_internal.pour_comp_fields() returns text[] language sql immutable set search_path='' as $$
 select array['version','operationKey','actorId','tenantId','venueId','bottleId','pourEventId','amountMl','kind','reason','note'] $$;
create function stock_internal.reason_note_valid(p_command jsonb,p_reasons text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p_command->'reason')='string' and p_command->>'reason'=any(p_reasons)
 and ((jsonb_typeof(p_command->'note')='null' and p_command->>'reason'<>'other')
 or (jsonb_typeof(p_command->'note')='string' and char_length(btrim(p_command->>'note'))>0 and char_length(p_command->>'note')<=500)),false) $$;
-- Shared shape checks: exact keys, version 1, canonical ids and whole numbers, and the caller's own scope and key.
create function stock_internal.assert_disposal_shape(p_command jsonb,p_fields text[],p_ids text[],p_numbers text[],
 p_tenant uuid,p_venue uuid,p_key uuid,p_actor uuid) returns void language plpgsql immutable set search_path='' as $$begin
 if p_venue is null or p_key is null or jsonb_typeof(p_command) is distinct from 'object' then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->'version' is distinct from '1'::jsonb
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(p_fields)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(p_fields))
 or exists(select 1 from unnest(array['operationKey','actorId','tenantId','venueId']||p_ids) k
 where jsonb_typeof(p_command->k) is distinct from 'string'
 or p_command->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 or exists(select 1 from unnest(p_numbers) k where jsonb_typeof(p_command->k) is distinct from 'number'
 or p_command->>k !~ '^(0|[1-9][0-9]*)$')
 or p_command->>'operationKey' is distinct from p_key::text or p_command->>'actorId' is distinct from p_actor::text
 or p_command->>'tenantId' is distinct from p_tenant::text or p_command->>'venueId' is distinct from p_venue::text then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
end $$;

create function public.pilot_commit_write_off(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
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
 or exists(select 1 from public.physical_stock_events where reverses_event_id=original.id) then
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

create function public.pilot_commit_pour_comp(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;e public.physical_stock_events%rowtype;payload jsonb;result_value jsonb;
 comp_id uuid:=gen_random_uuid();new_operation uuid:=gen_random_uuid();at_time timestamptz;
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'service');at_time:=clock_timestamp();
 perform stock_internal.assert_disposal_shape(p_command,stock_internal.pour_comp_fields(),array['bottleId','pourEventId'],array['amountMl'],
 p_tenant_id,p_venue_id,p_operation_key,g.actor_id);
 if p_command->'kind' is distinct from '"comp"'::jsonb
 or not stock_internal.reason_note_valid(p_command,array['guest','staff','tasting','other']) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then return result_value;end if;
 -- The undo commands and the POS link take the same tenant and event locks, so a comp can never race them.
 select * into e from public.physical_stock_events where id=(p_command->>'pourEventId')::uuid
 and owner_tenant_id=p_tenant_id and venue_id=p_venue_id for update;
 if not found or e.event_kind<>'pour' or e.bottle_id is distinct from (p_command->>'bottleId')::uuid
 or (e.before_state->>'remainingMl')::bigint-(e.after_state->>'remainingMl')::bigint<>(p_command->>'amountMl')::bigint then
 raise exception using errcode='22023',message='POUR_COMP_UNAVAILABLE';end if;
 if exists(select 1 from public.physical_stock_events where reverses_event_id=e.id) then
 raise exception using errcode='22023',message='POUR_COMP_UNDONE';end if;
 if exists(select 1 from public.pilot_pour_comps where pour_event_id=e.id) then
 raise exception using errcode='22023',message='POUR_COMP_EXISTS';end if;
 if exists(select 1 from public.pilot_pos_links where physical_event_id=e.id) then
 raise exception using errcode='22023',message='POUR_COMP_LINKED';end if;
 result_value:=jsonb_build_object('version',1,'kind','pour_comp','actorId',g.actor_id,'tenantId',p_tenant_id,'venueId',p_venue_id,
 'operationKey',p_operation_key,'canonicalPayload',stock_internal.compact_fields(p_command,stock_internal.pour_comp_fields()),
 'compId',comp_id,'pourEventId',e.id,'stockEffect','none','replayed',false);
 perform stock_internal.save_physical_operation(new_operation,p_tenant_id,p_venue_id,p_operation_key,g,'pour_comp',payload,result_value,at_time);
 insert into public.pilot_pour_comps(id,owner_tenant_id,venue_id,operation_id,pour_event_id,reason_code,note,recorded_at)
 values(comp_id,p_tenant_id,p_venue_id,new_operation,e.id,p_command->>'reason',p_command->>'note',at_time);
 perform stock_internal.check_operation(new_operation);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;

-- Integrity. Every deferred ledger check reaches these through check_operation.
create function stock_internal.check_bottle_disposal(o public.stock_operations) returns void language plpgsql security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;command_kind text;e public.physical_stock_events%rowtype;m public.stock_movements%rowtype;
 original public.physical_stock_events%rowtype;expected jsonb;amount bigint;destination text;
begin
 command_kind:=c->>'kind';
 if command_kind is null or command_kind not in ('write_off','sell_bottle','undo')
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>1
 or (select count(*) from public.stock_movements where operation_id=o.id)<>1
 or exists(select 1 from public.pilot_pour_comps where operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_OPERATION_INCOMPLETE';end if;
 perform stock_internal.assert_disposal_shape(c,stock_internal.disposal_fields(command_kind),array['bottleId','lotId','wineId'],
 array['capturedCapacityMl','expectedVersion','expectedRemainingMl'],o.owner_tenant_id,o.venue_id,o.operation_key,o.actor_id);
 select * into e from public.physical_stock_events where operation_id=o.id;
 select * into m from public.stock_movements where id=e.movement_id;
 if m.operation_id is distinct from o.id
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
create function stock_internal.check_pour_comp(o public.stock_operations) returns void language plpgsql security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;r public.pilot_pour_comps%rowtype;e public.physical_stock_events%rowtype;
begin
 if exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
 perform stock_internal.assert_disposal_shape(c,stock_internal.pour_comp_fields(),array['bottleId','pourEventId'],array['amountMl'],
 o.owner_tenant_id,o.venue_id,o.operation_key,o.actor_id);
 select * into r from public.pilot_pour_comps where operation_id=o.id;
 select * into e from public.physical_stock_events where id=r.pour_event_id;
 if r.id is null or r.owner_tenant_id is distinct from o.owner_tenant_id or r.venue_id is distinct from o.venue_id
 or r.recorded_at is distinct from o.committed_at or r.pour_event_id::text is distinct from c->>'pourEventId'
 or r.reason_code is distinct from c->>'reason' or r.note is distinct from c->>'note' or c->'kind' is distinct from '"comp"'::jsonb
 or not stock_internal.reason_note_valid(c,array['guest','staff','tasting','other'])
 or e.id is null or e.event_kind<>'pour' or e.owner_tenant_id<>r.owner_tenant_id or e.venue_id is distinct from r.venue_id
 or e.bottle_id::text is distinct from c->>'bottleId'
 or (e.before_state->>'remainingMl')::bigint-(e.after_state->>'remainingMl')::bigint<>(c->>'amountMl')::bigint
 or exists(select 1 from public.pilot_pos_links where physical_event_id=e.id)
 or o.result is distinct from jsonb_build_object('version',1,'kind','pour_comp','actorId',o.actor_id,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'operationKey',o.operation_key,'canonicalPayload',stock_internal.compact_fields(c,stock_internal.pour_comp_fields()),
 'compId',r.id,'pourEventId',e.id,'stockEffect','none','replayed',false) then
 raise exception using errcode='23514',message='POUR_COMP_BINDING';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='POUR_COMP_BINDING';
end $$;
alter function stock_internal.check_operation(uuid) rename to check_operation_before_write_offs;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_write_offs(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind='bottle_disposal' then perform stock_internal.check_bottle_disposal(o);
 elsif o.kind='pour_comp' then perform stock_internal.check_pour_comp(o);
 -- The new event, movement and comp rows belong to their own operation kinds only.
 elsif exists(select 1 from public.physical_stock_events where operation_id=o.id and event_kind='write_off')
 or exists(select 1 from public.stock_movements where operation_id=o.id and kind='write_off')
 or exists(select 1 from public.pilot_pour_comps where operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
end $$;
create function stock_internal.pour_comp_changed() returns trigger language plpgsql security definer set search_path='' as $$begin
 perform stock_internal.check_operation(new.operation_id);return null;end $$;
create constraint trigger pilot_pour_comps_integrity after insert on public.pilot_pour_comps
 deferrable initially deferred for each row execute function stock_internal.pour_comp_changed();

-- What was lost or given away in a period: write-offs, waste from open bottles and comped pours, undone ones left out.
-- Totals cover every row in the period; the entry list is the latest p_limit of them.
create function public.pilot_read_losses(p_tenant_id uuid,p_venue_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result_value jsonb;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_tenant_id is null or p_venue_id is null
 or not coalesce(scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog'),false) then
 raise exception using errcode='42501',message='LOSSES_DENIED';end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from>=p_to or p_to-p_from>interval '400 days'
 or p_limit is null or p_limit not between 1 and 500 then
 raise exception using errcode='22023',message='LOSSES_RANGE_INVALID';end if;
 with live as (
 select e.id,e.bottle_id,e.lot_id,e.occurred_at,e.event_kind,e.movement_id,e.operation_id,
 (e.before_state->>'status')='sealed' as whole_bottle,
 (e.before_state->>'remainingMl')::bigint-(e.after_state->>'remainingMl')::bigint as amount_ml
 from public.physical_stock_events e
 where e.owner_tenant_id=p_tenant_id and e.venue_id=p_venue_id and e.event_kind in ('write_off','waste','pour')
 and e.occurred_at>=p_from and e.occurred_at<p_to
 and not exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id)
 ),losses as (
 select l.*,'write_off'::text as loss_kind,m.reason_code as reason,so.canonical_payload->4->>'note' as note
 from live l join public.stock_movements m on m.id=l.movement_id join public.stock_operations so on so.id=l.operation_id where l.event_kind='write_off'
 union all
 -- Waste from an open bottle has free words, never a reason code (0155). They are its note.
 select l.*,'waste',null,m.reason_code from live l join public.stock_movements m on m.id=l.movement_id where l.event_kind='waste'
 union all
 select l.*,'comp',c.reason_code,c.note from live l join public.pilot_pour_comps c on c.pour_event_id=l.id
 where l.event_kind='pour' and c.owner_tenant_id=p_tenant_id and c.venue_id=p_venue_id
 ),shown as (select * from losses order by occurred_at desc,id desc limit p_limit)
 select jsonb_build_object('version',1,'kind','losses','tenantId',p_tenant_id,'venueId',p_venue_id,
 'from',to_char(p_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'to',to_char(p_to at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'entryCount',(select count(*) from losses),
 'totals',coalesce((select jsonb_agg(jsonb_build_object('kind',t.loss_kind,'reason',t.reason,'entries',t.entries,
 'wholeBottles',t.whole_bottles,'amountMl',t.amount_ml) order by t.loss_kind,t.reason) from
 (select loss_kind,reason,count(*) as entries,count(*) filter(where whole_bottle) as whole_bottles,sum(amount_ml)::bigint as amount_ml
 from losses group by loss_kind,reason) t),'[]'::jsonb),
 'entries',coalesce((select jsonb_agg(jsonb_build_object('eventId',s.id,'bottleId',s.bottle_id,'kind',s.loss_kind,'reason',s.reason,'note',s.note,
 'occurredAt',to_char(s.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'amountMl',s.amount_ml,'wholeBottle',s.whole_bottle,
 'identity',rl.identity_snapshot) order by s.occurred_at desc,s.id desc)
 from shown s join public.stock_lots sl on sl.id=s.lot_id join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id),'[]'::jsonb)) into result_value;
 return result_value;
end $$;

-- The 0165 bottle history, word for word, with write_off added to the two lists of events an undo may point at.
create or replace function public.pilot_read_bottle_history(
 p_actor_id uuid,p_tenant_id uuid,p_venue_id uuid,p_bottle_id uuid,
 p_after_recorded_at text default null,p_after_event_id uuid default null,p_limit integer default 1000
) returns table (
 id uuid,owner_tenant_id uuid,venue_id uuid,bottle_id uuid,lot_id uuid,custody_location_id uuid,
 event_kind text,actor_ref uuid,before_state jsonb,after_state jsonb,
 occurred_at text,recorded_at text,reverses_event_id uuid,operation_key uuid
) language plpgsql stable security definer set search_path='' as $history$
declare b public.physical_bottles%rowtype; after_at timestamptz; event_count bigint;
 history_event record; physical_state jsonb;
begin
 -- Same business/catalog view authority as physical_bottles/events RLS. This is
 -- evaluated on EVERY page, including an empty page or a cursor continuation.
 if auth.role() is distinct from 'authenticated' or auth.uid() is null
 or p_actor_id is null or p_actor_id is distinct from scope_internal.current_actor_id()
 or p_tenant_id is null or p_venue_id is null or p_bottle_id is null
 or not scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog') then
  raise exception using errcode='42501',message='BOTTLE_HISTORY_DENIED';
 end if;
 if p_limit is null or p_limit not between 1 and 1000
 or (p_after_recorded_at is null)<>(p_after_event_id is null) then
  raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
 end if;
 if p_after_recorded_at is not null then
  if p_after_recorded_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$' then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end if;
  begin
   after_at:=p_after_recorded_at::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end;
  if pg_catalog.to_char(after_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')<>p_after_recorded_at then
   raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';
  end if;
 end if;
 select pb.* into b from public.physical_bottles pb
 where pb.id=p_bottle_id and pb.owner_tenant_id=p_tenant_id and pb.venue_id=p_venue_id;
 if not found then raise exception using errcode='42501',message='BOTTLE_HISTORY_DENIED';end if;
 -- Historical/retired bottles and inactive historical locations remain readable.
 -- Only active actor/business/venue parents determine view authority above.
 if not exists(
  select 1 from public.stock_lots l
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id and d.owner_tenant_id=l.owner_tenant_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id and rl.owner_tenant_id=d.owner_tenant_id
  join public.receipts r on r.id=rl.receipt_id and r.owner_tenant_id=rl.owner_tenant_id and r.venue_id=rl.venue_id
  join public.custody_locations c on c.id=b.custody_location_id and c.tenant_id=b.owner_tenant_id and c.venue_id=b.venue_id
  where l.id=b.lot_id and l.owner_tenant_id=p_tenant_id and rl.venue_id=p_venue_id
  and r.venue_id=p_venue_id and l.package_id=rl.received_package_id
  and l.package_volume_ml=rl.package_volume_ml and l.package_volume_ml=b.captured_capacity_ml
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- Do not silently omit malformed associations through inner joins. Count and
 -- validate ALL events for this globally unique bottle before slicing a page.
 select count(*) into event_count from public.physical_stock_events e where e.bottle_id=p_bottle_id;
 if event_count>10000 then raise exception using errcode='54000',message='BOTTLE_HISTORY_TOO_LARGE';end if;
 if exists(
  select 1 from public.physical_stock_events e
  left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=e.owner_tenant_id
   and o.venue_id=e.venue_id and o.actor_id=e.actor_ref
  left join public.custody_locations c on c.id=e.custody_location_id and c.tenant_id=e.owner_tenant_id and c.venue_id=e.venue_id
  left join public.physical_stock_events original on original.id=e.reverses_event_id
  where e.bottle_id=p_bottle_id and (e.owner_tenant_id is distinct from p_tenant_id
   or e.venue_id is distinct from p_venue_id or e.lot_id is distinct from b.lot_id
   or o.id is null or c.id is null or e.event_kind='sealed_count'
   or (e.event_kind='undo')<>(e.reverses_event_id is not null)
   or (e.reverses_event_id is not null and (original.id is null
    or original.owner_tenant_id is distinct from p_tenant_id or original.venue_id is distinct from p_venue_id
    or original.bottle_id is distinct from p_bottle_id or original.lot_id is distinct from b.lot_id
    or original.event_kind not in ('pour','waste','write_off'))))
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- A malformed inbound reversal must not be omitted merely because its own
 -- bottle/scope is outside this timeline. It can still consume the unique edge
 -- and prevent the canonical undo writer from accepting a legitimate reversal.
 if exists(
  select 1 from public.physical_stock_events original
  join public.physical_stock_events reversal on reversal.reverses_event_id=original.id
  where original.bottle_id=p_bottle_id and (reversal.event_kind<>'undo'
   or original.event_kind not in ('pour','waste','write_off')
   or reversal.owner_tenant_id is distinct from p_tenant_id or reversal.venue_id is distinct from p_venue_id
   or reversal.bottle_id is distinct from p_bottle_id or reversal.lot_id is distinct from b.lot_id)
 ) then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- Validate the entire history before slicing. A key allowlist alone would
 -- still permit a private JSON subtree inside an allowed key such as status.
 for history_event in select e.before_state,e.after_state from public.physical_stock_events e where e.bottle_id=p_bottle_id loop
  for physical_state in select s.value from (values(history_event.before_state),(history_event.after_state)) s(value) loop
   if pg_catalog.jsonb_typeof(physical_state) is distinct from 'object'
   or physical_state->'tenantId' is distinct from pg_catalog.to_jsonb(p_tenant_id)
   or physical_state->'venueId' is distinct from pg_catalog.to_jsonb(p_venue_id)
   or physical_state->'bottleId' is distinct from pg_catalog.to_jsonb(p_bottle_id)
   or physical_state->'lotId' is distinct from pg_catalog.to_jsonb(b.lot_id)
   or physical_state->'wineId' is distinct from pg_catalog.to_jsonb(b.wine_id)
   or physical_state->'capturedCapacityMl' is distinct from pg_catalog.to_jsonb(b.captured_capacity_ml)
   or pg_catalog.jsonb_typeof(physical_state->'status') is distinct from 'string'
   or coalesce(physical_state->>'status','') not in ('sealed','open','closed')
   or pg_catalog.jsonb_typeof(physical_state->'remainingMl') is distinct from 'number'
   or coalesce(physical_state->>'remainingMl','') !~ '^(0|[1-9][0-9]{0,9})$'
   or pg_catalog.jsonb_typeof(physical_state->'stateVersion') is distinct from 'number'
   or coalesce(physical_state->>'stateVersion','') !~ '^(0|[1-9][0-9]{0,15})$'
   then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
   -- Cast only after the bounded scalar checks above; malformed JSON always
   -- produces the same safe error, rather than an unexpected conversion error.
   if (physical_state->>'remainingMl')::bigint>b.captured_capacity_ml
   or (physical_state->>'stateVersion')::bigint>b.state_version
   or (physical_state->>'status'='sealed' and (physical_state->>'remainingMl')::bigint<>b.captured_capacity_ml)
   or (physical_state->>'status'='closed' and (physical_state->>'remainingMl')::bigint<>0)
   then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
  end loop;
  if (history_event.after_state->>'stateVersion')::bigint<>(history_event.before_state->>'stateVersion')::bigint+1
  then raise exception using errcode='23514',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 end loop;
 if p_after_event_id is not null and not exists(
  select 1 from public.physical_stock_events e where e.id=p_after_event_id
   and e.bottle_id=p_bottle_id and e.owner_tenant_id=p_tenant_id and e.venue_id=p_venue_id and e.recorded_at=after_at
 ) then raise exception using errcode='22023',message='BOTTLE_HISTORY_CURSOR_INVALID';end if;
 return query
 select e.id,e.owner_tenant_id,e.venue_id,e.bottle_id,e.lot_id,e.custody_location_id,e.event_kind,e.actor_ref,
  -- Reconstruct typed scalars only. Unknown fields and nested values cannot
  -- cross the RPC wire, even under an otherwise allowed key.
  pg_catalog.jsonb_build_object('tenantId',p_tenant_id,'venueId',p_venue_id,
   'bottleId',p_bottle_id,'lotId',b.lot_id,'wineId',b.wine_id,
   'capturedCapacityMl',b.captured_capacity_ml,'remainingMl',(e.before_state->>'remainingMl')::bigint,
   'stateVersion',(e.before_state->>'stateVersion')::bigint,'status',e.before_state->>'status'),
  pg_catalog.jsonb_build_object('tenantId',p_tenant_id,'venueId',p_venue_id,
   'bottleId',p_bottle_id,'lotId',b.lot_id,'wineId',b.wine_id,
   'capturedCapacityMl',b.captured_capacity_ml,'remainingMl',(e.after_state->>'remainingMl')::bigint,
   'stateVersion',(e.after_state->>'stateVersion')::bigint,'status',e.after_state->>'status'),
  pg_catalog.to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  pg_catalog.to_char(e.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),e.reverses_event_id,o.operation_key
 from public.physical_stock_events e
 join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=e.owner_tenant_id
  and o.venue_id=e.venue_id and o.actor_id=e.actor_ref
 where e.bottle_id=p_bottle_id and e.owner_tenant_id=p_tenant_id and e.venue_id=p_venue_id
  and (after_at is null or (e.recorded_at,e.id)>(after_at,p_after_event_id))
 order by e.recorded_at,e.id limit p_limit;
end $history$;

revoke all on function stock_internal.refuse_comped_pour_link(),stock_internal.disposal_fields(text),stock_internal.pour_comp_fields(),
 stock_internal.reason_note_valid(jsonb,text[]),stock_internal.assert_disposal_shape(jsonb,text[],text[],text[],uuid,uuid,uuid,uuid),
 stock_internal.check_bottle_disposal(public.stock_operations),stock_internal.check_pour_comp(public.stock_operations),
 stock_internal.check_operation_before_write_offs(uuid),stock_internal.check_operation(uuid),stock_internal.pour_comp_changed()
 from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_write_off(uuid,uuid,uuid,jsonb),public.pilot_commit_pour_comp(uuid,uuid,uuid,jsonb),
 public.pilot_read_losses(uuid,uuid,timestamptz,timestamptz,integer) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_write_off(uuid,uuid,uuid,jsonb),public.pilot_commit_pour_comp(uuid,uuid,uuid,jsonb),
 public.pilot_read_losses(uuid,uuid,timestamptz,timestamptz,integer) to authenticated;
notify pgrst,'reload schema';
