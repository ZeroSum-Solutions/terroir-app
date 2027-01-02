-- Down 0237: 0236 as it was. It stops while there is a claim: what an owner said of a bottle stands nowhere else.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.bottle_claims in access exclusive mode;
lock table public.physical_bottles,public.actors in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.bottle_claims) then raise exception using errcode='55000',message='BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function public.read_personal_bottle_history(p_bottle_id uuid,p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;b public.physical_bottles%rowtype;serves boolean;lines jsonb[];after_n integer:=0;answer jsonb;
begin
 a:=member_internal.own_actor();
 if p_bottle_id is null or (p_after is not null and not member_internal.id_ok(to_jsonb(p_after))) then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 -- The same terms as in read_storage. One answer for a bottle that is missing, somebody else's or a restaurant's.
 select x.* into b from public.physical_bottles x where x.id=p_bottle_id and x.venue_id is null;
 select g.can_service into serves from public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
  join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
  where c.id=b.owner_tenant_id and c.owner_actor_id=a;
 if not found then raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';end if;
 select array_agg(l.entry order by l.n) into lines from member_internal.bottle_lines(b) l;
 -- Each stock event raises the version by one, from 1 on. A gap means that a line is missing. A slot event has no such number, so one
 -- that was lost can't be seen here. The version of a bottle that is gone can be past its last event, never before it.
 if (select coalesce(min((e.after_state->>'stateVersion')::bigint),1)<>1 or count(*)<>coalesce(max((e.after_state->>'stateVersion')::bigint),0) or count(*)<>count(distinct e.after_state->>'stateVersion') or case when b.retired then count(*)>b.state_version else count(*)<>b.state_version end
   from public.physical_stock_events e where e.bottle_id=b.id)
  or lines[1]->>'kind' is distinct from 'added' or array_position(lines,null) is not null then
  raise exception using errcode='XX000',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- Lines are only ever added, and never before one that is there, so the last line of a page is the place to go on from.
 if p_after is not null then
  select l.n into after_n from unnest(lines) with ordinality l(entry,n) where l.entry->>'entryId'=p_after;
  if not found then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 end if;
 select jsonb_build_object('bottle',jsonb_build_object('bottleId',b.id,
    'wine',jsonb_build_object('producerName',m.name,'wineName',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year),
    'capacityMl',b.captured_capacity_ml,'state',jsonb_build_object('status',b.status,'remainingMl',b.remaining_ml,'version',b.state_version),'gone',b.retired,'canService',serves,
    'place',member_internal.bottle_place(b.owner_tenant_id,b.custody_location_id),'slot',member_internal.bottle_spot(b.id)-array['row','column','place'],
    'page',(select jsonb_build_object('wineId',p.wine_id,'editionId',p.edition_id) from member_internal.linked_wine(b.owner_tenant_id,r.id) p)),
   'sameWine',(select count(*) from public.physical_bottles x where x.owner_tenant_id=b.owner_tenant_id and x.wine_id=b.wine_id and x.venue_id is null)) into strict answer
  from public.stock_lots l join public.pilot_packages k on k.id=l.package_id join public.pilot_releases r on r.id=k.release_id join public.pilot_wines w on w.id=r.wine_id
   join public.pilot_producers m on m.id=w.producer_id where l.id=b.lot_id;
 return answer||jsonb_build_object('rows',to_jsonb(lines[after_n+1:after_n+100]),'next',case when cardinality(lines)>after_n+100 then lines[after_n+100]->>'entryId' end);
end $$;
drop function member_internal.bottle_lines(public.physical_bottles);
create function member_internal.bottle_lines(b public.physical_bottles) returns table(n bigint,entry jsonb) language sql stable security definer set search_path='' as $$
 with lines as (
  select 0::bigint version,0 slot,r.received_at at,0 placed,r.id,jsonb_build_object('kind','added','count',l.received_packages,'place',member_internal.bottle_place(b.owner_tenant_id,r.destination_location_id),'note',r.source_ref) entry
  from public.stock_lots k join public.receipt_line_dispositions d on d.id=k.origin_disposition_id and d.owner_tenant_id=k.owner_tenant_id
   join public.receipt_lines l on l.id=d.receipt_line_id and l.owner_tenant_id=k.owner_tenant_id and l.venue_id is null
   join public.receipts r on r.id=l.receipt_id and r.owner_tenant_id=k.owner_tenant_id and r.venue_id is null
  where k.id=b.lot_id and k.owner_tenant_id=b.owner_tenant_id
  union all
  select x.version,0,e.recorded_at,0,e.id,jsonb_build_object('kind',e.event_kind,'version',x.version)||case when o.id is null then null
    when e.event_kind='open' then jsonb_build_object('preservation',x.command->'preservationMethod')
    when e.event_kind in ('pour','waste') then jsonb_build_object('amountMl',x.was-x.is_now,'remainingMl',x.is_now,'operationKey',o.operation_key,
     'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id))||case e.event_kind when 'waste' then jsonb_build_object('reason',x.command->'reason') else '{}' end
    when e.event_kind='take_out' then jsonb_build_object('operationKey',o.operation_key,'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id),'reason',x.command->'reason','note',x.command->'note')
    when e.event_kind='undo' and x.command->>'kind'='put_back' then jsonb_build_object('kind','put_back','undoes',e.reverses_event_id)
    when e.event_kind='undo' then jsonb_build_object('amountMl',x.is_now-x.was,'remainingMl',x.is_now,'undoes',e.reverses_event_id)
    when e.event_kind='close' then '{}'
    when e.event_kind='count' then jsonb_build_object('remainingMl',x.is_now)
    when e.event_kind='move' then jsonb_build_object('from',member_internal.bottle_place(b.owner_tenant_id,(e.before_state->>'custodyLocationId')::uuid),
     'to',member_internal.bottle_place(b.owner_tenant_id,(e.after_state->>'custodyLocationId')::uuid)) end
  from public.physical_stock_events e left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=b.owner_tenant_id and o.venue_id is null
   cross join lateral (select (e.after_state->>'stateVersion')::bigint version,(e.before_state->>'remainingMl')::integer was,(e.after_state->>'remainingMl')::integer is_now,o.canonical_payload->4 command) x
  where e.bottle_id=b.id
  union all
  select s.bottle_version,1,s.at,(s.kind='placed')::integer,s.event_id,jsonb_build_object('kind',s.kind,'version',s.bottle_version,'unitId',s.unit_id,'unitName',s.unit_name,'slotName',s.slot_name)
   ||case s.kind when 'left' then jsonb_build_object('reason',s.reason) else '{}' end
  from public.slot_events s where s.bottle_id=b.id),
 -- A correction raises no version and stands on every bottle that was there, so it goes by its time. The others keep their own order: one
 -- that the clock put before the line above it counts as no earlier than that.
 recorded as (select 0 later,row_number() over w k,max(l.at) over w moment,l.at,l.id,l.entry from lines l window w as (order by l.version,l.slot,l.at,l.placed,l.id)),
 years as (select 1,0::bigint,y.corrected_at,y.corrected_at,y.id,jsonb_build_object('kind','year','before',jsonb_build_object('vintageKind',y.before_kind,'vintageYear',y.before_year),'after',jsonb_build_object('vintageKind',y.after_kind,'vintageYear',y.after_year))
  from recorded r join public.stock_lots k on k.id=b.lot_id join public.collection_year_corrections y on y.owner_tenant_id=b.owner_tenant_id and y.package_id=k.package_id and y.corrected_at>r.at where r.entry->>'kind'='added')
 select row_number() over(order by l.moment,l.later,l.k,l.id),l.entry||jsonb_build_object('entryId',l.id,'at',member_internal.moment(l.at)) from (select * from recorded union all select * from years) l $$;
revoke all on function member_internal.bottle_lines(public.physical_bottles) from public,anon,authenticated,service_role;
drop function public.record_bottle_claim(uuid,jsonb),member_internal.claim_command(public.bottle_claims),member_internal.claim_row(public.bottle_claims),member_internal.claim_command_ok(jsonb);
drop table public.bottle_claims;
drop function member_internal.claim_date_ok(text);
notify pgrst,'reload schema';
