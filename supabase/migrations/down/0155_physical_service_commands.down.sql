-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.stock_operations in access exclusive mode;
do $$ begin
 if exists(select 1 from public.stock_operations where kind in ('physical_materialize','physical_service')) then
 raise exception using errcode='55000',message='PHYSICAL_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_receipt_v1(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt;
alter function stock_internal.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema public;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_commit_physical_service(uuid,uuid,uuid,jsonb);
drop function public.pilot_materialize_bottles(uuid,uuid,uuid,jsonb);
drop function stock_internal.service_canonical(jsonb);
drop function stock_internal.save_physical_operation(uuid,uuid,uuid,uuid,public.scope_grants,text,jsonb,jsonb,timestamptz);
drop function stock_internal.replay_physical(uuid,uuid,uuid,jsonb);
drop function stock_internal.command_payload(uuid,uuid,uuid,jsonb);
