-- Round trip of 0191, after its down file and before the migration runs again: the 0168 begin and count commands are the
-- public ones, and nothing of 0191 is left. Sent by scripts/db/sql-suites.mjs rollback, inside its BEGIN ... ROLLBACK.
do $$begin
 if to_regclass('public.pilot_count_baselines') is not null or to_regprocedure('stock_internal.count_outside(uuid)') is not null
 or to_regprocedure('stock_internal.count_standing(uuid)') is not null
 or to_regprocedure('stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is not null
 or to_regprocedure('stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is not null
 or to_regprocedure('public.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is not null
 or to_regprocedure('public.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb)') is not null then raise exception 'ROUNDTRIP_0191_LEFT';end if;
 if to_regprocedure('public.pilot_commit_count(uuid,uuid,uuid,jsonb)') is null or to_regprocedure('public.pilot_begin_count(uuid,uuid,uuid,jsonb)') is null
 or to_regprocedure('stock_internal.pilot_commit_count_before_exact_slices(uuid,uuid,uuid,jsonb)') is null
 or to_regprocedure('stock_internal.pilot_begin_count_before_exact_slices(uuid,uuid,uuid,jsonb)') is null then raise exception 'ROUNDTRIP_0191_NOT_RESTORED';end if;
 if not has_function_privilege('authenticated','public.pilot_commit_count(uuid,uuid,uuid,jsonb)','execute') or not has_function_privilege('authenticated','public.pilot_begin_count(uuid,uuid,uuid,jsonb)','execute')
 or has_function_privilege('anon','public.pilot_commit_count(uuid,uuid,uuid,jsonb)','execute') or has_function_privilege('anon','public.pilot_begin_count(uuid,uuid,uuid,jsonb)','execute') then
  raise exception 'ROUNDTRIP_0191_RIGHTS_NOT_RESTORED';end if;
end $$;
