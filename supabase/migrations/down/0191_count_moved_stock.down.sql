-- Down 0191: the 0168 count command is the public one again. No row depends on the check, so nothing blocks this step.
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) set schema public;
alter function public.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
