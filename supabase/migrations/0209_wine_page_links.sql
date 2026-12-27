-- 0209: links from people's own wines to wine pages, so one page serves the restaurant that sells a wine and the person who
-- keeps it. The contract is src/domains/pilot/wines/port.ts. Finding among one's own wines by words comes with finding pages:
-- until then `text` is refused.
-- Additive. Requires 0208.
--
-- A link is a person's yes to a page. It belongs to an owner, a restaurant's business or a personal cellar, and only those who
-- may see that owner's wine see it. It shares nothing, so it asks for no profile, no age answer and no allowance, and it works
-- while wine pages are switched off. Every size of a wine and every venue of the business share one link.
--
-- Locks: the account, the gate that every change of a grant takes (SCOPE_GRANTS_RETRY_TRANSACTION when one is under way), the
-- caller, a grant, the owner and the venue, then the approval, then the owner and release, then for link_own_wine the page
-- (Safety's lock_item, which hiding takes too).
--
-- Refusals: those of 0199, WINES_REQUEST_INVALID, WINES_KEY_CONFLICT, WINES_NOT_FOUND for the page, and WINES_OWN_NOT_FOUND, the
-- one answer for one's own wine: missing, somebody else's, or without the right.
do $$begin
 if to_regprocedure('member_internal.wine_now(uuid,uuid)') is null then
  raise exception using errcode='55000',message='WINE_PAGE_LINKS_REQUIRES_0208';end if;
 -- Waits here for anyone at work, before it holds anything, and in the order that setting up a venue takes them.
 lock table public.actors,public.tenants,public.pilot_releases,public.wine_pages in share row exclusive mode;
end $$;

create table public.wine_page_links (
 owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
 release_id uuid not null references public.pilot_releases(id) on delete restrict,
 -- As it was picked. That page may have been merged since: ask wine_now.
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 linked_by uuid not null references public.actors(id) on delete restrict,
 linked_at timestamptz not null default clock_timestamp(),
 stands boolean not null default true,
 primary key(owner_tenant_id,release_id)
);
create index wine_page_links_wine_idx on public.wine_page_links(wine_id);
create index wine_page_links_release_idx on public.wine_page_links(release_id);
create index wine_page_links_linked_by_idx on public.wine_page_links(linked_by);

-- The page's vintage that a release is, or null: the page lacks it, or the release does not say.
create function member_internal.release_edition(p_wine_id uuid,p_release_id uuid) returns uuid
language sql stable security definer set search_path='' as $$
 select e.edition_id from public.pilot_releases r join public.wine_page_editions e on e.wine_id=p_wine_id
  and ((r.vintage_kind='year' and e.year=r.vintage_year) or (r.vintage_kind='non_vintage' and e.year is null)) where r.id=p_release_id $$;

-- Where an owner's wine is linked now, or no row. Neither this nor the next asks who is reading: the caller has.
create function member_internal.linked_wine(p_tenant_id uuid,p_release_id uuid,out wine_id uuid,out edition_id uuid) returns setof record
language sql stable security definer set search_path='' as $$
 select n.wine_id,member_internal.release_edition(n.wine_id,p_release_id)
 from public.wine_page_links l cross join lateral member_internal.wine_now(l.wine_id,null) n
 where l.owner_tenant_id=p_tenant_id and l.release_id=p_release_id and l.stands $$;
-- An owner's links to a page, by any of its ids, and none while it is hidden. They are for every venue of a business. So for a
-- restaurant the caller shows only a release with an approval in force at a venue whose stock this person may see.
create function member_internal.linked_releases(p_tenant_id uuid,p_wine_id uuid,out release_id uuid,out edition_id uuid) returns setof record
language sql stable security definer set search_path='' as $$
 select l.release_id,member_internal.release_edition(n.wine_id,l.release_id)
 from member_internal.wine_now(p_wine_id,null) n join public.wine_page_links l on l.wine_id=any(member_internal.wine_ids(n.wine_id))
 where l.owner_tenant_id=p_tenant_id and l.stands $$;

-- The cellars and venues whose wines the signed-in person may see, and whether they may link there. p_actor is their own.
create function member_internal.own_wine_scopes(p_actor uuid) returns table(tenant_id uuid,venue_id uuid,venue_name text,can_link boolean)
language sql stable security definer set search_path='' as $$
 select c.id,null::uuid,null::text,exists(select 1 from public.scope_grants g where g.actor_id=p_actor and g.tenant_id=c.id and g.revoked_at is null
  and g.scope_kind='personal' and g.can_manage_collection)
 from public.personal_contexts c where c.owner_actor_id=p_actor and public.pilot_stock_scope_visible(c.id,null)
 union all
 select v.business_id,v.id,v.name,exists(select 1 from public.scope_grants g where g.actor_id=p_actor and g.tenant_id=v.business_id and g.revoked_at is null
  and g.can_service and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v.id)))
 from public.venues v where v.business_id in (select g.tenant_id from public.scope_grants g where g.actor_id=p_actor and g.revoked_at is null)
  and public.pilot_stock_scope_visible(v.business_id,v.id) $$;

-- Whose command it is, or null. Until it ends no grant changes, and the account is neither disabled, deleted nor given to another.
create function member_internal.lock_linker() returns uuid language plpgsql volatile security definer set search_path='' as $$
declare a uuid;
begin
 perform member_internal.lock_account();
 perform scope_internal.grant_membership_gate(false);
 a:=member_internal.own_actor();
 perform 1 from public.actors x where x.id=a and x.auth_user_id=auth.uid() and x.disabled_at is null for share;
 return case when found then a end;
end $$;

-- The release of a wine that the caller may link, with everything that says so locked until the command ends. Seeing the stock and
-- serving it can come from two grants: lock_linker holds both still.
create function member_internal.lock_own_wine(p_tenant uuid,p_venue uuid,p_package uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare release uuid;
begin
 begin
  perform stock_internal.lock_physical_scope(p_tenant,p_venue,case when p_venue is null then 'collection' else 'service' end);
 exception when insufficient_privilege then raise exception using errcode='42501',message='WINES_OWN_NOT_FOUND';end;
 if p_venue is null then
  select k.release_id into release from public.pilot_packages k where k.id=p_package and k.private_owner_tenant_id=p_tenant;
 elsif public.pilot_stock_scope_visible(p_tenant,p_venue) then
  select k.release_id into release from public.pilot_catalog_approvals a join public.pilot_packages k on k.id=a.package_id
  where a.package_id=p_package and a.business_id=p_tenant and a.venue_id=p_venue and a.withdrawn_at is null
   and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) for share of a;
 end if;
 if release is null then raise exception using errcode='42501',message='WINES_OWN_NOT_FOUND';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wine_link:'||p_tenant||':'||release,209));
 return release;
end $$;

-- Whether a command names one's own wine and a page in the shape of the contract.
create function member_internal.wine_link_ok(p_operation_key uuid,p_command jsonb,p_kind text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(p_operation_key is not null and jsonb_typeof(p_command)='object' and p_command-array['kind','owner','packageId','wineId']='{}' and p_command->'kind'=to_jsonb(p_kind)
  and jsonb_typeof(p_command->'owner')='object' and (p_command->'owner')-array['tenantId','venueId']='{}' and p_command->'owner'?'venueId'
  and (select bool_and(coalesce(x.id::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',false) or (x.optional and x.id='null'))
   from (values(p_command#>'{owner,tenantId}',false),(p_command#>'{owner,venueId}',true),(p_command->'packageId',false),(p_command->'wineId',false)) x(id,optional)),false) $$;

-- Says that one's own wine is this wine. The answer has the page's ids and not its names. A repeat answers what was said first.
create function public.link_own_wine(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;owner uuid;release uuid;page uuid;linked boolean;
begin
 if not member_internal.wine_link_ok(p_operation_key,p_command,'link') then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 a:=member_internal.lock_linker();
 if a is null then raise exception using errcode='42501',message='WINES_OWN_NOT_FOUND';end if;
 prior:=member_internal.replay('WINES',a,'link_wine',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 owner:=(p_command#>>'{owner,tenantId}')::uuid;
 release:=member_internal.lock_own_wine(owner,(p_command#>>'{owner,venueId}')::uuid,(p_command->>'packageId')::uuid);
 select n.wine_id into page from member_internal.wine_now((p_command->>'wineId')::uuid,null) n;
 if page is not null then perform member_internal.lock_item('wine_page',page);end if;
 -- A moderator may have hidden or merged it while this waited.
 if page is null or not exists(select 1 from member_internal.wine_now(page,null) n where n.wine_id=page) then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 insert into public.wine_page_links as l(owner_tenant_id,release_id,wine_id,linked_by) values(owner,release,page,a)
 on conflict(owner_tenant_id,release_id) do update set wine_id=excluded.wine_id,linked_by=excluded.linked_by,linked_at=excluded.linked_at,stands=true
  where not (l.stands and l.wine_id=any(member_internal.wine_ids(page)));
 linked:=found;
 return member_internal.remember(a,'link_wine',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','link',
  'outcome',case when linked then 'linked' else 'unchanged' end,'packageId',p_command->'packageId',
  'wine',jsonb_build_object('wineId',page,'editionId',member_internal.release_edition(page,release))));
end $$;

-- Takes back the link to this page, hidden or not. A wine that was linked to another page meanwhile keeps that link.
create function public.unlink_own_wine(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;owner uuid;release uuid;
begin
 if not member_internal.wine_link_ok(p_operation_key,p_command,'unlink') then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 a:=member_internal.lock_linker();
 if a is null then raise exception using errcode='42501',message='WINES_OWN_NOT_FOUND';end if;
 prior:=member_internal.replay('WINES',a,'unlink_wine',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 owner:=(p_command#>>'{owner,tenantId}')::uuid;
 release:=member_internal.lock_own_wine(owner,(p_command#>>'{owner,venueId}')::uuid,(p_command->>'packageId')::uuid);
 update public.wine_page_links l set stands=false where l.owner_tenant_id=owner and l.release_id=release and l.stands
  and l.wine_id=any(member_internal.wine_ids((p_command->>'wineId')::uuid));
 return member_internal.remember(a,'unlink_wine',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','unlink',
  'outcome',case when found then 'unlinked' else 'unchanged' end,'packageId',p_command->'packageId'));
end $$;

-- The reader's own wines and those of the restaurants whose stock they may see. With id those linked to that page, with linked
-- those linked to any page that shows, and with neither those they may link that have no link, or one to a hidden page. The place
-- in the list is three ids, so no name gets into an address; one that the reader would not be shown now is refused, so it tells
-- nothing, and the list starts over.
create function public.read_my_wines(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid;page uuid;place text[];after_producer text;after_name text;none constant uuid:='00000000-0000-0000-0000-000000000000';rows jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' or p_query-array['view','id','linked','cursor']<>'{}' or p_query->'view' is distinct from '"mine"' or p_query ?& array['id','linked']
 or (p_query?'id' and (p_query->'id')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$') or (p_query?'linked' and p_query->'linked'<>'"yes"')
 or (p_query?'cursor' and (p_query->'cursor')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}([.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}){2}"$') then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 a:=member_internal.own_actor();
 if p_query?'cursor' then
  place:=string_to_array(p_query->>'cursor','.');
  select m.name,w.name into after_producer,after_name from public.pilot_packages k join public.pilot_releases r on r.id=k.release_id join public.pilot_wines w on w.id=r.wine_id
   join public.pilot_producers m on m.id=w.producer_id join member_internal.own_wine_scopes(a) s on s.tenant_id=place[1]::uuid and coalesce(s.venue_id,none)=place[2]::uuid
  where k.id=place[3]::uuid and case when s.venue_id is null then k.private_owner_tenant_id=s.tenant_id
   else exists(select 1 from public.pilot_catalog_approvals p where p.package_id=k.id and p.venue_id=s.venue_id and p.withdrawn_at is null and p.effective_from<=current_date
    and (p.effective_to is null or p.effective_to>=current_date)) end;
  if not found then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 end if;
 if p_query?'id' then select n.wine_id into page from member_internal.wine_now((p_query->>'id')::uuid,null) n;end if;
 with own as (
  select s.tenant_id,s.venue_id,s.venue_name,s.can_link,k.id package_id,k.release_id,k.volume_ml from member_internal.own_wine_scopes(a) s
   join public.pilot_packages k on k.private_owner_tenant_id=s.tenant_id where s.venue_id is null
  union all
  select s.tenant_id,s.venue_id,s.venue_name,s.can_link,k.id,k.release_id,k.volume_ml from member_internal.own_wine_scopes(a) s
   join public.pilot_catalog_approvals p on p.business_id=s.tenant_id and p.venue_id=s.venue_id and p.withdrawn_at is null and p.effective_from<=current_date
    and (p.effective_to is null or p.effective_to>=current_date) join public.pilot_packages k on k.id=p.package_id
 ), listed as (
  select o.*,m.name producer,w.name,r.vintage_kind,r.vintage_year,l.wine_id,l.edition_id,coalesce(o.venue_id,none) venue_place,
   row_number() over(order by m.name,w.name,o.tenant_id,coalesce(o.venue_id,none),o.package_id) n
  from own o join public.pilot_releases r on r.id=o.release_id join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers m on m.id=w.producer_id
   left join lateral member_internal.linked_wine(o.tenant_id,o.release_id) l on true
  where case when p_query?'id' then l.wine_id=page when p_query?'linked' then l.wine_id is not null else l.wine_id is null and o.can_link end
   and (place is null or (m.name,w.name,o.tenant_id,coalesce(o.venue_id,none),o.package_id)>(after_producer,after_name,place[1]::uuid,place[2]::uuid,place[3]::uuid))
  order by n limit 51)
 select jsonb_build_object('wines',coalesce(jsonb_agg(jsonb_build_object('owner',jsonb_build_object('tenantId',x.tenant_id,'venueId',x.venue_id),'packageId',x.package_id,
   'venueName',x.venue_name,'producer',x.producer,'name',x.name,'vintage',case x.vintage_kind when 'year' then to_jsonb(x.vintage_year) when 'non_vintage' then '"non_vintage"' end,
   'volumeMl',x.volume_ml,'wine',case when x.wine_id is not null then jsonb_build_object('wineId',x.wine_id,'editionId',x.edition_id) end,'canLink',x.can_link) order by x.n)
   filter(where x.n<=50),'[]'),'next',case when count(*)>50 then max(concat_ws('.',x.tenant_id,x.venue_place,x.package_id)) filter(where x.n=50) end) into rows from listed x;
 return rows;
end $$;

-- 0205's. When the account stays, its cellar and its links stay, and so do the keys of the links, which hold no name.
create or replace function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 if p_account_goes then perform member_internal.remove_member_media(p_actor);end if;
 delete from member_internal.requests x where x.actor_id=p_actor and (p_account_goes or x.kind not in ('upload_media','delete_media','link_wine','unlink_wine'));
 return gone is not null;
end $$;

alter table public.wine_page_links enable row level security;
revoke all on public.wine_page_links from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.link_own_wine(uuid,jsonb),public.unlink_own_wine(uuid,jsonb),public.read_my_wines(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.link_own_wine(uuid,jsonb),public.unlink_own_wine(uuid,jsonb),public.read_my_wines(jsonb) to authenticated;
notify pgrst,'reload schema';
