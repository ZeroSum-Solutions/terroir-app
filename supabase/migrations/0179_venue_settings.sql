-- 0179: venue settings. One row per venue: its time zone, the hour its business day starts, and its currency.
-- Each value is either chosen by an owner or not set (null). Nothing here, or in any reader, fills in a default.
-- Additive. Requires 0175 (setup_internal, request keys), 0164 (grant gate, private cost drafts), 0154 (stock scope).
-- The one change to an earlier object: pilot_setup_requests accepts the kind 'venue_settings'.
--
-- Who writes: an owner of the business (setup_internal.owner_actor), through pilot_setup_save_venue_settings only.
-- Who reads: any member who can see the venue's catalog, through pilot_read_venue_settings or the row policy.
-- Locks, in 0175's order: the caller, the grant gate (shared), the tenant row, the venue row.
-- A write of a cost or a price that holds the tenant row (receiving does; setup_internal.lock_business does)
-- cannot land between the currency check below and this commit.
--
-- Versions. No row reads as version 0. A save names the version it was made from; another version is refused as
-- stale. Saving the values already stored changes nothing and keeps the version.
--
-- Currency. Let M be the currencies of the prices and costs already recorded at the venue
-- (setup_internal.venue_money_currencies). The first choice must be one of M when M is not empty: a venue with older
-- costs in two currencies can still choose one of them. A change is refused while M holds any other currency.
-- Clearing is refused while M is not empty. No recorded amount is ever converted or relabelled.
-- A migration that adds prices to a venue must replace venue_money_currencies so that they count.
--
-- Refusals (SQLSTATE, message), beside 0175's own for the session, the owner and the request key:
--   42501 VENUE_SETTINGS_DENIED    a read by someone who cannot see the venue. The same message whatever the reason.
--   22023 SETUP_REQUEST_INVALID    a missing or extra field, an unknown time zone, hour or currency
--   PT409 VENUE_SETTINGS_STALE     the settings changed after the version named (final: PostgREST retries 40001)
--   55000 VENUE_CURRENCY_IN_USE    prices or costs are recorded in another currency
do $$begin
 if to_regprocedure('setup_internal.lock_business(uuid)') is null
 or to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null
 or to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)') is null
 or to_regclass('public.pilot_receiving_cost_drafts') is null then
  raise exception using errcode='55000',message='VENUE_SETTINGS_REQUIRES_0175';end if;
end $$;

create table public.pilot_venue_settings (
 venue_id uuid primary key,owner_tenant_id uuid not null,
 -- An IANA region name such as Europe/Paris. The write function also checks it against the server's own list.
 time_zone text check(time_zone ~ '^[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+){1,2}$' and time_zone !~ '^Etc/' and char_length(time_zone)<=64),
 day_start_hour smallint check(day_start_hour between 0 and 23),
 currency text check(currency in ('USD','EUR','GBP','CAD','AUD','JPY','KWD')),
 version bigint not null check(version>0),
 updated_at timestamptz not null,
 updated_by_actor_id uuid not null references public.actors(id) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete cascade
);
create index pilot_venue_settings_venue_idx on public.pilot_venue_settings(venue_id,owner_tenant_id);
create index pilot_venue_settings_actor_idx on public.pilot_venue_settings(updated_by_actor_id);
alter table public.pilot_venue_settings enable row level security;
create policy pilot_venue_settings_read on public.pilot_venue_settings for select to authenticated
 using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_venue_settings from public,anon,authenticated,service_role;
grant select on public.pilot_venue_settings to authenticated;

alter table public.pilot_setup_requests drop constraint pilot_setup_requests_kind_check;
alter table public.pilot_setup_requests add constraint pilot_setup_requests_kind_check
 check(kind in ('create_restaurant','add_venue','add_wines','venue_settings'));

-- A region name this server knows, in its exact spelling. No abbreviation, no fixed offset, no UTC: a venue is in a place.
create function setup_internal.known_time_zone(p text) returns boolean
language sql stable set search_path='' as $$
 select coalesce(p ~ '^[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+){1,2}$' and p !~ '^Etc/' and char_length(p)<=64
  and exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p),false) $$;

-- Exactly the three settings, each a valid value or null.
create function setup_internal.venue_settings_valid(p jsonb) returns boolean
language plpgsql stable set search_path='' as $$
begin
 if p is null or jsonb_typeof(p)<>'object' then return false;end if;
 if not p ?& array['timeZone','dayStartHour','currency'] or (select count(*) from jsonb_object_keys(p))<>3 then return false;end if;
 if jsonb_typeof(p->'dayStartHour')='number' then
  if (p->>'dayStartHour') !~ '^([0-9]|1[0-9]|2[0-3])$' then return false;end if;
 elsif jsonb_typeof(p->'dayStartHour')<>'null' then return false;end if;
 if jsonb_typeof(p->'currency')='string' then
  if (p->>'currency') not in ('USD','EUR','GBP','CAD','AUD','JPY','KWD') then return false;end if;
 elsif jsonb_typeof(p->'currency')<>'null' then return false;end if;
 if jsonb_typeof(p->'timeZone')='string' then return setup_internal.known_time_zone(p->>'timeZone');end if;
 return jsonb_typeof(p->'timeZone')='null';
end $$;

-- The currencies of every price or cost recorded at the venue, sorted. Includes a cost someone has finished entering
-- and is about to record (a prepared draft). An unfinished draft is typing, not a cost, and does not count.
create function setup_internal.venue_money_currencies(p_business_id uuid,p_venue_id uuid) returns text[]
language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(distinct m.currency order by m.currency),array[]::text[]) from (
  select c.currency from public.pilot_approval_costs c join public.pilot_catalog_approvals a on a.id=c.approval_id
   where a.business_id=p_business_id and a.venue_id=p_venue_id
  union all
  select c.currency from public.receipt_money_components c join public.receipts r on r.id=c.receipt_id and r.owner_tenant_id=c.owner_tenant_id
   where c.owner_tenant_id=p_business_id and r.venue_id=p_venue_id
  union all
  select d.submission#>>'{cost,currency}' from public.pilot_receiving_cost_drafts d
   where d.owner_tenant_id=p_business_id and d.venue_id=p_venue_id and d.state='prepared'
 ) m where m.currency is not null $$;

-- The venue's currency for another writer, or null when it is not set. Call it after setup_internal.lock_business,
-- so the answer holds until that writer commits. The caller has already checked who is asking.
create function setup_internal.venue_currency(p_business_id uuid,p_venue_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select s.currency from public.pilot_venue_settings s where s.owner_tenant_id=p_business_id and s.venue_id=p_venue_id $$;

create function public.pilot_read_venue_settings(p_business_id uuid,p_venue_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare s public.pilot_venue_settings%rowtype;owner_reads boolean;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or p_business_id is null or p_venue_id is null
 or not coalesce(scope_internal.scope_capability(p_business_id,p_venue_id,'catalog'),false) then
  raise exception using errcode='42501',message='VENUE_SETTINGS_DENIED';end if;
 owner_reads:=exists(select 1 from public.scope_grants g where g.actor_id=scope_internal.current_actor_id()
  and g.tenant_id=p_business_id and g.revoked_at is null and setup_internal.is_owner_grant(g));
 select * into s from public.pilot_venue_settings x where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'settingsVersion',coalesce(s.version,0),
  'timeZone',s.time_zone,'dayStartHour',s.day_start_hour,'currency',s.currency,
  'updatedAt',pg_catalog.to_char(s.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'canEdit',owner_reads,
  -- Which currencies costs use is cost information: owners only.
  'recordedCurrencies',case when owner_reads then to_jsonb(setup_internal.venue_money_currencies(p_business_id,p_venue_id)) end);
end $$;

-- Replaces all three settings of a venue. p_settings: {"timeZone":text|null,"dayStartHour":0-23|null,"currency":text|null}.
create function public.pilot_setup_save_venue_settings(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_expected_version bigint,p_settings jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;req jsonb;prior jsonb;s public.pilot_venue_settings%rowtype;money text[];result_value jsonb;outcome text:='saved';
 zone text;start_hour smallint;money_code text;next_version bigint;
begin
 perform setup_internal.serialize_caller();
 perform scope_internal.grant_membership_gate(false);
 a:=setup_internal.owner_actor(p_business_id);
 perform setup_internal.business_venue(p_business_id,p_venue_id);
 if p_request_key is null or p_expected_version is null or p_expected_version<0 or not setup_internal.venue_settings_valid(p_settings) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'expectedVersion',p_expected_version,'settings',p_settings);
 prior:=setup_internal.replay(a,'venue_settings',p_request_key,req);
 if prior is not null then return prior;end if;
 perform setup_internal.lock_business(p_business_id);
 perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for share;
 if not found then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;

 select * into s from public.pilot_venue_settings x where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id for update;
 if coalesce(s.version,0)<>p_expected_version then raise exception using errcode='PT409',message='VENUE_SETTINGS_STALE';end if;
 zone:=p_settings->>'timeZone';start_hour:=(p_settings->>'dayStartHour')::smallint;money_code:=p_settings->>'currency';

 if money_code is distinct from s.currency then
  money:=setup_internal.venue_money_currencies(p_business_id,p_venue_id);
  if cardinality(money)>0 and (money_code is null or money_code<>all(money) or (s.currency is not null and cardinality(money)>1)) then
   raise exception using errcode='55000',message='VENUE_CURRENCY_IN_USE';end if;
 end if;

 next_version:=p_expected_version;
 if (zone,start_hour,money_code) is not distinct from (s.time_zone,s.day_start_hour,s.currency) then outcome:='unchanged';
 else
  next_version:=p_expected_version+1;
  insert into public.pilot_venue_settings(venue_id,owner_tenant_id,time_zone,day_start_hour,currency,version,updated_at,updated_by_actor_id)
  values(p_venue_id,p_business_id,zone,start_hour,money_code,next_version,clock_timestamp(),a)
  on conflict(venue_id) do update set time_zone=excluded.time_zone,day_start_hour=excluded.day_start_hour,currency=excluded.currency,
   version=excluded.version,updated_at=excluded.updated_at,updated_by_actor_id=excluded.updated_by_actor_id;
 end if;
 result_value:=jsonb_build_object('version',1,'kind','venue_settings','businessId',p_business_id,'venueId',p_venue_id,
  'settingsVersion',next_version,'timeZone',zone,'dayStartHour',start_hour,'currency',money_code,'outcome',outcome);
 insert into public.pilot_setup_requests(actor_id,kind,request_key,business_id,request,result)
 values(a,'venue_settings',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

revoke all on function setup_internal.known_time_zone(text),setup_internal.venue_settings_valid(jsonb),
 setup_internal.venue_money_currencies(uuid,uuid),setup_internal.venue_currency(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.pilot_read_venue_settings(uuid,uuid),public.pilot_setup_save_venue_settings(uuid,uuid,uuid,bigint,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.pilot_read_venue_settings(uuid,uuid),public.pilot_setup_save_venue_settings(uuid,uuid,uuid,bigint,jsonb)
 to authenticated;
notify pgrst,'reload schema';
