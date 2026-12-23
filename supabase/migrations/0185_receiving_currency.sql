-- 0185: a delivery cost must be in the venue's own currency, once the venue has chosen one.
-- Requires 0179 (setup_internal.venue_currency). Same signatures, owners, grants and security as before.
--
-- Two writers change, each by one check:
--   stock_internal.pilot_commit_receipt_v1 (0153, renamed by 0155): records a delivery, and a corrected one.
--   public.pilot_write_receiving_cost_draft (0169): makes a private delivery with its cost ready to record.
-- public.pilot_commit_prepared_receiving_cost and the assistant's proposals go through the first of them.
--
-- Both already hold the business (tenant) row when they check. A venue settings save takes the same row before it
-- reads the recorded currencies, so whichever of the two comes second sees what the first one did.
-- No currency chosen: nothing is refused, as today. A reversal and a repeated request are never refused.
--
-- Refusal: 22023 STOCK_CURRENCY_MISMATCH. It comes after the look for a repeated request, so it proves that nothing is
-- in stock under that request. The application's own words for it are in src/domains/pilot/receiving/currency-refusal.ts;
-- an application without them answers "check the details", so deploy that first.
do $$begin
 if to_regprocedure('setup_internal.venue_currency(uuid,uuid)') is null then
  raise exception using errcode='55000',message='RECEIVING_CURRENCY_REQUIRES_0179';end if;
end $$;

create function stock_internal.assert_venue_currency(p_business_id uuid,p_venue_id uuid,p_currency text) returns void
language plpgsql stable security definer set search_path='' as $$
declare chosen text:=setup_internal.venue_currency(p_business_id,p_venue_id);
begin
 if chosen is not null and p_currency is distinct from chosen then
  raise exception using errcode='22023',message='STOCK_CURRENCY_MISMATCH';end if;
end $$;
revoke all on function stock_internal.assert_venue_currency(uuid,uuid,text) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION stock_internal.pilot_commit_receipt_v1(p_business_id uuid, p_venue_id uuid, p_operation_key uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid; g public.scope_grants%rowtype; old_op public.stock_operations%rowtype;
  command_kind text; normalized jsonb; payload jsonb; payload_hash bytea;
  approval uuid; package uuid; packages bigint; cost bigint; currency_code text; with_cost boolean;
  target_receipt uuid; reason text; source text; snapshot jsonb; volume integer;
  op_id uuid:=gen_random_uuid(); receipt_id uuid; line_id uuid; disposition_id uuid; lot_id uuid;
  receive_id uuid; reverse_id uuid; orig public.stock_movements%rowtype;
  location_id uuid; physical_id uuid; boundary_id uuid; chosen_id uuid;
  result_value jsonb; at_time timestamptz:=clock_timestamp(); rec record; ids uuid[];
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
  -- 0185: a new cost must be in the venue's currency. After the replay above, so an old answer is still given again.
  if with_cost then perform stock_internal.assert_venue_currency(p_business_id,p_venue_id,currency_code); end if;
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
  return result_value;
end $function$
;

CREATE OR REPLACE FUNCTION public.pilot_write_receiving_cost_draft(p_business_id uuid, p_venue_id uuid, p_id uuid, p_expected_revision integer, p_action text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a uuid;r public.pilot_receiving_cost_drafts%rowtype;t timestamptz:=clock_timestamp();old_op public.stock_operations%rowtype;
begin
 a:=stock_internal.lock_receiving_cost_scope(p_business_id,p_venue_id);
 if p_id is null or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 or p_action is null or p_action not in ('save','prepare','abandon') then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 select * into r from public.pilot_receiving_cost_drafts where id=p_id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id for update;
 if found and (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if r.id is null then
 if p_action<>'save' or p_expected_revision<>0 or not stock_internal.valid_receiving_cost_draft(p_value,p_business_id,p_venue_id) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 insert into public.pilot_receiving_cost_drafts values(p_id,p_business_id,p_venue_id,a,1,'draft',p_value,null,t,t) returning * into r;
 elsif p_action='prepare' and r.state in ('prepared','recorded') then
 if r.submission is distinct from p_value or r.revision not in (p_expected_revision,p_expected_revision+1) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 elsif p_action='abandon' and r.state='abandoned' and r.revision in (p_expected_revision,p_expected_revision+1) and (p_value is null or p_value='null'::jsonb) then null;
 elsif p_action='abandon' and r.state='prepared' then
 -- 0169: release a stuck prepared draft (e.g. catalog approval withdrawn) only while NO ledger operation exists for its reserved key.
 if r.revision<>p_expected_revision or (p_value is not null and p_value is distinct from 'null'::jsonb) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 perform stock_internal.lock_receiving_cost_key(p_business_id,p_venue_id,(r.submission->>'operationKey')::uuid);
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=(r.submission->>'operationKey')::uuid) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 update public.pilot_receiving_cost_drafts set submission=null,state='abandoned',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 elsif p_action='save' and r.state='draft' and r.draft=p_value and r.revision in (p_expected_revision,p_expected_revision+1) then null;
 else
 if r.revision<>p_expected_revision or r.state<>'draft' then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 if p_action='save' then
 if not stock_internal.valid_receiving_cost_draft(p_value,p_business_id,p_venue_id) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.pilot_receiving_cost_drafts set draft=p_value,revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 elsif p_action='prepare' then
 if not stock_internal.valid_receiving_cost_submission(r.draft,p_value) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 perform stock_internal.lock_receiving_cost_key(p_business_id,p_venue_id,(p_value->>'operationKey')::uuid);
 if exists(select 1 from public.pilot_receiving_cost_drafts x where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id
 and x.state in ('prepared','recorded') and (x.submission->>'operationKey')::uuid=(p_value->>'operationKey')::uuid and (x.id<>r.id or x.actor_id<>a)) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 select * into old_op from public.stock_operations where owner_tenant_id=p_business_id and venue_id=p_venue_id and operation_key=(p_value->>'operationKey')::uuid;
 if found then
 if old_op.canonical_payload is distinct from stock_internal.receiving_cost_payload(a,p_business_id,p_venue_id,p_value) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 perform stock_internal.assert_receiving_cost_result(a,p_business_id,p_venue_id,p_value,old_op.result);
 -- 0185: nobody gets a delivery ready in a currency that could not be recorded. A delivery already recorded is left alone.
 elsif p_value->'cost' is distinct from 'null'::jsonb then
 perform stock_internal.assert_venue_currency(p_business_id,p_venue_id,p_value#>>'{cost,currency}');
 end if;
 update public.pilot_receiving_cost_drafts set submission=p_value,state='prepared',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 else
 if p_value is not null and p_value is distinct from 'null'::jsonb then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.pilot_receiving_cost_drafts set state='abandoned',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 end if;end if;
 return stock_internal.receiving_cost_response(r);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end $function$
;
notify pgrst,'reload schema';
