begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s11-post';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
begin
  begin
    perform public.pilot_commit_receipt(
      'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000027',
      '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000002","package_id":"f1537300-0000-4000-8000-000000000002","package_count":"2","source_ref":"C6 S11 fresh denial"}'
    );
    raise exception using errcode='P0001',message='C6_S11_FRESH_ERROR_MISSING';
  exception when sqlstate '42501' then
    if sqlerrm is distinct from 'STOCK_PERMISSION_DENIED' then
      raise exception using errcode='P0001',message='C6_S11_FRESH_MESSAGE_MISMATCH';
    end if;
  end;
  begin
    perform public.pilot_commit_receipt(
      'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000026',
      '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000002","package_id":"f1537300-0000-4000-8000-000000000002","package_count":"2","source_ref":"C6 S11 command first"}'
    );
    raise exception using errcode='P0001',message='C6_S11_REPLAY_ERROR_MISSING';
  exception when sqlstate '42501' then
    if sqlerrm is distinct from 'STOCK_PERMISSION_DENIED' then
      raise exception using errcode='P0001',message='C6_S11_REPLAY_MESSAGE_MISMATCH';
    end if;
  end;
end
$$;
select jsonb_build_object('marker','C6_EXPECTED_ERRORS','fresh_sqlstate','42501','fresh_message','STOCK_PERMISSION_DENIED',
  'replay_sqlstate','42501','replay_message','STOCK_PERMISSION_DENIED')::text;
commit;
