-- Backend O: who waits on whom among the schedule's backends, one line for each waiting backend.
select a.application_name||' waits for '||(select string_agg(b.application_name,',' order by b.application_name)
 from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) answer
from pg_stat_activity a where a.application_name like 'terroir-0182-%' and a.wait_event_type='Lock' and cardinality(pg_blocking_pids(a.pid))>0 order by 1;
