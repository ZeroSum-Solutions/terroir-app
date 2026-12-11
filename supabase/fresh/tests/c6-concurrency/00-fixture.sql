-- C6 one-time fixture commit on the already-proved C7 restored target.
-- The controller must bind the target and prove this transaction is the only writer.
begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-fixture';
do $$
begin
  if exists(select 1 from auth.users where id::text like 'f1531000-%')
    or exists(select 1 from public.actors where id::text like 'f1532000-%')
    or exists(select 1 from public.operating_groups where id::text like 'f1533000-%')
    or exists(select 1 from public.tenants where id::text like 'f1534000-%')
    or exists(select 1 from public.businesses where id::text like 'f1534000-%')
    or exists(select 1 from public.venues where id::text like 'f1535000-%')
    or exists(select 1 from public.scope_grants where id::text like 'f1536000-%')
    or exists(select 1 from public.pilot_producers where id::text like 'f1537000-%')
    or exists(select 1 from public.pilot_wines where id::text like 'f1537100-%')
    or exists(select 1 from public.pilot_releases where id::text like 'f1537200-%')
    or exists(select 1 from public.pilot_packages where id::text like 'f1537300-%')
    or exists(select 1 from public.pilot_catalog_approvals where id::text like 'f1537400-%')
    or exists(select 1 from public.stock_operations where operation_key::text like 'f1539000-%') then
    raise exception using errcode='55000',message='C6_FIXTURE_COLLISION';
  end if;
end
$$;
\ir ../../../tests/fixtures/0153_stock_ledger.sql
set constraints all immediate;
commit;
