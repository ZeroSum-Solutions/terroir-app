-- Backend O: who waits on whom among the schedule's backends.
select application_name,state,wait_event_type,wait_event,(select array_agg(b.application_name order by b.application_name)
 from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) blocked_by
from pg_stat_activity a where a.application_name like 'terroir-0183-%' order by 1;
