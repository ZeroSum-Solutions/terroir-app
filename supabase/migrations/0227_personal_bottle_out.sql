-- 0227: the owner takes a sealed bottle out of their personal collection, with a reason, and can put it back. The style
-- and the answers are those of src/domains/pilot/bottles/port.ts. Additive. Requires 0226. It replaces stock_internal.check_operation
-- (0197), which gains one branch, member_internal.bottle_lines (0212), which gains the two lines of a history, and four check constraints,
-- which gain the new kind of operation, movement and event, and its reasons.
--
-- What is stored. Each command is one stock operation of the kind collection_take_out, with one movement and one event.
--   take_out  The bottle is retired and stays sealed and full. Movement and event have the kind take_out. The package leaves
--             available_sealed at the bottle's place for external_receipt, the outside. No wine moves, so there is no volume. The event's
--             after state also has "retired": true. So the older checks refuse every next event but its undo, and a bottle that comes
--             back without an event.
--   put_back  Movement and event have the kind undo and reverse those of one take_out, with the opposite postings.
-- A retired bottle without a take_out as its last event was retired by a count or a corrected delivery. That stays so for good.
--
-- Locks, in this order: the grant and the tenant (lock_physical_scope), the lot, the bottle, as a move takes them; then the balances.
--   The bottle's row changes once, after them. Its triggers then empty the slot (0210) and flag its listing (0219), as when it is opened.
--   It never asks for the account lock: a claim will hold that while it waits for a bottle.
--
-- Refusals (SQLSTATE, message), in the order they are asked:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 BOTTLES_REQUEST_INVALID
--   42501 BOTTLES_NOT_FOUND         missing, somebody else's, a restaurant's, an archived collection, no grant to manage it; a retry too
--   23505 BOTTLES_KEY_CONFLICT      the key is on another entry of this collection
--   PT409 BOTTLES_CHANGED           another version, a bottle that isn't sealed, one that is out already or, for put_back, one that is here
--   PT409 BOTTLES_UNDO_UNAVAILABLE  the bottle isn't out by this entry, or a later count settled how many there are
do $$begin
 if to_regprocedure('public.read_my_bottles_of_wine(uuid,uuid,text)') is null then
  raise exception using errcode='55000',message='PERSONAL_BOTTLE_OUT_REQUIRES_0226';end if;
end $$;

alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move','count_set_aside','count_carry','collection_take_out'));
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in
 ('receive','reverse','open','pour','waste','close','undo','count','move','write_off','take_out'));
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='write_off' and reverses_movement_id is null and reason_code is not null
  and reason_code in ('broken','corked','spoiled','spilled','other'))
 or (kind='take_out' and reverses_movement_id is null and reason_code is not null
  and reason_code in ('sold','given_away','broken','lost','mistake','other'))
 or (kind='undo' and reverses_movement_id is not null));
alter table public.physical_stock_events drop constraint physical_stock_events_event_kind_check;
alter table public.physical_stock_events add constraint physical_stock_events_event_kind_check check(event_kind in
 ('open','pour','waste','close','undo','count','move','sealed_count','write_off','take_out'));

-- The two commands with exactly their keys. A note is text of 1 to 500 characters, line breaks allowed, and "other" needs one. It is
-- trimmed as JavaScript trims, so U+FEFF, which is no space to Postgres, is refused at the ends too.
create function stock_internal.take_out_command_ok(p jsonb) returns boolean
language sql immutable security definer set search_path='' as $$
 select case when jsonb_typeof(p)='object' then coalesce(
  (select array_agg(k order by k) from jsonb_object_keys(p) k)=case p->>'kind'
   when 'take_out' then array['bottleId','expectedVersion','kind','note','reason']
   when 'put_back' then array['bottleId','expectedVersion','kind','sameBottleHere','undoesKey'] end
  and p->>'bottleId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and case when (p->'expectedVersion')::text ~ '^(0|[1-9][0-9]{0,15})$' then (p->>'expectedVersion')::bigint<=9007199254740990 else false end
  and case p->>'kind'
   when 'put_back' then p->'sameBottleHere'='true'::jsonb and p->>'undoesKey' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   else p->>'reason' in ('sold','given_away','broken','lost','mistake','other') and case jsonb_typeof(p->'note')
    when 'null' then p->>'reason'<>'other'
    when 'string' then member_internal.words_ok(p->>'note',500) and p->>'note' !~ replace('^[[:space:]_]|[[:space:]_]$','_',chr(65279))
    else false end end,false) else false end $$;

create function public.take_out_personal_bottle(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid;goes_out boolean;home uuid;lot uuid;g public.scope_grants%rowtype;done public.stock_operations%rowtype;
 b public.physical_bottles%rowtype;before jsonb;original public.physical_stock_events%rowtype;result_value jsonb;at_time timestamptz;receipt uuid;
 new_operation uuid:=gen_random_uuid();movement uuid:=gen_random_uuid();event uuid:=gen_random_uuid();effect text;
begin
 actor:=member_internal.own_actor();
 if p_operation_key is null or not stock_internal.take_out_command_ok(p_command) then
  raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 goes_out:=p_command->>'kind'='take_out';
 select x.owner_tenant_id,x.lot_id into home,lot from public.physical_bottles x where x.id=(p_command->>'bottleId')::uuid;
 -- Without a venue this opens only a collection of the caller. Any other is the same answer as no bottle.
 begin
  g:=stock_internal.lock_physical_scope(home,null,'collection');
 exception when insufficient_privilege then
  if sqlerrm<>'PHYSICAL_PERMISSION_DENIED' then raise;end if;
  perform member_internal.own_actor(); -- The account may have been turned off while this waited, and that is said first.
  raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';
 end;
 -- Looked up with the collection locked, so an entry that another command wrote there meanwhile is seen.
 select o.* into done from public.stock_operations o where o.owner_tenant_id=home and o.venue_id is null and o.operation_key=p_operation_key;
 if found then
  if done.kind<>'collection_take_out' or done.canonical_payload->4<>p_command then
   raise exception using errcode='23505',message='BOTTLES_KEY_CONFLICT';end if;
  return done.result||jsonb_build_object('replayed',true);
 end if;

 perform 1 from public.stock_lots l where l.id=lot for update;
 select x.* into b from public.physical_bottles x where x.id=(p_command->>'bottleId')::uuid for update;
 at_time:=clock_timestamp();before:=stock_internal.bottle_state(b)||case when b.retired then '{"retired":true}'::jsonb else '{}' end;
 if b.state_version<>(p_command->>'expectedVersion')::bigint or b.retired=goes_out or b.status<>'sealed' then
  raise exception using errcode='PT409',message='BOTTLES_CHANGED';end if;
 if not goes_out then
  select e.* into original from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id
   where o.owner_tenant_id=home and o.venue_id is null and o.operation_key=(p_command->>'undoesKey')::uuid
   and e.bottle_id=b.id and e.event_kind='take_out';
  -- Its after state is the bottle's own only while that is out and nothing came later: a count that retires one raises the version too.
  -- As for a write-off (0177), a later sealed count of this lot settled the number at its place. If it found more than the
  -- records held, there or elsewhere, it added a bottle for the one that is out, and putting it back would add it twice. What came later
  -- goes by the server's clock, as there.
  if original.after_state is distinct from before
  or exists(select 1 from public.physical_stock_events counted where counted.lot_id=lot and counted.event_kind='sealed_count'
   and counted.recorded_at>=original.recorded_at and (counted.custody_location_id=b.custody_location_id
    or (counted.after_state->>'packageCount')::bigint>(counted.before_state->>'packageCount')::bigint)) then
   raise exception using errcode='PT409',message='BOTTLES_UNDO_UNAVAILABLE';end if;
 end if;

 effect:=case when goes_out then 'take_out' else 'undo' end;b.retired:=goes_out;b.state_version:=b.state_version+1;
 result_value:=jsonb_build_object('version',1,'operationKey',p_operation_key,'replayed',false,'command',p_command,'entryId',event,
  'state',jsonb_build_object('status',b.status,'remainingMl',b.remaining_ml,'version',b.state_version));
 perform stock_internal.save_physical_operation(new_operation,home,null,p_operation_key,g,'collection_take_out',
  stock_internal.command_payload(home,null,actor,p_command),result_value,at_time);
 select rl.receipt_id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id where l.id=lot;
 insert into public.stock_movements(id,owner_tenant_id,venue_id,operation_id,receipt_id,kind,actor_id,grant_id,grant_scope_kind,occurred_at,source_ref,
  reverses_movement_id,reason_code) values(movement,home,null,new_operation,receipt,effect,actor,g.id,g.scope_kind,at_time,
  case when goes_out then 'Taken out of a personal collection' else 'Put back in a personal collection' end,original.movement_id,p_command->>'reason');
 if goes_out then
  insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
   (movement,home,lot,stock_internal.account(home,b.custody_location_id,'available_sealed','package'),'package',-1,1),
   (movement,home,lot,stock_internal.account(home,null,'external_receipt','package'),'package',1,2);
 else
  insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal)
   select movement,home,p.lot_id,p.account_id,p.unit_kind,-p.quantity_delta,p.posting_ordinal from public.stock_postings p where p.movement_id=original.movement_id;
 end if;
 perform stock_internal.project_movement(movement,at_time);
 update public.physical_bottles x set retired=b.retired,state_version=b.state_version where x.id=b.id;
 insert into public.physical_stock_events(id,operation_id,owner_tenant_id,venue_id,bottle_id,lot_id,custody_location_id,movement_id,event_kind,entry_ordinal,
  actor_ref,before_state,after_state,occurred_at,recorded_at,reverses_event_id)
  values(event,new_operation,home,null,b.id,lot,b.custody_location_id,movement,effect,0,actor,before,
   stock_internal.bottle_state(b)||case when goes_out then '{"retired":true}'::jsonb else '{}' end,at_time,at_time,original.id);
 perform stock_internal.check_operation(new_operation);
 return result_value;
end $$;

-- Runs at commit for each row of an operation, and once inside the command.
create function stock_internal.check_take_out(o public.stock_operations) returns void
language plpgsql volatile security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;goes_out boolean;e public.physical_stock_events%rowtype;m public.stock_movements%rowtype;
 b public.physical_bottles%rowtype;original public.physical_stock_events%rowtype;expected jsonb;gone constant jsonb:='{"retired":true}';sign integer;
begin
 if o.venue_id is not null or not stock_internal.take_out_command_ok(c)
 or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,null,o.actor_id,c)
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>1
 or (select count(*) from public.stock_movements where operation_id=o.id)<>1
 or exists(select 1 from public.stock_conversions sc join public.stock_movements sm on sm.id=sc.movement_id where sm.operation_id=o.id) then
  raise exception using errcode='23514',message='PHYSICAL_OPERATION_INCOMPLETE';end if;
 goes_out:=c->>'kind'='take_out';sign:=case when goes_out then 1 else -1 end;
 select * into e from public.physical_stock_events where operation_id=o.id;
 select * into m from public.stock_movements where id=e.movement_id;
 select * into b from public.physical_bottles where id=(c->>'bottleId')::uuid;
 select * into original from public.physical_stock_events where id=e.reverses_event_id;
 -- What identifies a bottle never changes, so its row says what the event must hold: sealed and full, before and after.
 expected:=stock_internal.bottle_state(b)||jsonb_build_object('status','sealed','remainingMl',b.captured_capacity_ml,'stateVersion',(c->>'expectedVersion')::bigint);
 if b.id is null or b.venue_id is not null or e.bottle_id is distinct from b.id or e.lot_id<>b.lot_id or m.operation_id is distinct from o.id
 or e.event_kind<>(case when goes_out then 'take_out' else 'undo' end)
 or e.before_state is distinct from (case when goes_out then expected else expected||gone end)
 or m.reason_code is distinct from c->>'reason' or e.occurred_at<>o.committed_at or m.occurred_at<>o.committed_at
 or m.receipt_id is distinct from (select rl.receipt_id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id where l.id=b.lot_id) then
  raise exception using errcode='23514',message='PHYSICAL_COMMAND_EFFECT_BINDING';end if;
 if goes_out<>(original.id is null) or (not goes_out and (original.event_kind<>'take_out'
  or original.after_state is distinct from e.before_state or original.custody_location_id<>e.custody_location_id
  or not exists(select 1 from public.stock_operations x where x.id=original.operation_id and x.operation_key::text=c->>'undoesKey'))) then
  raise exception using errcode='23514',message='PHYSICAL_REVERSAL_INVALID';end if;
 -- The same two accounts both ways. A lot, a place and a kind have one account, so these are also the opposite postings.
 if (select count(*) from public.stock_postings p where p.movement_id=m.id)<>2
 or (select count(*) from public.stock_postings p join public.stock_accounts a on a.id=p.account_id
  where p.movement_id=m.id and p.lot_id=b.lot_id and p.unit_kind='package'
  and ((p.posting_ordinal=1 and p.quantity_delta=-sign and a.kind='available_sealed' and a.custody_location_id=e.custody_location_id)
   or (p.posting_ordinal=2 and p.quantity_delta=sign and a.kind='external_receipt')))<>2 then
  raise exception using errcode='23514',message='PHYSICAL_EFFECT_BINDING';end if;
 expected:=expected||jsonb_build_object('stateVersion',(c->>'expectedVersion')::bigint+1);
 if e.after_state is distinct from (case when goes_out then expected||gone else expected end)
 or o.result is distinct from jsonb_build_object('version',1,'operationKey',o.operation_key,'replayed',false,
  'command',c,'entryId',e.id,'state',jsonb_build_object('status','sealed','remainingMl',b.captured_capacity_ml,'version',expected->'stateVersion')) then
  raise exception using errcode='23514',message='PHYSICAL_RESULT_BINDING';end if;
 -- check_physical_projection asks nothing about the state of a retired bottle. So while this event is the bottle's last, its row is
 -- bound here. Only a count can retire it after it came back, and that raises the version without an event.
 if not exists(select 1 from public.physical_stock_events x where x.bottle_id=b.id and (x.after_state->>'stateVersion')::bigint>(expected->>'stateVersion')::bigint)
 and (goes_out or not b.retired or b.state_version<=(expected->>'stateVersion')::bigint)
 and (b.retired<>goes_out or stock_internal.bottle_state(b)<>expected or b.custody_location_id<>e.custody_location_id) then
  raise exception using errcode='23514',message='PHYSICAL_EVENT_STATE_DRIFT';end if;
end $$;
-- As 0197 left it, with the last branch added.
create or replace function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_count_correction(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind in ('count_set_aside','count_carry') then perform stock_internal.check_count_restated(o);end if;
 if o.kind='collection_take_out' then perform stock_internal.check_take_out(o);
 -- The new kind of movement and event, and the undo of one, belong to that kind of operation only.
 elsif exists(select 1 from public.stock_movements m left join public.stock_movements r on r.id=m.reverses_movement_id
  where m.operation_id=o.id and 'take_out' in (m.kind,r.kind))
 or exists(select 1 from public.physical_stock_events e left join public.physical_stock_events r on r.id=e.reverses_event_id
  where e.operation_id=o.id and 'take_out' in (e.event_kind,r.event_kind)) then
  raise exception using errcode='23514',message='PHYSICAL_UNEXPECTED_EFFECT';end if;
end $$;

-- As 0212 left it, with two kinds of line more: a bottle taken out, with its reason and note, and the undo that put it back.
create or replace function member_internal.bottle_lines(b public.physical_bottles) returns table(n bigint,entry jsonb) language sql stable security definer set search_path='' as $$
 with lines as (
  select 0::bigint version,0 slot,r.received_at at,0 placed,r.id,jsonb_build_object('kind','added','count',l.received_packages,'place',member_internal.bottle_place(b.owner_tenant_id,r.destination_location_id),'note',r.source_ref) entry
  from public.stock_lots k join public.receipt_line_dispositions d on d.id=k.origin_disposition_id and d.owner_tenant_id=k.owner_tenant_id
   join public.receipt_lines l on l.id=d.receipt_line_id and l.owner_tenant_id=k.owner_tenant_id and l.venue_id is null
   join public.receipts r on r.id=l.receipt_id and r.owner_tenant_id=k.owner_tenant_id and r.venue_id is null
  where k.id=b.lot_id and k.owner_tenant_id=b.owner_tenant_id
  union all
  select x.version,0,e.recorded_at,0,e.id,jsonb_build_object('kind',e.event_kind,'version',x.version)||case when o.id is null then null
    when e.event_kind='open' then jsonb_build_object('preservation',x.command->'preservationMethod')
    when e.event_kind in ('pour','waste') then jsonb_build_object('amountMl',x.was-x.is_now,'remainingMl',x.is_now,'operationKey',o.operation_key,
     'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id))||case e.event_kind when 'waste' then jsonb_build_object('reason',x.command->'reason') else '{}' end
    when e.event_kind='take_out' then jsonb_build_object('operationKey',o.operation_key,'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id),'reason',x.command->'reason','note',x.command->'note')
    when e.event_kind='undo' and x.command->>'kind'='put_back' then jsonb_build_object('kind','put_back','undoes',e.reverses_event_id)
    when e.event_kind='undo' then jsonb_build_object('amountMl',x.is_now-x.was,'remainingMl',x.is_now,'undoes',e.reverses_event_id)
    when e.event_kind='close' then '{}'
    when e.event_kind='count' then jsonb_build_object('remainingMl',x.is_now)
    when e.event_kind='move' then jsonb_build_object('from',member_internal.bottle_place(b.owner_tenant_id,(e.before_state->>'custodyLocationId')::uuid),
     'to',member_internal.bottle_place(b.owner_tenant_id,(e.after_state->>'custodyLocationId')::uuid)) end
  from public.physical_stock_events e left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=b.owner_tenant_id and o.venue_id is null
   cross join lateral (select (e.after_state->>'stateVersion')::bigint version,(e.before_state->>'remainingMl')::integer was,(e.after_state->>'remainingMl')::integer is_now,o.canonical_payload->4 command) x
  where e.bottle_id=b.id
  union all
  select s.bottle_version,1,s.at,(s.kind='placed')::integer,s.event_id,jsonb_build_object('kind',s.kind,'version',s.bottle_version,'unitId',s.unit_id,'unitName',s.unit_name,'slotName',s.slot_name)
   ||case s.kind when 'left' then jsonb_build_object('reason',s.reason) else '{}' end
  from public.slot_events s where s.bottle_id=b.id)
 select row_number() over(order by l.version,l.slot,l.at,l.placed,l.id),l.entry||jsonb_build_object('entryId',l.id,'at',member_internal.moment(l.at)) from lines l $$;

revoke all on function stock_internal.take_out_command_ok(jsonb),stock_internal.check_take_out(public.stock_operations),
 public.take_out_personal_bottle(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.take_out_personal_bottle(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
