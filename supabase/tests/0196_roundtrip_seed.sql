-- Round trip of 0196, after its down file and before the migration runs again: the 0172 propose and confirm are the ones in use,
-- and nothing of 0196 is left. Sent by scripts/db/sql-suites.mjs rollback, inside its BEGIN ... ROLLBACK.
do $$begin
 if to_regclass('public.agent_count_baselines') is not null or to_regprocedure('agent_internal.count_facts(public.agent_proposals)') is not null
 or to_regprocedure('agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)') is not null or to_regprocedure('agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)') is not null then raise exception 'ROUNDTRIP_0196_LEFT';end if;
 if to_regprocedure('agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)') is null or to_regprocedure('agent_internal.count_confirm(uuid,uuid,uuid,text)') is null then raise exception 'ROUNDTRIP_0196_NOT_RESTORED';end if;
 if (select prosrc from pg_proc where oid='agent_internal.count_confirm(uuid,uuid,uuid,text)'::regprocedure) not like '%pilot_begin_count%'
 or (select prosrc from pg_proc where oid='agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)'::regprocedure) not like '%exact_count_selector%' then raise exception 'ROUNDTRIP_0196_BODY_NOT_RESTORED';end if;
 -- Every command runs as its owner with an empty search path, as it did before.
 if exists(select 1 from pg_proc where oid=any(array['agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm(uuid,uuid,uuid,text)']::regprocedure[])
 and (not prosecdef or proconfig is distinct from array['search_path=""'])) then raise exception 'ROUNDTRIP_0196_RESTORED_MODE';end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r,unnest(array['agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm(uuid,uuid,uuid,text)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0196_RESTORED_CLOSED';end if;
end $$;
