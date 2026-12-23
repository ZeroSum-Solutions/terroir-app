-- 0183: stock levels. For one wine (package) at one venue, how many sealed packages people want to keep at least.
-- Additive. Requires 0175 (setup_internal), 0167 (can_manage_places), 0164 (grant gate), 0154 (stock scope) and
-- 0153 (stock_internal.immutable_history). Changes no earlier object.
--
-- A level is advice. Nothing here, or in any reader, creates an order, a receipt or a proposal, and no cost is read.
--
-- Who writes: someone with one active grant that covers the venue and carries both can_view_catalog and
-- can_manage_places. Of 0175's roles only owner and manager have both; receiver and server do not. Permissions of two
-- grants are never added together. The venue must belong to the business, and neither may be archived.
-- Who reads: any member who can see the venue's catalog, through pilot_read_stock_levels or the row policy.
-- Locks, in 0175's order: the caller, the grant gate (shared), the tenant row, the venue row, the level row.
--
-- Versions. No row reads as version 0. A save names the version it was made from; another version is refused as stale.
-- Clearing keeps the row with no number, so its version keeps counting and an old save can never land on a new level.
-- Saving the number already stored changes nothing, keeps the version and writes no history.
--
-- The wine must be on the venue's list (an approval in force) for a set and for a clear. A wine that leaves the list
-- keeps its row, and the reader leaves it out until the wine is listed again.
--
-- Refusals (SQLSTATE, message), beside 0175's own for the session and the person:
--   42501 STOCK_LEVEL_DENIED        a read or a write by someone without the right, or for a venue
--                                   that is archived or not the business's. The same message whatever the reason.
--   22023 SETUP_REQUEST_INVALID     a missing field, or a number outside 1 to 9999
--   55000 STOCK_LEVEL_NOT_LISTED    the wine is not on the venue's list now
--   PT409 STOCK_LEVEL_STALE         the level changed after the version named (final: PostgREST retries 40001)
--   23505 SETUP_KEY_CONFLICT        the request key was used for another request
do $$begin
 if to_regprocedure('setup_internal.serialize_caller()') is null
 or to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null
 or to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)') is null
 or to_regprocedure('stock_internal.immutable_history()') is null
 or not exists(select 1 from pg_catalog.pg_attribute where attrelid=to_regclass('public.scope_grants') and attname='can_manage_places' and not attisdropped) then
  raise exception using errcode='55000',message='STOCK_LEVELS_REQUIRES_0175';end if;
end $$;

create table public.pilot_stock_levels (
 venue_id uuid not null,package_id uuid not null references public.pilot_packages(id) on delete restrict,
 owner_tenant_id uuid not null,
 -- Null: the level was cleared. There is no zero: keeping at least nothing is having no level.
 min_packages integer check(min_packages between 1 and 9999),
 version bigint not null check(version>0),
 updated_at timestamptz not null,
 set_by_actor_id uuid not null references public.actors(id) on delete restrict,
 primary key(venue_id,package_id),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict
);
create index pilot_stock_levels_scope_idx on public.pilot_stock_levels(venue_id,owner_tenant_id);
create index pilot_stock_levels_package_idx on public.pilot_stock_levels(package_id);
create index pilot_stock_levels_actor_idx on public.pilot_stock_levels(set_by_actor_id);
alter table public.pilot_stock_levels enable row level security;
create policy pilot_stock_levels_read on public.pilot_stock_levels for select to authenticated
 using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_stock_levels from public,anon,authenticated,service_role;
grant select on public.pilot_stock_levels to authenticated;

-- Every change, once, with who made it. Never updated or deleted.
create table public.pilot_stock_level_changes (
 venue_id uuid not null,package_id uuid not null,
 version bigint not null check(version>0),
 min_packages_before integer check(min_packages_before between 1 and 9999),
 min_packages_after integer check(min_packages_after between 1 and 9999),
 changed_at timestamptz not null,
 changed_by_actor_id uuid not null references public.actors(id) on delete restrict,
 primary key(venue_id,package_id,version),
 foreign key(venue_id,package_id) references public.pilot_stock_levels(venue_id,package_id) on delete restrict,
 check(min_packages_before is distinct from min_packages_after)
);
create index pilot_stock_level_changes_actor_idx on public.pilot_stock_level_changes(changed_by_actor_id);
create trigger pilot_stock_level_changes_immutable before update or delete on public.pilot_stock_level_changes
 for each row execute function stock_internal.immutable_history();
create trigger pilot_stock_level_changes_no_truncate before truncate on public.pilot_stock_level_changes
 for each statement execute function stock_internal.immutable_history();
alter table public.pilot_stock_level_changes enable row level security;
-- No API-role access: no screen shows this history yet.
revoke all on public.pilot_stock_level_changes from public,anon,authenticated,service_role;

-- Answers already given, by request key.
create table public.pilot_stock_level_requests (
 actor_id uuid not null references public.actors(id) on delete cascade,
 request_key uuid not null,
 business_id uuid not null references public.businesses(id) on delete cascade,
 request jsonb not null check(jsonb_typeof(request)='object'),
 result jsonb not null check(jsonb_typeof(result)='object'),
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,request_key)
);
create index pilot_stock_level_requests_business_idx on public.pilot_stock_level_requests(business_id);
alter table public.pilot_stock_level_requests enable row level security;
revoke all on public.pilot_stock_level_requests from public,anon,authenticated,service_role;

-- One active grant that covers an open venue of this business and carries both permissions. The one rule for who may save
-- and who is told so.
create function setup_internal.may_set_stock_level(p_actor uuid,p_business_id uuid,p_venue_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.scope_grants g
  join public.tenants t on t.id=g.tenant_id
  join public.businesses b on b.id=t.id
  join public.venues v on v.business_id=b.id
  where g.actor_id=p_actor and g.tenant_id=p_business_id and v.id=p_venue_id
   and g.revoked_at is null and g.can_view_catalog and g.can_manage_places
   and g.tenant_kind='business' and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v.id))
   and t.kind='business' and t.archived_at is null and v.archived_at is null) $$;

create function setup_internal.package_listed(p_business_id uuid,p_venue_id uuid,p_package_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.pilot_catalog_approvals a
  where a.business_id=p_business_id and a.venue_id=p_venue_id and a.package_id=p_package_id and a.withdrawn_at is null
   and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)) $$;

-- Without a package: every listed wine that has a level. With one: that wine, also when it has no level (version 0),
-- or nothing when it is not listed. One value, so no row limit can cut it.
create function public.pilot_read_stock_levels(p_business_id uuid,p_venue_id uuid,p_package_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare wanted uuid[];found_levels jsonb;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_business_id is null or p_venue_id is null
 or not coalesce(scope_internal.scope_capability(p_business_id,p_venue_id,'catalog'),false) then
  raise exception using errcode='42501',message='STOCK_LEVEL_DENIED';end if;
 -- Two reads, so each starts from its own key: a venue's few levels, or one wine. Neither walks the whole catalog.
 if p_package_id is null then
  select array_agg(x.package_id) into wanted from public.pilot_stock_levels x
   where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id and x.min_packages is not null
    and setup_internal.package_listed(p_business_id,p_venue_id,x.package_id);
 elsif setup_internal.package_listed(p_business_id,p_venue_id,p_package_id) then wanted:=array[p_package_id];end if;
 select coalesce(jsonb_agg(jsonb_build_object('packageId',p.id,'producerName',pr.name,'wineName',w.name,'vintageKind',r.vintage_kind,
   'vintageYear',r.vintage_year,'packageKind',p.package_kind,'volumeMl',p.volume_ml,
   'minPackages',s.min_packages,'levelVersion',coalesce(s.version,0)) order by p.id),'[]'::jsonb) into found_levels
 from public.pilot_packages p
 join public.pilot_releases r on r.id=p.release_id
 join public.pilot_wines w on w.id=r.wine_id
 join public.pilot_producers pr on pr.id=w.producer_id
 left join public.pilot_stock_levels s on s.package_id=p.id and s.owner_tenant_id=p_business_id and s.venue_id=p_venue_id
 where p.id=any(wanted);
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,
  'canEdit',setup_internal.may_set_stock_level(scope_internal.current_actor_id(),p_business_id,p_venue_id),'levels',found_levels);
end $$;

-- Sets one wine's level, or clears it when p_min_packages is null.
create function public.pilot_save_stock_level(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_package_id uuid,
 p_expected_version bigint,p_min_packages integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;req jsonb;prior public.pilot_stock_level_requests%rowtype;s public.pilot_stock_levels%rowtype;
 result_value jsonb;outcome text:='saved';next_version bigint;saved_at timestamptz;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 a:=setup_internal.caller_actor(false);
 if not setup_internal.may_set_stock_level(a,p_business_id,p_venue_id) then
  raise exception using errcode='42501',message='STOCK_LEVEL_DENIED';end if;
 if p_request_key is null or p_package_id is null or p_expected_version is null or p_expected_version<0
 or p_min_packages not between 1 and 9999 then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'packageId',p_package_id,
  'expectedVersion',p_expected_version,'minPackages',p_min_packages);
 select * into prior from public.pilot_stock_level_requests x where x.actor_id=a and x.request_key=p_request_key;
 if found then
  if prior.request is distinct from req then raise exception using errcode='23505',message='SETUP_KEY_CONFLICT';end if;
  return prior.result||jsonb_build_object('replayed',true);
 end if;
 perform 1 from public.tenants t join public.businesses b on b.id=t.id
  where t.id=p_business_id and t.kind='business' and t.archived_at is null for no key update of t;
 if not found then raise exception using errcode='42501',message='STOCK_LEVEL_DENIED';end if;
 perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for share;
 if not found then raise exception using errcode='42501',message='STOCK_LEVEL_DENIED';end if;
 if not setup_internal.package_listed(p_business_id,p_venue_id,p_package_id) then
  raise exception using errcode='55000',message='STOCK_LEVEL_NOT_LISTED';end if;

 select * into s from public.pilot_stock_levels x
  where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id and x.package_id=p_package_id for update;
 if coalesce(s.version,0)<>p_expected_version then raise exception using errcode='PT409',message='STOCK_LEVEL_STALE';end if;

 next_version:=p_expected_version;
 if p_min_packages is not distinct from s.min_packages then outcome:='unchanged';
 else
  next_version:=p_expected_version+1;saved_at:=clock_timestamp();
  insert into public.pilot_stock_levels(venue_id,package_id,owner_tenant_id,min_packages,version,updated_at,set_by_actor_id)
  values(p_venue_id,p_package_id,p_business_id,p_min_packages,next_version,saved_at,a)
  on conflict(venue_id,package_id) do update set min_packages=excluded.min_packages,version=excluded.version,
   updated_at=excluded.updated_at,set_by_actor_id=excluded.set_by_actor_id;
  insert into public.pilot_stock_level_changes(venue_id,package_id,version,min_packages_before,min_packages_after,changed_at,changed_by_actor_id)
  values(p_venue_id,p_package_id,next_version,s.min_packages,p_min_packages,saved_at,a);
 end if;
 result_value:=jsonb_build_object('version',1,'kind','stock_level','businessId',p_business_id,'venueId',p_venue_id,'packageId',p_package_id,
  'levelVersion',next_version,'minPackages',p_min_packages,'outcome',outcome);
 insert into public.pilot_stock_level_requests(actor_id,request_key,business_id,request,result)
 values(a,p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

revoke all on function setup_internal.may_set_stock_level(uuid,uuid,uuid),setup_internal.package_listed(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
revoke all on function public.pilot_read_stock_levels(uuid,uuid,uuid),public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_read_stock_levels(uuid,uuid,uuid),public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer)
 to authenticated;
notify pgrst,'reload schema';
