-- Down 0193: the correction command and the assistant's check are the ones 0164 and 0172 left. No stored row changes.
drop function agent_internal.receipt_counted(uuid,uuid);
alter function agent_internal.receipt_counted_before_person_count(uuid,uuid) rename to receipt_counted;
revoke all on function agent_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;
drop function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb) set schema public;
alter function public.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.receipt_counted(uuid,uuid);
drop function stock_internal.count_stands(uuid);
notify pgrst,'reload schema';
