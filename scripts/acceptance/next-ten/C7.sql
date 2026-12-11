-- SOURCE ONLY, UNRUN. Root binds its private manifest-verified synthetic registry
-- and the ACTUAL parsed authenticated CSV response in this same session through
-- terroir.c7.fixture. No psql metacommands or invented IDs. pgTAP required.
-- Context: tenantId, venueId, observationStartedAt, observationCompletedAt,
-- consistency="multiquery", rows=[{kind,status,lotId,locationId,pathIds,
-- bottleId:null|uuid,packageId,wineId,sealedPackages,openBottles,openMl}].
-- rows are additive rows only; root separately checks exact CSV metadata/header.
begin;
select plan(10);
select ok(nullif(current_setting('terroir.c7.fixture',true),'') is not null,
 'owned synthetic registry and actual export context exists');
select ok((nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'consistency')='multiquery'
 and (nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'observationCompletedAt')::timestamptz
 >=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'observationStartedAt')::timestamptz,
 'export records an ordered multiquery observation window');
create temporary view c7_actual as
 select r->>'kind' kind,r->>'status' status,(r->>'lotId')::uuid lot_id,(r->>'locationId')::uuid location_id,
 (r->>'bottleId')::uuid bottle_id,(r->>'packageId')::uuid package_id,(r->>'wineId')::uuid wine_id,
 (r->>'sealedPackages')::bigint sealed_packages,(r->>'openBottles')::bigint open_bottles,(r->>'openMl')::bigint open_ml,r->'pathIds' path_ids
 from jsonb_array_elements(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->'rows') r;
create temporary view c7_expected as
 select 'sealed_remainder'::text kind,'unmaterialized_sealed'::text status,l.id lot_id,c.id location_id,null::uuid bottle_id,l.package_id,
 (rl.identity_snapshot->>'wine_id')::uuid wine_id,
 b.quantity-(select count(*) from public.physical_bottles p where p.lot_id=l.id and p.custody_location_id=c.id and p.status='sealed' and not p.retired) sealed_packages,
 0::bigint open_bottles,0::bigint open_ml
 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=b.owner_tenant_id
 join public.custody_locations c on c.id=a.custody_location_id and c.tenant_id=a.owner_tenant_id
 join public.stock_lots l on l.id=b.lot_id and l.owner_tenant_id=b.owner_tenant_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id and d.owner_tenant_id=l.owner_tenant_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id and rl.owner_tenant_id=d.owner_tenant_id and rl.venue_id=c.venue_id
 join public.receipts r on r.id=rl.receipt_id and r.owner_tenant_id=rl.owner_tenant_id and r.venue_id=rl.venue_id
 where b.owner_tenant_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'tenantId')::uuid
 and c.venue_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'venueId')::uuid
 and b.unit_kind='package' and a.unit_kind='package' and a.kind='available_sealed' and a.active and c.active and b.quantity>=0
 union all
 select 'physical_bottle',p.status,p.lot_id,p.custody_location_id,p.id,l.package_id,p.wine_id,
 case when p.status='sealed' then 1 else 0 end,case when p.status='open' then 1 else 0 end,case when p.status='open' then p.remaining_ml else 0 end
 from public.physical_bottles p join public.stock_lots l on l.id=p.lot_id and l.owner_tenant_id=p.owner_tenant_id
 where p.owner_tenant_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'tenantId')::uuid
 and p.venue_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'venueId')::uuid and not p.retired and p.status in ('sealed','open');
select ok(not exists(select 1 from c7_actual where kind not in ('sealed_remainder','physical_bottle') or status not in ('unmaterialized_sealed','sealed','open')
 or lot_id is null or location_id is null or package_id is null or wine_id is null or sealed_packages is null or open_bottles is null or open_ml is null
 or sealed_packages<0 or open_bottles<0 or open_ml<0), 'all additive rows have exact identity and nonnegative quantities');
select is((select count(*) from c7_actual),(select count(*) from (select distinct kind,lot_id,location_id,bottle_id from c7_actual) d),
 'each exact bottle and lot/place remainder occurs once');
select results_eq('select kind,status,lot_id,location_id,bottle_id,package_id,wine_id,sealed_packages,open_bottles,open_ml from c7_actual order by kind,lot_id,location_id,bottle_id',
 'select kind,status,lot_id,location_id,bottle_id,package_id,wine_id,sealed_packages,open_bottles,open_ml from c7_expected order by kind,lot_id,location_id,bottle_id',
 'actual CSV rows equal the complete live exact-ID projection');
select ok(not exists(select 1 from c7_expected where sealed_packages<0), 'sealed remainder never silently clamps inconsistent observations');
select is((select coalesce(sum(sealed_packages),0)::bigint from c7_actual),(select coalesce(sum(sealed_packages),0)::bigint from c7_expected),
 'sealed additive total counts prepared IDs and unmaterialized remainder once');
select ok(exists(select 1 from c7_actual where kind='sealed_remainder' and sealed_packages=0),
 'synthetic scenario exercises a persisted zero or fully materialized remainder');
with recursive ancestor as (
 select a.location_id,c.id,c.parent_location_id,c.kind,array[c.id] path_ids,1 depth from (select distinct location_id from c7_actual) a
 join public.custody_locations c on c.id=a.location_id and c.tenant_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'tenantId')::uuid
 and c.venue_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'venueId')::uuid and c.active
 union all select a.location_id,p.id,p.parent_location_id,p.kind,array_prepend(p.id,a.path_ids),a.depth+1
 from ancestor a join public.custody_locations p on p.id=a.parent_location_id
 where a.depth<64 and not p.id=any(a.path_ids) and p.active
 and p.tenant_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'tenantId')::uuid
 and p.venue_id=(nullif(current_setting('terroir.c7.fixture',true),'')::jsonb->>'venueId')::uuid)
select ok(not exists(select 1 from c7_actual a where not exists(select 1 from ancestor p where p.location_id=a.location_id
 and p.parent_location_id is null and p.kind='venue' and to_jsonb(p.path_ids)=a.path_ids)), 'location path IDs resolve to the exact venue root');
select ok(not exists(select 1 from c7_actual a join public.physical_bottles p on p.id=a.bottle_id where p.retired or p.status='closed'),
 'closed and retired bottle details are excluded deliberately');
select * from finish();
rollback;
-- Auth/RLS transport, fresh permission loss, concurrent mutation/refusal, no writer
-- side effects and browser download geometry/storage require separate actual proof.
