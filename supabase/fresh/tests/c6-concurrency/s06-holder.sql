begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s6-holder';
select jsonb_build_object('marker','C6_SESSION','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
update public.pilot_catalog_approvals
set withdrawn_at=clock_timestamp(),withdrawn_by='f1531000-0000-4000-8000-000000000001'
where id='f1537400-0000-4000-8000-000000000003' and withdrawn_at is null and withdrawn_by is null;
select jsonb_build_object('marker','C6_READY','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
-- Controller sends COMMIT only after 02-lock-observer.sql passes for S6.
