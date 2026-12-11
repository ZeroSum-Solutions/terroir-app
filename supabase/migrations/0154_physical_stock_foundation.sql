-- Additive canonical physical stock. Preserve the admitted receive verifier.
alter table public.scope_grants add column can_service boolean not null default false,
 add column can_count boolean not null default false, add column can_manage_collection boolean not null default false,
 add column can_reconcile_pos boolean not null default false;
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link'));
alter table public.stock_accounts drop constraint stock_accounts_kind_check;
alter table public.stock_accounts drop constraint stock_accounts_unit_kind_check;
alter table public.stock_accounts drop constraint stock_accounts_check;
alter table public.stock_accounts add constraint stock_accounts_kind_check check(kind in
 ('available_sealed','quarantine','external_receipt','opened_packages','opened_volume','consumption','waste'));
alter table public.stock_accounts add constraint stock_accounts_unit_kind_check check
 ((unit_kind='package' and kind in ('available_sealed','quarantine','external_receipt','opened_packages'))
 or (unit_kind='volume_ml' and kind in ('external_receipt','opened_volume','consumption','waste')));
alter table public.stock_accounts add constraint stock_accounts_check check
 ((kind='external_receipt' and custody_location_id is null) or (kind<>'external_receipt' and custody_location_id is not null));
alter table public.stock_postings drop constraint stock_postings_unit_kind_check;
alter table public.stock_postings add constraint stock_postings_unit_kind_check check(unit_kind in ('package','volume_ml'));
alter table public.stock_balances drop constraint stock_balances_unit_kind_check;
alter table public.stock_balances add constraint stock_balances_unit_kind_check check(unit_kind in ('package','volume_ml'));
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements drop constraint stock_movements_check;
alter table public.stock_movements drop constraint stock_movements_operation_id_kind_key;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in
 ('receive','reverse','open','pour','waste','close','undo','count','move'));
alter table public.stock_movements add constraint stock_movements_check check
 ((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and char_length(reason_code) between 1 and 1000)
 or (kind in ('open','pour','waste','close','count','move') and reverses_movement_id is null)
 or (kind='undo' and reverses_movement_id is not null));
create unique index stock_movements_operation_kind_single_key on public.stock_movements(operation_id,kind) where kind not in ('count','move');
create index stock_movements_operation_kind_idx on public.stock_movements(operation_id,kind);

create table public.physical_bottles (
 id uuid primary key default gen_random_uuid(), owner_tenant_id uuid not null,
 venue_id uuid, lot_id uuid not null, wine_id uuid not null references public.pilot_wines(id) on delete restrict,
 custody_location_id uuid not null, lot_ordinal integer not null check(lot_ordinal>0),
 captured_capacity_ml integer not null check(captured_capacity_ml between 50 and 30000),
 remaining_ml integer not null check(remaining_ml>=0), status text not null check(status in ('sealed','open','closed')),
 state_version bigint not null default 0 check(state_version between 0 and 9007199254740990),
 retired boolean not null default false, created_at timestamptz not null default now(),
 unique(id,owner_tenant_id), unique(lot_id,lot_ordinal),
 foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
 foreign key(custody_location_id,owner_tenant_id) references public.custody_locations(id,tenant_id) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 check(remaining_ml<=captured_capacity_ml and (status<>'sealed' or remaining_ml=captured_capacity_ml)
  and (status<>'closed' or remaining_ml=0))
);
create index physical_bottles_scope_idx on public.physical_bottles(owner_tenant_id,venue_id,id) where not retired;
create index physical_bottles_location_idx on public.physical_bottles(custody_location_id,owner_tenant_id);
create index physical_bottles_wine_idx on public.physical_bottles(wine_id);

create table public.physical_stock_events (
 id uuid primary key, operation_id uuid not null, owner_tenant_id uuid not null,
 venue_id uuid, bottle_id uuid, lot_id uuid not null, custody_location_id uuid not null,
 movement_id uuid, event_kind text not null check(event_kind in ('open','pour','waste','close','undo','count','move','sealed_count')),
 entry_ordinal integer not null check(entry_ordinal>=0), actor_ref uuid not null references public.actors(id) on delete restrict,
 before_state jsonb not null check(jsonb_typeof(before_state)='object'),
 after_state jsonb not null check(jsonb_typeof(after_state)='object'),
 occurred_at timestamptz not null, recorded_at timestamptz not null,
 reverses_event_id uuid unique references public.physical_stock_events(id) on delete restrict,
 unique(operation_id,entry_ordinal),
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict,
 foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
 foreign key(custody_location_id,owner_tenant_id) references public.custody_locations(id,tenant_id) on delete restrict,
 foreign key(movement_id,owner_tenant_id) references public.stock_movements(id,owner_tenant_id) on delete restrict
);
create index physical_stock_events_scope_idx on public.physical_stock_events(owner_tenant_id,venue_id,recorded_at,id);
create index physical_stock_events_bottle_idx on public.physical_stock_events(bottle_id,owner_tenant_id);
create index physical_stock_events_lot_idx on public.physical_stock_events(lot_id,owner_tenant_id);
create index physical_stock_events_location_idx on public.physical_stock_events(custody_location_id,owner_tenant_id);
create index physical_stock_events_movement_idx on public.physical_stock_events(movement_id,owner_tenant_id);
create index physical_stock_events_actor_idx on public.physical_stock_events(actor_ref);
create trigger physical_stock_events_immutable before update or delete on public.physical_stock_events
 for each row execute function stock_internal.immutable_history();

create table public.stock_conversions (
 movement_id uuid primary key references public.stock_movements(id) on delete restrict,
 bottle_id uuid not null unique references public.physical_bottles(id) on delete restrict,
 packages_opened bigint not null check(packages_opened=1), volume_per_package_ml integer not null,
 opened_volume_ml bigint not null check(opened_volume_ml=packages_opened*volume_per_package_ml)
);
create trigger stock_conversions_immutable before update or delete on public.stock_conversions
 for each row execute function stock_internal.immutable_history();

create function public.pilot_stock_scope_visible(p_tenant_id uuid,p_venue_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select case when exists(select 1 from public.personal_contexts pc where pc.id=p_tenant_id)
 then p_venue_id is null and scope_internal.scope_visible(p_tenant_id,null)
 else p_venue_id is not null and scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog') end $$;
revoke all on function public.pilot_stock_scope_visible(uuid,uuid) from public,anon,service_role;
grant execute on function public.pilot_stock_scope_visible(uuid,uuid) to authenticated;

create function stock_internal.lock_physical_scope(p_tenant uuid,p_venue uuid,p_capability text)
returns public.scope_grants language plpgsql security definer set search_path='' as $$
declare a uuid; g public.scope_grants%rowtype; k text;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null
  or current_setting('transaction_isolation')<>'read committed' then
  raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED'; end if;
 a:=scope_internal.current_actor_id();
 select sg.* into g from public.scope_grants sg where sg.actor_id=a and sg.tenant_id=p_tenant
 and sg.revoked_at is null and ((p_venue is not null and sg.tenant_kind='business'
  and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=p_venue)))
  or (p_venue is null and sg.tenant_kind='personal' and sg.scope_kind='personal'))
 and case p_capability when 'service' then sg.can_service when 'count' then sg.can_count
 when 'collection' then sg.can_manage_collection when 'pos' then sg.can_reconcile_pos else false end
 order by sg.id limit 1 for no key update;
 if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED'; end if;
 select t.kind into k from public.tenants t where t.id=p_tenant and t.archived_at is null for no key update;
 if not found or (k='personal')<>(p_venue is null) or (k='personal' and not exists
  (select 1 from public.personal_contexts pc where pc.id=p_tenant and pc.owner_actor_id=a)) then
  raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED'; end if;
 if p_venue is not null then
  perform 1 from public.venues v where v.id=p_venue and v.business_id=p_tenant and v.archived_at is null for no key update;
  if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED'; end if;
 end if;
 if a is distinct from scope_internal.current_actor_id() then
  raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED'; end if;
 return g;
end $$;

create function stock_internal.compact_fields(p_value jsonb,p_keys text[])
returns text language sql immutable set search_path='' as $$
 select '{'||coalesce(string_agg(to_jsonb(k)::text||':'||coalesce((p_value->k)::text,'null'),',' order by n),'')||'}'
 from unnest(p_keys) with ordinality x(k,n) $$;
create function stock_internal.bottle_state(p_bottle public.physical_bottles)
returns jsonb language sql immutable set search_path='' as $$ select jsonb_build_object
 ('tenantId',p_bottle.owner_tenant_id,'venueId',p_bottle.venue_id,'bottleId',p_bottle.id,
 'lotId',p_bottle.lot_id,'wineId',p_bottle.wine_id,'capturedCapacityMl',p_bottle.captured_capacity_ml,
 'remainingMl',p_bottle.remaining_ml,'stateVersion',p_bottle.state_version,'status',p_bottle.status) $$;
create function stock_internal.account(p_owner uuid,p_location uuid,p_kind text,p_unit text)
returns uuid language plpgsql set search_path='' as $$ declare a uuid; begin
 insert into public.stock_accounts(owner_tenant_id,custody_location_id,kind,unit_kind)
 values(p_owner,p_location,p_kind,p_unit) on conflict do nothing;
 select id into a from public.stock_accounts where owner_tenant_id=p_owner
 and custody_location_id is not distinct from p_location and kind=p_kind and unit_kind=p_unit and active;
 if a is null then raise exception using errcode='23514',message='PHYSICAL_ACCOUNT_UNAVAILABLE'; end if;
 return a; end $$;
create function stock_internal.project_movement(p_movement uuid,p_time timestamptz)
returns void language plpgsql set search_path='' as $$ declare r record; begin
 for r in select owner_tenant_id,lot_id,account_id,unit_kind,sum(quantity_delta)::bigint delta,count(*) increments
 from public.stock_postings where movement_id=p_movement group by owner_tenant_id,lot_id,account_id,unit_kind order by account_id,lot_id loop
 insert into public.stock_balances values(r.owner_tenant_id,r.lot_id,r.account_id,r.unit_kind,r.delta,r.increments,p_time)
 on conflict on constraint stock_balances_pkey do update set quantity=public.stock_balances.quantity+excluded.quantity,
 posting_version=public.stock_balances.posting_version+excluded.posting_version,updated_at=excluded.updated_at;
 end loop; end $$;

alter function stock_internal.check_operation(uuid) rename to check_receipt_v1;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype; e public.physical_stock_events%rowtype;
begin
 select * into o from public.stock_operations where id=p_id; if not found then return; end if;
 if o.kind in ('receive','reverse','replace') then perform stock_internal.check_receipt_v1(p_id); return; end if;
 if o.payload_sha256<>pg_catalog.sha256(pg_catalog.convert_to(o.canonical_payload::text,'UTF8'))
  or o.canonical_payload->0 is distinct from '1'::jsonb
  or o.canonical_payload->1 is distinct from to_jsonb(o.owner_tenant_id)
  or o.canonical_payload->2 is distinct from coalesce(to_jsonb(o.venue_id),'null'::jsonb)
  or o.canonical_payload->3 is distinct from to_jsonb(o.actor_id)
  or not exists(select 1 from public.scope_grants g where g.id=o.grant_id and g.actor_id=o.actor_id
   and g.tenant_id=o.owner_tenant_id and g.scope_kind=o.grant_scope_kind
   and ((o.venue_id is null and g.scope_kind='personal') or (o.venue_id is not null
    and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=o.venue_id))))) then
  raise exception using errcode='23514',message='PHYSICAL_OPERATION_INTEGRITY'; end if;
 if exists(select 1 from public.stock_movements m where m.operation_id=o.id and
  (m.owner_tenant_id<>o.owner_tenant_id or m.venue_id is distinct from o.venue_id
   or m.actor_id<>o.actor_id or m.grant_id<>o.grant_id or m.grant_scope_kind<>o.grant_scope_kind))
 or exists(select 1 from public.stock_postings p join public.stock_movements m on m.id=p.movement_id
  where m.operation_id=o.id group by p.movement_id,p.lot_id,p.unit_kind having sum(p.quantity_delta::numeric)<>0) then
  raise exception using errcode='23514',message='STOCK_CONSERVATION'; end if;
 for e in select * from public.physical_stock_events where operation_id=o.id loop
  if e.owner_tenant_id<>o.owner_tenant_id or e.venue_id is distinct from o.venue_id or e.actor_ref<>o.actor_id
  or e.recorded_at<>o.committed_at then raise exception using errcode='23514',message='PHYSICAL_EVENT_BINDING'; end if;
 end loop;
 if exists(select 1 from public.stock_postings p join public.stock_movements m on m.id=p.movement_id
 join public.stock_accounts a on a.id=p.account_id left join public.custody_locations c on c.id=a.custody_location_id
 where m.operation_id=o.id and a.kind<>'external_receipt' and
 (c.tenant_id is distinct from o.owner_tenant_id or c.venue_id is distinct from o.venue_id)) then
 raise exception using errcode='23514',message='STOCK_CUSTODY_SCOPE'; end if;
 if exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
 where b.lot_id in(select p.lot_id from public.stock_postings p join public.stock_movements m on m.id=p.movement_id where m.operation_id=o.id)
 and (b.quantity<>(select coalesce(sum(p.quantity_delta::numeric),0) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)
 or b.posting_version<>(select count(*) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)
 or (a.kind<>'external_receipt' and b.quantity<0))) then
 raise exception using errcode='23514',message='STOCK_BALANCE_DRIFT'; end if;
end $$;

create function stock_internal.check_physical_projection() returns trigger language plpgsql security definer set search_path='' as $$
declare b public.physical_bottles%rowtype; endpoint record; l uuid; remaining bigint; sealed bigint; opened_count bigint; latest_state jsonb; latest_location uuid;
begin
 if tg_table_name='physical_bottles' then l:=coalesce(new.lot_id,old.lot_id);
 elsif tg_table_name='physical_stock_events' then l:=new.lot_id; else l:=coalesce(new.lot_id,old.lot_id); end if;
 if not exists(select 1 from public.physical_bottles where lot_id=l) then return null; end if;
 for b in select * from public.physical_bottles where lot_id=l loop
 if not exists(select 1 from public.stock_lots sl join public.custody_locations c on c.id=b.custody_location_id
  join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
  where sl.id=b.lot_id and sl.owner_tenant_id=b.owner_tenant_id and c.tenant_id=b.owner_tenant_id
   and c.venue_id is not distinct from b.venue_id and sl.package_volume_ml=b.captured_capacity_ml
   and rl.identity_snapshot->>'wine_id'=b.wine_id::text) then
  raise exception using errcode='23514',message='PHYSICAL_IDENTITY_INTEGRITY'; end if;
 if not b.retired then
 select pse.after_state,pse.custody_location_id into latest_state,latest_location from public.physical_stock_events pse
 where pse.bottle_id=b.id order by (pse.after_state->>'stateVersion')::bigint desc,pse.recorded_at desc,pse.id desc limit 1;
 if found then
 if latest_state-'custodyLocationId' is distinct from stock_internal.bottle_state(b) or latest_location is distinct from b.custody_location_id then
 raise exception using errcode='23514',message='PHYSICAL_EVENT_STATE_DRIFT';end if;
 elsif b.state_version<>0 or b.status<>'sealed' then raise exception using errcode='23514',message='PHYSICAL_EVENT_STATE_DRIFT';end if;
 end if;
 end loop;
 for endpoint in select distinct custody_location_id from public.physical_bottles where lot_id=l
 union select a.custody_location_id from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=l and a.kind in ('available_sealed','opened_volume','opened_packages') loop
 select coalesce(sum(remaining_ml),0) into remaining from public.physical_bottles
 where lot_id=l and custody_location_id=endpoint.custody_location_id and not retired and status<>'sealed';
 select count(*) into sealed from public.physical_bottles where lot_id=l and custody_location_id=endpoint.custody_location_id and not retired and status='sealed';
 select count(*) into opened_count from public.physical_bottles where lot_id=l and custody_location_id=endpoint.custody_location_id and not retired and status<>'sealed';
 if sealed<>coalesce((select sb.quantity from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=l and a.kind='available_sealed' and a.custody_location_id=endpoint.custody_location_id),0)
 or opened_count<>coalesce((select sb.quantity from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=l and a.kind='opened_packages' and a.custody_location_id=endpoint.custody_location_id),0)
 or remaining<>coalesce((select sb.quantity from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=l and a.kind='opened_volume' and a.custody_location_id=endpoint.custody_location_id),0) then
 raise exception using errcode='23514',message='PHYSICAL_PROJECTION_DRIFT'; end if;
 end loop;
 return null; end $$;
create constraint trigger physical_bottles_projection after insert or update or delete on public.physical_bottles
 deferrable initially deferred for each row execute function stock_internal.check_physical_projection();
create constraint trigger physical_balances_projection after insert or update or delete on public.stock_balances
 deferrable initially deferred for each row execute function stock_internal.check_physical_projection();
create constraint trigger physical_events_integrity after insert on public.physical_stock_events
 deferrable initially deferred for each row execute function stock_internal.check_changed();
-- check_changed dispatches physical events through their parent operation.
create or replace function stock_internal.check_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare op uuid; rec record;
begin
 if tg_table_name='stock_operations' then op:=new.id;
 elsif tg_table_name in ('receipts','stock_movements','physical_stock_events') then op:=new.operation_id;
 elsif tg_table_name='receipt_lines' then select r.operation_id into op from public.receipts r where r.id=new.receipt_id;
 elsif tg_table_name='receipt_line_dispositions' then select r.operation_id into op from public.receipt_lines l join public.receipts r on r.id=l.receipt_id where l.id=new.receipt_line_id;
 elsif tg_table_name='stock_lots' then select r.operation_id into op from public.receipt_line_dispositions d join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where d.id=new.origin_disposition_id;
 elsif tg_table_name='stock_postings' then select m.operation_id into op from public.stock_movements m where m.id=new.movement_id;
 elsif tg_table_name='receipt_money_components' then select r.operation_id into op from public.receipts r where r.id=new.receipt_id;
 elsif tg_table_name='stock_balances' then
 -- Immutable operation/movement/posting inserts validate their parent operation.
 -- A changed projection validates its exact account without rescanning history.
 if exists(select 1 from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id
 where sb.lot_id=coalesce(new.lot_id,old.lot_id) and sb.account_id=coalesce(new.account_id,old.account_id)
 and (sb.quantity is distinct from (select coalesce(sum(sp.quantity_delta::numeric),0) from public.stock_postings sp where sp.lot_id=sb.lot_id and sp.account_id=sb.account_id)
 or sb.posting_version is distinct from (select count(*) from public.stock_postings sp where sp.lot_id=sb.lot_id and sp.account_id=sb.account_id)
 or not exists(select 1 from public.stock_postings sp where sp.lot_id=sb.lot_id and sp.account_id=sb.account_id)
 or (a.kind<>'external_receipt' and sb.quantity<0)))
 or not exists(select 1 from public.stock_balances sb where sb.lot_id=coalesce(new.lot_id,old.lot_id) and sb.account_id=coalesce(new.account_id,old.account_id)) then
 raise exception using errcode='23514',message='STOCK_BALANCE_DRIFT';end if;return null;
 end if;
 perform stock_internal.check_operation(op); return null; end $$;

alter table public.physical_bottles enable row level security;
alter table public.physical_stock_events enable row level security;
alter table public.stock_conversions enable row level security;
create policy physical_bottles_read on public.physical_bottles for select to authenticated
 using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
create policy physical_stock_events_read on public.physical_stock_events for select to authenticated
 using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
create policy stock_conversions_read on public.stock_conversions for select to authenticated
 using(exists(select 1 from public.physical_bottles b where b.id=bottle_id));
create view public.pilot_stock_bottles with(security_invoker=true,security_barrier=true) as
 select b.id bottle_id,b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,l.package_id,b.captured_capacity_ml,
 b.remaining_ml,b.state_version,b.status,b.custody_location_id,c.name location_label,rl.identity_snapshot
 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.custody_locations c on c.id=b.custody_location_id where not b.retired;
create view public.pilot_stock_lots with(security_invoker=true,security_barrier=true) as
 select s.lot_id,s.owner_tenant_id,s.venue_id,s.package_count,s.package_volume_ml,s.identity_snapshot,
 (select count(*) from public.physical_bottles b where b.lot_id=s.lot_id and not b.retired) materialized_count,
 s.custody_location_id,c.name location_label from public.stock_cellar s join public.custody_locations c on c.id=s.custody_location_id;
revoke all on public.physical_bottles,public.physical_stock_events,public.stock_conversions,
 public.pilot_stock_bottles,public.pilot_stock_lots from public,anon,authenticated,service_role;
grant select on public.physical_bottles,public.physical_stock_events,public.stock_conversions,
 public.pilot_stock_bottles,public.pilot_stock_lots to authenticated;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
