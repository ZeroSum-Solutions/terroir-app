-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.collection_consents,public.collection_identity_assertions,public.collection_photos,public.pilot_packages,public.receipts in access exclusive mode;
do $$ begin
 if exists(select 1 from public.collection_consents) or exists(select 1 from public.collection_identity_assertions)
 or exists(select 1 from public.collection_photos) or exists(select 1 from storage.objects where bucket_id='collection-evidence')
 or exists(select 1 from public.receipts where venue_id is null)
 or exists(select 1 from public.pilot_packages where private_owner_tenant_id is not null) then
 raise exception using errcode='55000',message='COLLECTION_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop function public.pilot_commit_collection(uuid,uuid,uuid,jsonb);
drop policy collection_evidence_upload on storage.objects;drop policy collection_evidence_read on storage.objects;
drop function public.pilot_collection_object_owner(text);
-- Only remove the migration's empty bucket; never orphan object bytes.
do $empty_bucket$
declare previous_setting text:=current_setting('storage.allow_delete_query',true);
begin
 perform 1 from storage.buckets where id='collection-evidence' for update;
 if exists(select 1 from storage.objects where bucket_id='collection-evidence') then
 raise exception using errcode='55000',message='COLLECTION_DOWN_REQUIRES_EMPTY_EXTENSION';end if;
 perform pg_catalog.set_config('storage.allow_delete_query','true',true);
 delete from storage.buckets where id='collection-evidence';
 perform pg_catalog.set_config('storage.allow_delete_query',coalesce(previous_setting,'false'),true);
exception when others then
 perform pg_catalog.set_config('storage.allow_delete_query',coalesce(previous_setting,'false'),true);raise;
end $empty_bucket$;
drop policy custody_locations_personal_read on public.custody_locations;drop policy receipts_personal_read on public.receipts;
drop table public.collection_photos;drop table public.collection_identity_assertions;drop table public.collection_consents;
drop trigger pilot_approval_private_identity on public.pilot_catalog_approvals;
drop function stock_internal.reject_private_approval();
alter table public.pilot_packages drop column private_owner_tenant_id;
alter table public.receipts alter column venue_id set not null;
alter table public.receipt_lines alter column venue_id set not null,alter column approval_id set not null;
alter table public.stock_movements alter column venue_id set not null;
alter table public.receipts drop constraint receipts_source_system_check;
alter table public.receipts add constraint receipts_source_system_check check(source_system='manual_pilot');
