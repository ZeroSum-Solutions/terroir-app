-- 0175: restaurant onboarding. A signed-in account creates its restaurant (one business, its first venue and storage
-- places) and becomes its owner; an owner adds or renames venues, gives existing accounts access by email, changes
-- or revokes it, and adds wines to a venue's approved list so they can be received at once.
-- Additive. Requires 0152 (scope), 0153 (custody places), 0154/0167 (capability columns) and 0164 (grant gate).
-- No existing table, policy or function is changed. Client roles still have NO direct write on any scope, custody or
-- catalogue table: every write below happens inside one of the SECURITY DEFINER functions, which are owned by the
-- migration executor like every other writer since 0153 (scope_authorizer stays a read-only role and gets nothing).
--
-- What every function trusts: only auth.role() = 'authenticated' and auth.uid() from the verified JWT. No function
-- takes an actor, an auth user id or a capability as a parameter. Business and venue ids are claims to check, never
-- authority: a venue is always resolved together with its business, and the caller's authority is read on that
-- business.
--
-- Who is an owner: an enabled actor with an active business_all grant whose role_label is 'owner' on a business
-- tenant that is not archived. Venue-scoped 'owner' labels (older fixtures) do not manage the team or the list.
--
-- Actors. Nothing creates a public.actors row for an Auth account (the auth trigger only makes a legacy
-- restaurant). pilot_setup_create_restaurant creates the caller's own actor when there is none; pilot_team_set_access
-- creates one for the account it names when there is none. A disabled actor is never re-enabled or bypassed: the
-- caller is refused with SETUP_ACTOR_DISABLED, a disabled target gets the neutral TEAM_ACCOUNT_UNAVAILABLE.
-- The gate for creating a restaurant is the Auth account itself (accounts are operator-created). This relies on
-- public sign-up being off for any shared deployment: with sign-up open, anyone who can sign up can create one
-- restaurant. The cap: an actor who already owns a business is refused (SETUP_ALREADY_OWNS).
--
-- Serialization. Venue names and wine approvals are also serialized per business by a lock on its tenant row, so two
-- owners never race to a raw unique violation. Every keyed function first takes a blocking transaction lock on the caller's auth user id, so a
-- double submit waits for the first and then replays its stored result. Grant writers then take 0164's grant gate
-- exclusively (a NON-blocking try lock: it raises 40001 SCOPE_GRANTS_RETRY_TRANSACTION while any receive holds it
-- shared; callers retry), before reading the owner count, the one-business cap or a replay row, so last-owner and
-- the cap are not read-then-write races. Writers that do not touch grants take the gate shared, as receiving does.
--
-- Idempotency. Create restaurant, add venue and add wines take a client request key. The key is stored per actor
-- and kind with the exact request and its result: the same key and request replays the result ('replayed': true);
-- the same key with a different request is refused with SETUP_KEY_CONFLICT. Team changes are idempotent by state.
--
-- Roles. role_label stays 'owner' | 'staff' (0152, immutable per grant; revocation is permanent). The named roles
-- are exact capability sets, stored only as the capability columns and derived back by setup_internal.role_of:
--   owner    business_all, role_label owner: catalog, cost view, receive, correct, cost entry, service, count,
--            POS reconcile, manage places, place sealed bottles. Manages the team and the wine list.
--   manager  venue, staff: the same capabilities as owner at that venue. Does not manage the team or the list.
--   receiver venue, staff: catalog, receive, count, place sealed bottles. No cost view or entry.
--   server   venue, staff: catalog, service.
-- Any other set reads back as 'custom'. A role change is an in-place capability update of the active venue grant.
-- A venue grant is never left beside an active business_all grant of the same person in the same business: 0153 and
-- the context resolver prefer the venue grant, which would shadow an owner. Granting a venue role to an owner
-- revokes the owner grant (refused if it is the last owner); granting owner revokes that person's venue grants.
--
-- Refusals (SQLSTATE, message):
--   42501 SETUP_AUTH_REQUIRED      not the authenticated role, no auth.uid(), or an Auth account that is gone
--   42501 SETUP_ACTOR_DISABLED     the caller's actor is disabled
--   42501 SETUP_DENIED             an owner function called by an account with no actor
--   42501 SETUP_NOT_OWNER          not an owner of that business (also: unknown or archived business, venue of
--                                  another business). The same message whatever the reason.
--   22023 SETUP_REQUEST_INVALID    a malformed name, place list, wine list, role, key or email
--   23505 SETUP_KEY_CONFLICT       a reused request key with a different request
--   23505 SETUP_ALREADY_OWNS       the caller already owns a business
--   23505 SETUP_VENUE_NAME_TAKEN   another venue of the business has that name
--   54000 SETUP_VENUE_LIMIT        the business already has 20 open venues (the most setup shows)
--   22023 TEAM_ACCOUNT_UNAVAILABLE no single usable account for that email (unknown, unconfirmed, deleted, anonymous,
--                                  disabled):
--                                  one neutral message, never which
--   22023 TEAM_SELF                an owner changing their own access through set_access
--   55000 TEAM_LAST_OWNER          the change would leave the business without an enabled owner
--   42501 TEAM_GRANT_UNAVAILABLE   revoking a grant that is not in that business
--   40001 SCOPE_GRANTS_RETRY_TRANSACTION (0164) the grant gate is busy: retry
--
-- Catalogue. Producer, wine, release and package rows are global. A wine added here is minted under a key that names
-- the business (source_system 'owner_entry', canonical_key 'owner-entry/<business>/...') and is reused only by the
-- same business: the same producer name (case and spacing ignored) is one producer row, the same wine name under it
-- one wine row, and release and package rows are reused through their identity indexes. Rows of another business,
-- personal collection rows and private packages are never reused: 0151 says name similarity is never an identity
-- decision across sources. Approvals are per venue (0151). Each line reports 'added', 'already_listed' (an approval
-- in force today) or 'listed_again' (an approval that had ended or not yet started is withdrawn by this owner and
-- replaced by one in force from today). approved_by and withdrawn_by are the caller's auth user id. No cost is written.
do $$begin
 if to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null
 or to_regprocedure('stock_internal.venue_place_name(text)') is null
 or to_regclass('public.custody_locations') is null then
  raise exception using errcode='55000',message='RESTAURANT_ONBOARDING_REQUIRES_0167';end if;
end $$;

create schema setup_internal;
revoke all on schema setup_internal from public,anon,authenticated,service_role;

create table public.pilot_setup_requests (
 actor_id uuid not null references public.actors(id) on delete cascade,
 kind text not null check(kind in ('create_restaurant','add_venue','add_wines')),
 request_key uuid not null,
 business_id uuid not null,
 request jsonb not null check(jsonb_typeof(request)='object' and octet_length(request::text)<=262144),
 result jsonb not null check(jsonb_typeof(result)='object'),
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,kind,request_key),
 foreign key(business_id) references public.businesses(id) on delete cascade
);
create index pilot_setup_requests_business_idx on public.pilot_setup_requests(business_id);
alter table public.pilot_setup_requests enable row level security;
-- No API-role access at all: replays travel through the functions.
revoke all on public.pilot_setup_requests from public,anon,authenticated,service_role;

-- A signed-in, live, non-anonymous Auth account; READ COMMITTED only, so every check after a lock reads fresh rows.
create function setup_internal.require_session() returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if current_setting('transaction_isolation')<>'read committed' then
  raise exception using errcode='25001',message='SETUP_READ_COMMITTED_REQUIRED';end if;
 if auth.role() is distinct from 'authenticated' or uid is null
 or not exists(select 1 from auth.users u where u.id=uid and u.deleted_at is null and not coalesce(u.is_anonymous,false)) then
  raise exception using errcode='42501',message='SETUP_AUTH_REQUIRED';end if;
 return uid;
end $$;

-- The caller's enabled actor. Creates it when p_create and there is none; never re-enables a disabled one.
-- SHARE blocks a concurrent disable or rebind and still admits the KEY SHARE a stock write's actor foreign key takes.
create function setup_internal.caller_actor(p_create boolean) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare uid uuid:=setup_internal.require_session();a public.actors%rowtype;
begin
 select * into a from public.actors x where x.auth_user_id=uid for share;
 if found then
  if a.disabled_at is not null then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
  return a.id;
 end if;
 if not p_create then raise exception using errcode='42501',message='SETUP_DENIED';end if;
 insert into public.actors(auth_user_id) values(uid) on conflict (auth_user_id) do nothing;
 select * into a from public.actors x where x.auth_user_id=uid for share;
 if a.id is null or a.disabled_at is not null then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
 return a.id;
end $$;

-- An owner grant: business-wide, labelled owner, and exactly the capability set insert_grant gives an owner.
-- One predicate for who may act as owner, who counts toward the last owner, and how a grant reads back.
create function setup_internal.is_owner_grant(g public.scope_grants) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(g.tenant_kind='business' and g.scope_kind='business_all' and g.role_label='owner' and
  (g.can_view_catalog,g.view_cost,g.can_receive,g.can_correct,g.enter_cost,g.can_service,g.can_count,g.can_manage_collection,g.can_reconcile_pos,g.can_manage_places,g.can_place_sealed)
  =(true,true,true,true,true,true,true,false,true,true,true),false) $$;

-- The caller's actor when it holds an active owner grant on this business; one refusal for every other case.
create function setup_internal.owner_actor(p_business_id uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;
begin
 a:=setup_internal.caller_actor(false);
 if p_business_id is null or not exists(
  select 1 from public.scope_grants g join public.tenants t on t.id=g.tenant_id join public.businesses b on b.id=t.id
  where g.actor_id=a and g.tenant_id=p_business_id and setup_internal.is_owner_grant(g)
   and g.revoked_at is null and t.kind='business' and t.archived_at is null) then
  raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 return a;
end $$;

-- A venue of exactly this business, not archived; the same refusal as a non-owner otherwise.
create function setup_internal.business_venue(p_business_id uuid,p_venue_id uuid) returns uuid
language plpgsql stable security definer set search_path='' as $$
begin
 if p_venue_id is null or not exists(select 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null) then
  raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 return p_venue_id;
end $$;

create function setup_internal.serialize_caller() returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception using errcode='42501',message='SETUP_AUTH_REQUIRED';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pilot_setup:'||auth.uid()::text,175));
end $$;

-- Serializes owner writes of one business on its tenant row, and checks again under the lock that the business is
-- still open: a business archived after owner_actor read it is refused, as if it had been archived first.
create function setup_internal.lock_business(p_business_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.tenants t where t.id=p_business_id and t.kind='business' and t.archived_at is null for no key update;
 if not found then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
end $$;

-- A stored result for this key, or null. Raises when the key was used for another request.
create function setup_internal.replay(p_actor uuid,p_kind text,p_key uuid,p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r public.pilot_setup_requests%rowtype;
begin
 select * into r from public.pilot_setup_requests x where x.actor_id=p_actor and x.kind=p_kind and x.request_key=p_key;
 if not found then return null;end if;
 if r.request is distinct from p_request then raise exception using errcode='23505',message='SETUP_KEY_CONFLICT';end if;
 return r.result||jsonb_build_object('replayed',true);
end $$;

create function setup_internal.valid_name(p jsonb) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='string' and stock_internal.venue_place_name(p #>> '{}'),false) $$;

-- 0 to 20 distinct room names, compared without case.
create function setup_internal.place_names(p jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
declare names text[]:='{}';item jsonb;
begin
 if p is null then return names;end if;
 if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p)>20 then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 for item in select value from jsonb_array_elements(p) loop
  if not setup_internal.valid_name(item) or lower(item #>> '{}')=any(select lower(n) from unnest(names) n) then
   raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
  names:=array_append(names,item #>> '{}');
 end loop;
 return names;
end $$;

-- The venue's root place, then one room per name under it. Direct rows, like the root 0153 makes on first receipt:
-- no stock operation, so a place made here is ordinary venue metadata the places screen manages afterwards.
create function setup_internal.make_places(p_business_id uuid,p_venue_id uuid,p_names text[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare root uuid;n text;made jsonb:='[]'::jsonb;place uuid;place_name text;
begin
 insert into public.custody_locations(tenant_id,venue_id,kind,name) values(p_business_id,p_venue_id,'venue','Venue stock')
  on conflict (tenant_id,venue_id) where kind='venue' and parent_location_id is null do nothing;
 select c.id into root from public.custody_locations c where c.tenant_id=p_business_id and c.venue_id=p_venue_id
  and c.kind='venue' and c.parent_location_id is null;
 foreach n in array p_names loop
  -- Only an active room is reused. Room names carry no unique index, so a switched-off room of the same name stays
  -- off and a new room is made beside it. The answer names the room as stored.
  select c.id,c.name into place,place_name from public.custody_locations c where c.tenant_id=p_business_id and c.venue_id=p_venue_id
   and c.parent_location_id=root and c.kind='room' and c.active and lower(c.name)=lower(n) order by c.id limit 1;
  if place is null then
   insert into public.custody_locations(tenant_id,venue_id,parent_location_id,kind,name) values(p_business_id,p_venue_id,root,'room',n) returning id,name into place,place_name;
  end if;
  made:=made||jsonb_build_object('placeId',place,'name',place_name);
  place:=null;place_name:=null;
 end loop;
 return made;
end $$;

create function setup_internal.new_venue(p_business_id uuid,p_name text) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare v uuid;
begin
 if exists(select 1 from public.venues x where x.business_id=p_business_id and lower(btrim(x.name))=lower(btrim(p_name))) then
  raise exception using errcode='23505',message='SETUP_VENUE_NAME_TAKEN';end if;
 insert into public.venues(business_id,name) values(p_business_id,p_name) returning id into v;
 return v;
end $$;

-- The named role of one grant, read back from its exact capability set.
create function setup_internal.role_of(g public.scope_grants) returns text
language sql immutable set search_path='' as $$
 select case
  when setup_internal.is_owner_grant(g) then 'owner'
  when g.scope_kind<>'venue' or g.role_label<>'staff' then 'custom'
  when (g.can_view_catalog,g.view_cost,g.can_receive,g.can_correct,g.enter_cost,g.can_service,g.can_count,g.can_reconcile_pos,g.can_manage_places,g.can_place_sealed,g.can_manage_collection)
   =(true,true,true,true,true,true,true,true,true,true,false) then 'manager'
  when (g.can_view_catalog,g.view_cost,g.can_receive,g.can_correct,g.enter_cost,g.can_service,g.can_count,g.can_reconcile_pos,g.can_manage_places,g.can_place_sealed,g.can_manage_collection)
   =(true,false,true,false,false,false,true,false,false,true,false) then 'receiver'
  when (g.can_view_catalog,g.view_cost,g.can_receive,g.can_correct,g.enter_cost,g.can_service,g.can_count,g.can_reconcile_pos,g.can_manage_places,g.can_place_sealed,g.can_manage_collection)
   =(true,false,false,false,false,true,false,false,false,false,false) then 'server'
  else 'custom' end $$;

-- Inserts one grant with the role's capability set (owner: business_all; others: one venue).
create function setup_internal.insert_grant(p_actor uuid,p_business_id uuid,p_venue_id uuid,p_role text,p_by uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare gid uuid;m boolean:=p_role in ('owner','manager');r boolean:=p_role='receiver';s boolean:=p_role='server';
begin
 if p_role not in ('owner','manager','receiver','server') or (p_role='owner')<>(p_venue_id is null) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,can_receive,can_correct,
  enter_cost,can_service,can_count,can_manage_collection,can_reconcile_pos,can_manage_places,can_place_sealed,granted_by_actor_id)
 values(p_actor,p_business_id,'business',case when p_role='owner' then 'business_all' else 'venue' end,p_venue_id,
  case when p_role='owner' then 'owner' else 'staff' end,true,m,m or r,m,m,m or s,m or r,false,m,m,m or r,p_by)
 returning scope_grants.id into gid;
 return gid;
end $$;

create function setup_internal.revoke_grant(p_grant uuid,p_by uuid) returns void
language sql volatile security definer set search_path='' as $$
 update public.scope_grants set revoked_at=greatest(clock_timestamp(),granted_at),revoked_by_actor_id=p_by where id=p_grant and revoked_at is null $$;

-- Owners other than p_except_grant who could still act: the same grant rule as owner_actor, an enabled actor and a
-- live, non-anonymous Auth account.
create function setup_internal.other_owner_count(p_business_id uuid,p_except_grant uuid) returns bigint
language sql stable security definer set search_path='' as $$
 select count(*) from public.scope_grants g join public.actors a on a.id=g.actor_id join auth.users u on u.id=a.auth_user_id
 where g.tenant_id=p_business_id and setup_internal.is_owner_grant(g)
  and g.revoked_at is null and a.disabled_at is null and u.deleted_at is null and not coalesce(u.is_anonymous,false)
  and g.id is distinct from p_except_grant $$;

create function setup_internal.norm(p text) returns text
language sql immutable set search_path='' as $$ select lower(regexp_replace(btrim(p),'\s+',' ','g')) $$;

-- One wine line (never null: a missing field is false): exactly these keys; vintageYear only (and always) for a year; a bottle of 50 ml to 30 l.
-- Every step that could raise (object keys, integer casts) sits behind a CASE, so evaluation order never matters.
create function setup_internal.wine_line_valid(w jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case
  when w is null or jsonb_typeof(w) is distinct from 'object' then false
  when exists(select 1 from jsonb_object_keys(w) k where k not in ('producer','wine','vintageKind','vintageYear','volumeMl')) then false
  when not (setup_internal.valid_name(w->'producer') and setup_internal.valid_name(w->'wine')) then false
  when coalesce(w->>'vintageKind','') not in ('year','non_vintage','unknown') then false
  when jsonb_typeof(w->'volumeMl') is distinct from 'number' or (w->>'volumeMl') !~ '^[0-9]{2,5}$' then false
  when (w->>'volumeMl')::integer not between 50 and 30000 then false
  when w->>'vintageKind'<>'year' then not (w ? 'vintageYear')
  when jsonb_typeof(w->'vintageYear') is distinct from 'number' or (w->>'vintageYear') !~ '^[0-9]{4}$' then false
  else (w->>'vintageYear')::integer between 1800 and 2200 end $$;

-- Create a restaurant: one business, its first venue, its places, and the caller's owner grant.
create function public.pilot_setup_create_restaurant(p_request_key uuid,p_business_name text,p_venue_name text,p_places jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;req jsonb;prior jsonb;names text[];grp uuid;biz uuid;venue uuid;places jsonb;grant_id uuid;result_value jsonb;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(true);
 a:=setup_internal.caller_actor(true);
 if p_request_key is null or not setup_internal.valid_name(to_jsonb(p_business_name)) or not setup_internal.valid_name(to_jsonb(p_venue_name)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 names:=setup_internal.place_names(coalesce(p_places,'[]'::jsonb));
 req:=jsonb_build_object('businessName',p_business_name,'venueName',p_venue_name,'places',to_jsonb(names));
 prior:=setup_internal.replay(a,'create_restaurant',p_request_key,req);
 -- A stored answer is given back only while the caller still owns that business and it is open.
 if prior is not null then perform setup_internal.owner_actor((prior->>'businessId')::uuid);return prior;end if;
 if exists(select 1 from public.scope_grants g join public.tenants t on t.id=g.tenant_id
  where g.actor_id=a and g.tenant_kind='business' and g.scope_kind='business_all' and g.role_label='owner' and g.revoked_at is null and t.archived_at is null) then
  raise exception using errcode='23505',message='SETUP_ALREADY_OWNS';end if;
 insert into public.operating_groups(name) values(p_business_name) returning id into grp;
 biz:=gen_random_uuid();
 insert into public.tenants(id,kind,name) values(biz,'business',p_business_name);
 insert into public.businesses(id,group_id) values(biz,grp);
 venue:=setup_internal.new_venue(biz,p_venue_name);
 places:=setup_internal.make_places(biz,venue,names);
 grant_id:=setup_internal.insert_grant(a,biz,null,'owner',a);
 result_value:=jsonb_build_object('version',1,'kind','create_restaurant','businessId',biz,'businessName',p_business_name,
  'venueId',venue,'venueName',p_venue_name,'places',places,'replayed',false);
 insert into public.pilot_setup_requests(actor_id,kind,request_key,business_id,request,result) values(a,'create_restaurant',p_request_key,biz,req,result_value);
 return result_value;
end $$;

-- Add a venue to a business the caller owns, with its places.
create function public.pilot_setup_add_venue(p_request_key uuid,p_business_id uuid,p_venue_name text,p_places jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;req jsonb;prior jsonb;names text[];venue uuid;places jsonb;result_value jsonb;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 a:=setup_internal.owner_actor(p_business_id);
 if p_request_key is null or not setup_internal.valid_name(to_jsonb(p_venue_name)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 names:=setup_internal.place_names(coalesce(p_places,'[]'::jsonb));
 req:=jsonb_build_object('businessId',p_business_id,'venueName',p_venue_name,'places',to_jsonb(names));
 prior:=setup_internal.replay(a,'add_venue',p_request_key,req);
 if prior is not null then return prior;end if;
 perform setup_internal.lock_business(p_business_id);
 if (select count(*) from public.venues v where v.business_id=p_business_id and v.archived_at is null)>=20 then
  raise exception using errcode='54000',message='SETUP_VENUE_LIMIT';end if;
 venue:=setup_internal.new_venue(p_business_id,p_venue_name);
 places:=setup_internal.make_places(p_business_id,venue,names);
 result_value:=jsonb_build_object('version',1,'kind','add_venue','businessId',p_business_id,'venueId',venue,'venueName',p_venue_name,'places',places,'replayed',false);
 insert into public.pilot_setup_requests(actor_id,kind,request_key,business_id,request,result) values(a,'add_venue',p_request_key,p_business_id,req,result_value);
 return result_value;
end $$;

-- Rename a venue of a business the caller owns, and/or add rooms to it. Idempotent by state.
create function public.pilot_setup_update_venue(p_business_id uuid,p_venue_id uuid,p_venue_name text,p_places jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;names text[];current_name text;places jsonb;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 a:=setup_internal.owner_actor(p_business_id);
 perform setup_internal.business_venue(p_business_id,p_venue_id);
 if p_venue_name is not null and not setup_internal.valid_name(to_jsonb(p_venue_name)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 names:=setup_internal.place_names(coalesce(p_places,'[]'::jsonb));
 perform setup_internal.lock_business(p_business_id);
 select v.name into current_name from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for no key update;
 if not found then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 if p_venue_name is not null and p_venue_name is distinct from current_name then
  if exists(select 1 from public.venues x where x.business_id=p_business_id and x.id<>p_venue_id and lower(btrim(x.name))=lower(btrim(p_venue_name))) then
   raise exception using errcode='23505',message='SETUP_VENUE_NAME_TAKEN';end if;
  update public.venues set name=p_venue_name where id=p_venue_id;
  current_name:=p_venue_name;
 end if;
 places:=setup_internal.make_places(p_business_id,p_venue_id,names);
 return jsonb_build_object('version',1,'kind','update_venue','businessId',p_business_id,'venueId',p_venue_id,'venueName',current_name,'places',places);
end $$;

-- Add 1 to 200 wines to a venue's approved list. Reuses the business's own catalogue rows; never another's.
create function public.pilot_setup_add_wines(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_wines jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;uid uuid:=auth.uid();req jsonb;prior jsonb;w jsonb;i integer:=0;ns text:='owner-entry/'||p_business_id::text;
 producer uuid;wine uuid;release uuid;package uuid;approval uuid;in_force boolean;outcome text;kind text;yr smallint;vol integer;
 lines jsonb:='[]'::jsonb;added_count integer:=0;listed_count integer:=0;relisted_count integer:=0;result_value jsonb;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 a:=setup_internal.owner_actor(p_business_id);
 perform setup_internal.business_venue(p_business_id,p_venue_id);
 if p_request_key is null or jsonb_typeof(p_wines) is distinct from 'array' or jsonb_array_length(p_wines) not between 1 and 200
 or exists(select 1 from jsonb_array_elements(p_wines) x where not setup_internal.wine_line_valid(x.value)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'wines',p_wines);
 prior:=setup_internal.replay(a,'add_wines',p_request_key,req);
 if prior is not null then return prior;end if;
 -- Owners of one business add wines one at a time, so two of them never race for the same approval.
 perform setup_internal.lock_business(p_business_id);
 -- SHARE keeps the venue open (an archive waits) and still admits the KEY SHARE of a stock write.
 perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for share;
 if not found then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 for w in select value from jsonb_array_elements(p_wines) loop
  i:=i+1;kind:=w->>'vintageKind';yr:=case when kind='year' then (w->>'vintageYear')::smallint end;vol:=(w->>'volumeMl')::integer;
  insert into public.pilot_producers(canonical_key,source_system,source_id,name)
   values(ns||'/producer/'||md5(setup_internal.norm(w->>'producer')),'owner_entry',p_business_id::text||':producer:'||md5(setup_internal.norm(w->>'producer')),w->>'producer')
   on conflict (canonical_key) do nothing;
  select p.id into producer from public.pilot_producers p where p.canonical_key=ns||'/producer/'||md5(setup_internal.norm(w->>'producer'));
  insert into public.pilot_wines(producer_id,canonical_key,source_system,source_id,name)
   values(producer,ns||'/wine/'||producer::text||'/'||md5(setup_internal.norm(w->>'wine')),'owner_entry',
    p_business_id::text||':wine:'||producer::text||':'||md5(setup_internal.norm(w->>'wine')),w->>'wine')
   on conflict (canonical_key) do nothing;
  select x.id into wine from public.pilot_wines x where x.canonical_key=ns||'/wine/'||producer::text||'/'||md5(setup_internal.norm(w->>'wine'));
  insert into public.pilot_releases(wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year)
   values(wine,ns||'/release/'||wine::text||'/'||kind||'/'||coalesce(yr::text,'none'),'owner_entry',
    p_business_id::text||':release:'||wine::text||':'||kind||':'||coalesce(yr::text,'none'),kind,yr)
   on conflict do nothing;
  select r.id into release from public.pilot_releases r where r.wine_id=wine and r.vintage_kind=kind and coalesce(r.vintage_year,-1)=coalesce(yr,-1);
  insert into public.pilot_packages(release_id,canonical_key,source_system,source_id,package_kind,volume_ml)
   values(release,ns||'/package/'||release::text||'/bottle/'||vol::text,'owner_entry',p_business_id::text||':package:'||release::text||':bottle:'||vol::text,'bottle',vol)
   on conflict do nothing;
  select p.id into package from public.pilot_packages p where p.release_id=release and p.package_kind='bottle' and p.volume_ml=vol and p.private_owner_tenant_id is null;
  if producer is null or wine is null or release is null or package is null then
   raise exception using errcode='23514',message='SETUP_CATALOG_IDENTITY';end if;
  -- One approval per bottle and venue is not withdrawn (0151). One that has ended or not yet started is not on the
  -- list today: it is withdrawn by this owner and replaced by one in force from today, and reported as listed again.
  select x.id,(x.effective_from<=current_date and (x.effective_to is null or x.effective_to>=current_date)) into approval,in_force
   from public.pilot_catalog_approvals x where x.package_id=package and x.venue_id=p_venue_id and x.withdrawn_at is null for update;
  if approval is not null and in_force then
   outcome:='already_listed';
  else
   outcome:=case when approval is null then 'added' else 'listed_again' end;
   if approval is not null then
    update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=uid where id=approval;
   end if;
   insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
    values(package,p_business_id,p_venue_id,'owner_entry','Added by the owner',uid) returning id into approval;
  end if;
  lines:=lines||jsonb_build_object('line',i,'producer',w->>'producer','wine',w->>'wine','vintageKind',kind,'vintageYear',yr,
   'volumeMl',vol,'packageId',package,'approvalId',approval,'outcome',outcome);
  added_count:=added_count+(outcome='added')::integer;listed_count:=listed_count+(outcome='already_listed')::integer;
  relisted_count:=relisted_count+(outcome='listed_again')::integer;
  approval:=null;in_force:=null;
 end loop;
 result_value:=jsonb_build_object('version',1,'kind','add_wines','businessId',p_business_id,'venueId',p_venue_id,'wines',lines,
  'added',added_count,'alreadyListed',listed_count,'listedAgain',relisted_count,'replayed',false);
 insert into public.pilot_setup_requests(actor_id,kind,request_key,business_id,request,result) values(a,'add_wines',p_request_key,p_business_id,req,result_value);
 return result_value;
end $$;

-- Give or change one person's access by email. Owner: business-wide. Others: one venue of the business.
create function public.pilot_team_set_access(p_business_id uuid,p_venue_id uuid,p_email text,p_role text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;target_user uuid;target uuid;target_disabled timestamptz;matches integer;bg public.scope_grants%rowtype;vg public.scope_grants%rowtype;
 g public.scope_grants%rowtype;outcome text:='unchanged';grant_id uuid;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(true);
 a:=setup_internal.owner_actor(p_business_id);
 if p_role is null or p_role not in ('owner','manager','receiver','server') or (p_role='owner')<>(p_venue_id is null)
 or p_email is null or char_length(btrim(p_email)) not between 3 and 320 or position('@' in btrim(p_email))<2 then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if p_venue_id is not null then perform setup_internal.business_venue(p_business_id,p_venue_id);end if;
 select count(*),min(u.id::text)::uuid into matches,target_user from auth.users u
  where lower(u.email)=lower(btrim(p_email)) and u.deleted_at is null and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false);
 if matches<>1 then raise exception using errcode='22023',message='TEAM_ACCOUNT_UNAVAILABLE';end if;
 if target_user=auth.uid() then raise exception using errcode='22023',message='TEAM_SELF';end if;
 select x.id,x.disabled_at into target,target_disabled from public.actors x where x.auth_user_id=target_user for share;
 if target is not null and target_disabled is not null then raise exception using errcode='22023',message='TEAM_ACCOUNT_UNAVAILABLE';end if;
 if target is null then
  insert into public.actors(auth_user_id) values(target_user) on conflict (auth_user_id) do nothing;
  select x.id into target from public.actors x where x.auth_user_id=target_user and x.disabled_at is null for share;
  if target is null then raise exception using errcode='22023',message='TEAM_ACCOUNT_UNAVAILABLE';end if;
 end if;
 select * into bg from public.scope_grants x where x.actor_id=target and x.tenant_id=p_business_id and x.tenant_kind='business'
  and x.scope_kind='business_all' and x.revoked_at is null for update;
 if p_role='owner' then
  for g in select * from public.scope_grants x where x.actor_id=target and x.tenant_id=p_business_id and x.tenant_kind='business'
   and x.scope_kind='venue' and x.revoked_at is null order by x.id for update loop
   perform setup_internal.revoke_grant(g.id,a);outcome:='changed';
  end loop;
  if bg.id is not null and setup_internal.is_owner_grant(bg) then
   grant_id:=bg.id;
  elsif bg.id is not null and bg.role_label='owner' then
   -- An owner grant missing part of the owner set is completed in place.
   update public.scope_grants set can_view_catalog=true,view_cost=true,can_receive=true,can_correct=true,enter_cost=true,can_service=true,
    can_count=true,can_manage_collection=false,can_reconcile_pos=true,can_manage_places=true,can_place_sealed=true where id=bg.id;
   grant_id:=bg.id;outcome:='changed';
  else
   if bg.id is not null then perform setup_internal.revoke_grant(bg.id,a);end if;
   grant_id:=setup_internal.insert_grant(target,p_business_id,null,'owner',a);
   outcome:=case when bg.id is null and outcome='unchanged' then 'granted' else 'changed' end;
  end if;
 else
  if bg.id is not null then
   if setup_internal.is_owner_grant(bg) and setup_internal.other_owner_count(p_business_id,bg.id)=0 then
    raise exception using errcode='55000',message='TEAM_LAST_OWNER';end if;
   perform setup_internal.revoke_grant(bg.id,a);outcome:='changed';
  end if;
  select * into vg from public.scope_grants x where x.actor_id=target and x.tenant_id=p_business_id and x.tenant_kind='business'
   and x.scope_kind='venue' and x.venue_id=p_venue_id and x.revoked_at is null for update;
  if vg.id is not null and vg.role_label='staff' then
   grant_id:=vg.id;
   if setup_internal.role_of(vg) is distinct from p_role then
    update public.scope_grants set can_view_catalog=true,view_cost=p_role='manager',can_receive=p_role in ('manager','receiver'),
     can_correct=p_role='manager',enter_cost=p_role='manager',can_service=p_role in ('manager','server'),can_count=p_role in ('manager','receiver'),
     can_manage_collection=false,can_reconcile_pos=p_role='manager',can_manage_places=p_role='manager',can_place_sealed=p_role in ('manager','receiver')
    where id=vg.id;
    outcome:='changed';
   end if;
  else
   if vg.id is not null then perform setup_internal.revoke_grant(vg.id,a);end if;
   grant_id:=setup_internal.insert_grant(target,p_business_id,p_venue_id,p_role,a);
   outcome:=case when vg.id is null and bg.id is null then 'granted' else 'changed' end;
  end if;
 end if;
 return jsonb_build_object('version',1,'kind','team_set_access','businessId',p_business_id,'venueId',p_venue_id,'role',p_role,'grantId',grant_id,'outcome',outcome);
end $$;

-- Revoke one grant of the business. Refused for the last enabled owner. A grant already revoked is unchanged.
create function public.pilot_team_revoke(p_business_id uuid,p_grant_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;g public.scope_grants%rowtype;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(true);
 a:=setup_internal.owner_actor(p_business_id);
 if p_grant_id is null then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 select * into g from public.scope_grants x where x.id=p_grant_id and x.tenant_id=p_business_id and x.tenant_kind='business' for update;
 if not found then raise exception using errcode='42501',message='TEAM_GRANT_UNAVAILABLE';end if;
 if g.revoked_at is not null then
  return jsonb_build_object('version',1,'kind','team_revoke','businessId',p_business_id,'grantId',g.id,'outcome','unchanged');end if;
 if setup_internal.is_owner_grant(g) and setup_internal.other_owner_count(p_business_id,g.id)=0 then
  raise exception using errcode='55000',message='TEAM_LAST_OWNER';end if;
 perform setup_internal.revoke_grant(g.id,a);
 return jsonb_build_object('version',1,'kind','team_revoke','businessId',p_business_id,'grantId',g.id,'outcome','revoked');
end $$;

-- The business's active access list, for its owners only. Emails are shown to owners because they typed them.
create function public.pilot_team_list(p_business_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;members jsonb;venues jsonb;
begin
 a:=setup_internal.owner_actor(p_business_id);
 select coalesce(jsonb_agg(jsonb_build_object('venueId',v.id,'venueName',v.name) order by lower(v.name),v.id),'[]'::jsonb) into venues
  from public.venues v where v.business_id=p_business_id and v.archived_at is null;
 select coalesce(jsonb_agg(m.item order by m.sort_email,m.sort_venue,m.id),'[]'::jsonb) into members from (
  select g.id,lower(coalesce(u.email,'')) sort_email,coalesce(v.name,'') sort_venue,
   jsonb_build_object('grantId',g.id,'email',u.email,'role',setup_internal.role_of(g),'scope',case when g.scope_kind='business_all' then 'business' else 'venue' end,
    'venueId',g.venue_id,'venueName',v.name,'self',g.actor_id=a,'disabled',x.disabled_at is not null,'grantedAt',g.granted_at) item
  from public.scope_grants g join public.actors x on x.id=g.actor_id left join auth.users u on u.id=x.auth_user_id
  left join public.venues v on v.id=g.venue_id and v.business_id=g.tenant_id
  where g.tenant_id=p_business_id and g.tenant_kind='business' and g.revoked_at is null
  order by 2,3,1 limit 500) m;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venues',venues,'members',members);
end $$;

-- What the signed-in account has: its actor state, the businesses it owns (venues, rooms, listed wines) and whether
-- it holds other access. Never creates anything.
create function public.pilot_setup_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid();x public.actors%rowtype;owned jsonb;other boolean;
begin
 -- The same session rule as setup_internal.require_session, inline because this function is STABLE.
 if current_setting('transaction_isolation')<>'read committed' then
  raise exception using errcode='25001',message='SETUP_READ_COMMITTED_REQUIRED';end if;
 if auth.role() is distinct from 'authenticated' or uid is null
 or not exists(select 1 from auth.users u where u.id=uid and u.deleted_at is null and not coalesce(u.is_anonymous,false)) then
  raise exception using errcode='42501',message='SETUP_AUTH_REQUIRED';end if;
 select * into x from public.actors y where y.auth_user_id=uid;
 if not found then return jsonb_build_object('version',1,'actor','none','owned','[]'::jsonb,'otherAccess',false);end if;
 if x.disabled_at is not null then return jsonb_build_object('version',1,'actor','disabled','owned','[]'::jsonb,'otherAccess',false);end if;
 select coalesce(jsonb_agg(jsonb_build_object('businessId',t.id,'businessName',t.name,'venues',(
   select coalesce(jsonb_agg(jsonb_build_object('venueId',v.id,'venueName',v.name,
    'places',(select coalesce(jsonb_agg(c.name order by lower(c.name),c.id),'[]'::jsonb) from (select c2.id,c2.name from public.custody_locations c2
      where c2.tenant_id=t.id and c2.venue_id=v.id and c2.kind in ('room','bin') and c2.active order by lower(c2.name),c2.id limit 50) c),
    'listedWines',(select count(*) from public.pilot_catalog_approvals ap where ap.business_id=t.id and ap.venue_id=v.id and ap.withdrawn_at is null
      and ap.effective_from<=current_date and (ap.effective_to is null or ap.effective_to>=current_date)))
    order by v.created_at,v.id),'[]'::jsonb)
   from (select * from public.venues v0 where v0.business_id=t.id and v0.archived_at is null order by v0.created_at,v0.id limit 20) v))
  order by t.created_at,t.id),'[]'::jsonb) into owned
 from public.tenants t
 where t.kind='business' and t.archived_at is null and exists(select 1 from public.scope_grants g where g.actor_id=x.id and g.tenant_id=t.id
  and setup_internal.is_owner_grant(g) and g.revoked_at is null);
 -- Other access: any other live grant that opens an open business, or an open venue of it.
 select exists(select 1 from public.scope_grants g join public.tenants t on t.id=g.tenant_id where g.actor_id=x.id and g.tenant_kind='business'
  and g.revoked_at is null and g.can_view_catalog and t.archived_at is null and not setup_internal.is_owner_grant(g)
  and (g.scope_kind<>'venue' or exists(select 1 from public.venues v where v.id=g.venue_id and v.business_id=g.tenant_id and v.archived_at is null))) into other;
 return jsonb_build_object('version',1,'actor','active','owned',owned,'otherAccess',other);
end $$;

revoke all on all functions in schema setup_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_setup_create_restaurant(uuid,text,text,jsonb),public.pilot_setup_add_venue(uuid,uuid,text,jsonb),
 public.pilot_setup_update_venue(uuid,uuid,text,jsonb),public.pilot_setup_add_wines(uuid,uuid,uuid,jsonb),
 public.pilot_team_set_access(uuid,uuid,text,text),public.pilot_team_revoke(uuid,uuid),public.pilot_team_list(uuid),public.pilot_setup_status()
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_setup_create_restaurant(uuid,text,text,jsonb),public.pilot_setup_add_venue(uuid,uuid,text,jsonb),
 public.pilot_setup_update_venue(uuid,uuid,text,jsonb),public.pilot_setup_add_wines(uuid,uuid,uuid,jsonb),
 public.pilot_team_set_access(uuid,uuid,text,text),public.pilot_team_revoke(uuid,uuid),public.pilot_team_list(uuid),public.pilot_setup_status()
 to authenticated;

notify pgrst,'reload schema';
