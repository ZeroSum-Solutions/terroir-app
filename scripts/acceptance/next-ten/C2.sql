-- SOURCE ONLY / UNEXECUTED. Actual canonical synthetic fixture and JWT required.
begin;
select plan(18);
do $$declare f jsonb:=nullif(current_setting('test.c2.fixture',true),'')::jsonb;begin
 if current_setting('test.next_ten.owned_target',true) is distinct from 'reviewed_disposable' or f is null
 or not(f ?& array['actorUserId','actorId','tenantId','venueId','packageId','sealedBottleId','openBottleId','closedBottleId','lotId','placeId','zeroLotId','zeroPlaceId','expectedSealedPackages','expectedPreparedSealed','expectedOpenBottles','expectedRemainingOpenMl','foreignBottleId','foreignLotId','foreignPlaceId','revokedActorUserId'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid
 or not exists(select 1 from public.actors actor where actor.id=(f->>'actorId')::uuid and actor.auth_user_id=auth.uid() and actor.disabled_at is null)
 then raise exception 'C2_ACTUAL_FIXTURE_OR_AUTH_MISSING';end if;
 if not exists(select 1 from public.actors actor where actor.auth_user_id=(f->>'revokedActorUserId')::uuid and actor.id<>(f->>'actorId')::uuid) then raise exception 'C2_ACTUAL_REVOKED_SUBJECT_MISSING';end if;end $$;
create function pg_temp.c2_counts() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_array((select count(*) from public.stock_operations),(select count(*) from public.stock_movements),(select count(*) from public.stock_postings),(select count(*) from public.physical_stock_events),(select count(*) from public.physical_bottles),(select coalesce(sum(remaining_ml),0) from public.physical_bottles),(select coalesce(sum(state_version),0) from public.physical_bottles),(select coalesce(sum(posting_version),0) from public.stock_balances),(select count(*) from public.pilot_pos_observations),(select count(*) from public.pilot_pos_links))
$$;
revoke all on function pg_temp.c2_counts() from public,anon,service_role;
grant execute on function pg_temp.c2_counts() to authenticated;
select set_config('test.c2.before',pg_temp.c2_counts()::text,true);
do $$declare f jsonb:=current_setting('test.c2.fixture')::jsonb;target uuid;begin
 for target in select value::uuid from jsonb_array_elements_text(jsonb_build_array(f->>'sealedBottleId',f->>'openBottleId',f->>'closedBottleId')) loop
 if not exists(select 1 from public.physical_bottles bottle where bottle.id=target and bottle.owner_tenant_id=(f->>'tenantId')::uuid and bottle.venue_id=(f->>'venueId')::uuid and not bottle.retired) then raise exception 'C2_ACTUAL_BOTTLE_MISSING';end if;end loop;
 if not exists(select 1 from public.physical_bottles where id=(f->>'foreignBottleId')::uuid and (owner_tenant_id,venue_id) is distinct from ((f->>'tenantId')::uuid,(f->>'venueId')::uuid)) or not exists(select 1 from public.stock_lots where id=(f->>'foreignLotId')::uuid) or not exists(select 1 from public.custody_locations where id=(f->>'foreignPlaceId')::uuid and (tenant_id,venue_id) is distinct from ((f->>'tenantId')::uuid,(f->>'venueId')::uuid)) then raise exception 'C2_ACTUAL_FOREIGN_MATRIX_MISSING';end if;
end $$;
-- This is the same persisted zero-inclusive canonical receipt/account lineage
-- used by readPhysicalStock, not positive-only stock_cellar or balance inference.
create temporary view c2_sealed with(security_invoker=true) as
 select balance.owner_tenant_id,line.venue_id,balance.lot_id,account.custody_location_id,lot.package_id,balance.quantity
 from public.stock_balances balance join public.stock_accounts account on account.id=balance.account_id and account.owner_tenant_id=balance.owner_tenant_id
 join public.custody_locations location on location.id=account.custody_location_id and location.tenant_id=balance.owner_tenant_id
 join public.stock_lots lot on lot.id=balance.lot_id and lot.owner_tenant_id=balance.owner_tenant_id
 join public.receipt_line_dispositions disposition on disposition.id=lot.origin_disposition_id and disposition.owner_tenant_id=lot.owner_tenant_id
 join public.receipt_lines line on line.id=disposition.receipt_line_id and line.owner_tenant_id=disposition.owner_tenant_id and line.received_package_id=lot.package_id
 join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=line.owner_tenant_id and receipt.venue_id=line.venue_id
 where balance.owner_tenant_id=(current_setting('test.c2.fixture')::jsonb->>'tenantId')::uuid and line.venue_id=(current_setting('test.c2.fixture')::jsonb->>'venueId')::uuid and location.venue_id=line.venue_id and account.kind='available_sealed' and account.unit_kind='package' and balance.unit_kind='package' and account.active and location.active;
grant select on pg_temp.c2_sealed to authenticated;
set local role authenticated;
select is((select status from public.pilot_stock_bottles where bottle_id=(current_setting('test.c2.fixture')::jsonb->>'sealedBottleId')::uuid),'sealed','actual sealed physical bottle is visible');
select is((select status from public.pilot_stock_bottles where bottle_id=(current_setting('test.c2.fixture')::jsonb->>'openBottleId')::uuid),'open','actual opened physical bottle is visible');
select is((select status from public.pilot_stock_bottles where bottle_id=(current_setting('test.c2.fixture')::jsonb->>'closedBottleId')::uuid),'closed','actual closed history is retained but separable');
select is((select quantity from pg_temp.c2_sealed where lot_id=(current_setting('test.c2.fixture')::jsonb->>'lotId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'placeId')::uuid),(current_setting('test.c2.fixture')::jsonb->>'expectedSealedPackages')::bigint,'sealed balance already includes prepared sealed bottle IDs once');
select is((select count(*) from public.pilot_stock_bottles where lot_id=(current_setting('test.c2.fixture')::jsonb->>'lotId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'placeId')::uuid and status='sealed'),(current_setting('test.c2.fixture')::jsonb->>'expectedPreparedSealed')::bigint,'prepared sealed identities are a subset, not an additive quantity');
select ok((select quantity from pg_temp.c2_sealed where lot_id=(current_setting('test.c2.fixture')::jsonb->>'lotId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'placeId')::uuid)>=(current_setting('test.c2.fixture')::jsonb->>'expectedPreparedSealed')::bigint,'unmaterialized remainder cannot subtract more than canonical sealed total');
select is((select count(*) from public.pilot_stock_bottles where owner_tenant_id=(current_setting('test.c2.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c2.fixture')::jsonb->>'venueId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'placeId')::uuid and lot_id=(current_setting('test.c2.fixture')::jsonb->>'lotId')::uuid and package_id=(current_setting('test.c2.fixture')::jsonb->>'packageId')::uuid and status='open'),(current_setting('test.c2.fixture')::jsonb->>'expectedOpenBottles')::bigint,'opened bottle count stays separate from sealed packages');
select is((select coalesce(sum(remaining_ml),0)::bigint from public.pilot_stock_bottles where owner_tenant_id=(current_setting('test.c2.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c2.fixture')::jsonb->>'venueId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'placeId')::uuid and lot_id=(current_setting('test.c2.fixture')::jsonb->>'lotId')::uuid and package_id=(current_setting('test.c2.fixture')::jsonb->>'packageId')::uuid and status='open'),(current_setting('test.c2.fixture')::jsonb->>'expectedRemainingOpenMl')::bigint,'remaining opened ml derives from exact open bottle state');
select is((select quantity from pg_temp.c2_sealed where lot_id=(current_setting('test.c2.fixture')::jsonb->>'zeroLotId')::uuid and custody_location_id=(current_setting('test.c2.fixture')::jsonb->>'zeroPlaceId')::uuid),0::bigint,'persisted zero sealed balance survives sold-out transition');
select ok(exists(select 1 from pg_temp.c2_sealed where lot_id=(current_setting('test.c2.fixture')::jsonb->>'zeroLotId')::uuid and package_id=(current_setting('test.c2.fixture')::jsonb->>'packageId')::uuid),'zero-balance lot still resolves exact canonical receipt package identity');
select is((select count(*) from public.pilot_stock_bottles where bottle_id=(current_setting('test.c2.fixture')::jsonb->>'closedBottleId')::uuid and status in('sealed','open')),0::bigint,'closed bottle contributes no availability');
select ok(not exists(select 1 from public.pilot_stock_bottles where bottle_id=(current_setting('test.c2.fixture')::jsonb->>'foreignBottleId')::uuid) and not exists(select 1 from public.stock_lots where id=(current_setting('test.c2.fixture')::jsonb->>'foreignLotId')::uuid) and not exists(select 1 from public.custody_locations where id=(current_setting('test.c2.fixture')::jsonb->>'foreignPlaceId')::uuid),'real foreign bottle/lot/place denied by caller RLS');
select throws_ok($$select canonical_payload from public.stock_operations limit 1$$,'42501',null,'availability cannot read private operation bodies');
select ok(not exists(select 1 from (select bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,remaining_ml,state_version,status,custody_location_id,location_label,jsonb_build_object('wine_id',identity_snapshot->'wine_id','package_id',identity_snapshot->'package_id','producer_name',identity_snapshot->'producer_name','wine_name',identity_snapshot->'wine_name','vintage_kind',identity_snapshot->'vintage_kind','vintage_year',identity_snapshot->'vintage_year','volume_ml',identity_snapshot->'volume_ml') as identity from public.pilot_stock_bottles where owner_tenant_id=(current_setting('test.c2.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c2.fixture')::jsonb->>'venueId')::uuid) safe where safe.identity-array['wine_id','package_id','producer_name','wine_name','vintage_kind','vintage_year','volume_ml']<>'{}'::jsonb),'safe availability identity projection contains no costs/media/raw source');
select ok(pg_temp.c2_counts()=current_setting('test.c2.before')::jsonb,'availability/filter/reload do not materialize or post stock');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.c2.fixture')::jsonb->>'revokedActorUserId','role','authenticated')::text,true),set_config('request.jwt.claim.sub',current_setting('test.c2.fixture')::jsonb->>'revokedActorUserId',true),set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*) from pg_temp.c2_sealed),0::bigint,'revoked JWT cannot read canonical sealed balances');
select is((select count(*) from public.pilot_stock_bottles where owner_tenant_id=(current_setting('test.c2.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c2.fixture')::jsonb->>'venueId')::uuid),0::bigint,'revoked JWT cannot read physical bottle availability');
reset role;
select ok(pg_temp.c2_counts()=current_setting('test.c2.before')::jsonb,'all permitted and denied reads leave ledger/state unchanged');
select * from finish();
rollback;
-- The actual TypeScript aggregator/C2 tests own multiquery freshness and
-- conflict presentation; SQL does not claim a multiquery read is atomic.
