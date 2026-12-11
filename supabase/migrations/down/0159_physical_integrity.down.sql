-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.stock_operations in access exclusive mode;
do $$ begin
 if exists(select 1 from public.stock_operations where kind not in ('receive','reverse','replace')) then
 raise exception using errcode='55000',message='PHYSICAL_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop view public.pilot_receipt_history;
drop trigger stock_conversions_integrity on public.stock_conversions;drop function stock_internal.check_conversion_changed();
drop function stock_internal.check_operation(uuid);alter function stock_internal.check_extension_core(uuid) rename to check_operation;
drop function stock_internal.assert_volume_effect(uuid,uuid,uuid,bigint,text);
drop trigger pilot_packages_private_immutable on public.pilot_packages;drop function stock_internal.private_identity_immutable();
drop trigger physical_bottles_identity_immutable on public.physical_bottles;drop function stock_internal.physical_identity_immutable();
drop trigger stock_movements_receipt_scope on public.stock_movements;drop function stock_internal.movement_receipt_scope();
drop trigger receipts_scope on public.receipts;drop trigger receipt_lines_scope on public.receipt_lines;drop function stock_internal.receipt_scope();
alter table public.stock_movements drop constraint stock_movements_operation_owner_fk,drop constraint stock_movements_receipt_owner_fk;
alter table public.receipt_lines drop constraint receipt_lines_receipt_owner_fk;
alter table public.receipts drop constraint receipts_location_owner_fk;
