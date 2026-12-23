-- 0180: managing the venue's wine list. An owner removes a wine from the list, puts a removed one back, or replaces a
-- wine that was typed wrong with the corrected one. Anyone with catalog access reads the list, searched and paged.
-- Prices are in 0181, so that this file and the money file can each be reviewed whole.
-- Additive. Requires 0175 (setup_internal), 0164 (private delivery drafts), 0166 (till mappings) and 0170 (proposals).
-- No existing table, policy or function is changed.
--
-- What the list is: the approvals of 0151. A wine is on the list while its approval is not withdrawn and is in force
-- today. Nothing here writes a stock row, a producer, a wine name, a release or a package of its own: bottles on hand
-- keep the names their receipts recorded (receipt_lines.identity_snapshot), and names are never updated.
--
-- Remove     withdraws the approval the person saw.
-- Put back   makes a new approval for the same package. The withdrawn one stays as it was.
-- Replace    in one transaction: lists the corrected wine through pilot_setup_add_wines (so its identity rules hold and
--            a wine already on the list is not listed twice), withdraws the old approval, and stores which package
--            replaced which. A correction that is the same wine (only capitals or spaces differ) is refused.
--
-- Every write names the approval the person saw and is refused as LIST_CHANGED when it is no longer the current one.
-- Order: the caller, the grant gate (shared), the owner check, the replay, the tenant row, the venue row, the approval.
-- Receiving, till mappings, till imports, delivery drafts and proposals all lock the tenant row too, so none of them
-- can start to depend on an approval between the checks below and this commit.
--
-- What depends on a live approval, and what happens to it here:
--   refused while it exists   a till item that points to the wine now or next (0166), a delivery waiting for a yes
--                             (0170), an unfinished delivery draft (0164)
--   unaffected                wine facts already recorded (0160: keyed by package, immutable), bottles and counts,
--                             imported sales already recorded (0158, 0163, 0166 read the reviewed row, not today's list)
--   refused later, by design  a new delivery or a corrected delivery of a removed wine (0153), new wine facts (0160),
--                             a new sale imported for it (0158, 0163, 0166). Put the wine back first.
--
-- Refusals (SQLSTATE, message), beside 0175's own for the session, the owner, the request and the key:
--   42501 LIST_DENIED             a read by someone who cannot see this venue's catalog
--   PT409 LIST_CHANGED            the approval named is not the current one any more (final: PostgREST retries 40001)
--   55000 LIST_TILL_ITEM          a till item points to this wine
--   55000 LIST_DELIVERY_WAITING   a proposed delivery of this wine waits for a yes or no
--   55000 LIST_DELIVERY_OPEN      someone has an unfinished delivery of this wine. It never says who, or any cost
--   22023 LIST_SAME_WINE          the correction is the same wine
do $$begin
 if to_regprocedure('setup_internal.lock_business(uuid)') is null
 or to_regprocedure('public.pilot_setup_add_wines(uuid,uuid,uuid,jsonb)') is null
 or to_regclass('public.pilot_receiving_cost_drafts') is null
 or to_regclass('public.pilot_pos_mapping_versions') is null
 or to_regclass('public.agent_proposals') is null then
  raise exception using errcode='55000',message='WINE_LIST_REQUIRES_0175';end if;
end $$;

create schema list_internal;
revoke all on schema list_internal from public,anon,authenticated,service_role;

-- Stored answers, exactly as 0175 keeps its own.
create table public.pilot_list_requests (
 actor_id uuid not null references public.actors(id) on delete cascade,
 kind text not null constraint pilot_list_requests_kind_check check(kind in ('remove','put_back','replace')),
 request_key uuid not null,
 business_id uuid not null,
 request jsonb not null check(jsonb_typeof(request)='object' and octet_length(request::text)<=262144),
 result jsonb not null check(jsonb_typeof(result)='object'),
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,kind,request_key),
 foreign key(business_id) references public.businesses(id) on delete cascade
);
create index pilot_list_requests_business_idx on public.pilot_list_requests(business_id);
alter table public.pilot_list_requests enable row level security;
revoke all on public.pilot_list_requests from public,anon,authenticated,service_role;

-- Which package took the place of which. Append-only.
create table public.pilot_list_replacements (
 id uuid primary key default gen_random_uuid(),
 business_id uuid not null,venue_id uuid not null,
 old_approval_id uuid not null unique,old_package_id uuid not null,
 new_approval_id uuid not null,new_package_id uuid not null,
 actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp(),
 check(old_package_id<>new_package_id and old_approval_id<>new_approval_id),
 foreign key(old_approval_id,business_id,venue_id,old_package_id)
  references public.pilot_catalog_approvals(id,business_id,venue_id,package_id) on delete restrict,
 foreign key(new_approval_id,business_id,venue_id,new_package_id)
  references public.pilot_catalog_approvals(id,business_id,venue_id,package_id) on delete restrict
);
create index pilot_list_replacements_old_idx on public.pilot_list_replacements(old_approval_id,business_id,venue_id,old_package_id);
create index pilot_list_replacements_new_idx on public.pilot_list_replacements(new_approval_id,business_id,venue_id,new_package_id);
create index pilot_list_replacements_actor_idx on public.pilot_list_replacements(actor_id);
create trigger pilot_list_replacements_immutable before update or delete on public.pilot_list_replacements
 for each row execute function stock_internal.immutable_history();
alter table public.pilot_list_replacements enable row level security;
revoke all on public.pilot_list_replacements from public,anon,authenticated,service_role;

create function list_internal.replay(p_actor uuid,p_kind text,p_key uuid,p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r public.pilot_list_requests%rowtype;
begin
 select * into r from public.pilot_list_requests x where x.actor_id=p_actor and x.kind=p_kind and x.request_key=p_key;
 if not found then return null;end if;
 if r.request is distinct from p_request then raise exception using errcode='23505',message='SETUP_KEY_CONFLICT';end if;
 return r.result||jsonb_build_object('replayed',true);
end $$;

-- Whether the caller holds an owner grant on the business. For reads: no lock, no refusal.
create function list_internal.reads_as_owner(p_business_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.scope_grants g join public.tenants t on t.id=g.tenant_id
  where g.actor_id=scope_internal.current_actor_id() and g.tenant_id=p_business_id and g.revoked_at is null
   and t.archived_at is null and setup_internal.is_owner_grant(g)) $$;

create function list_internal.require_reader(p_business_id uuid,p_venue_id uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_business_id is null or p_venue_id is null
 or not coalesce(scope_internal.scope_capability(p_business_id,p_venue_id,'catalog'),false) then
  raise exception using errcode='42501',message='LIST_DENIED';end if;
end $$;

-- Letters as people type them in a search: no case, no accents, single spaces.
create function list_internal.fold(p text) returns text
language sql immutable set search_path='' as $$
 select setup_internal.norm(regexp_replace(normalize(coalesce(p,''),NFKD),'[\u0300-\u036f]','','g')) $$;

create function list_internal.wine(p_package uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('packageId',k.id,'producer',pr.name,'wine',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year,
  'packageKind',k.package_kind,'volumeMl',k.volume_ml)
 from public.pilot_packages k join public.pilot_releases r on r.id=k.release_id join public.pilot_wines w on w.id=r.wine_id
 join public.pilot_producers pr on pr.id=w.producer_id where k.id=p_package $$;

-- The current approval the person saw, locked. Call it after setup_internal.lock_business.
create function list_internal.lock_listed(p_business_id uuid,p_venue_id uuid,p_approval_id uuid) returns public.pilot_catalog_approvals
language plpgsql volatile security definer set search_path='' as $$
declare a public.pilot_catalog_approvals%rowtype;
begin
 select * into a from public.pilot_catalog_approvals x where x.id=p_approval_id and x.business_id=p_business_id and x.venue_id=p_venue_id
  and x.withdrawn_at is null and x.effective_from<=current_date and (x.effective_to is null or x.effective_to>=current_date) for update;
 if not found then raise exception using errcode='PT409',message='LIST_CHANGED';end if;
 return a;
end $$;

-- Refuses while something unfinished needs this approval. Plain reads: every writer of these rows waits on the tenant row.
create function list_internal.refuse_open_use(a public.pilot_catalog_approvals) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 -- The newest version of a till item, and the one in effect now when the newest starts later.
 if exists(select 1 from public.pilot_pos_mapping_versions v where v.owner_tenant_id=a.business_id and v.venue_id=a.venue_id and v.package_id=a.package_id
  and not exists(select 1 from public.pilot_pos_mapping_versions n where n.series_id=v.series_id and n.ordinal>v.ordinal and n.effective_from<=clock_timestamp())) then
  raise exception using errcode='55000',message='LIST_TILL_ITEM';end if;
 if exists(select 1 from public.agent_proposals p where p.owner_tenant_id=a.business_id and p.venue_id=a.venue_id and p.status='pending'
  and a.id::text in (lower(p.binding->>'approval_id'),lower(p.binding#>>'{submission,approvalId}'))) then
  raise exception using errcode='55000',message='LIST_DELIVERY_WAITING';end if;
 if exists(select 1 from public.pilot_receiving_cost_drafts d where d.owner_tenant_id=a.business_id and d.venue_id=a.venue_id and d.state in ('draft','prepared')
  and a.id::text in (lower(d.submission->>'approvalId'),lower(d.draft#>>'{attempt,candidate,approvalId}'))) then
  raise exception using errcode='55000',message='LIST_DELIVERY_OPEN';end if;
end $$;

-- 0175's opening steps for an owner write, up to and including the replay. Returns the actor and any stored answer.
create function list_internal.begin_write(p_kind text,p_key uuid,p_business_id uuid,p_venue_id uuid,p_request jsonb,out actor uuid,out prior jsonb)
language plpgsql volatile security definer set search_path='' as $$
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 actor:=setup_internal.owner_actor(p_business_id);
 perform setup_internal.business_venue(p_business_id,p_venue_id);
 if p_key is null or p_request is null or exists(select 1 from jsonb_each(p_request) e where jsonb_typeof(e.value)='null') then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 prior:=list_internal.replay(actor,p_kind,p_key,p_request);
 if prior is not null then return;end if;
 perform setup_internal.lock_business(p_business_id);
 perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for share;
 if not found then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
end $$;

create function public.pilot_list_remove(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;a public.pilot_catalog_approvals%rowtype;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'approvalId',p_approval_id);
 select * into s from list_internal.begin_write('remove',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 a:=list_internal.lock_listed(p_business_id,p_venue_id,p_approval_id);
 perform list_internal.refuse_open_use(a);
 update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=a.id;
 result_value:=jsonb_build_object('version',1,'kind','remove','businessId',p_business_id,'venueId',p_venue_id,'approvalId',a.id,
  'wine',list_internal.wine(a.package_id));
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'remove',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

-- p_approval_id is the approval the Removed view showed: the newest one of that package here, and not in force.
create function public.pilot_list_put_back(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;package uuid;newest public.pilot_catalog_approvals%rowtype;approval uuid;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'approvalId',p_approval_id);
 select * into s from list_internal.begin_write('put_back',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 select x.package_id into package from public.pilot_catalog_approvals x where x.id=p_approval_id and x.business_id=p_business_id and x.venue_id=p_venue_id;
 select * into newest from public.pilot_catalog_approvals x where x.package_id=package and x.business_id=p_business_id and x.venue_id=p_venue_id
  order by x.withdrawn_at desc nulls first,x.id limit 1 for update;
 if newest.id is distinct from p_approval_id or newest.id is null
 or (newest.withdrawn_at is null and newest.effective_from<=current_date and (newest.effective_to is null or newest.effective_to>=current_date)) then
  raise exception using errcode='PT409',message='LIST_CHANGED';end if;
 -- An approval that ended by its date still holds the one-per-venue place (0151): close it, as 0175 does.
 if newest.withdrawn_at is null then
  update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=newest.id;
 end if;
 insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
  values(package,p_business_id,p_venue_id,'owner_entry','Put back by the owner',auth.uid()) returning id into approval;
 result_value:=jsonb_build_object('version',1,'kind','put_back','businessId',p_business_id,'venueId',p_venue_id,'approvalId',approval,
  'wine',list_internal.wine(package));
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'put_back',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

create function public.pilot_list_replace(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid,p_wine jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;a public.pilot_catalog_approvals%rowtype;line jsonb;new_package uuid;new_approval uuid;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'approvalId',p_approval_id,'wine',p_wine);
 select * into s from list_internal.begin_write('replace',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 a:=list_internal.lock_listed(p_business_id,p_venue_id,p_approval_id);
 perform list_internal.refuse_open_use(a);
 -- 0175 checks the line and finds or makes the wine. Its key is derived from this one, so the two never collide with
 -- a wine the same person adds; everything rolls back together if a later step refuses.
 line:=public.pilot_setup_add_wines(md5('list-replace/'||p_request_key::text)::uuid,p_business_id,p_venue_id,jsonb_build_array(p_wine))#>'{wines,0}';
 new_package:=(line->>'packageId')::uuid;new_approval:=(line->>'approvalId')::uuid;
 if new_package=a.package_id then raise exception using errcode='22023',message='LIST_SAME_WINE';end if;
 update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=a.id;
 insert into public.pilot_list_replacements(business_id,venue_id,old_approval_id,old_package_id,new_approval_id,new_package_id,actor_id)
  values(p_business_id,p_venue_id,a.id,a.package_id,new_approval,new_package,s.actor);
 -- Names as stored: an earlier spelling of the same wine is the one the list shows.
 result_value:=jsonb_build_object('version',1,'kind','replace','businessId',p_business_id,'venueId',p_venue_id,'approvalId',new_approval,
  'wine',list_internal.wine(new_package),'replaced',list_internal.wine(a.package_id),'outcome',line->>'outcome');
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'replace',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

-- One page of the list (p_view 'listed') or of the wines no longer on it ('removed', owners only).
-- p_search: every word must appear in producer, wine, vintage or size. p_after: the packageId of the last row seen.
create function public.pilot_read_wine_list(p_business_id uuid,p_venue_id uuid,p_view text,p_search text,p_after uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_reads boolean;words text[];page jsonb;total bigint;more boolean;
begin
 perform list_internal.require_reader(p_business_id,p_venue_id);
 owner_reads:=list_internal.reads_as_owner(p_business_id);
 if p_view is null or p_view not in ('listed','removed') or p_limit is null or p_limit not between 1 and 100 or char_length(coalesce(p_search,''))>200
 or (p_after is not null and not exists(select 1 from public.pilot_catalog_approvals x where x.package_id=p_after and x.business_id=p_business_id and x.venue_id=p_venue_id)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if p_view='removed' and not owner_reads then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 words:=array_remove(string_to_array(list_internal.fold(p_search),' '),'');
 with newest as (
  -- At most one approval per package and venue is not withdrawn (0151); it comes first, then the last one withdrawn.
  select distinct on (x.package_id) x.id,x.package_id,x.withdrawn_at,x.effective_to,
   x.withdrawn_at is null and x.effective_from<=current_date and (x.effective_to is null or x.effective_to>=current_date) listed
  from public.pilot_catalog_approvals x where x.business_id=p_business_id and x.venue_id=p_venue_id
  order by x.package_id,x.withdrawn_at desc nulls first,x.id
 ), named as (
  select n.*,list_internal.fold(pr.name) producer_key,list_internal.fold(w.name) wine_key,coalesce(r.vintage_year,0)::integer year_key,k.volume_ml,
   list_internal.fold(pr.name||' '||w.name||' '||case r.vintage_kind when 'year' then r.vintage_year::text when 'non_vintage' then 'nv non-vintage' else 'vintage not known' end
    ||' '||k.volume_ml||' ml '||k.volume_ml||'ml') haystack
  from newest n join public.pilot_packages k on k.id=n.package_id join public.pilot_releases r on r.id=k.release_id
  join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers pr on pr.id=w.producer_id
 ), matching as (
  select * from named n where n.listed=(p_view='listed') and not exists(select 1 from unnest(words) q where strpos(n.haystack,q)=0)
 ), after_cursor as (
  select m.* from matching m where p_after is null or (m.producer_key,m.wine_key,m.year_key,m.volume_ml,m.package_id)
   >(select c.producer_key,c.wine_key,c.year_key,c.volume_ml,c.package_id from named c where c.package_id=p_after)
  order by m.producer_key,m.wine_key,m.year_key,m.volume_ml,m.package_id limit p_limit+1
 ), numbered as (
  select c.*,row_number() over(order by c.producer_key,c.wine_key,c.year_key,c.volume_ml,c.package_id) n from after_cursor c
 )
 select (select count(*) from matching),(select count(*)>p_limit from numbered),
  coalesce((select jsonb_agg(list_internal.wine(c.package_id)||jsonb_build_object('approvalId',c.id,
    'removedAt',case when not c.listed then coalesce(pg_catalog.to_char(c.withdrawn_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     case when c.effective_to<current_date then c.effective_to::text||'T00:00:00.000Z' end) end,
    'replacedBy',case when owner_reads and not c.listed then (select list_internal.wine(x.new_package_id) from public.pilot_list_replacements x where x.old_approval_id=c.id) end,
    'replaces',case when owner_reads and c.listed then (select list_internal.wine(x.old_package_id) from public.pilot_list_replacements x where x.new_approval_id=c.id
     order by x.created_at desc,x.id limit 1) end) order by c.n) from numbered c where c.n<=p_limit),'[]'::jsonb)
  into total,more,page;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'view',p_view,'canEdit',owner_reads,'total',total,
  'wines',page,'nextCursor',case when more then page->-1->>'packageId' end);
end $$;

revoke all on all functions in schema list_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_list_remove(uuid,uuid,uuid,uuid),public.pilot_list_put_back(uuid,uuid,uuid,uuid),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb),public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_list_remove(uuid,uuid,uuid,uuid),public.pilot_list_put_back(uuid,uuid,uuid,uuid),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb),public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer) to authenticated;

notify pgrst,'reload schema';
