-- Read-only validation body: c=base common; r=actual per-case SQL output.
if not exists(select 1 from public.actors where id=(r->'scope'->>'actorId')::uuid and auth_user_id=(r->'scope'->>'actorUserId')::uuid and disabled_at is null)
 or r->'scope'->>'actorId' is distinct from c->'roles'->(r->>'role')->>'actorId' or r->'scope'->>'actorUserId' is distinct from c->'roles'->(r->>'role')->>'actorUserId'
 or r->'scope'->>'tenantId' is distinct from c->>'tenantId' then raise exception 'REGISTRY_ACTUAL_ACTOR_REQUIRED';end if;
if not exists(select 1 from public.venues v join public.tenants t on t.id=v.business_id where v.id=(r->'scope'->>'venueId')::uuid and v.business_id=(c->>'tenantId')::uuid and v.archived_at is null and t.archived_at is null
 and (r->>'purpose'='browser' and v.name=case when r->>'criterion'='C10' then 'Owned cases '||(c->>'runId')||' c10_browser_'||replace(r->>'matrix','-','_') else 'Owned registry '||(c->>'runId')||' '||(r->>'label') end
 or r->>'purpose'='auth' and v.id=(c->'venues'->>'secondary')::uuid)) then raise exception 'REGISTRY_ACTUAL_VENUE_REQUIRED';end if;
if not exists(select 1 from public.scope_grants where actor_id=(r->'scope'->>'actorId')::uuid and tenant_id=(c->>'tenantId')::uuid and revoked_at is null and can_view_catalog
 and (scope_kind='business_all' or scope_kind='venue' and venue_id=(r->'scope'->>'venueId')::uuid)
 and case r->>'criterion' when 'C4' then can_reconcile_pos when 'C5' then can_reconcile_pos when 'C6' then can_manage_places and can_place_sealed when 'C8' then can_receive and enter_cost and view_cost when 'C9' then can_receive when 'C10' then can_count else can_service end) then raise exception 'REGISTRY_FRESH_CAPABILITY_REQUIRED';end if;
if not exists(select 1 from public.pilot_catalog_approvals a join public.pilot_packages p on p.id=a.package_id join public.pilot_releases rel on rel.id=p.release_id join public.pilot_wines w on w.id=rel.wine_id
 where a.id=(r->>'approvalId')::uuid and a.package_id=(r->>'packageId')::uuid and a.business_id=(c->>'tenantId')::uuid and a.venue_id=(r->'scope'->>'venueId')::uuid
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) and w.id=(r->>'wineId')::uuid and p.volume_ml=750
 and (r->>'purpose'='auth' or w.name=r->>'longLabel' and char_length(w.name) between 80 and 200)) then raise exception 'REGISTRY_REAL_APPROVED_PACKAGE_REQUIRED';end if;
for item in select value from jsonb_array_elements(r->'requests') loop
 if exists(select 1 from public.stock_operations where owner_tenant_id=(c->>'tenantId')::uuid and operation_key=(item->>'operationKey')::uuid) then raise exception 'REGISTRY_FIRST_WRITE_ALREADY_EXISTS';end if;
 if item ? 'scope' and (item->'scope'->>'actorId' is distinct from r->'scope'->>'actorId' or item->'scope'->>'tenantId' is distinct from c->>'tenantId' or item->'scope'->>'venueId' is distinct from r->'scope'->>'venueId') then raise exception 'REGISTRY_REQUEST_SCOPE_MISMATCH';end if;
 if item->'command'->>'kind' in('undo','move') then
  if not exists(select 1 from public.physical_bottles where id=(item->'command'->>'bottleId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(r->'scope'->>'venueId')::uuid
  and lot_id=(item->'command'->>'lotId')::uuid and wine_id=(item->'command'->>'wineId')::uuid and state_version=(item->'command'->>'expectedVersion')::bigint
  and remaining_ml=(item->'command'->>'expectedRemainingMl')::integer and status=item->'command'->>'expectedStatus' and not retired) then raise exception 'REGISTRY_EXACT_BOTTLE_PRESTATE_REQUIRED';end if;
 end if;
 if item->'command'->>'kind'='create' and not stock_internal.venue_place_name(item->'command'->>'name') then raise exception 'REGISTRY_CANONICAL_PLACE_NAME_REQUIRED';end if;
 if item->'command'->>'kind'='import' then
  if item->'command'->>'contentSha256' is distinct from encode(sha256(convert_to(item->'command'->>'content','UTF8')),'hex') or
  item->'command'->>'reviewSha256' is distinct from encode(case when item->'command'->>'sourceSystem'='synthetic_csv_v2' then stock_internal.pos_import_v2_review_hash(item->'command'->'rows') else stock_internal.pos_import_review_hash(item->'command'->'rows') end,'hex') then raise exception 'REGISTRY_REVIEW_HASH_REQUIRED';end if;
 end if;
 if item->>'action'='begin_count' then
  if jsonb_array_length(item->'command'->'bottleIds')<>(select count(*) from public.physical_bottles where id in(select v::uuid from jsonb_array_elements_text(item->'command'->'bottleIds') v)
  and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(r->'scope'->>'venueId')::uuid and status='open' and not retired) then raise exception 'REGISTRY_ACTUAL_SELECTOR_TARGETS_REQUIRED';end if;
 end if;
end loop;
if r->>'criterion'='C3' then
 if (select count(*) from public.physical_stock_events where bottle_id=(r->'scenario'->>'bottleId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(r->'scope'->>'venueId')::uuid)<=20
 or not exists(select 1 from public.physical_stock_events e where e.id=(r->'scenario'->>'undoEventId')::uuid and e.bottle_id=(r->'scenario'->>'bottleId')::uuid and e.event_kind='pour' and not exists(select 1 from public.physical_stock_events undo where undo.reverses_event_id=e.id)) then raise exception 'REGISTRY_REVERSIBLE_HISTORY_REQUIRED';end if;
 if not exists(select 1 from (
  select e.id,row_number() over(order by e.recorded_at desc,e.id desc) as history_position
  from public.physical_stock_events e where e.bottle_id=(r->'scenario'->>'bottleId')::uuid
  and e.owner_tenant_id=(c->>'tenantId')::uuid and e.venue_id=(r->'scope'->>'venueId')::uuid
 ) history where history.id=(r->'scenario'->>'undoEventId')::uuid and history.history_position>20)
 then raise exception 'REGISTRY_HISTORY_TARGET_FIRST_PAGE';end if;
end if;
if r->>'criterion'='C6' and not stock_internal.venue_place_name(r->'scenario'->>'roomName') then raise exception 'REGISTRY_CANONICAL_PLACE_NAME_REQUIRED';end if;
if r->>'criterion'='C10' and r->>'purpose'='browser' then
 if (select count(distinct a.custody_location_id) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id
 where b.lot_id=(r->'scenario'->>'sameLotId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and p.venue_id=(r->'scope'->>'venueId')::uuid and a.kind='available_sealed' and a.active and p.active)<101
 or (select count(*) from public.physical_bottles where lot_id=(r->'scenario'->>'sameLotId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(r->'scope'->>'venueId')::uuid and status='open' and not retired)<151 then raise exception 'REGISTRY_C10_REAL_252_TARGETS_REQUIRED';end if;
 if not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id join public.custody_locations p on p.id=a.custody_location_id where b.owner_tenant_id=(c->>'tenantId')::uuid and p.venue_id=(r->'scope'->>'venueId')::uuid and a.kind='available_sealed' and b.quantity>1000)
 or not exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where l.owner_tenant_id=(c->>'tenantId')::uuid and line.venue_id=(r->'scope'->>'venueId')::uuid and not exists(select 1 from public.physical_bottles where lot_id=l.id)) then raise exception 'REGISTRY_C10_UNSUPPORTED_REQUIRED';end if;
end if;
