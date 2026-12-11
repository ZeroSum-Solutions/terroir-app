begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s3-holder';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select jsonb_build_object('marker','C6_SESSION','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
select jsonb_build_object('marker','C6_RESULT','result',public.pilot_commit_receipt(
  'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000004',
  jsonb_build_object('version',1,'kind','replace','receipt_id',(
    select result->>'receipt_id' from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000010'
  ),'reason','C6 S3 inverse replacement A','approval_id','f1537400-0000-4000-8000-000000000002',
  'package_id','f1537300-0000-4000-8000-000000000002','package_count','2','source_ref','C6 S3 replacement A')
))::text;
select jsonb_build_object('marker','C6_READY','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
-- Controller sends COMMIT only after 02-lock-observer.sql passes for S3.
