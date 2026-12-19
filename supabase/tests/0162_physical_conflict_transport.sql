-- Exception translation only; all executor replacements are transactional and roll back.
-- The live physical fixture separately proves real service/count/personal stale states.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select plan(5);
select ok(not has_function_privilege('authenticated','stock_internal.pilot_commit_physical_service_0155_transport(uuid,uuid,uuid,jsonb)','EXECUTE'),'authenticated cannot bypass public conflict transport');
select ok(not has_function_privilege('service_role','public.pilot_commit_count(uuid,uuid,uuid,jsonb)','EXECUTE'),'service role cannot bypass actor authority through count transport');
create or replace function stock_internal.pilot_commit_physical_service_0155_transport(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$begin
 raise exception using errcode='40001',message='Synthetic native serialization failure';end $$;
select throws_ok($$select public.pilot_commit_physical_service(null,null,null,'{}')$$,'40001','Synthetic native serialization failure','genuine serialization failure retains original SQLSTATE');
create or replace function stock_internal.pilot_commit_physical_service_0155_transport(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$begin
 raise exception using errcode='40001',message='PHYSICAL_COUNT_STALE_CUTOFF';end $$;
select throws_ok($$select public.pilot_commit_physical_service(null,null,null,'{}')$$,'40001','PHYSICAL_COUNT_STALE_CUTOFF','another endpoint logical error is not broadly translated');
create or replace function stock_internal.pilot_commit_physical_service_0155_transport(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$begin
 raise exception using errcode='40001',message='PHYSICAL_STALE_STATE';end $$;
select throws_ok($$select public.pilot_commit_physical_service(null,null,null,'{}')$$,'PT409','PHYSICAL_STALE_STATE','named service conflict returns final PT409 with original message');
select * from finish();
