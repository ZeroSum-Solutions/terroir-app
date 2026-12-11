-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.pilot_count_sessions in access exclusive mode;
do $$ begin
 if exists(select 1 from public.pilot_count_sessions) then raise exception using errcode='55000',message='COUNT_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);drop function public.pilot_begin_count(uuid,uuid,uuid,jsonb);
drop function stock_internal.count_canonical(jsonb);
drop table public.pilot_count_reconciliations;drop table public.pilot_count_lot_snapshots;drop table public.pilot_count_bottle_snapshots;drop table public.pilot_count_sessions;
