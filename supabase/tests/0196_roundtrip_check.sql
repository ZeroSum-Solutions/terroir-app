-- Round trip of 0196, after the migration ran again: the baseline table is back, empty, closed and immutable, and propose and
-- confirm are the wrappers with the 0172 ones behind them, closed to everyone. Synthetic checks only.
do $$begin
 if to_regclass('public.agent_count_baselines') is null or (select count(*) from public.agent_count_baselines)<>0
 or not (select relrowsecurity from pg_class where oid='public.agent_count_baselines'::regclass)
 or not exists(select 1 from pg_trigger where tgrelid='public.agent_count_baselines'::regclass and tgname='agent_count_baselines_immutable') then raise exception 'ROUNDTRIP_0196_TABLE';end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r,'public.agent_count_baselines','select,insert,update,delete')) then raise exception 'ROUNDTRIP_0196_TABLE_OPEN';end if;
 if (select prosrc from pg_proc where oid='agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)'::regprocedure) not like '%count_facts%' or (select prosrc from pg_proc where oid='agent_internal.count_confirm(uuid,uuid,uuid,text)'::regprocedure) not like '%count_facts%'
 or to_regprocedure('agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)') is null or to_regprocedure('agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)') is null then raise exception 'ROUNDTRIP_0196_WRAPPERS';end if;
 -- Every command runs as its owner with an empty search path, as it did before.
 if exists(select 1 from pg_proc where oid=any(array['agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm(uuid,uuid,uuid,text)','agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)']::regprocedure[])
 and (not prosecdef or proconfig is distinct from array['search_path=""'])) then raise exception 'ROUNDTRIP_0196_MODE';end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r,unnest(array['agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm(uuid,uuid,uuid,text)','agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text)','agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text)','agent_internal.count_facts(public.agent_proposals)']) f
 where has_function_privilege(r,f,'execute')) then raise exception 'ROUNDTRIP_0196_CLOSED';end if;
end $$;
select 'ok - 0196 round trip';
