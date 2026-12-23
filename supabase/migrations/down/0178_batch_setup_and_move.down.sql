-- Down 0178: refuse while any batch set-up or batch move exists. Ledger history is never deleted, and the older checks
-- cannot read these rows. On a database without them the exact 0176 kinds and 0177 checks return.
select scope_internal.grant_membership_gate(true);
lock table public.stock_operations in access exclusive mode;
do $$begin
 if exists(select 1 from public.stock_operations where kind in ('physical_materialize_batch','venue_sealed_batch_move')) then
 raise exception using errcode='55000',message='BATCH_MOVES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb);
drop function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb);
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_before_batches(uuid) rename to check_operation;
drop function stock_internal.check_batch_move(public.stock_operations);
drop function stock_internal.check_setup_batch(public.stock_operations);
drop function stock_internal.batch_move_command(jsonb);
drop function stock_internal.setup_batch_command(jsonb);
drop function stock_internal.lock_setup_scope(uuid,uuid);
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp'));
notify pgrst,'reload schema';
