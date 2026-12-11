begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s5-holder';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select jsonb_build_object('marker','C6_SESSION','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
select jsonb_build_object('marker','C6_RESULT','result',public.pilot_commit_receipt(
  'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000008',
  jsonb_build_object('version',1,'kind','reverse','receipt_id',(
    select result->>'receipt_id' from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000013'
  ),'reason','C6 S5 reversal wins','source_ref','C6 S5 reverse first')
))::text;
select jsonb_build_object('marker','C6_READY','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
-- Controller sends COMMIT only after 02-lock-observer.sql passes for S5.
