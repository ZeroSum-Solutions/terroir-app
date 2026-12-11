with candidates as (
  select * from pg_catalog.pg_stat_activity
  where datname=current_database() and application_name='c6-s8-holder'
)
select jsonb_build_object(
  'scenario','S8','pid',a.pid,'database',a.datname,'user',a.usename,'application_name',a.application_name,
  'backend_xid',a.backend_xid,'xact_start',a.xact_start,'state',a.state,'query_id',a.query_id,'query',a.query,
  'wait_event_type',a.wait_event_type,'wait_event',a.wait_event,
  'locks',(select coalesce(jsonb_agg(to_jsonb(x) order by x.locktype,x.database,x.relation,x.page,x.tuple,x.transactionid),'[]'::jsonb)
    from (select locktype,database,relation,page,tuple,transactionid,virtualxid,mode,granted,fastpath,waitstart from pg_catalog.pg_locks where pid=a.pid) x),
  'uncommitted_operation_invisible',not exists(select 1 from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000023'),
  'checks',jsonb_build_object('one_exact_backend',(select count(*)=1 from candidates),'transaction_open',a.backend_xid is not null and a.xact_start is not null)
)::text
from candidates a;
