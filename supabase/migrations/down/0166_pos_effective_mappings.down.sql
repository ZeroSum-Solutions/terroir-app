-- Root-owned disposable target only, via guarded psql -X -1 -v ON_ERROR_STOP=1.
lock table public.stock_operations,public.pilot_pos_observations,public.pilot_pos_mapping_series,
 public.pilot_pos_mapping_versions,public.pilot_pos_import_v2_batches,public.pilot_pos_import_v2_rows,
 public.pilot_pos_mapping_bindings in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_pos_mapping_series) or exists(select 1 from public.pilot_pos_mapping_versions)
 or exists(select 1 from public.pilot_pos_import_v2_batches) or exists(select 1 from public.pilot_pos_import_v2_rows)
 or exists(select 1 from public.pilot_pos_mapping_bindings) or exists(select 1 from public.stock_operations where kind in ('pos_mapping','pos_import_v2'))
 or exists(select 1 from public.pilot_pos_observations where source_system='synthetic_csv_v2')
 then raise exception using errcode='55000',message='POS_MAPPINGS_DOWN_REQUIRES_EMPTY_EXTENSION';end if;
end $$;
drop function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb);
alter function stock_internal.commit_pos_import_v1(uuid,uuid,uuid,jsonb) rename to pilot_commit_pos_import;
alter function stock_internal.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb);
drop function stock_internal.commit_pos_import_v2(uuid,uuid,uuid,jsonb);
drop trigger pilot_pos_observations_integrity on public.pilot_pos_observations;
drop table public.pilot_pos_mapping_bindings;
drop table public.pilot_pos_import_v2_rows;
drop table public.pilot_pos_import_v2_batches;
drop table public.pilot_pos_mapping_versions;
drop table public.pilot_pos_mapping_series;
drop function stock_internal.pos_c5_changed();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_0165(uuid) rename to check_operation;
revoke all on function stock_internal.check_operation(uuid) from public,anon,authenticated,service_role;
drop function stock_internal.pos_mapping_validate_binding(jsonb,uuid,uuid,boolean);
drop function stock_internal.pos_import_v2_review(jsonb,jsonb);
drop function stock_internal.pos_import_v2_child(jsonb);
drop function stock_internal.pos_csv_family_check(uuid,uuid,integer,jsonb);
drop function stock_internal.pos_csv_family_lock(uuid,uuid,jsonb,boolean);
drop function stock_internal.pos_import_v2_review_hash(jsonb);
drop function stock_internal.pos_import_v2_parse(text);
drop function stock_internal.pos_mapping_ml(text,text,text);
drop function stock_internal.pos_mapping_time(text);
drop function stock_internal.pos_c5_lock_actor();
drop index public.pilot_pos_csv_family_identity;
alter table public.pilot_pos_observations drop constraint pilot_pos_observations_source_system_check;
alter table public.pilot_pos_observations add constraint pilot_pos_observations_source_system_check check(source_system in ('manual_pos','synthetic_toast','synthetic_csv_v1'));
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session','collection_identity','collection_location',
 'collection_move','collection_photo','personal_receive','pos_observe','pos_link','pos_import'));
notify pgrst,'reload schema';
