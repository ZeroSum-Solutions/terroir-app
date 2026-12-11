-- Logical stale-prestate failures are final HTTP conflicts, not transient MVCC failures.
-- PostgREST14 retries custom40001 indefinitely; retain native serialization errors.
-- Primary guidance: https://supabase.com/docs/guides/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b
alter function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) rename to pilot_commit_physical_service_0155_transport;
revoke all on function stock_internal.pilot_commit_physical_service_0155_transport(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_physical_service(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare error_message text;
begin
 return stock_internal.pilot_commit_physical_service_0155_transport(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when serialization_failure then
 get stacked diagnostics error_message=message_text;
 if error_message in ('PHYSICAL_STALE_STATE') then
 raise exception using errcode='PT409',message=error_message;
 end if;
 raise;
end $$;
revoke all on function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) to authenticated;
alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_0161_transport;
revoke all on function stock_internal.pilot_commit_count_0161_transport(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare error_message text;
begin
 return stock_internal.pilot_commit_count_0161_transport(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when serialization_failure then
 get stacked diagnostics error_message=message_text;
 if error_message in ('PHYSICAL_COUNT_STALE_CUTOFF') then
 raise exception using errcode='PT409',message=error_message;
 end if;
 raise;
end $$;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
alter function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_collection(uuid,uuid,uuid,jsonb) rename to pilot_commit_collection_0161_transport;
revoke all on function stock_internal.pilot_commit_collection_0161_transport(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_collection(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare error_message text;
begin
 return stock_internal.pilot_commit_collection_0161_transport(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when serialization_failure then
 get stacked diagnostics error_message=message_text;
 if error_message in ('PHYSICAL_STALE_STATE') then
 raise exception using errcode='PT409',message=error_message;
 end if;
 raise;
end $$;
revoke all on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
