-- Fresh candidate first-write ledger. Requires canonical scope foundation 0152.
-- No provider, transfer, count, personal-receiving or opening command is activated.
alter table public.scope_grants
  add column can_receive boolean not null default false,
  add column can_correct boolean not null default false,
  add column enter_cost boolean not null default false;

create schema stock_internal;
revoke all on schema stock_internal from public, anon, authenticated, service_role;

create table public.custody_locations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  venue_id uuid,
  parent_location_id uuid,
  kind text not null check (kind in ('venue','room','bin','personal_cellar','third_party','transit')),
  name text not null check (name=btrim(name) and char_length(name) between 1 and 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique(id,tenant_id), unique(id,tenant_id,venue_id),
  foreign key(venue_id,tenant_id) references public.venues(id,business_id) on delete restrict,
  foreign key(parent_location_id,tenant_id) references public.custody_locations(id,tenant_id) on delete restrict,
  check(parent_location_id is distinct from id),
  check((kind='venue' and venue_id is not null and parent_location_id is null)
    or (kind='personal_cellar' and venue_id is null and parent_location_id is null)
    or (kind in ('room','bin') and parent_location_id is not null)
    or (kind in ('third_party','transit') and venue_id is null and parent_location_id is null))
);
-- Venue/personal roots and nested locations cannot manufacture a tenant kind.
-- Third-party/transit are owner-managed metadata only; no stock writer is exposed.
create function stock_internal.check_custody_kind() returns trigger language plpgsql set search_path='' as $$
declare tenant_kind text; parent public.custody_locations%rowtype;
begin
  select t.kind into tenant_kind from public.tenants t where t.id=new.tenant_id;
  if (new.kind='venue' and tenant_kind is distinct from 'business')
    or (new.kind='personal_cellar' and tenant_kind is distinct from 'personal')
    or (tenant_kind='personal' and new.venue_id is not null) then
    raise exception using errcode='23514',message='STOCK_CUSTODY_KIND';
  end if;
  if new.kind in ('room','bin') then
    select * into parent from public.custody_locations c where c.id=new.parent_location_id;
    if not found or parent.tenant_id is distinct from new.tenant_id
      or parent.venue_id is distinct from new.venue_id
      or parent.kind not in ('venue','personal_cellar','room','bin') then
      raise exception using errcode='23514',message='STOCK_CUSTODY_PARENT';
    end if;
  end if;
  return new;
end $$;
create trigger custody_locations_kind before insert or update on public.custody_locations
  for each row execute function stock_internal.check_custody_kind();
create unique index custody_locations_venue_root_uq on public.custody_locations(tenant_id,venue_id)
  where kind='venue' and parent_location_id is null;
create index custody_locations_venue_idx on public.custody_locations(venue_id,tenant_id);
create index custody_locations_parent_idx on public.custody_locations(parent_location_id,tenant_id);

create table public.stock_operations (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
  venue_id uuid,
  operation_key uuid not null,
  actor_id uuid not null references public.actors(id) on delete restrict,
  grant_id uuid not null,
  grant_scope_kind text not null,
  kind text not null check(kind in ('receive','reverse','replace')),
  payload_version integer not null check(payload_version=1),
  canonical_payload jsonb not null,
  payload_sha256 bytea not null check(octet_length(payload_sha256)=32),
  result jsonb not null,
  committed_at timestamptz not null,
  unique(id,owner_tenant_id),
  unique(id,owner_tenant_id,venue_id,actor_id,grant_id,grant_scope_kind),
  foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
  foreign key(grant_id,actor_id,owner_tenant_id,grant_scope_kind)
    references public.scope_grants(id,actor_id,tenant_id,scope_kind) on delete restrict,
  check((grant_scope_kind in ('business_all','venue') and venue_id is not null)
    or (grant_scope_kind='personal' and venue_id is null))
);
create unique index stock_operations_business_key_uq on public.stock_operations(owner_tenant_id,venue_id,operation_key) where venue_id is not null;
create unique index stock_operations_personal_key_uq on public.stock_operations(owner_tenant_id,operation_key) where venue_id is null;
create index stock_operations_venue_idx on public.stock_operations(venue_id,owner_tenant_id);
create index stock_operations_actor_idx on public.stock_operations(actor_id);
create index stock_operations_grant_idx on public.stock_operations(grant_id,actor_id,owner_tenant_id,grant_scope_kind);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
  venue_id uuid not null,
  destination_location_id uuid not null,
  operation_id uuid not null unique,
  source_system text not null check(source_system='manual_pilot'),
  source_ref text not null check(source_ref=btrim(source_ref) and char_length(source_ref) between 1 and 400 and source_ref !~ '[[:cntrl:]]'),
  received_by_actor_id uuid not null references public.actors(id) on delete restrict,
  received_at timestamptz not null,
  corrects_receipt_id uuid,
  unique(id,owner_tenant_id), unique(id,owner_tenant_id,venue_id),
  foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
  foreign key(destination_location_id,owner_tenant_id,venue_id) references public.custody_locations(id,tenant_id,venue_id) on delete restrict,
  foreign key(corrects_receipt_id,owner_tenant_id,venue_id) references public.receipts(id,owner_tenant_id,venue_id) on delete restrict
);
create index receipts_owner_idx on public.receipts(owner_tenant_id);
create index receipts_location_idx on public.receipts(destination_location_id,owner_tenant_id,venue_id);
create index receipts_actor_idx on public.receipts(received_by_actor_id);
create index receipts_corrects_idx on public.receipts(corrects_receipt_id,owner_tenant_id,venue_id);

alter table public.pilot_catalog_approvals add constraint pilot_catalog_approvals_stock_identity_uq unique(id,business_id,venue_id,package_id);
create table public.receipt_lines (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null,
  owner_tenant_id uuid not null,
  venue_id uuid not null,
  approval_id uuid not null,
  expected_package_id uuid references public.pilot_packages(id) on delete restrict,
  received_package_id uuid not null references public.pilot_packages(id) on delete restrict,
  received_packages bigint not null check(received_packages between 1 and 2147483647),
  package_volume_ml integer not null check(package_volume_ml between 50 and 30000),
  identity_snapshot jsonb not null check(jsonb_typeof(identity_snapshot)='object'),
  source_line_ref text,
  condition_note text,
  unique(id,owner_tenant_id), unique(id,receipt_id,owner_tenant_id),
  foreign key(receipt_id,owner_tenant_id,venue_id) references public.receipts(id,owner_tenant_id,venue_id) on delete restrict,
  foreign key(approval_id,owner_tenant_id,venue_id,received_package_id)
    references public.pilot_catalog_approvals(id,business_id,venue_id,package_id) on delete restrict
);
create index receipt_lines_receipt_idx on public.receipt_lines(receipt_id,owner_tenant_id,venue_id);
create index receipt_lines_approval_idx on public.receipt_lines(approval_id,owner_tenant_id,venue_id,received_package_id);
create index receipt_lines_expected_idx on public.receipt_lines(expected_package_id);
create index receipt_lines_package_idx on public.receipt_lines(received_package_id);

create table public.receipt_line_dispositions (
  id uuid primary key default gen_random_uuid(),
  receipt_line_id uuid not null,
  owner_tenant_id uuid not null,
  kind text not null check(kind in ('accepted_available','accepted_quarantine','rejected','unresolved')),
  condition_code text not null check(condition_code in ('sound','damaged','unknown')),
  package_count bigint not null check(package_count between 1 and 2147483647),
  unique(id,owner_tenant_id),
  foreign key(receipt_line_id,owner_tenant_id) references public.receipt_lines(id,owner_tenant_id) on delete restrict
);
create index receipt_line_dispositions_line_idx on public.receipt_line_dispositions(receipt_line_id,owner_tenant_id);

create table public.stock_lots (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
  package_id uuid not null references public.pilot_packages(id) on delete restrict,
  package_volume_ml integer not null check(package_volume_ml between 50 and 30000),
  origin_disposition_id uuid not null,
  condition_state text not null check(condition_state in ('sound','damaged','unknown')),
  source_lot_code text,
  best_before_date date,
  parent_lot_id uuid references public.stock_lots(id) on delete restrict,
  lineage_kind text,
  created_at timestamptz not null,
  unique(id,owner_tenant_id),
  foreign key(origin_disposition_id,owner_tenant_id) references public.receipt_line_dispositions(id,owner_tenant_id) on delete restrict,
  check((parent_lot_id is null)=(lineage_kind is null))
);
create index stock_lots_owner_idx on public.stock_lots(owner_tenant_id);
create index stock_lots_package_idx on public.stock_lots(package_id);
create index stock_lots_origin_idx on public.stock_lots(origin_disposition_id,owner_tenant_id);
create index stock_lots_parent_idx on public.stock_lots(parent_lot_id);

create table public.stock_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
  custody_location_id uuid,
  kind text not null check(kind in ('available_sealed','quarantine','external_receipt')),
  unit_kind text not null check(unit_kind='package'),
  active boolean not null default true,
  unique(id,owner_tenant_id,unit_kind),
  foreign key(custody_location_id,owner_tenant_id) references public.custody_locations(id,tenant_id) on delete restrict,
  check((kind='external_receipt' and custody_location_id is null) or (kind in ('available_sealed','quarantine') and custody_location_id is not null))
);
create index stock_accounts_owner_idx on public.stock_accounts(owner_tenant_id);
create index stock_accounts_location_idx on public.stock_accounts(custody_location_id,owner_tenant_id);
create unique index stock_accounts_physical_uq on public.stock_accounts(owner_tenant_id,custody_location_id,kind,unit_kind) where custody_location_id is not null;
create unique index stock_accounts_boundary_uq on public.stock_accounts(owner_tenant_id,kind,unit_kind) where custody_location_id is null;

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
  venue_id uuid not null,
  operation_id uuid not null,
  receipt_id uuid not null,
  kind text not null check(kind in ('receive','reverse')),
  actor_id uuid not null,
  grant_id uuid not null,
  grant_scope_kind text not null,
  occurred_at timestamptz not null,
  source_ref text not null,
  reverses_movement_id uuid unique,
  reason_code text,
  unique(id,owner_tenant_id), unique(operation_id,kind),
  foreign key(operation_id,owner_tenant_id,venue_id,actor_id,grant_id,grant_scope_kind)
    references public.stock_operations(id,owner_tenant_id,venue_id,actor_id,grant_id,grant_scope_kind) on delete restrict,
  foreign key(receipt_id,owner_tenant_id,venue_id) references public.receipts(id,owner_tenant_id,venue_id) on delete restrict,
  foreign key(reverses_movement_id,owner_tenant_id) references public.stock_movements(id,owner_tenant_id) on delete restrict,
  check((kind='receive' and reverses_movement_id is null and reason_code is null)
    or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000))
);
create unique index stock_movements_receipt_receive_uq on public.stock_movements(receipt_id) where kind='receive';
create index stock_movements_owner_idx on public.stock_movements(owner_tenant_id);
create index stock_movements_operation_idx on public.stock_movements(operation_id,owner_tenant_id,venue_id,actor_id,grant_id,grant_scope_kind);
create index stock_movements_receipt_idx on public.stock_movements(receipt_id,owner_tenant_id,venue_id);

create table public.stock_postings (
  id uuid primary key default gen_random_uuid(),
  movement_id uuid not null,
  owner_tenant_id uuid not null,
  lot_id uuid not null,
  account_id uuid not null,
  unit_kind text not null check(unit_kind='package'),
  quantity_delta bigint not null check(quantity_delta<>0 and quantity_delta<> '-9223372036854775808'::bigint),
  posting_ordinal integer not null check(posting_ordinal>0),
  unique(movement_id,posting_ordinal),
  foreign key(movement_id,owner_tenant_id) references public.stock_movements(id,owner_tenant_id) on delete restrict,
  foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
  foreign key(account_id,owner_tenant_id,unit_kind) references public.stock_accounts(id,owner_tenant_id,unit_kind) on delete restrict
);
create index stock_postings_lot_idx on public.stock_postings(lot_id,account_id);
create index stock_postings_account_idx on public.stock_postings(account_id,owner_tenant_id,unit_kind);

create table public.stock_balances (
  owner_tenant_id uuid not null,
  lot_id uuid not null,
  account_id uuid not null,
  unit_kind text not null check(unit_kind='package'),
  quantity bigint not null,
  posting_version bigint not null check(posting_version>0),
  updated_at timestamptz not null,
  primary key(lot_id,account_id),
  foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
  foreign key(account_id,owner_tenant_id,unit_kind) references public.stock_accounts(id,owner_tenant_id,unit_kind) on delete restrict
);
create index stock_balances_account_idx on public.stock_balances(account_id,owner_tenant_id,unit_kind);

create table public.receipt_money_components (
  id uuid primary key default gen_random_uuid(),
  owner_tenant_id uuid not null,
  receipt_id uuid not null,
  receipt_line_id uuid,
  component_kind text not null check(component_kind in ('product','tax','freight','discount','deposit','duty','other')),
  source_amount_text text not null,
  amount_minor bigint,
  currency text not null check(currency ~ '^[A-Z]{3}$'),
  basis text not null check(basis in ('per_package','line_total','document_total')),
  normalization_status text not null check(normalization_status in ('normalized','unresolved')),
  normalization_version text,
  source_ref text not null,
  recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
  recorded_at timestamptz not null,
  foreign key(receipt_id,owner_tenant_id) references public.receipts(id,owner_tenant_id) on delete restrict,
  foreign key(receipt_line_id,receipt_id,owner_tenant_id) references public.receipt_lines(id,receipt_id,owner_tenant_id) on delete restrict,
  check((normalization_status='normalized' and amount_minor is not null and normalization_version is not null and normalization_version='minor_integer_v1')
    or (normalization_status='unresolved' and amount_minor is null and normalization_version is null)),
  check(amount_minor is null or component_kind in ('discount','other') or amount_minor>=0)
);
create index receipt_money_components_receipt_idx on public.receipt_money_components(receipt_id,owner_tenant_id);
create index receipt_money_components_line_idx on public.receipt_money_components(receipt_line_id,receipt_id,owner_tenant_id);
create index receipt_money_components_actor_idx on public.receipt_money_components(recorded_by_actor_id);

create function stock_internal.immutable_history() returns trigger language plpgsql set search_path='' as $$
begin raise exception using errcode='23514',message='STOCK_HISTORY_IMMUTABLE'; end $$;
create trigger stock_operations_immutable before update or delete on public.stock_operations for each row execute function stock_internal.immutable_history();
create trigger receipts_immutable before update or delete on public.receipts for each row execute function stock_internal.immutable_history();
create trigger receipt_lines_immutable before update or delete on public.receipt_lines for each row execute function stock_internal.immutable_history();
create trigger receipt_line_dispositions_immutable before update or delete on public.receipt_line_dispositions for each row execute function stock_internal.immutable_history();
create trigger stock_lots_immutable before update or delete on public.stock_lots for each row execute function stock_internal.immutable_history();
create trigger stock_movements_immutable before update or delete on public.stock_movements for each row execute function stock_internal.immutable_history();
create trigger stock_postings_immutable before update or delete on public.stock_postings for each row execute function stock_internal.immutable_history();
create trigger receipt_money_components_immutable before update or delete on public.receipt_money_components for each row execute function stock_internal.immutable_history();
-- Metadata cannot rebind a historical account/location to another custody scope.
create function stock_internal.immutable_scope() returns trigger language plpgsql set search_path='' as $$
begin
  if (to_jsonb(new)-'active'-'name') is distinct from (to_jsonb(old)-'active'-'name') then
    raise exception using errcode='23514',message='STOCK_SCOPE_IMMUTABLE';
  end if;
  return new;
end $$;
create trigger custody_locations_scope before update on public.custody_locations for each row execute function stock_internal.immutable_scope();
create trigger stock_accounts_scope before update on public.stock_accounts for each row execute function stock_internal.immutable_scope();

create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype; m public.stock_movements%rowtype; lot record; disp record; n bigint;
  new_receipt public.receipts%rowtype; new_line public.receipt_lines%rowtype;
  reverse_effect public.stock_movements%rowtype; receive_effect public.stock_movements%rowtype;
  money public.receipt_money_components%rowtype; expected_command jsonb; expected_result jsonb;
  expected_cost jsonb:='null'::jsonb; command_source text; target_id uuid; event_ids uuid[];
begin
  select * into o from public.stock_operations where id=p_id;
  if not found then return; end if;
  if o.payload_sha256<>pg_catalog.sha256(pg_catalog.convert_to(o.canonical_payload::text,'UTF8')) then
    raise exception using errcode='23514',message='STOCK_PAYLOAD_INTEGRITY';
  end if;
  if o.venue_id is null or not exists(select 1 from public.scope_grants g where g.id=o.grant_id
    and g.actor_id=o.actor_id and g.tenant_id=o.owner_tenant_id and g.scope_kind=o.grant_scope_kind
    and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=o.venue_id))) then
    raise exception using errcode='23514',message='STOCK_GRANT_SCOPE';
  end if;
  if (select count(*) from public.stock_movements where operation_id=o.id) <> (case when o.kind='replace' then 2 else 1 end)
    or (select count(*) from public.receipts where operation_id=o.id) <> (case when o.kind='reverse' then 0 else 1 end)
    or (select count(*) from public.stock_movements where operation_id=o.id and kind='receive') <> (case when o.kind='reverse' then 0 else 1 end)
    or (select count(*) from public.stock_movements where operation_id=o.id and kind='reverse') <> (case when o.kind='receive' then 0 else 1 end) then
    raise exception using errcode='23514',message='STOCK_OPERATION_INCOMPLETE';
  end if;
  -- Version 1 is precisely the admitted single-line accepted/sound manual command.
  -- Later multiline/discrepancy consumers require a new reviewed payload contract.
  select * into reverse_effect from public.stock_movements where operation_id=o.id and kind='reverse';
  select * into receive_effect from public.stock_movements where operation_id=o.id and kind='receive';
  target_id:=reverse_effect.receipt_id;
  command_source:=coalesce(receive_effect.source_ref,reverse_effect.source_ref);
  if exists(select 1 from public.stock_movements sm where sm.operation_id=o.id
    and (sm.source_ref is distinct from command_source or sm.occurred_at is distinct from o.committed_at)) then
    raise exception using errcode='23514',message='STOCK_COMMAND_EFFECT_BINDING';
  end if;
  expected_command:=jsonb_build_object('version',1,'kind',o.kind,'source_ref',command_source);
  if o.kind<>'receive' then
    expected_command:=expected_command||jsonb_build_object('receipt_id',target_id,'reason',reverse_effect.reason_code);
  end if;
  if o.kind<>'reverse' then
    select * into new_receipt from public.receipts where operation_id=o.id;
    if new_receipt.id is distinct from receive_effect.receipt_id
      or new_receipt.corrects_receipt_id is distinct from target_id
      or new_receipt.source_system<>'manual_pilot' or new_receipt.source_ref is distinct from command_source
      or new_receipt.received_by_actor_id<>o.actor_id or new_receipt.received_at is distinct from o.committed_at
      or (select count(*) from public.receipt_lines where receipt_id=new_receipt.id)<>1 then
      raise exception using errcode='23514',message='STOCK_CORRECTION_PROVENANCE';
    end if;
    select * into new_line from public.receipt_lines where receipt_id=new_receipt.id;
    if new_line.expected_package_id is not null or new_line.source_line_ref is not null or new_line.condition_note is not null
      or new_line.identity_snapshot->'package_id' is distinct from to_jsonb(new_line.received_package_id)
      or new_line.identity_snapshot->'volume_ml' is distinct from to_jsonb(new_line.package_volume_ml)
      or (select count(*) from public.receipt_line_dispositions where receipt_line_id=new_line.id)<>1
      or not exists(select 1 from public.receipt_line_dispositions d where d.receipt_line_id=new_line.id
        and d.kind='accepted_available' and d.condition_code='sound' and d.package_count=new_line.received_packages) then
      raise exception using errcode='23514',message='STOCK_COMMAND_LINE_BINDING';
    end if;
    if (select count(*) from public.receipt_money_components where receipt_id=new_receipt.id)>1 then
      raise exception using errcode='23514',message='STOCK_COMMAND_MONEY_BINDING';
    end if;
    select * into money from public.receipt_money_components where receipt_id=new_receipt.id;
    if found then
      if money.receipt_line_id is distinct from new_line.id or money.component_kind<>'product'
        or money.normalization_status<>'normalized' or money.normalization_version is distinct from 'minor_integer_v1'
        or money.basis<>'per_package' or money.source_amount_text is distinct from money.amount_minor::text
        or money.recorded_by_actor_id<>o.actor_id or money.recorded_at is distinct from o.committed_at
        or money.source_ref is distinct from command_source then
        raise exception using errcode='23514',message='STOCK_COMMAND_MONEY_BINDING';
      end if;
      expected_cost:=jsonb_build_object('cost_minor',money.amount_minor::text,'currency',money.currency);
    end if;
    expected_command:=expected_command||jsonb_build_object('approval_id',new_line.approval_id,
      'package_id',new_line.received_package_id,'package_count',new_line.received_packages::text,'cost',expected_cost);
  end if;
  if o.canonical_payload is distinct from jsonb_build_array(1,o.owner_tenant_id,o.venue_id,o.actor_id,expected_command) then
    raise exception using errcode='23514',message='STOCK_COMMAND_PAYLOAD_BINDING';
  end if;
  event_ids:=array_remove(array[reverse_effect.id,receive_effect.id],null);
  expected_result:=jsonb_build_object('version',1,'operation_id',o.id,'operation_key',o.operation_key,'kind',o.kind,
    'receipt_id',new_receipt.id,'reversed_receipt_id',target_id,'event_ids',to_jsonb(event_ids),
    'committed_at',to_char(o.committed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  if o.result is distinct from expected_result then
    raise exception using errcode='23514',message='STOCK_COMMAND_RESULT_BINDING';
  end if;
  for m in select * from public.stock_movements where operation_id=o.id loop
    if (select count(*) from public.stock_postings where movement_id=m.id)<2
      or exists(select 1 from public.stock_postings where movement_id=m.id group by lot_id,unit_kind having sum(quantity_delta::numeric)<>0) then
      raise exception using errcode='23514',message='STOCK_CONSERVATION';
    end if;
    if exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id
      left join public.custody_locations c on c.id=a.custody_location_id
      where p.movement_id=m.id and a.kind<>'external_receipt' and (c.tenant_id is distinct from m.owner_tenant_id or c.venue_id is distinct from m.venue_id)) then
      raise exception using errcode='23514',message='STOCK_CUSTODY_SCOPE';
    end if;
    if m.kind='receive' then
      if exists(select 1 from public.stock_postings p join public.stock_accounts a on a.id=p.account_id
        join public.stock_lots l on l.id=p.lot_id join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
        join public.receipt_lines rl on rl.id=d.receipt_line_id
        where p.movement_id=m.id and (rl.receipt_id<>m.receipt_id
          or (a.kind='external_receipt' and p.quantity_delta>=0)
          or (a.kind<>'external_receipt' and p.quantity_delta<=0)
          or (a.kind='available_sealed' and d.kind<>'accepted_available')
          or (a.kind='quarantine' and d.kind<>'accepted_quarantine'))) then
        raise exception using errcode='23514',message='STOCK_RECEIVE_POSTINGS';
      end if;
    else
      if not exists(select 1 from public.stock_movements orig where orig.id=m.reverses_movement_id and orig.kind='receive'
        and orig.receipt_id=m.receipt_id and orig.venue_id=m.venue_id) then
        raise exception using errcode='23514',message='STOCK_REVERSAL_TARGET';
      end if;
      if exists((select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=m.id
        except all select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=m.reverses_movement_id)
        union all
        (select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=m.reverses_movement_id
        except all select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=m.id)) then
        raise exception using errcode='23514',message='STOCK_REVERSAL_NOT_EXACT';
      end if;
    end if;
  end loop;
  if exists(select 1 from public.receipts r where r.operation_id=o.id and
    (r.received_by_actor_id<>o.actor_id or r.venue_id<>o.venue_id or not exists(select 1 from public.receipt_lines l where l.receipt_id=r.id))) then
    raise exception using errcode='23514',message='STOCK_RECEIPT_INCOMPLETE';
  end if;
  for disp in select d.*,rl.received_packages,rl.received_package_id,rl.package_volume_ml
    from public.receipt_line_dispositions d join public.receipt_lines rl on rl.id=d.receipt_line_id
    join public.receipts r on r.id=rl.receipt_id where r.operation_id=o.id loop
    if (select sum(package_count::numeric) from public.receipt_line_dispositions where receipt_line_id=disp.receipt_line_id)<>disp.received_packages then
      raise exception using errcode='23514',message='STOCK_DISPOSITION_PARTITION';
    end if;
    select coalesce(sum(p.quantity_delta::numeric),0) into n from public.stock_lots l
      join public.stock_postings p on p.lot_id=l.id join public.stock_movements sm on sm.id=p.movement_id
      join public.stock_accounts a on a.id=p.account_id
      where l.origin_disposition_id=disp.id and sm.kind='receive' and a.kind<>'external_receipt';
    if n<>(case when disp.kind in ('accepted_available','accepted_quarantine') then disp.package_count else 0 end)
      or exists(select 1 from public.stock_lots l where l.origin_disposition_id=disp.id
        and (l.package_id<>disp.received_package_id or l.package_volume_ml<>disp.package_volume_ml or l.condition_state<>disp.condition_code
          or not exists(select 1 from public.stock_postings ip join public.stock_movements im on im.id=ip.movement_id
            join public.stock_accounts ia on ia.id=ip.account_id where ip.lot_id=l.id and im.kind='receive' and ia.kind<>'external_receipt' and ip.quantity_delta>0))) then
      raise exception using errcode='23514',message='STOCK_ORIGIN_QUANTITY';
    end if;
  end loop;
  if exists(select 1 from public.receipt_lines rl join public.receipts r on r.id=rl.receipt_id where r.operation_id=o.id
    and not exists(select 1 from public.receipt_line_dispositions d where d.receipt_line_id=rl.id)) then
    raise exception using errcode='23514',message='STOCK_DISPOSITION_MISSING';
  end if;
  for lot in select distinct p.lot_id from public.stock_postings p join public.stock_movements sm on sm.id=p.movement_id where sm.operation_id=o.id loop
    if exists(select 1 from (select p.lot_id,p.account_id,sum(p.quantity_delta::numeric) as expected,count(*) as expected_version
      from public.stock_postings p where p.lot_id=lot.lot_id group by p.lot_id,p.account_id) totals
      left join public.stock_balances b on b.lot_id=totals.lot_id and b.account_id=totals.account_id
      where b.lot_id is null or b.quantity<>totals.expected or b.posting_version<>totals.expected_version) then
      raise exception using errcode='23514',message='STOCK_BALANCE_MISSING_OR_DRIFT';
    end if;
    if exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
      where b.lot_id=lot.lot_id and (b.quantity<>(select coalesce(sum(p.quantity_delta::numeric),0) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)
        or b.posting_version<>(select count(*) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)
        or not exists(select 1 from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id
          and p.owner_tenant_id=b.owner_tenant_id and p.unit_kind=b.unit_kind)
        or (a.kind<>'external_receipt' and b.quantity<0))) then
      raise exception using errcode='23514',message='STOCK_BALANCE_DRIFT';
    end if;
  end loop;
end $$;

create function stock_internal.check_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare op uuid; row_id uuid; rec record;
begin
  if tg_table_name='stock_operations' then op:=new.id;
  elsif tg_table_name in ('receipts','stock_movements') then op:=new.operation_id;
  elsif tg_table_name='receipt_lines' then select r.operation_id into op from public.receipts r where r.id=new.receipt_id;
  elsif tg_table_name='receipt_line_dispositions' then
    select r.operation_id into op from public.receipt_lines l join public.receipts r on r.id=l.receipt_id where l.id=new.receipt_line_id;
  elsif tg_table_name='receipt_money_components' then select r.operation_id into op from public.receipts r where r.id=new.receipt_id;
  elsif tg_table_name='stock_lots' then
    select r.operation_id into op from public.receipt_line_dispositions d join public.receipt_lines l on l.id=d.receipt_line_id
      join public.receipts r on r.id=l.receipt_id where d.id=new.origin_disposition_id;
  elsif tg_table_name='stock_postings' then select m.operation_id into op from public.stock_movements m where m.id=new.movement_id;
  elsif tg_table_name='stock_balances' then
    row_id:=case when tg_op='DELETE' then old.lot_id else new.lot_id end;
    for rec in select distinct m.operation_id from public.stock_postings p join public.stock_movements m on m.id=p.movement_id where p.lot_id=row_id loop
      perform stock_internal.check_operation(rec.operation_id);
    end loop;
    return null;
  end if;
  perform stock_internal.check_operation(op);
  return null;
end $$;
create constraint trigger stock_operations_integrity after insert on public.stock_operations deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger receipts_integrity after insert on public.receipts deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger receipt_lines_integrity after insert on public.receipt_lines deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger dispositions_integrity after insert on public.receipt_line_dispositions deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger stock_lots_integrity after insert on public.stock_lots deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger stock_movements_integrity after insert on public.stock_movements deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger stock_postings_integrity after insert on public.stock_postings deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger stock_balances_integrity after insert or update or delete on public.stock_balances deferrable initially deferred for each row execute function stock_internal.check_changed();
create constraint trigger receipt_money_integrity after insert on public.receipt_money_components deferrable initially deferred for each row execute function stock_internal.check_changed();

create function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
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
end $$;

alter table public.custody_locations enable row level security;
alter table public.stock_operations enable row level security;
alter table public.receipts enable row level security;
alter table public.receipt_lines enable row level security;
alter table public.receipt_line_dispositions enable row level security;
alter table public.stock_lots enable row level security;
alter table public.stock_accounts enable row level security;
alter table public.stock_movements enable row level security;
alter table public.stock_postings enable row level security;
alter table public.stock_balances enable row level security;
alter table public.receipt_money_components enable row level security;
create policy custody_locations_read on public.custody_locations for select to authenticated
  using(active and venue_id is not null and scope_internal.scope_visible(tenant_id,venue_id));
create policy receipts_read on public.receipts for select to authenticated
  using(scope_internal.scope_capability(owner_tenant_id,venue_id,'catalog'));
create policy receipt_lines_read on public.receipt_lines for select to authenticated
  using(exists(select 1 from public.receipts r where r.id=receipt_id));
create policy receipt_dispositions_read on public.receipt_line_dispositions for select to authenticated
  using(exists(select 1 from public.receipt_lines l where l.id=receipt_line_id));
create policy stock_lots_read on public.stock_lots for select to authenticated
  using(exists(select 1 from public.receipt_line_dispositions d where d.id=origin_disposition_id));
create policy stock_accounts_read on public.stock_accounts for select to authenticated
  using(active and ((custody_location_id is not null and exists(select 1 from public.custody_locations c where c.id=custody_location_id))
    or (kind='external_receipt' and scope_internal.scope_visible(owner_tenant_id,null))));
create policy stock_movements_read on public.stock_movements for select to authenticated
  using(exists(select 1 from public.receipts r where r.id=receipt_id));
create policy stock_postings_read on public.stock_postings for select to authenticated
  using(exists(select 1 from public.stock_movements m where m.id=movement_id)
    and exists(select 1 from public.stock_lots l where l.id=lot_id));
create policy stock_balances_read on public.stock_balances for select to authenticated
  using(exists(select 1 from public.stock_lots l where l.id=lot_id));
create policy receipt_money_read on public.receipt_money_components for select to authenticated
  using(exists(select 1 from public.receipts r where r.id=receipt_id
    and scope_internal.scope_capability(r.owner_tenant_id,r.venue_id,'catalog_cost')));

create view public.stock_cellar with(security_invoker=true,security_barrier=true) as
select l.id as lot_id,r.id as receipt_id,r.owner_tenant_id,r.venue_id,a.custody_location_id,
  l.package_id,l.package_volume_ml,rl.identity_snapshot,l.condition_state,b.quantity as package_count,
  b.posting_version,r.received_at,r.source_ref
from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id
join public.stock_balances b on b.lot_id=l.id join public.stock_accounts a on a.id=b.account_id
where a.kind='available_sealed' and b.quantity>0;
create view public.stock_receipt_costs with(security_invoker=true,security_barrier=true) as
select c.id,c.owner_tenant_id,r.venue_id,c.receipt_id,c.receipt_line_id,c.component_kind,
 c.source_amount_text,c.amount_minor,c.currency,c.basis,c.normalization_status,c.normalization_version,c.recorded_at
from public.receipt_money_components c join public.receipts r on r.id=c.receipt_id;

revoke all on public.custody_locations,public.stock_operations,public.receipts,public.receipt_lines,
 public.receipt_line_dispositions,public.stock_lots,public.stock_accounts,public.stock_movements,
 public.stock_postings,public.stock_balances,public.receipt_money_components,public.stock_cellar,public.stock_receipt_costs
 from public,anon,authenticated,service_role;
grant select on public.custody_locations,public.receipts,public.receipt_lines,public.receipt_line_dispositions,
 public.stock_lots,public.stock_accounts,public.stock_movements,public.stock_postings,public.stock_balances,
 public.receipt_money_components,public.stock_cellar,public.stock_receipt_costs to authenticated;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
comment on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) is
 'Candidate business-only manual receive/replay/reverse/replace. Auth-derived actor; one covering grant; whole packages; source minor-unit strings; no hidden cost copying or provider effects. receipt_id is a header, not a lot.';
comment on table public.stock_operations is 'Private immutable payload-bound success/audit receipt. No API-role SELECT; payload may contain restricted money.';
comment on table public.stock_lots is 'Immutable ownership/provenance. Closure derives from ledger, never in-place owner or identity rewriting.';
