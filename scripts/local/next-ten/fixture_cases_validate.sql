-- Body inside binder/validation DO: c=base common, cases=complete extension.
if cases->>'version' is distinct from '1' or not(cases ?& array['fixture','business_fixture','personal_fixture','account_race','race_inputs']) then raise exception 'CASES_COMPLETE_C10_REQUIRED';end if;
f:=cases->'fixture';
if not exists(select 1 from public.venues v join public.tenants t on t.id=v.business_id where v.id=(f->>'venueId')::uuid and v.business_id=(c->>'tenantId')::uuid and v.archived_at is null and t.archived_at is null
 and v.name='Owned cases '||(c->>'runId')||' c10_sql') or f->>'actorId' is distinct from c->>'actorId' or f->>'actorUserId' is distinct from c->>'actorUserId'
 or f->>'tenantId' is distinct from c->>'tenantId' then raise exception 'CASES_C10_SCOPE_STALE';end if;
if not exists(select 1 from public.pilot_catalog_approvals where id=(f->>'approvalId')::uuid and business_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and package_id=(c->>'packageId')::uuid and withdrawn_at is null and effective_from<=current_date and (effective_to is null or effective_to>=current_date)) then raise exception 'CASES_C10_APPROVAL_STALE';end if;
if not exists(select 1 from public.pilot_count_exact_selectors x join public.pilot_count_sessions s on s.id=x.session_id join public.stock_operations o on o.id=x.operation_id
 where x.session_id=(f->>'sessionId')::uuid and x.owner_tenant_id=(f->>'tenantId')::uuid and x.venue_id=(f->>'venueId')::uuid and x.auth_user_id=(f->>'actorUserId')::uuid and x.captured_actor_id=(f->>'actorId')::uuid
 and o.operation_key=(f->>'operationKey')::uuid and o.actor_id=x.captured_actor_id and o.owner_tenant_id=x.owner_tenant_id and o.venue_id=x.venue_id and o.kind='count_session'
 and x.selector=f->'selector' and x.selector=stock_internal.exact_count_selector(f->'selector') and s.cutoff=x.captured_at and o.committed_at=x.captured_at
 and x.bottle_snapshots=o.result->'bottles' and x.lot_snapshots=o.result->'lots' and jsonb_array_length(x.bottle_snapshots)>=1 and jsonb_array_length(x.lot_snapshots)>=2
 and not exists(select 1 from public.pilot_count_reconciliations where session_id=x.session_id)) then raise exception 'CASES_C10_EXACT_SESSION_STALE';end if;
perform stock_internal.check_operation(operation_id) from public.pilot_count_exact_selectors where session_id=(f->>'sessionId')::uuid;
for item in select value from jsonb_array_elements(f->'selector'->'bottleIds') loop
 if not exists(select 1 from public.physical_bottles where id=(item#>>'{}')::uuid and owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and status='open' and not retired) then raise exception 'CASES_C10_SELECTED_BOTTLE_STALE';end if;
end loop;
if exists(select 1 from public.pilot_count_exact_selectors x cross join lateral jsonb_array_elements(x.bottle_snapshots) snap
 left join public.physical_bottles b on b.id=(snap->>'bottleId')::uuid and b.owner_tenant_id=x.owner_tenant_id and b.venue_id=x.venue_id
 where x.session_id=(f->>'sessionId')::uuid and (b.id is null or stock_internal.bottle_state(b) is distinct from snap)) then raise exception 'CASES_C10_FULL_BOTTLE_SNAPSHOT_STALE';end if;
for item in select value from jsonb_array_elements(f->'selector'->'lotLocations') loop
 if not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id
 join public.pilot_count_exact_selectors x on x.session_id=(f->>'sessionId')::uuid
 where b.lot_id=(item->>'lotId')::uuid and a.custody_location_id=(item->>'custodyLocationId')::uuid and a.owner_tenant_id=(f->>'tenantId')::uuid and p.venue_id=(f->>'venueId')::uuid
 and a.kind='available_sealed' and a.unit_kind='package' and b.unit_kind='package' and a.active and p.active
 and exists(select 1 from jsonb_array_elements(x.lot_snapshots) snap where snap->'lotId'=item->'lotId' and snap->'custodyLocationId'=item->'custodyLocationId' and (snap->>'packageCount')::bigint=b.quantity and (snap->>'postingVersion')::bigint=b.posting_version)) then raise exception 'CASES_C10_SELECTED_PAIR_STALE';end if;
end loop;
if not exists(select 1 from public.physical_bottles where id=(f->>'unselectedBottleId')::uuid and owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and status='open' and not retired)
 or f->'selector'->'bottleIds' ? (f->>'unselectedBottleId')
 or not exists(select 1 from public.physical_bottles where id=(f->>'closedBottleId')::uuid and owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and status='closed' and remaining_ml=0)
 or exists(select 1 from jsonb_array_elements(f->'selector'->'lotLocations') p where p->>'custodyLocationId'=f->>'unselectedLocationId') then raise exception 'CASES_C10_UNSELECTED_STALE';end if;
if not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id
 where b.lot_id=(f->>'unselectedLotId')::uuid and a.id=(f->>'wrongAccountId')::uuid and p.id=(f->>'unselectedLocationId')::uuid and p.venue_id=(f->>'venueId')::uuid
 and b.owner_tenant_id=(f->>'tenantId')::uuid and a.owner_tenant_id=b.owner_tenant_id and a.active and p.active and a.kind='available_sealed' and a.unit_kind='package' and b.quantity=1) then raise exception 'CASES_C10_REAL_ACCOUNT_STALE';end if;
for role_name,item in select key,value from jsonb_each(f) where key in('unsupportedSelector','unpreparedSelector') loop
 if jsonb_array_length(item->'lotLocations')<>1 or jsonb_array_length(item->'bottleIds')<>0 then raise exception 'CASES_C10_NEGATIVE_SELECTOR_SHAPE';end if;
 if not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id
 where b.lot_id=(item->'lotLocations'->0->>'lotId')::uuid and p.id=(item->'lotLocations'->0->>'custodyLocationId')::uuid and p.venue_id=(f->>'venueId')::uuid and b.owner_tenant_id=(f->>'tenantId')::uuid
 and a.kind='available_sealed' and a.active and p.active and b.unit_kind='package' and case role_name when 'unsupportedSelector' then b.quantity>1000 else b.quantity between 1 and 1000 and not exists(select 1 from public.physical_bottles where lot_id=b.lot_id) end) then raise exception 'CASES_C10_NEGATIVE_TARGET_STALE';end if;
end loop;
if not exists(select 1 from public.physical_bottles where id=(f->'foreignSelector'->'bottleIds'->>0)::uuid and owner_tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid and not retired)
 or f->>'otherAuthUserId' is distinct from c->'roles'->'cost'->>'actorUserId' then raise exception 'CASES_C10_FOREIGN_ACCOUNT_STALE';end if;
if jsonb_array_length(f->'splitSessionIds')<>2 or (select count(distinct v) from jsonb_array_elements_text(f->'splitSessionIds') v)<>2
 or (select count(*) from public.pilot_count_lot_snapshots where session_id in(select v::uuid from jsonb_array_elements_text(f->'splitSessionIds')v) and lot_id=(f->>'manyLotId')::uuid)<>101
 or (select count(distinct (lot_id,custody_location_id)) from public.pilot_count_lot_snapshots where session_id in(select v::uuid from jsonb_array_elements_text(f->'splitSessionIds')v))<>101 then raise exception 'CASES_C10_101_SPLIT_REQUIRED';end if;
if (select count(*) from public.physical_bottles where owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and status='open' and not retired)
 +(select count(*) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id
 where b.owner_tenant_id=(f->>'tenantId')::uuid and p.venue_id=(f->>'venueId')::uuid and a.kind='available_sealed' and a.unit_kind='package' and b.unit_kind='package' and a.active and p.active and b.quantity between 0 and 1000
 and b.quantity=(select count(*) from public.physical_bottles pb where pb.lot_id=b.lot_id and pb.custody_location_id=p.id and pb.status='sealed' and not pb.retired))<(f->>'minimumEligible')::integer then raise exception 'CASES_C10_251_ACTUAL_ELIGIBLE_REQUIRED';end if;
for item in select to_jsonb(x) from public.pilot_count_exact_selectors x where session_id in(select v::uuid from jsonb_array_elements_text(f->'splitSessionIds')v) loop
 if item->>'owner_tenant_id'<>f->>'tenantId' or item->>'venue_id'<>f->>'venueId' or item->>'auth_user_id'<>f->>'actorUserId' or exists(select 1 from public.pilot_count_reconciliations where session_id=(item->>'session_id')::uuid) then raise exception 'CASES_C10_SPLIT_SCOPE_STALE';end if;
 perform stock_internal.check_operation((item->>'operation_id')::uuid);
end loop;
if cases->'account_race'->>'accountId' is distinct from (select lot_account_bindings->0->>'accountId' from public.pilot_count_exact_selectors where session_id=(f->>'sessionId')::uuid) then raise exception 'CASES_C10_RACE_ACCOUNT_STALE';end if;
if cases->'race_inputs'->>'grantId' is distinct from c->'roles'->'permitted'->>'grantId'
 or not exists(select 1 from public.pilot_count_exact_selectors x join public.stock_operations o on o.id=x.operation_id
 where x.session_id=(f->>'sessionId')::uuid and o.grant_id=(cases->'race_inputs'->>'grantId')::uuid and o.actor_id=(c->>'actorId')::uuid
 and o.owner_tenant_id=(c->>'tenantId')::uuid and o.venue_id=(f->>'venueId')::uuid) then raise exception 'CASES_C10_RACE_AUTHORITY_STALE';end if;
item:=cases->'business_fixture';
if not exists(select 1 from public.venues where id=(item->>'venueId')::uuid and business_id=(c->>'tenantId')::uuid and name='Owned cases '||(c->>'runId')||' c10_business' and archived_at is null)
 or exists(select 1 from public.stock_operations where owner_tenant_id=(c->>'tenantId')::uuid and operation_key=(item->>'receiptOperationKey')::uuid)
 or item->'receiptCommand' is distinct from jsonb_build_object('version',1,'kind','receive','approval_id',item->'approvalId','package_id',c->'packageId','package_count','11','source_ref','Owned C10 stale integration','cost',null) then raise exception 'CASES_C10_BUSINESS_COMMAND_STALE';end if;
if not exists(select 1 from public.pilot_catalog_approvals a where a.id=(item->>'approvalId')::uuid and a.package_id=(c->>'packageId')::uuid
 and a.business_id=(c->>'tenantId')::uuid and a.venue_id=(item->>'venueId')::uuid and a.withdrawn_at is null and a.effective_from<=current_date
 and (a.effective_to is null or a.effective_to>=current_date)) then raise exception 'CASES_C10_BUSINESS_APPROVAL_STALE';end if;
for role_name in select unnest(array['placeP','placeQ','placeR']) loop
 if not exists(select 1 from public.custody_locations where id=(item->>role_name)::uuid and tenant_id=(c->>'tenantId')::uuid and venue_id=(item->>'venueId')::uuid and active and ((role_name='placeP' and kind='venue') or (role_name<>'placeP' and kind='room' and parent_location_id=(item->>'placeP')::uuid))) then raise exception 'CASES_C10_BUSINESS_PLACE_STALE';end if;
end loop;
item:=cases->'personal_fixture';
if not exists(select 1 from public.personal_contexts pc join public.tenants t on t.id=pc.id where pc.id=(item->>'tenantId')::uuid and pc.owner_actor_id=(c->>'actorId')::uuid and t.kind='personal' and t.archived_at is null and t.name='Owned cases personal '||(c->>'runId'))
 or not exists(select 1 from public.scope_grants where tenant_id=(item->>'tenantId')::uuid and actor_id=(c->>'actorId')::uuid and scope_kind='personal' and can_count and can_manage_collection and not can_view_catalog and revoked_at is null)
 or not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where b.lot_id=(item->>'lotId')::uuid and b.owner_tenant_id=(item->>'tenantId')::uuid and a.custody_location_id=(item->>'placeId')::uuid and a.kind='available_sealed' and a.active and b.quantity=2)
 or (select count(*) from public.physical_bottles where lot_id=(item->>'lotId')::uuid and owner_tenant_id=(item->>'tenantId')::uuid and venue_id is null and custody_location_id=(item->>'placeId')::uuid and status='sealed' and not retired)<>2 then raise exception 'CASES_C10_PERSONAL_STALE';end if;
