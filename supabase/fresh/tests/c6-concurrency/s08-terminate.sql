begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s8-terminator';
do $$
declare
  target_pids integer[];
  terminated boolean;
begin
  select array_agg(pid order by pid) into target_pids
  from pg_catalog.pg_stat_activity
  where datname=current_database() and application_name='c6-s8-holder' and pid<>pg_backend_pid();
  if cardinality(target_pids) is distinct from 1 then
    raise exception using errcode='55000',message='C6_S8_HOLDER_IDENTITY_INVALID';
  end if;
  select pg_catalog.pg_terminate_backend(target_pids[1]) into terminated;
  if terminated is distinct from true then
    raise exception using errcode='55000',message='C6_S8_TERMINATION_FAILED';
  end if;
end
$$;
commit;
