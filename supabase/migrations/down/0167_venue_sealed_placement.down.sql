-- Disposable-target guarded reversal. Reverse migration chain; no CASCADE/data deletion.
-- The caller owns the transaction for the complete reverse chain.
select scope_internal.grant_membership_gate(true);
lock table public.scope_grants,public.stock_operations,public.pilot_venue_place_creations,public.pilot_venue_sealed_moves in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_venue_place_creations) or exists(select 1 from public.pilot_venue_sealed_moves)
 or exists(select 1 from public.stock_operations where kind in ('venue_place_create','venue_sealed_move'))
 or exists(select 1 from public.scope_grants where can_manage_places or can_place_sealed) then raise exception using errcode='55000',message='VENUE_PLACES_DOWN_REQUIRES_EMPTY_EXTENSION';end if;
end $$;
drop function public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb);
drop trigger venue_place_row_guard on public.custody_locations;
drop trigger venue_place_hierarchy_integrity on public.custody_locations;
drop table public.pilot_venue_place_creations;
drop table public.pilot_venue_sealed_moves;
drop function stock_internal.venue_place_audit_changed();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_0166(uuid) rename to check_operation;
drop function stock_internal.venue_place_row_guard();
drop function stock_internal.venue_place_hierarchy_changed();
drop function stock_internal.venue_place_path(uuid,uuid,uuid,boolean);
drop function stock_internal.lock_venue_place_scope(uuid,uuid,text);
drop function stock_internal.venue_place_gate(uuid,uuid);
drop function stock_internal.venue_place_command(jsonb);
drop function stock_internal.venue_place_name(text);
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session','collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link','pos_import','pos_import_v2','pos_mapping'));
alter table public.scope_grants drop constraint scope_grants_venue_place_flags;
alter table public.scope_grants drop column can_manage_places,drop column can_place_sealed;
