-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Independent observer O; root supplies actual pids as a JSON integer array.
-- No query text, cost values, JWTs or private request bodies are selected.
select a.pid,a.backend_xid::text,a.state,a.wait_event_type,a.wait_event,pg_blocking_pids(a.pid) as blockers
from pg_catalog.pg_stat_activity a where a.pid in(select value::integer from jsonb_array_elements_text(current_setting('terroir.c8.race_pids')::jsonb));
select l.pid,l.locktype,l.mode,l.granted,l.relation::regclass::text,l.transactionid::text,l.classid,l.objid,l.objsubid
from pg_catalog.pg_locks l where l.pid in(select value::integer from jsonb_array_elements_text(current_setting('terroir.c8.race_pids')::jsonb))
order by l.pid,l.locktype,l.mode,l.granted;
-- Fixed two-int advisory tag: classid=164,objid=1,objsubid=2.
-- ShareLock=receiver; ExclusiveLock=grant mutation. Neither try-lock may wait.
