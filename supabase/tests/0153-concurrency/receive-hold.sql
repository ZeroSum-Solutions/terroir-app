-- Root controller only: bounded session A, fixture already committed on exact fresh target.
-- Run alongside receive-race.sql; root must verify the backend holds the grant lock before B.
begin;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
 'f1539000-0000-4000-8000-000000000001',
 '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"2","source_ref":"Concurrent synthetic receipt"}');
select pg_sleep(3);
commit;
