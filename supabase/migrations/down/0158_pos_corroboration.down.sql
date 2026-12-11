-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.pilot_pos_observations,public.pilot_pos_links,public.stock_operations in access exclusive mode;
do $$ begin
 if exists(select 1 from public.pilot_pos_observations) or exists(select 1 from public.pilot_pos_links) then
 raise exception using errcode='55000',message='POS_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop function public.pilot_commit_pos(uuid,uuid,uuid,jsonb);drop table public.pilot_pos_links;drop table public.pilot_pos_observations;
