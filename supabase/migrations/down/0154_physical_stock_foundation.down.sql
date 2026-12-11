-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.stock_operations,public.stock_accounts,public.stock_movements,public.stock_postings,public.stock_balances,public.physical_bottles,public.physical_stock_events,public.scope_grants in access exclusive mode;
-- Empty extension down only; never erase synthetic evidence/history.
do $$ begin
 if exists(select 1 from public.physical_bottles) or exists(select 1 from public.physical_stock_events)
 or exists(select 1 from public.stock_operations where kind not in ('receive','reverse','replace'))
 or exists(select 1 from public.scope_grants where can_service or can_count or can_manage_collection or can_reconcile_pos)
 or exists(select 1 from public.stock_movements where kind not in ('receive','reverse'))
 or exists(select 1 from public.stock_postings where unit_kind<>'package')
 or exists(select 1 from public.stock_balances where unit_kind<>'package')
 or exists(select 1 from public.stock_accounts where unit_kind<>'package' or kind not in ('available_sealed','quarantine','external_receipt')) then
 raise exception using errcode='55000',message='PHYSICAL_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop view public.pilot_stock_lots;drop view public.pilot_stock_bottles;
drop trigger physical_balances_projection on public.stock_balances;
drop function stock_internal.bottle_state(public.physical_bottles);
drop table public.stock_conversions;drop table public.physical_stock_events;drop table public.physical_bottles;
drop function stock_internal.check_physical_projection();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_receipt_v1(uuid) rename to check_operation;
create or replace function stock_internal.check_changed() returns trigger language plpgsql security definer set search_path='' as $$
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

drop function stock_internal.project_movement(uuid,timestamptz);
drop function stock_internal.account(uuid,uuid,text,text);
drop function stock_internal.compact_fields(jsonb,text[]);
drop function stock_internal.lock_physical_scope(uuid,uuid,text);
drop function public.pilot_stock_scope_visible(uuid,uuid);
alter table public.scope_grants drop column can_service,drop column can_count,drop column can_manage_collection,drop column can_reconcile_pos;
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in ('receive','reverse','replace'));
alter table public.stock_accounts drop constraint stock_accounts_kind_check,drop constraint stock_accounts_unit_kind_check,drop constraint stock_accounts_check;
alter table public.stock_accounts add constraint stock_accounts_kind_check check(kind in ('available_sealed','quarantine','external_receipt')),
 add constraint stock_accounts_unit_kind_check check(unit_kind='package'),
 add constraint stock_accounts_check check((kind='external_receipt' and custody_location_id is null) or (kind in ('available_sealed','quarantine') and custody_location_id is not null));
alter table public.stock_postings drop constraint stock_postings_unit_kind_check;alter table public.stock_postings add constraint stock_postings_unit_kind_check check(unit_kind='package');
alter table public.stock_balances drop constraint stock_balances_unit_kind_check;alter table public.stock_balances add constraint stock_balances_unit_kind_check check(unit_kind='package');
drop index public.stock_movements_operation_kind_single_key;
drop index public.stock_movements_operation_kind_idx;
alter table public.stock_movements drop constraint stock_movements_kind_check,drop constraint stock_movements_check;
alter table public.stock_movements add constraint stock_movements_kind_check check(kind in ('receive','reverse')),
 add constraint stock_movements_check check((kind='receive' and reverses_movement_id is null and reason_code is null)
 or (kind='reverse' and reverses_movement_id is not null and reason_code is not null and char_length(reason_code) between 1 and 1000)),
 add constraint stock_movements_operation_id_kind_key unique(operation_id,kind);
