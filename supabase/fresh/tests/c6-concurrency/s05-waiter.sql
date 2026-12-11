begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s5-waiter';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select jsonb_build_object('marker','C6_SESSION','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
do $$
begin
  perform public.pilot_commit_receipt(
    'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000009',
    jsonb_build_object('version',1,'kind','replace','receipt_id',(
      select result->>'receipt_id' from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000013'
    ),'reason','C6 S5 losing replacement','approval_id','f1537400-0000-4000-8000-000000000002',
    'package_id','f1537300-0000-4000-8000-000000000002','package_count','2','source_ref','C6 S5 replace second')
  );
  raise exception using errcode='P0001',message='C6_S5_EXPECTED_ERROR_MISSING';
exception when sqlstate '23505' then
  if sqlerrm is distinct from 'STOCK_ALREADY_REVERSED' then
    raise exception using errcode='P0001',message='C6_S5_ERROR_MESSAGE_MISMATCH';
  end if;
end
$$;
select jsonb_build_object('marker','C6_EXPECTED_ERROR','sqlstate','23505','message','STOCK_ALREADY_REVERSED')::text;
rollback;
