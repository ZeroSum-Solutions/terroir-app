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
 -- The whole body, as 0168 wrote it. src/test/contracts/count-moved-stock-migration.test.ts compares these digests with the file.
 if (select md5(prosrc) from pg_proc where oid='public.pilot_commit_count(uuid,uuid,uuid,jsonb)'::regprocedure)<>'191d65282b8f70a1159d66c092b4dd86'
 or (select md5(prosrc) from pg_proc where oid='public.pilot_begin_count(uuid,uuid,uuid,jsonb)'::regprocedure)<>'facd73b3bc69e790c72a3954b50cf9c2' then raise exception 'ROUNDTRIP_0191_BODY_NOT_RESTORED';end if;
 -- Every command runs as its owner with an empty search path, as it did before.
 if exists(select 1 from pg_proc where oid=any(array['public.pilot_commit_count(uuid,uuid,uuid,jsonb)','public.pilot_begin_count(uuid,uuid,uuid,jsonb)']::regprocedure[])
 and (not prosecdef or proconfig is distinct from array['search_path=""'])) then raise exception 'ROUNDTRIP_0191_RESTORED_MODE';end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r,unnest(array['stock_internal.pilot_commit_count_before_exact_slices(uuid,uuid,uuid,jsonb)','stock_internal.pilot_begin_count_before_exact_slices(uuid,uuid,uuid,jsonb)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0191_RESTORED_CLOSED';end if;
 if exists(select 1 from unnest(array['anon','service_role']) r,unnest(array['public.pilot_commit_count(uuid,uuid,uuid,jsonb)','public.pilot_begin_count(uuid,uuid,uuid,jsonb)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0191_RESTORED_OPEN';end if;
end $$;
