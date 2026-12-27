-- 0195: an assistant's count is not undone after a later count found the same delivery at another place.
-- The undo (0172) puts the counted place back to the quantity it had before the assistant's count, once nothing at that place was
-- touched since. A person who counted the same delivery at another place afterwards may have found there the bottles the assistant
-- took away, so the undo would count them twice. The first place is untouched in that case, so the 0172 check does not see it.
-- The undo is refused while a count of the same delivery at another place stands that was recorded after the assistant's count.
-- A count stands unless it is an assistant count that was undone, or the count that undid it (the same rule as 0187, 0191 and 0193).
-- Order is the commit stamp of the two operations. It is taken from the clock after the venue lock, which every count command takes,
-- so the stamps follow the order the commands ran in. A bottle count and a sealed count both count; the assistant's own count and
-- its undo are at its own places and never count. A count recorded before the assistant's count is not touched by this check, and
-- neither is one the 0172 check already sees: a count of the same bottle, or any count at a place whose sealed bottles the assistant
-- counted. The place of an open bottle is not such a place: a sealed count there may have found what was taken away elsewhere.
-- The 0172 function keeps its name and answers first: this one only adds a condition, so the view that offers the undo, the flag
-- that says it can be done and the undo command itself all see it. The undo command refuses with AGENT_COUNT_UNDO_UNAVAILABLE,
-- the same code and screen words as every other undo that is no longer possible. A proposal that already answered an undo is
-- answered again before this check runs.
-- The deliveries an assistant's count counted, and where: the sealed lot and place pairs of its basis, and the lot and current place
-- of each open bottle in it (a bottle count does not move the bottle, so its place is where it was counted).
create function agent_internal.count_basis_places(p public.agent_proposals) returns table(lot_id uuid,place_id uuid)
language sql stable security definer set search_path='' as $$
 select (x->>'lotId')::uuid,(x->>'custodyLocationId')::uuid from jsonb_array_elements(coalesce(p.basis->'lots','[]'::jsonb)) x
 union
 select b.lot_id,b.custody_location_id from jsonb_array_elements(coalesce(p.basis->'bottles','[]'::jsonb)) y
 join public.physical_bottles b on b.id=(y->>'bottleId')::uuid and b.owner_tenant_id=p.owner_tenant_id $$;
create function agent_internal.count_other_place(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.stock_operations o
  join (select distinct c.lot_id from agent_internal.count_basis_places(p) c) x on true
  join public.physical_stock_events e on e.owner_tenant_id=o.owner_tenant_id and e.lot_id=x.lot_id
   and e.event_kind in ('sealed_count','count')
  join public.stock_operations eo on eo.id=e.operation_id and eo.owner_tenant_id=e.owner_tenant_id
  where o.owner_tenant_id=p.owner_tenant_id and o.venue_id=p.venue_id and o.operation_key=p.operation_key
  and eo.committed_at>o.committed_at
  and not (e.event_kind='count' and exists(select 1 from jsonb_array_elements(coalesce(p.basis->'bottles','[]'::jsonb)) y where (y->>'bottleId')::uuid=e.bottle_id))
  and not exists(select 1 from jsonb_array_elements(coalesce(p.basis->'lots','[]'::jsonb)) z where (z->>'lotId')::uuid=e.lot_id and (z->>'custodyLocationId')::uuid=e.custody_location_id)
  and stock_internal.count_stands(eo.id)) $$;
-- The undo of a count would put its places back to what they held, which raises a delivery from zero when the assistant counted one
-- that was taken back down to nothing; the count command refuses that (0194). The undo is closed for such a delivery too.
create function agent_internal.count_reversed_delivery(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from agent_internal.count_basis_places(p) c where stock_internal.lot_delivery_reversed(c.lot_id)) $$;
revoke all on function agent_internal.count_basis_places(public.agent_proposals),agent_internal.count_other_place(public.agent_proposals),agent_internal.count_reversed_delivery(public.agent_proposals) from public,anon,authenticated,service_role;

alter function agent_internal.count_undo_eligible(public.agent_proposals) rename to count_undo_eligible_before_other_places;
revoke all on function agent_internal.count_undo_eligible_before_other_places(public.agent_proposals) from public,anon,authenticated,service_role;
create function agent_internal.count_undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select agent_internal.count_undo_eligible_before_other_places(p) and not agent_internal.count_other_place(p) and not agent_internal.count_reversed_delivery(p) $$;
revoke all on function agent_internal.count_undo_eligible(public.agent_proposals) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
