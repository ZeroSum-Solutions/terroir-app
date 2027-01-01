-- 0226: one's own bottles of a wine, for its wine page. The contract is the view "wine" of src/domains/pilot/bottles/port.ts. One function.
-- Additive. Requires 0225.
--
-- read_my_bottles_of_wine answers the signed-in person from all their personal collections, on the terms of read_personal_bottle_history
-- (0212): it takes no lock and asks for no profile. A bottle belongs to a page when its owner linked its wine to it (0209). An id from before
-- a merge answers for the page or vintage that it went into. A page that is hidden or unknown has no bottles, and so has a vintage of
-- another wine.
--
-- Open bottles come first, then sealed, then finished, each by id, a hundred a page. Those that are gone are left out. `next` names the
-- state and the id of the last bottle and what was asked for, so a page goes on from where that bottle stood, also when it has another
-- state now, has gone or was linked elsewhere.
--
-- Refusals, in this order:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 BOTTLES_REQUEST_INVALID   no wine, or a place that this read of this person didn't give
do $$begin
 if to_regprocedure('member_internal.bottle_place(uuid,uuid)') is null
 or (select l.lanname from pg_proc p join pg_language l on l.oid=p.prolang where p.oid=to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)')) is distinct from 'plpgsql' then
  raise exception using errcode='55000',message='PERSONAL_BOTTLES_OF_WINE_REQUIRES_0225';end if;
end $$;

create function public.read_my_bottles_of_wine(p_wine_id uuid,p_edition_id uuid default null,p_after text default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid;kinds constant text[]:=array['open','sealed','closed'];mark text[]:=string_to_array(p_after,'/');answer jsonb;
begin
 a:=member_internal.own_actor();
 if p_wine_id is null or p_after is not null and (array_position(kinds,mark[1]) is null or not member_internal.id_ok(to_jsonb(mark[2]))
  or p_after<>concat_ws('/',mark[1],mark[2],p_wine_id,p_edition_id)) then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 if p_after is not null and not exists(select 1 from public.physical_bottles b join public.personal_contexts c on c.id=b.owner_tenant_id and c.owner_actor_id=a where b.id=mark[2]::uuid) then
  raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 with mine as materialized (
  select b.*,array_position(kinds,b.status) state,g.can_service serves,n.wine_id page_id,l.edition_id,k.release_id
  from member_internal.wine_now(p_wine_id,p_edition_id) n cross join public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
   join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
   cross join lateral member_internal.linked_releases(c.id,n.wine_id) l join public.pilot_packages k on k.release_id=l.release_id
   join public.stock_lots s on s.package_id=k.id and s.owner_tenant_id=c.id join public.physical_bottles b on b.lot_id=s.id and not b.retired
  where c.owner_actor_id=a and (p_edition_id is null or l.edition_id=n.edition_id)),
 shown as materialized (select m.*,row_number() over(order by m.state,m.id) n from mine m where p_after is null or (m.state,m.id)>(array_position(kinds,mark[1]),mark[2]::uuid) order by m.state,m.id limit 101),
 places as materialized (select p.custody_location_id id,member_internal.bottle_place(p.owner_tenant_id,p.custody_location_id) place from (select distinct x.owner_tenant_id,x.custody_location_id from shown x) p)
 select jsonb_build_object(
  'counts',(select jsonb_build_object('sealed',count(*) filter(where m.status='sealed'),'open',count(*) filter(where m.status='open'),'closed',count(*) filter(where m.status='closed')) from mine m),
  'rows',(select coalesce(jsonb_agg(jsonb_build_object('bottleId',x.id,'wine',jsonb_build_object('producerName',d.name,'wineName',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year),
    'capacityMl',x.captured_capacity_ml,'state',jsonb_build_object('status',x.status,'remainingMl',x.remaining_ml,'version',x.state_version),'gone',false,'canService',x.serves,
    'place',p.place,'slot',member_internal.bottle_spot(x.id)-array['row','column','place'],'page',jsonb_build_object('wineId',x.page_id,'editionId',x.edition_id)) order by x.n),'[]')
   from shown x join places p on p.id=x.custody_location_id join public.pilot_releases r on r.id=x.release_id join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers d on d.id=w.producer_id where x.n<=100),
  'next',(select concat_ws('/',x.status,x.id,p_wine_id,p_edition_id) from shown x where x.n=100 and exists(select 1 from shown y where y.n=101))) into strict answer;
 return answer;
end $$;

revoke all on function public.read_my_bottles_of_wine(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_my_bottles_of_wine(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
