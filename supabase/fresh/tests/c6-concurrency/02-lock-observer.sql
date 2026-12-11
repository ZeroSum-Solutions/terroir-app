-- Run only while both fixed application names for one overlap are live.
with pairs(scenario,holder_app,waiter_app,target_kind,target_id) as (values
  ('S1','c6-s1-holder','c6-s1-waiter','grant','f1536000-0000-4000-8000-000000000001'::uuid),
  ('S2','c6-s2-holder','c6-s2-waiter','tenant','f1534000-0000-4000-8000-000000000001'::uuid),
  ('S3','c6-s3-holder','c6-s3-waiter','tenant','f1534000-0000-4000-8000-000000000001'::uuid),
  ('S4','c6-s4-holder','c6-s4-waiter','tenant','f1534000-0000-4000-8000-000000000001'::uuid),
  ('S5','c6-s5-holder','c6-s5-waiter','tenant','f1534000-0000-4000-8000-000000000001'::uuid),
  ('S6','c6-s6-holder','c6-s6-waiter','approval','f1537400-0000-4000-8000-000000000003'::uuid),
  ('S7','c6-s7-holder','c6-s7-waiter','approval','f1537400-0000-4000-8000-000000000004'::uuid),
  ('S10','c6-s10-holder','c6-s10-waiter','grant','f1536000-0000-4000-8000-000000000001'::uuid),
  ('S11','c6-s11-holder','c6-s11-waiter','grant','f1536000-0000-4000-8000-000000000002'::uuid)
), live as (
  select p.*,h.pid holder_pid,h.datname holder_database,h.usename holder_user,
    (select count(*) from pg_catalog.pg_stat_activity hx where hx.application_name=p.holder_app and hx.datname=current_database()) holder_label_count,
    h.backend_xid holder_xid,h.xact_start holder_xact_start,h.state holder_state,
    h.query_id holder_query_id,h.query holder_query,h.wait_event_type holder_wait_type,h.wait_event holder_wait_event,
    w.pid waiter_pid,w.datname waiter_database,w.usename waiter_user,
    w.backend_xid waiter_xid,w.xact_start waiter_xact_start,w.state waiter_state,
    (select count(*) from pg_catalog.pg_stat_activity wx where wx.application_name=p.waiter_app and wx.datname=current_database()) waiter_label_count,
    w.query_id waiter_query_id,w.query waiter_query,w.wait_event_type waiter_wait_type,w.wait_event waiter_wait_event
  from pairs p
  join pg_catalog.pg_stat_activity h on h.application_name=p.holder_app and h.datname=current_database()
  join pg_catalog.pg_stat_activity w on w.application_name=p.waiter_app and w.datname=current_database()
), evidence as (
  select l.*,
    pg_catalog.pg_blocking_pids(l.waiter_pid) blocker_pids,
    case l.target_kind
      when 'tenant' then (select xmax::text from public.tenants where id=l.target_id)
      when 'grant' then (select xmax::text from public.scope_grants where id=l.target_id)
      when 'approval' then (select xmax::text from public.pilot_catalog_approvals where id=l.target_id)
    end target_xmax,
    (select coalesce(jsonb_agg(to_jsonb(x) order by x.locktype,x.database,x.relation,x.page,x.tuple,x.virtualxid,x.transactionid,x.classid,x.objid,x.objsubid),'[]'::jsonb)
     from (select locktype,database,relation,page,tuple,virtualxid,transactionid,classid,objid,objsubid,virtualtransaction,mode,fastpath,waitstart
       from pg_catalog.pg_locks where pid=l.waiter_pid and not granted) x) ungranted_locks
  from live l
)
select jsonb_build_object(
  'scenario',scenario,
  'holder',jsonb_build_object('pid',holder_pid,'database',holder_database,'user',holder_user,'application_name',holder_app,
    'backend_xid',holder_xid,'xact_start',holder_xact_start,'state',holder_state,'query_id',holder_query_id,
    'query',holder_query,'wait_event_type',holder_wait_type,'wait_event',holder_wait_event),
  'waiter',jsonb_build_object('pid',waiter_pid,'database',waiter_database,'user',waiter_user,'application_name',waiter_app,
    'backend_xid',waiter_xid,'xact_start',waiter_xact_start,'state',waiter_state,'query_id',waiter_query_id,
    'query',waiter_query,'wait_event_type',waiter_wait_type,'wait_event',waiter_wait_event),
  'blocking_pids',to_jsonb(blocker_pids),
  'ungranted_locks',ungranted_locks,
  'target',jsonb_build_object('kind',target_kind,'id',target_id,'xmax',target_xmax),
  'checks',jsonb_build_object(
    'one_exact_holder',holder_label_count=1,
    'one_exact_waiter',waiter_label_count=1,
    'distinct_backends',holder_pid<>waiter_pid,
    'holder_transaction_open',holder_xid is not null and holder_xact_start is not null,
    'waiter_on_lock',waiter_wait_type='Lock',
    'only_expected_blocker',blocker_pids=array[holder_pid],
    'waiter_transactionid_matches_holder',exists(select 1 from pg_catalog.pg_locks x where x.pid=waiter_pid and not x.granted and x.locktype='transactionid' and x.transactionid=holder_xid),
    'target_xmax_matches_holder',target_xmax=holder_xid::text
  )
)::text
from evidence
order by scenario;
