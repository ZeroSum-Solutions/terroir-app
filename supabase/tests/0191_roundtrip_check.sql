-- Round trip of 0191, after the migration ran again: the baseline table is back, empty, closed and immutable, the public
-- commands are the wrappers and the 0168 ones stand behind them, closed to everyone. Synthetic checks only.
do $$begin
 if to_regclass('public.pilot_count_baselines') is null or (select count(*) from public.pilot_count_baselines)<>0
 or not (select relrowsecurity from pg_class where oid='public.pilot_count_baselines'::regclass)
 or not exists(select 1 from pg_trigger where tgrelid='public.pilot_count_baselines'::regclass and tgname='pilot_count_baselines_immutable') then raise exception 'ROUNDTRIP_0191_TABLE';end if;
 if to_regprocedure('stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is null or to_regprocedure('stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is null
 or to_regprocedure('stock_internal.count_outside(uuid)') is null or to_regprocedure('stock_internal.count_standing(uuid)') is null then raise exception 'ROUNDTRIP_0191_FUNCTIONS';end if;
 if (select prosrc from pg_proc where oid='public.pilot_commit_count(uuid,uuid,uuid,jsonb)'::regprocedure) not like '%PHYSICAL_COUNT_STOCK_MOVED%'
 or (select prosrc from pg_proc where oid='public.pilot_begin_count(uuid,uuid,uuid,jsonb)'::regprocedure) not like '%count_outside%' then raise exception 'ROUNDTRIP_0191_WRAPPERS';end if;
 if not has_function_privilege('authenticated','public.pilot_commit_count(uuid,uuid,uuid,jsonb)','execute') or not has_function_privilege('authenticated','public.pilot_begin_count(uuid,uuid,uuid,jsonb)','execute')
 or has_function_privilege('anon','public.pilot_commit_count(uuid,uuid,uuid,jsonb)','execute') or has_function_privilege('anon','public.pilot_begin_count(uuid,uuid,uuid,jsonb)','execute')
 or has_table_privilege('authenticated','public.pilot_count_baselines','select') or has_table_privilege('anon','public.pilot_count_baselines','select')
 or has_function_privilege('authenticated','stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)','execute') then raise exception 'ROUNDTRIP_0191_RIGHTS';end if;
 -- Every command runs as its owner with an empty search path, as it did before.
 if exists(select 1 from pg_proc where oid=any(array['public.pilot_commit_count(uuid,uuid,uuid,jsonb)','public.pilot_begin_count(uuid,uuid,uuid,jsonb)','stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)','stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)']::regprocedure[])
 and (not prosecdef or proconfig is distinct from array['search_path=""'])) then raise exception 'ROUNDTRIP_0191_MODE';end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r,unnest(array['stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)','stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)','stock_internal.count_outside(uuid)','stock_internal.count_standing(uuid)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0191_CLOSED';end if;
 if exists(select 1 from unnest(array['anon','service_role']) r,unnest(array['public.pilot_commit_count(uuid,uuid,uuid,jsonb)','public.pilot_begin_count(uuid,uuid,uuid,jsonb)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0191_OPEN';end if;
 if has_table_privilege('service_role','public.pilot_count_baselines','select,insert,update,delete') then raise exception 'ROUNDTRIP_0191_TABLE_OPEN';end if;
end $$;
select 'ok - 0191 round trip';
