-- Execute only with the guarded psql -X -1 -v ON_ERROR_STOP=1 lane.
-- Block writers before the empty-history check.
lock table public.pilot_wine_fact_assertions in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_wine_fact_assertions) then raise exception using errcode='55000',message='WINE_FACTS_DOWN_REQUIRES_EMPTY_HISTORY';end if;
end $$;
drop function public.pilot_assert_wine_facts(uuid,uuid,uuid,jsonb);
drop table public.pilot_wine_fact_assertions;
