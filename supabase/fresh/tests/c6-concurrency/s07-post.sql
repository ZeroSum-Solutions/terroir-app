begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s7-post';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
begin
  perform public.pilot_commit_receipt(
    'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000022',
    '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000004","package_id":"f1537300-0000-4000-8000-000000000003","package_count":"2","source_ref":"C6 S7 denied after withdrawal"}'
  );
  raise exception using errcode='P0001',message='C6_S7_EXPECTED_ERROR_MISSING';
exception when sqlstate '22023' then
  if sqlerrm is distinct from 'STOCK_APPROVAL_UNAVAILABLE' then
    raise exception using errcode='P0001',message='C6_S7_ERROR_MESSAGE_MISMATCH';
  end if;
end
$$;
with replay as (
  select public.pilot_commit_receipt(
    'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000021',
    '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000004","package_id":"f1537300-0000-4000-8000-000000000003","package_count":"2","source_ref":"C6 S7 command first"}'
  ) result
), stored as (
  select result from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000021'
)
select jsonb_build_object('marker','C6_REPLAY','matches_stored',replay.result=stored.result,'result',replay.result)::text
from replay cross join stored;
commit;
