-- 0230: one's own bottles that are gone, so one that turns up again can be found and put back. The contract is the view "gone" of
-- src/domains/pilot/bottles/port.ts. One function. Additive. Requires 0229.
--
-- read_my_gone_bottles answers the signed-in person from all their personal collections, on the terms of read_my_bottles_of_wine (0226):
-- it takes no lock and asks for no profile. A bottle that is gone is a retired one: taken out (0227), or not found by a count. Its history
-- says which, and only one that was taken out can be put back, by take_out_personal_bottle.
--
-- By id, a hundred a page. `next` names the last bottle, so a page goes on from there, also when that one was put back meanwhile. A bottle
-- that goes while somebody pages is on a later page or on the next look.
--
-- Refusals, in this order:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 BOTTLES_REQUEST_INVALID   a place that isn't one of this read, or is at a bottle that isn't this person's
do $$begin
 if to_regprocedure('public.read_inbox_notices(text)') is null then
  raise exception using errcode='55000',message='PERSONAL_BOTTLES_GONE_REQUIRES_0229';end if;
end $$;

create function public.read_my_gone_bottles(p_after text default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid;mark uuid;answer jsonb;
begin
 a:=member_internal.own_actor();
 if p_after is not null then
  if p_after like 'gone/%' and member_internal.id_ok(to_jsonb(substr(p_after,6))) then mark:=substr(p_after,6)::uuid;end if;
  if not exists(select 1 from public.physical_bottles b join public.personal_contexts c on c.id=b.owner_tenant_id and c.owner_actor_id=a where b.id=mark) then
   raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 end if;
 with shown as materialized (
  select b.*,g.can_service serves,k.release_id,row_number() over(order by b.id) n
  from public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
   join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
   join public.stock_lots s on s.owner_tenant_id=c.id join public.physical_bottles b on b.lot_id=s.id and b.retired join public.pilot_packages k on k.id=s.package_id
  where c.owner_actor_id=a and (mark is null or b.id>mark) order by b.id limit 101),
 places as materialized (select p.custody_location_id id,member_internal.bottle_place(p.owner_tenant_id,p.custody_location_id) place from (select distinct x.owner_tenant_id,x.custody_location_id from shown x) p)
 select jsonb_build_object(
  'rows',(select coalesce(jsonb_agg(jsonb_build_object('bottleId',x.id,'wine',jsonb_build_object('producerName',d.name,'wineName',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year),
    'capacityMl',x.captured_capacity_ml,'state',jsonb_build_object('status',x.status,'remainingMl',x.remaining_ml,'version',x.state_version),'gone',true,'canService',x.serves,'place',p.place,'slot',null,
    'page',(select jsonb_build_object('wineId',l.wine_id,'editionId',l.edition_id) from member_internal.linked_wine(x.owner_tenant_id,x.release_id) l)) order by x.n),'[]')
   from shown x join places p on p.id=x.custody_location_id join public.pilot_releases r on r.id=x.release_id join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers d on d.id=w.producer_id where x.n<=100),
  'next',(select 'gone/'||x.id from shown x where x.n=100 and exists(select 1 from shown y where y.n=101))) into strict answer;
 return answer;
end $$;

revoke all on function public.read_my_gone_bottles(text) from public,anon,authenticated,service_role;
grant execute on function public.read_my_gone_bottles(text) to authenticated;
notify pgrst,'reload schema';
