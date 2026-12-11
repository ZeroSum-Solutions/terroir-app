begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s3-setup';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_commit_receipt(
  'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000010',
  '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"2","source_ref":"C6 S3 setup R1"}'
);
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select public.pilot_commit_receipt(
  'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','f1539000-0000-4000-8000-000000000011',
  '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000002","package_id":"f1537300-0000-4000-8000-000000000002","package_count":"2","source_ref":"C6 S3 setup R2"}'
);
reset role;
update public.scope_grants set can_correct=true where id='f1536000-0000-4000-8000-000000000002' and can_correct=false and revoked_at is null;
set constraints all immediate;
commit;
