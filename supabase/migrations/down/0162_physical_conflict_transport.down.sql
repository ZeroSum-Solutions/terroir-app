-- Execute only through guarded psql -X -1 -v ON_ERROR_STOP=1. Never regress retained commands.
lock table public.stock_operations in access exclusive mode;
do $$begin
 if exists(select 1 from public.stock_operations where kind not in ('receive','reverse','replace')) then
 raise exception using errcode='55000',message='PHYSICAL_TRANSPORT_DOWN_REQUIRES_EMPTY_EXTENSION';end if;
end $$;
drop function public.pilot_commit_collection(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_collection_0161_transport(uuid,uuid,uuid,jsonb) rename to pilot_commit_collection;
alter function stock_internal.pilot_commit_collection(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_count_0161_transport(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_physical_service_0155_transport(uuid,uuid,uuid,jsonb) rename to pilot_commit_physical_service;
alter function stock_internal.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
