-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
lock table public.stock_operations,public.physical_stock_events,public.pilot_count_sessions in access exclusive mode;
do $$begin
 if exists(select 1 from public.stock_operations where kind not in ('receive','reverse','replace')) or exists(select 1 from public.physical_stock_events) or exists(select 1 from public.pilot_count_sessions)
 then raise exception using errcode='55000',message='PHYSICAL_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop trigger physical_events_chain on public.physical_stock_events;
drop function stock_internal.assert_physical_event_chain();drop index public.physical_events_bottle_version_key;
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_count_0156(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema public;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_pos(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_pos_0158(uuid,uuid,uuid,jsonb) rename to pilot_commit_pos;
alter function stock_internal.pilot_commit_pos(uuid,uuid,uuid,jsonb) set schema public;
grant execute on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_collection(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_collection_0157(uuid,uuid,uuid,jsonb) rename to pilot_commit_collection;
alter function stock_internal.pilot_commit_collection(uuid,uuid,uuid,jsonb) set schema public;
grant execute on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.check_operation(uuid);alter function stock_internal.check_physical_0159(uuid) rename to check_operation;
-- Retain the stronger reverse-reason constraint; loosening it has no useful rollback purpose.
