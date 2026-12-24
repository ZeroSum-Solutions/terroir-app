-- Down 0194: the count command is the one 0191 left. A count that raises a taken-back delivery is recorded again.
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_count_before_reversed_delivery(uuid,uuid,uuid,jsonb) set schema public;
alter function public.pilot_commit_count_before_reversed_delivery(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.lot_delivery_reversed(uuid);
notify pgrst,'reload schema';
