-- 0197: a delivery that was counted can be corrected. Everything is added to the log; nothing in it is changed or removed.
-- 0193 refused every correction of a counted delivery. This replaces that refusal; the rest of 0193 stays (its locks, and the
-- assistant's own undo of a delivery, which stays closed once a delivery was counted).
-- A correction of a counted delivery records up to three operations in one transaction, linked by the correction's key:
--   count_set_aside  takes the count's difference out again, so the delivery is back at the packages it was received with;
--   reverse/replace  the correction itself, unchanged, with its reason;
--   count_carry      only when the same package replaces it: the new delivery is set to the number that was counted, because
--                    people counted bottles and the paper was wrong. "Six received, six counted, corrected to eight" stays at six.
--                    Its bottles are set up in the same step, so they can be served and counted at once. Zero keeps one retired
--                    bottle, as a count to zero does: without it nobody could count a bottle that turns up later.
-- Another wine or size starts at the corrected number and is not counted yet. A delivery taken back ends at zero.
-- Still refused with STOCK_REVERSAL_UNAVAILABLE: a delivery with a bottle that was opened, used, written off or moved elsewhere.
-- That is when taking the counts out does not leave exactly what was received, where it was received.
-- A count that looked only at another place, one the delivery had left again, says nothing about its bottles, unless the whole
-- delivery stood there when it was counted: otherwise the delivery is corrected like one nobody counted, and a replacement starts
-- at the corrected number.
-- A replacement that carries a count is counted too: correcting it again sets the carried count aside in the same way.
-- pilot_receipt_corrections reads who corrected a delivery, when, why, and what had been counted.
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move','count_set_aside','count_carry'));

-- The key of a count operation that belongs to a correction: fixed by the correction's key, so it can be made only once.
create function stock_internal.count_correction_key(p_correction uuid,p_kind text) returns uuid language sql immutable set search_path='' as $$
 select (substr(h,1,12)||'5'||substr(h,14,3)||'8'||substr(h,18,15))::uuid from (select pg_catalog.md5(p_correction::text||':'||p_kind) h) x $$;
create function stock_internal.count_carried(p_tenant uuid,p_receipt uuid) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.stock_movements m join public.stock_operations o on o.id=m.operation_id
 where m.receipt_id=p_receipt and m.owner_tenant_id=p_tenant and m.kind='count' and o.kind='count_carry') $$;

-- Writes one count_set_aside or count_carry. p_places: [{accountId,custodyLocationId,fromPackages,toPackages}], at least one.
create function stock_internal.restate_count(p_tenant uuid,p_venue uuid,p_grant public.scope_grants,p_kind text,p_correction uuid,
 p_receipt uuid,p_lot uuid,p_counted bigint,p_places jsonb) returns void language plpgsql set search_path='' as $$
declare op uuid:=gen_random_uuid();op_key uuid:=stock_internal.count_correction_key(p_correction,p_kind);at_time timestamptz:=clock_timestamp();
 command_value jsonb;boundary uuid;place jsonb;movement uuid;account uuid;delta bigint;version_before bigint;n integer:=0;
begin
 command_value:=jsonb_build_object('version',1,'kind',p_kind,'correctionKey',p_correction,'receiptId',p_receipt,'lotId',p_lot,'countedPackages',p_counted,
 'places',(select jsonb_agg(x-'accountId' order by position) from jsonb_array_elements(p_places) with ordinality e(x,position)));
 perform stock_internal.save_physical_operation(op,p_tenant,p_venue,op_key,p_grant,p_kind,
 stock_internal.command_payload(p_tenant,p_venue,p_grant.actor_id,command_value),
 jsonb_build_object('version',1,'kind',p_kind,'operationKey',op_key,'actorId',p_grant.actor_id,'tenantId',p_tenant,'venueId',p_venue,'command',command_value,'replayed',false),at_time);
 boundary:=stock_internal.account(p_tenant,null,'external_receipt','package');
 for place in select x from jsonb_array_elements(p_places) with ordinality e(x,position) order by position loop
 movement:=gen_random_uuid();account:=(place->>'accountId')::uuid;delta:=(place->>'toPackages')::bigint-(place->>'fromPackages')::bigint;
 select posting_version into version_before from public.stock_balances where lot_id=p_lot and account_id=account;
 insert into public.stock_movements values(movement,p_tenant,p_venue,op,p_receipt,'count',p_grant.actor_id,p_grant.id,p_grant.scope_kind,at_time,
 case p_kind when 'count_carry' then 'Count carried over by a correction' else 'Count set aside by a correction' end,null,null);
 if delta<>0 then
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant,p_lot,account,'package',delta,1),(movement,p_tenant,p_lot,boundary,'package',-delta,2);
 perform stock_internal.project_movement(movement,at_time);end if;
 insert into public.physical_stock_events values(gen_random_uuid(),op,p_tenant,p_venue,null,p_lot,(place->>'custodyLocationId')::uuid,movement,'sealed_count',n,p_grant.actor_id,
 jsonb_build_object('packageCount',(place->>'fromPackages')::bigint,'postingVersion',version_before),
 jsonb_build_object('packageCount',(place->>'toPackages')::bigint,'postingVersion',version_before+case when delta<>0 then 1 else 0 end),at_time,at_time,null);
 n:=n+1;end loop;
end $$;

-- What the deferred ledger check holds these two kinds to, once the whole correction is written.
create function stock_internal.check_count_restated(o public.stock_operations) returns void language plpgsql set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;correction public.stock_operations%rowtype;
begin
 select * into correction from public.stock_operations so where so.owner_tenant_id=o.owner_tenant_id and so.venue_id=o.venue_id
 and so.operation_key=(c->>'correctionKey')::uuid and so.kind in ('reverse','replace');
 if not found or correction.actor_id<>o.actor_id or c->>'kind' is distinct from o.kind
 or o.operation_key is distinct from stock_internal.count_correction_key(correction.operation_key,o.kind)
 or c->>'receiptId' is distinct from (case o.kind when 'count_set_aside' then correction.result->>'reversed_receipt_id' else correction.result->>'receipt_id' end)
 or o.result is distinct from jsonb_build_object('version',1,'kind',o.kind,'operationKey',o.operation_key,'actorId',o.actor_id,'tenantId',o.owner_tenant_id,'venueId',o.venue_id,'command',c,'replayed',false)
 or not exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 where l.id=(c->>'lotId')::uuid and rl.receipt_id=(c->>'receiptId')::uuid) then
 raise exception using errcode='23514',message='COUNT_CORRECTION_BINDING';end if;
 -- One movement and one event for each place, and nothing else. The number people read is the number in the places.
 if jsonb_typeof(c->'places') is distinct from 'array' or jsonb_typeof(c->'countedPackages') is distinct from 'number' then
 raise exception using errcode='23514',message='COUNT_CORRECTION_EFFECT';end if;
 if jsonb_array_length(c->'places')<1
 or (c->>'countedPackages')::bigint is distinct from (select sum((x->>(case o.kind when 'count_carry' then 'toPackages' else 'fromPackages' end))::bigint) from jsonb_array_elements(c->'places') x)
 or (select count(*) from public.stock_movements where operation_id=o.id)<>jsonb_array_length(c->'places')
 or (select count(*) from public.physical_stock_events where operation_id=o.id)<>jsonb_array_length(c->'places')
 or exists(select 1 from public.receipts where operation_id=o.id)
 or exists(select 1 from public.stock_movements m where m.operation_id=o.id and (m.kind<>'count' or m.receipt_id::text<>c->>'receiptId' or m.occurred_at<>o.committed_at))
 or exists(select 1 from jsonb_array_elements(c->'places') with ordinality e(place,position) where not exists(
 select 1 from public.physical_stock_events ev where ev.operation_id=o.id and ev.entry_ordinal=e.position-1 and ev.event_kind='sealed_count' and ev.bottle_id is null
 and ev.lot_id::text=c->>'lotId' and ev.custody_location_id::text=e.place->>'custodyLocationId'
 and ev.before_state->'packageCount'=e.place->'fromPackages' and ev.after_state->'packageCount'=e.place->'toPackages'
 and (e.place->>'toPackages')::bigint-(e.place->>'fromPackages')::bigint=(select coalesce(sum(p.quantity_delta),0) from public.stock_postings p
 join public.stock_accounts a on a.id=p.account_id where p.movement_id=ev.movement_id and p.lot_id=ev.lot_id and a.kind='available_sealed' and a.custody_location_id=ev.custody_location_id)))
 or exists(select 1 from public.stock_postings p join public.stock_movements m on m.id=p.movement_id join public.stock_accounts a on a.id=p.account_id
 where m.operation_id=o.id and (p.lot_id::text<>c->>'lotId' or a.kind not in ('available_sealed','external_receipt') or (a.kind='available_sealed'
 and not exists(select 1 from public.physical_stock_events ev where ev.movement_id=m.id and ev.custody_location_id=a.custody_location_id)))) then
 raise exception using errcode='23514',message='COUNT_CORRECTION_EFFECT';end if;
end $$;
alter function stock_internal.check_operation(uuid) rename to check_operation_before_count_correction;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_count_correction(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind in ('count_set_aside','count_carry') then perform stock_internal.check_count_restated(o);end if;
end $$;

create or replace function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result_value jsonb;target uuid;received public.stock_movements%rowtype;g public.scope_grants%rowtype;old_lot public.stock_lots%rowtype;
 places jsonb;counted bigint;intact boolean;differs boolean;new_lot public.stock_lots%rowtype;
begin
 if p_command->>'kind' is null or p_command->>'kind' not in ('reverse','replace') then
 return stock_internal.pilot_commit_receipt_before_counted_delivery(p_business_id,p_venue_id,p_operation_key,p_command);end if;
 -- The same locks as the command it wraps, in the same order (0193): grants, business, venue. A retry of a correction that is
 -- still running waits here, then sees its key. A person with no right to correct locks no business or venue and is refused below.
 perform stock_internal.lock_receiving_authority(p_business_id,p_venue_id);
 select sg.* into g from public.scope_grants sg where sg.actor_id=scope_internal.current_actor_id() and sg.tenant_id=p_business_id and sg.revoked_at is null
 and sg.can_correct and (p_command->>'kind'='reverse' or sg.can_receive) and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=p_venue_id))
 order by case when sg.scope_kind='venue' then 0 else 1 end,sg.id limit 1;
 if found then
 perform 1 from public.tenants t join public.businesses b on b.id=t.id where t.id=p_business_id and t.kind='business' and t.archived_at is null for update of t;
 if found then perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for update;end if;
 end if;
 -- A used key, an unknown or already corrected delivery, a missing right and a delivery nobody counted go straight to the command.
 if g.id is not null and p_operation_key is not null and not exists(select 1 from public.stock_operations so where so.owner_tenant_id=p_business_id
 and so.venue_id=p_venue_id and so.operation_key=p_operation_key) then
 begin target:=(p_command->>'receipt_id')::uuid;exception when invalid_text_representation then target:=null;end;
 select m.* into received from public.stock_movements m where m.receipt_id=target and m.kind='receive' and m.owner_tenant_id=p_business_id and m.venue_id=p_venue_id
 and not exists(select 1 from public.stock_movements r where r.reverses_movement_id=m.id);
 end if;
 if received.id is null or not (stock_internal.receipt_counted(p_business_id,target) or stock_internal.count_carried(p_business_id,target)) then
 return stock_internal.pilot_commit_receipt_before_counted_delivery(p_business_id,p_venue_id,p_operation_key,p_command);end if;

 select l.* into old_lot from public.stock_lots l where l.id=(select p.lot_id from public.stock_postings p where p.movement_id=received.id order by p.posting_ordinal limit 1) for update;
 perform 1 from public.stock_accounts a where a.id in (select b.account_id from public.stock_balances b where b.lot_id=old_lot.id) order by a.id for update;
 perform 1 from public.stock_balances b where b.lot_id=old_lot.id order by b.account_id for update;
 -- Intact: without its counts, every account of the delivery holds exactly what the delivery put there, and nothing stands where
 -- the delivery put nothing. The second half matters when a moved bottle was counted up in its new place and moved back.
 select coalesce(bool_and(x.quantity-x.by_count=x.by_delivery and (x.by_delivery<>0 or x.quantity=0)),false),coalesce(sum(x.quantity) filter(where x.kind='available_sealed'),0),
 jsonb_agg(jsonb_build_object('accountId',x.account_id,'custodyLocationId',x.custody_location_id,'fromPackages',x.quantity,'toPackages',x.by_delivery) order by x.account_id)
 filter(where x.kind='available_sealed' and (x.quantity<>0 or x.by_delivery<>0)),coalesce(bool_or(x.by_count<>0),false) into intact,counted,places,differs
 from (select b.account_id,a.kind,a.custody_location_id,b.quantity,
 coalesce((select sum(p.quantity_delta) from public.stock_postings p join public.stock_movements m on m.id=p.movement_id
 where p.lot_id=b.lot_id and p.account_id=b.account_id and m.kind='count'),0)::bigint by_count,
 coalesce((select sum(p.quantity_delta) from public.stock_postings p where p.movement_id=received.id and p.lot_id=b.lot_id and p.account_id=b.account_id),0)::bigint by_delivery
 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where b.lot_id=old_lot.id and a.kind<>'external_receipt') x;
 -- Counted means counted where its bottles stand, or found whole by one count somewhere else before it was moved back.
 -- Whole: the count covered every bottle the log had for the delivery when it was recorded, so none stood in a place it did not look at.
 if intact and places is not null and not differs and not stock_internal.count_carried(p_business_id,target)
 and not exists(select 1 from public.pilot_count_reconciliations r join public.stock_operations ro on ro.id=r.operation_id join public.pilot_count_lot_snapshots s on s.session_id=r.session_id
 join public.physical_stock_events e on e.operation_id=r.operation_id and e.lot_id=s.lot_id and e.custody_location_id=s.custody_location_id and e.event_kind='sealed_count' where s.lot_id=old_lot.id
 and stock_internal.count_stands(r.operation_id) group by r.session_id,ro.committed_at having sum((s.snapshot->>'packageCount')::bigint+(e.after_state->>'packageCount')::bigint)>0
 and sum((s.snapshot->>'packageCount')::bigint)=(select coalesce(sum(p.quantity_delta),0) from public.stock_postings p join public.stock_movements m on m.id=p.movement_id
 join public.stock_operations o on o.id=m.operation_id join public.stock_accounts a on a.id=p.account_id where p.lot_id=old_lot.id and a.kind='available_sealed' and o.committed_at<ro.committed_at)
 or bool_or(s.custody_location_id::text in (select x->>'custodyLocationId' from jsonb_array_elements(places) x))) then
 return stock_internal.pilot_commit_receipt_before_counted_delivery(p_business_id,p_venue_id,p_operation_key,p_command);end if;
 if intact and places is not null then
 perform stock_internal.restate_count(p_business_id,p_venue_id,g,'count_set_aside',p_operation_key,target,old_lot.id,counted,places);end if;
 -- The command answers first: an invalid command, a missing right or a withdrawn wine is refused as before, and takes the set-aside with it.
 result_value:=stock_internal.pilot_commit_receipt_before_counted_delivery(p_business_id,p_venue_id,p_operation_key,p_command);
 if not intact or places is null then raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 if p_command->>'kind'='replace' then
 select l.* into new_lot from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where rl.receipt_id=(result_value->>'receipt_id')::uuid;
 if new_lot.package_id=old_lot.package_id then
 perform stock_internal.restate_count(p_business_id,p_venue_id,g,'count_carry',p_operation_key,(result_value->>'receipt_id')::uuid,new_lot.id,counted,
 (select jsonb_agg(jsonb_build_object('accountId',b.account_id,'custodyLocationId',a.custody_location_id,'fromPackages',b.quantity,'toPackages',counted))
 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where b.lot_id=new_lot.id and a.kind='available_sealed'));
 insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status,retired)
 select p_business_id,p_venue_id,new_lot.id,(rl.identity_snapshot->>'wine_id')::uuid,a.custody_location_id,n,new_lot.package_volume_ml,new_lot.package_volume_ml,'sealed',n>counted
 from public.receipt_line_dispositions d join public.receipt_lines rl on rl.id=d.receipt_line_id join public.stock_balances b on b.lot_id=new_lot.id
 join public.stock_accounts a on a.id=b.account_id and a.kind='available_sealed' cross join generate_series(1,greatest(counted,1)::integer) n where d.id=new_lot.origin_disposition_id;
 end if;end if;
 return result_value;
end $$;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;

-- Who corrected these deliveries, when, why and what had been counted. Open to everyone who can see the deliveries.
-- A person is named by their role here and "self"; the e-mail address is given to an owner only, as on the Team page (0175).
create function public.pilot_receipt_corrections(p_business_id uuid,p_venue_id uuid,p_receipt_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;owner_view boolean;corrections jsonb;carried jsonb;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_business_id is null or p_venue_id is null or p_receipt_ids is null or cardinality(p_receipt_ids)>1000 then
 raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if not coalesce(public.pilot_stock_scope_visible(p_business_id,p_venue_id),false) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 a:=scope_internal.current_actor_id();
 owner_view:=exists(select 1 from public.scope_grants g where g.actor_id=a and g.tenant_id=p_business_id and g.revoked_at is null and setup_internal.is_owner_grant(g));
 select coalesce(jsonb_agg(jsonb_build_object('receiptId',m.receipt_id,'correctedAt',m.occurred_at,'reason',m.reason_code,'self',m.actor_id=a,
 'role',setup_internal.role_of(g),'email',case when owner_view then u.email end,'replacedBy',o.result->'receipt_id',
 'countedPackages',s.canonical_payload->4->'countedPackages','countKept',k.id is not null) order by m.occurred_at desc,m.receipt_id),'[]'::jsonb) into corrections
 from public.stock_movements m join public.stock_operations o on o.id=m.operation_id join public.scope_grants g on g.id=m.grant_id
 join public.actors x on x.id=m.actor_id left join auth.users u on u.id=x.auth_user_id
 left join public.stock_operations s on s.owner_tenant_id=o.owner_tenant_id and s.venue_id=o.venue_id and s.kind='count_set_aside'
 and s.operation_key=stock_internal.count_correction_key(o.operation_key,'count_set_aside')
 left join public.stock_operations k on k.owner_tenant_id=o.owner_tenant_id and k.venue_id=o.venue_id and k.kind='count_carry'
 and k.operation_key=stock_internal.count_correction_key(o.operation_key,'count_carry')
 where m.kind='reverse' and m.owner_tenant_id=p_business_id and m.venue_id=p_venue_id and m.receipt_id=any(p_receipt_ids);
 select coalesce(jsonb_agg(jsonb_build_object('receiptId',m.receipt_id,'countedPackages',o.canonical_payload->4->'countedPackages') order by m.receipt_id),'[]'::jsonb) into carried
 from public.stock_movements m join public.stock_operations o on o.id=m.operation_id
 where o.kind='count_carry' and m.owner_tenant_id=p_business_id and m.venue_id=p_venue_id and m.receipt_id=any(p_receipt_ids);
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'corrections',corrections,'carried',carried);
end $$;
revoke all on function public.pilot_receipt_corrections(uuid,uuid,uuid[]),stock_internal.count_correction_key(uuid,text),stock_internal.count_carried(uuid,uuid),
 stock_internal.restate_count(uuid,uuid,public.scope_grants,text,uuid,uuid,uuid,bigint,jsonb),stock_internal.check_count_restated(public.stock_operations),
 stock_internal.check_operation_before_count_correction(uuid),stock_internal.check_operation(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_receipt_corrections(uuid,uuid,uuid[]) to authenticated;
notify pgrst,'reload schema';
