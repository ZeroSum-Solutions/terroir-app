-- Down 0191: the 0168 begin and count commands are the public ones again, and the baseline rows are dropped. A session begun
-- under 0191 is then passed on unchecked, as one begun before it was.
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) set schema public;
alter function public.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
drop function public.pilot_begin_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb) set schema public;
alter function public.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb) rename to pilot_begin_count;
revoke all on function public.pilot_begin_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_begin_count(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.count_standing(uuid);
drop function stock_internal.count_outside(uuid);
drop table public.pilot_count_baselines;
notify pgrst,'reload schema';
