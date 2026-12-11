-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- All test connections closed/rolled back or committed by root before this query.
-- Owner SQL + authenticated fixture claims; fixture adds expectedOperations,
-- expectedReceipts,expectedMoneyRows,expectedCandidateRows,expectedPrivateState.
begin;
create function pg_temp.c8_race_fixture() returns jsonb language sql stable as $$ select current_setting('terroir.c8.race')::jsonb $$;
select plan(8);
select is((select count(*) from public.scope_grants where id=(pg_temp.c8_race_fixture()->>'candidateGrantId')::uuid),
 (pg_temp.c8_race_fixture()->>'expectedCandidateRows')::bigint,'candidate membership has exact expected cardinality');
select is((select count(*) from public.stock_operations where owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid and venue_id=(pg_temp.c8_race_fixture()->>'venueId')::uuid
 and operation_key=(pg_temp.c8_race_fixture()->>'operationKey')::uuid),(pg_temp.c8_race_fixture()->>'expectedOperations')::bigint,'no duplicate scoped operation');
select is((select count(*) from public.receipts r join public.stock_operations o on o.id=r.operation_id where o.owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid
 and o.venue_id=(pg_temp.c8_race_fixture()->>'venueId')::uuid and o.operation_key=(pg_temp.c8_race_fixture()->>'operationKey')::uuid),
 (pg_temp.c8_race_fixture()->>'expectedReceipts')::bigint,'exact receipt effect count');
select is((select count(*) from public.stock_movements m join public.stock_operations o on o.id=m.operation_id where o.owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid
 and o.venue_id=(pg_temp.c8_race_fixture()->>'venueId')::uuid and o.operation_key=(pg_temp.c8_race_fixture()->>'operationKey')::uuid and m.kind='receive'),
 (pg_temp.c8_race_fixture()->>'expectedReceipts')::bigint,'one physical receive effect per receipt');
select is((select count(*) from public.receipt_money_components c join public.receipts r on r.id=c.receipt_id join public.stock_operations o on o.id=r.operation_id
 where o.owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid and o.venue_id=(pg_temp.c8_race_fixture()->>'venueId')::uuid
 and o.operation_key=(pg_temp.c8_race_fixture()->>'operationKey')::uuid),(pg_temp.c8_race_fixture()->>'expectedMoneyRows')::bigint,'zero-cost and null-cost component counts stay exact');
select ok(not exists(select 1 from public.stock_postings p join public.stock_movements m on m.id=p.movement_id join public.stock_operations o on o.id=m.operation_id
 where o.operation_key=(pg_temp.c8_race_fixture()->>'operationKey')::uuid and o.owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid
 group by p.movement_id,p.lot_id,p.unit_kind having sum(p.quantity_delta::numeric)<>0),'all resulting postings conserve each lot');
select is((select state from public.pilot_receiving_cost_drafts where id=(pg_temp.c8_race_fixture()->>'privateRecordId')::uuid
 and actor_id=(pg_temp.c8_race_fixture()->>'actorId')::uuid and owner_tenant_id=(pg_temp.c8_race_fixture()->>'tenantId')::uuid
 and venue_id=(pg_temp.c8_race_fixture()->>'venueId')::uuid),pg_temp.c8_race_fixture()->>'expectedPrivateState','owner-only postcondition: recovery advances only after confirmed canonical receipt');
select ok(not exists(select 1 from pg_catalog.pg_locks where locktype='advisory' and classid=164 and objid=1 and objsubid=2 and pid<>pg_backend_pid()),
 'root closed every admitted test transaction; no advisory holders remain');
select * from finish();
rollback;
