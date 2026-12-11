-- Only the owned disposable target via guarded psql -X -1 -v ON_ERROR_STOP=1.
lock table public.stock_operations,public.pilot_pos_import_batches,public.pilot_pos_import_rows,public.pilot_pos_observations in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_pos_import_batches) or exists(select 1 from public.pilot_pos_import_rows)
 or exists(select 1 from public.stock_operations where kind='pos_import')
 or exists(select 1 from public.pilot_pos_observations where source_system='synthetic_csv_v1')
 then raise exception using errcode='55000',message='POS_IMPORT_DOWN_REQUIRES_EMPTY_EXTENSION';end if;
end $$;
drop function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb);
drop table public.pilot_pos_import_rows;
drop table public.pilot_pos_import_batches;
drop function public.pilot_pos_import_visible(uuid,uuid);
drop function stock_internal.pos_import_changed();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_0162(uuid) rename to check_operation;
revoke all on function stock_internal.check_operation(uuid) from public,anon,authenticated,service_role;
drop function stock_internal.pos_import_review_hash(jsonb);
drop function stock_internal.pos_import_parse(text);
drop function stock_internal.pos_import_ascii(text,integer);
alter table public.pilot_pos_observations drop constraint pilot_pos_observations_import_scope_uq;
alter table public.pilot_pos_observations drop constraint pilot_pos_observations_source_system_check;
alter table public.pilot_pos_observations add constraint pilot_pos_observations_source_system_check check(source_system in ('manual_pos','synthetic_toast'));
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link'));
notify pgrst,'reload schema';
