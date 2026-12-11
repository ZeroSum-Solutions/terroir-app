begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s7-setup';
insert into public.pilot_catalog_approvals(
  id,package_id,business_id,venue_id,source_system,source_ref,approved_by
) values(
  'f1537400-0000-4000-8000-000000000004','f1537300-0000-4000-8000-000000000003',
  'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
  'synthetic','C6 S7 fixed approval','f1531000-0000-4000-8000-000000000001'
);
commit;
