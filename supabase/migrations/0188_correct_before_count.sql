-- 0188: once a standing count includes a delivery, the delivery is not reversed or replaced any more, not even for its
-- cost or reference. The count already says how many bottles are there. Refused with the existing STOCK_REVERSAL_UNAVAILABLE.
-- A repeated key gets its stored answer and nothing else: the 0155 wrapper checked and retired bottles again after it.
-- Same locks in the same order, same signatures and rights; no stored row changes.
-- Known limit: a delivery counted and then replaced before 0188 leaves a replacement that no count includes, so that
-- replacement can still be corrected. Count it to close it.

-- A count stands unless the assistant's count was undone. Neither that count nor the one that put its figures back then counts.
create function stock_internal.count_stands(p_operation_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.stock_operations co where co.id=p_operation_id
 and not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=co.owner_tenant_id and ap.venue_id=co.venue_id
 and ap.kind='count.commit' and ap.undo_state='undone' and co.operation_key in (ap.operation_key,ap.undo_operation_key))) $$;
-- A delivery's bottles exist only from its receipt on, so any count of them is later. One place is enough: a correction
-- takes the whole delivery out, wherever its bottles were counted.
create function stock_internal.receipt_counted(p_tenant_id uuid,p_receipt_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.receipt_lines rl join public.receipt_line_dispositions d on d.receipt_line_id=rl.id
 join public.stock_lots l on l.origin_disposition_id=d.id and l.owner_tenant_id=p_tenant_id
 join public.physical_stock_events counted on counted.lot_id=l.id and counted.owner_tenant_id=p_tenant_id
 where rl.receipt_id=p_receipt_id and rl.owner_tenant_id=p_tenant_id
 and counted.event_kind in ('count','sealed_count') and stock_internal.count_stands(counted.operation_id)) $$;
revoke all on function stock_internal.count_stands(uuid),stock_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;

-- The assistant's undo and its undoEligible flag asked only about the assistant's own counts. A person's count closes it too.
create or replace function agent_internal.receipt_counted(t uuid,receipt uuid) returns boolean language sql stable security definer set search_path='' as $$
 select stock_internal.receipt_counted(t,receipt) $$;

-- The 0153 receipt command (renamed by 0155) with the count check, and the 0155 wrapper's bottle work at its end.
create or replace function stock_internal.pilot_commit_receipt_v1(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid; g public.scope_grants%rowtype; old_op public.stock_operations%rowtype;
  command_kind text; normalized jsonb; payload jsonb; payload_hash bytea;
  approval uuid; package uuid; packages bigint; cost bigint; currency_code text; with_cost boolean;
  target_receipt uuid; reason text; source text; snapshot jsonb; volume integer;
  op_id uuid:=gen_random_uuid(); receipt_id uuid; line_id uuid; disposition_id uuid; lot_id uuid;
  receive_id uuid; reverse_id uuid; orig public.stock_movements%rowtype;
  location_id uuid; physical_id uuid; boundary_id uuid; chosen_id uuid;
  result_value jsonb; at_time timestamptz; rec record; ids uuid[];
begin
  if auth.role() is distinct from 'authenticated' or auth.uid() is null then
    raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';
  end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception using errcode='22023',message='STOCK_ISOLATION_UNSUPPORTED';
  end if;
  if p_business_id is null or p_venue_id is null or p_operation_key is null
    or jsonb_typeof(p_command) is distinct from 'object'
    or p_command->'version' is distinct from '1'::jsonb
    or p_command->>'kind' not in ('receive','reverse','replace') or p_command->>'kind' is null then
    raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
  end if;
  command_kind:=p_command->>'kind'; source:=p_command->>'source_ref'; reason:=p_command->>'reason';
  if jsonb_typeof(p_command->'source_ref') is distinct from 'string' or source<>btrim(source)
    or char_length(source) not between 1 and 400 or source ~ '[[:cntrl:]]'
    or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(case command_kind
      when 'receive' then array['version','kind','approval_id','package_id','package_count','source_ref','cost']
      when 'reverse' then array['version','kind','receipt_id','source_ref','reason']
      else array['version','kind','receipt_id','reason','approval_id','package_id','package_count','source_ref','cost'] end)) then
    raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
  end if;
  normalized:=jsonb_build_object('version',1,'kind',command_kind,'source_ref',source);
  if command_kind in ('reverse','replace') then
    if jsonb_typeof(p_command->'receipt_id') is distinct from 'string'
      or jsonb_typeof(p_command->'reason') is distinct from 'string'
      or reason<>btrim(reason) or char_length(reason) not between 1 and 1000 or reason ~ '[[:cntrl:]]' then
      raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
    end if;
    begin target_receipt:=(p_command->>'receipt_id')::uuid;
    exception when invalid_text_representation then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID'; end;
    normalized:=normalized||jsonb_build_object('receipt_id',target_receipt,'reason',reason);
  end if;
  with_cost:=command_kind<>'reverse' and p_command ? 'cost' and p_command->'cost'<>'null'::jsonb;
  if command_kind<>'reverse' then
    if jsonb_typeof(p_command->'approval_id') is distinct from 'string' or jsonb_typeof(p_command->'package_id') is distinct from 'string'
      or jsonb_typeof(p_command->'package_count') is distinct from 'string'
      or (p_command->>'package_count') !~ '^[1-9][0-9]{0,9}$' then
      raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
    end if;
    begin approval:=(p_command->>'approval_id')::uuid; package:=(p_command->>'package_id')::uuid;
      packages:=(p_command->>'package_count')::bigint;
    exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID'; end;
    if packages>2147483647 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID'; end if;
    normalized:=normalized||jsonb_build_object('approval_id',approval,'package_id',package,'package_count',packages::text);
    if with_cost then
      if jsonb_typeof(p_command->'cost') is distinct from 'object'
        or jsonb_typeof(p_command->'cost'->'cost_minor') is distinct from 'string'
        or (p_command->'cost'->>'cost_minor') !~ '^(0|[1-9][0-9]{0,18})$'
        or jsonb_typeof(p_command->'cost'->'currency') is distinct from 'string'
        or (p_command->'cost'->>'currency') !~ '^[A-Z]{3}$'
        or exists(select 1 from jsonb_object_keys(p_command->'cost') k where k not in ('cost_minor','currency')) then
        raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
      end if;
      begin cost:=(p_command->'cost'->>'cost_minor')::bigint;
      exception when numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID'; end;
      currency_code:=p_command->'cost'->>'currency';
      normalized:=normalized||jsonb_build_object('cost',jsonb_build_object('cost_minor',cost::text,'currency',currency_code));
    else normalized:=normalized||jsonb_build_object('cost',null); end if;
  end if;
  actor:=scope_internal.current_actor_id();
  select sg.* into g from public.scope_grants sg where sg.actor_id=actor and sg.tenant_id=p_business_id
    and sg.revoked_at is null and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=p_venue_id))
    and (command_kind='reverse' or sg.can_receive) and (command_kind='receive' or sg.can_correct)
    and (not with_cost or (sg.enter_cost and sg.view_cost))
    order by case when sg.scope_kind='venue' then 0 else 1 end,sg.id limit 1 for update;
  if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED'; end if;
  -- Grant first, then tenant and venue. Tenant lock serializes shared boundary accounts.
  perform 1 from public.tenants t join public.businesses b on b.id=t.id
    where t.id=p_business_id and t.kind='business' and t.archived_at is null for update of t;
  if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED'; end if;
  perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for update;
  if not found or scope_internal.current_actor_id() is distinct from actor then
    raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';
  end if;
  payload:=jsonb_build_array(1,p_business_id,p_venue_id,actor,normalized);
  payload_hash:=pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8'));
  select * into old_op from public.stock_operations so where so.owner_tenant_id=p_business_id
    and so.venue_id=p_venue_id and so.operation_key=p_operation_key;
  if found then
    if old_op.canonical_payload<>payload or old_op.payload_sha256<>payload_hash then
      raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';
    end if;
    return old_op.result;
  end if;
  if command_kind<>'reverse' then
    perform 1 from public.pilot_packages p where p.id=package for update;
    if not found then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE'; end if;
    perform 1 from public.pilot_catalog_approvals a where a.id=approval and a.package_id=package
      and a.business_id=p_business_id and a.venue_id=p_venue_id and a.withdrawn_at is null
      and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) for update;
    if not found then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE'; end if;
    select p.volume_ml,jsonb_build_object('package_id',p.id,'package_kind',p.package_kind,'volume_ml',p.volume_ml,
      'release_id',r.id,'wine_id',w.id,'producer_id',pr.id,'vintage_kind',r.vintage_kind,'vintage_year',r.vintage_year,
      'wine_name',w.name,'producer_name',pr.name,'package_source_system',p.source_system,'package_source_id',p.source_id)
      into volume,snapshot from public.pilot_packages p join public.pilot_releases r on r.id=p.release_id
      join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers pr on pr.id=w.producer_id where p.id=package;
    receipt_id:=gen_random_uuid(); line_id:=gen_random_uuid(); disposition_id:=gen_random_uuid(); lot_id:=gen_random_uuid(); receive_id:=gen_random_uuid();
  end if;
  if command_kind<>'receive' then
    select m.* into orig from public.stock_movements m where m.receipt_id=target_receipt and m.kind='receive'
      and m.owner_tenant_id=p_business_id and m.venue_id=p_venue_id;
    if not found then raise exception using errcode='22023',message='STOCK_RECEIPT_UNAVAILABLE'; end if;
    perform 1 from public.stock_operations where id=orig.operation_id for update;
    perform 1 from public.stock_movements where id=orig.id for update;
    if exists(select 1 from public.stock_movements where reverses_movement_id=orig.id) then
      raise exception using errcode='23505',message='STOCK_ALREADY_REVERSED';
    end if;
    reverse_id:=gen_random_uuid();
    perform 1 from public.stock_lots l where l.id in(select p.lot_id from public.stock_postings p where p.movement_id=orig.id) order by l.id for update;
  end if;
  if command_kind<>'reverse' then
    insert into public.custody_locations(tenant_id,venue_id,kind,name) values(p_business_id,p_venue_id,'venue','Venue stock')
      on conflict (tenant_id,venue_id) where kind='venue' and parent_location_id is null do nothing;
    select c.id into location_id from public.custody_locations c where c.tenant_id=p_business_id and c.venue_id=p_venue_id
      and c.kind='venue' and c.parent_location_id is null and c.active;
    if location_id is null then raise exception using errcode='22023',message='STOCK_LOCATION_UNAVAILABLE'; end if;
    insert into public.stock_accounts(owner_tenant_id,custody_location_id,kind,unit_kind)
      values(p_business_id,location_id,'available_sealed','package') on conflict do nothing;
    insert into public.stock_accounts(owner_tenant_id,kind,unit_kind)
      values(p_business_id,'external_receipt','package') on conflict do nothing;
    select a.id into physical_id from public.stock_accounts a where a.owner_tenant_id=p_business_id and a.custody_location_id=location_id and a.kind='available_sealed' and a.active;
    select a.id into boundary_id from public.stock_accounts a where a.owner_tenant_id=p_business_id and a.kind='external_receipt' and a.active;
    if physical_id is null or boundary_id is null then raise exception using errcode='22023',message='STOCK_ACCOUNT_UNAVAILABLE'; end if;
  end if;
  -- Lock all existing accounts before any balance rows, sorted identically for every command.
  perform 1 from public.stock_accounts a where a.id in (physical_id,boundary_id)
    or a.id in(select p.account_id from public.stock_postings p where p.movement_id=orig.id) order by a.id for update;
  perform 1 from public.stock_balances b where b.lot_id in(select p.lot_id from public.stock_postings p where p.movement_id=orig.id)
    order by b.account_id,b.lot_id for update;
  if command_kind<>'receive' and exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id
    join public.custody_locations c on c.id=a.custody_location_id
    left join public.stock_balances b on b.account_id=p.account_id and b.lot_id=p.lot_id
    where p.movement_id=orig.id and (c.venue_id<>p_venue_id or c.tenant_id<>p_business_id or not c.active or not a.active
      or b.quantity is null or b.quantity-p.quantity_delta<0)) then
    raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';
  end if;
  -- 0188: every lock is held here, so a count is either in or still to come. Once one stands, the delivery stays as it is.
  at_time:=clock_timestamp();
  if command_kind<>'receive' and stock_internal.receipt_counted(p_business_id,target_receipt) then
    raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';
  end if;
  ids:=array_remove(array[reverse_id,receive_id],null);
  result_value:=jsonb_build_object('version',1,'operation_id',op_id,'operation_key',p_operation_key,'kind',command_kind,
    'receipt_id',receipt_id,'reversed_receipt_id',target_receipt,'event_ids',to_jsonb(ids),
    'committed_at',to_char(at_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  insert into public.stock_operations values(op_id,p_business_id,p_venue_id,p_operation_key,actor,g.id,g.scope_kind,command_kind,1,payload,payload_hash,result_value,at_time);
  if command_kind<>'reverse' then
    insert into public.receipts values(receipt_id,p_business_id,p_venue_id,location_id,op_id,'manual_pilot',source,actor,at_time,target_receipt);
    insert into public.receipt_lines(id,receipt_id,owner_tenant_id,venue_id,approval_id,received_package_id,received_packages,package_volume_ml,identity_snapshot)
      values(line_id,receipt_id,p_business_id,p_venue_id,approval,package,packages,volume,snapshot);
    insert into public.receipt_line_dispositions values(disposition_id,line_id,p_business_id,'accepted_available','sound',packages);
    insert into public.stock_lots(id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,condition_state,created_at)
      values(lot_id,p_business_id,package,volume,disposition_id,'sound',at_time);
    if with_cost then
      insert into public.receipt_money_components(owner_tenant_id,receipt_id,receipt_line_id,component_kind,source_amount_text,amount_minor,currency,basis,
        normalization_status,normalization_version,source_ref,recorded_by_actor_id,recorded_at)
        values(p_business_id,receipt_id,line_id,'product',cost::text,cost,currency_code,'per_package','normalized','minor_integer_v1',source,actor,at_time);
    end if;
  end if;
  if command_kind<>'receive' then
    insert into public.stock_movements values(reverse_id,p_business_id,p_venue_id,op_id,target_receipt,'reverse',actor,g.id,g.scope_kind,at_time,source,orig.id,reason);
    insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal)
      select reverse_id,p_business_id,p.lot_id,p.account_id,p.unit_kind,-p.quantity_delta,p.posting_ordinal from public.stock_postings p where p.movement_id=orig.id;
  end if;
  if command_kind<>'reverse' then
    insert into public.stock_movements values(receive_id,p_business_id,p_venue_id,op_id,receipt_id,'receive',actor,g.id,g.scope_kind,at_time,source,null,null);
    insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
      (receive_id,p_business_id,lot_id,physical_id,'package',packages,1),
      (receive_id,p_business_id,lot_id,boundary_id,'package',-packages,2);
  end if;
  for rec in select p.owner_tenant_id,p.lot_id,p.account_id,p.unit_kind,sum(p.quantity_delta)::bigint as delta,count(*) as increments
    from public.stock_postings p where p.movement_id=any(ids) group by p.owner_tenant_id,p.lot_id,p.account_id,p.unit_kind order by p.account_id,p.lot_id loop
    insert into public.stock_balances values(rec.owner_tenant_id,rec.lot_id,rec.account_id,rec.unit_kind,rec.delta,rec.increments,at_time)
      on conflict on constraint stock_balances_pkey do update set quantity=public.stock_balances.quantity+excluded.quantity,
        posting_version=public.stock_balances.posting_version+excluded.posting_version,updated_at=excluded.updated_at;
  end loop;
  perform stock_internal.check_operation(op_id);
  -- 0188: from the 0155 wrapper, which ran it again after a repeated key was answered.
  if command_kind<>'receive' then
 if exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status<>'sealed'
 and rl.receipt_id=target_receipt) then
 raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 update public.physical_bottles b set retired=true where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.lot_id in
 (select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.owner_tenant_id=p_business_id and rl.receipt_id=target_receipt);
  end if;
  return result_value;
end $$;
create or replace function stock_internal.pilot_commit_receipt_before_cost_recovery(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$ begin
 return stock_internal.pilot_commit_receipt_v1(p_business_id,p_venue_id,p_operation_key,p_command); end $$;

-- The 0187 command, reading "this count stands" from the shared function instead of its own copy.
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
 if exists(select 1 from public.physical_stock_events counted
 where counted.bottle_id=b.id and counted.event_kind='count'
 and (counted.after_state->>'stateVersion')::bigint>(original.after_state->>'stateVersion')::bigint
 and stock_internal.count_stands(counted.operation_id)) then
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
