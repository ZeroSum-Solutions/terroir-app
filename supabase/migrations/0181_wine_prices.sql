-- 0181: what the venue charges for each wine on its list. One append-only table for the bottle price and for a glass
-- price at each pour size. Shared by the wine list, the menu and any screen that shows a price or a margin.
-- Additive. Requires 0180 (the list, its stored answers) and 0179 (venue settings: currency and time zone).
-- Changes to earlier objects: pilot_list_requests accepts the kind 'set_prices', and 0179's
-- setup_internal.venue_money_currencies also counts prices (0179 asks for that), so a venue's currency cannot change
-- once a price is recorded. The 0179 function is kept, renamed venue_cost_currencies, and called by the new one.
--
-- No cost and no margin is stored, computed or returned anywhere in this file. Margin is worked out by the application
-- from the caller's own cost rows, which row security gives only to someone with view_cost.
--
-- Who writes: an owner of the business (setup_internal.owner_actor), through pilot_set_wine_prices only. An owner grant
-- is one grant that carries view_cost and enter_cost. Who reads: anyone with catalog access to the venue, through
-- pilot_read_wine_prices only. A price that starts later is shown to owners only.
--
-- A series is one way of selling one wine at one venue: the bottle, or a glass of an exact size. Each save adds a
-- row with the next number. amount_minor is whole minor units (cents, yen, fils) in the row's own currency; null means
-- "not sold this way from then on". Nothing is ever updated or deleted. Zero is refused: it is not a price.
-- The price at a moment is the row with the highest number whose effective_from is not later than that moment, so
-- the newest save wins and a new price from now also cancels one planned earlier. effective_from is never earlier than
-- the save, so what was charged in the past never changes.
--
-- Every line names the newest row of its series that the person saw (expectedPriceId, or null for none). Another one
-- means somebody saved in between: LIST_PRICE_STALE, and nothing in the request is saved. The names of the lines are
-- approvals (0180), so a price is only ever set for a wine on the list today.
--
-- Currency and time zone are the venue's own (0179) and are never guessed. A line repeats the currency the person saw.
--
-- Refusals (SQLSTATE, message), beside those of 0175 and 0180:
--   55000 LIST_CURRENCY_NOT_SET    the venue has not chosen its currency
--   55000 LIST_TIME_ZONE_NOT_SET   a later start was asked for and the venue has not chosen its time zone
--   PT409 LIST_CURRENCY_CHANGED    the currency on the line is not the venue's
--   PT409 LIST_PRICE_STALE         the price changed after the person saw it
--   22023 LIST_START_INVALID       a start in the past, more than a year away, or at an hour the clocks skip
do $$begin
 if to_regprocedure('list_internal.lock_listed(uuid,uuid,uuid)') is null then
  raise exception using errcode='55000',message='WINE_PRICES_REQUIRES_0180';end if;
 if to_regclass('public.pilot_venue_settings') is null or to_regprocedure('setup_internal.venue_currency(uuid,uuid)') is null
 or to_regprocedure('setup_internal.venue_money_currencies(uuid,uuid)') is null then
  raise exception using errcode='55000',message='WINE_PRICES_REQUIRES_0179';end if;
end $$;

create table public.pilot_wine_prices (
 id uuid primary key default gen_random_uuid(),
 owner_tenant_id uuid not null,venue_id uuid not null,
 package_id uuid not null references public.pilot_packages(id) on delete restrict,
 serving text not null check(serving in ('bottle','glass')),
 pour_ml integer check(pour_ml between 10 and 2000),
 ordinal integer not null check(ordinal between 1 and 10000),
 previous_price_id uuid unique references public.pilot_wine_prices(id) on delete restrict,
 amount_minor bigint check(amount_minor between 1 and 999999999999),
 currency text check(currency in ('USD','EUR','GBP','CAD','AUD','JPY','KWD')),
 tax_basis text check(tax_basis in ('before_tax','includes_tax')),
 effective_from timestamptz not null,
 created_at timestamptz not null,
 actor_id uuid not null references public.actors(id) on delete restrict,
 request_key uuid not null,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 check((serving='glass')=(pour_ml is not null)),
 check((amount_minor is null)=(currency is null) and (amount_minor is null)=(tax_basis is null)),
 check((ordinal=1)=(previous_price_id is null)),
 check(effective_from>=created_at)
);
create unique index pilot_wine_prices_series_idx on public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,coalesce(pour_ml,0),ordinal);
create index pilot_wine_prices_venue_idx on public.pilot_wine_prices(venue_id,owner_tenant_id);
create index pilot_wine_prices_package_idx on public.pilot_wine_prices(package_id);
create index pilot_wine_prices_actor_idx on public.pilot_wine_prices(actor_id);
create trigger pilot_wine_prices_immutable before update or delete on public.pilot_wine_prices
 for each row execute function stock_internal.immutable_history();
create trigger pilot_wine_prices_no_truncate before truncate on public.pilot_wine_prices
 for each statement execute function stock_internal.immutable_history();
alter table public.pilot_wine_prices enable row level security;
revoke all on public.pilot_wine_prices from public,anon,authenticated,service_role;

alter table public.pilot_list_requests drop constraint pilot_list_requests_kind_check;
alter table public.pilot_list_requests add constraint pilot_list_requests_kind_check check(kind in ('remove','put_back','replace','set_prices'));

alter function setup_internal.venue_money_currencies(uuid,uuid) rename to venue_cost_currencies;
create function setup_internal.venue_money_currencies(p_business_id uuid,p_venue_id uuid) returns text[]
language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(distinct m.currency order by m.currency),array[]::text[]) from (
  select unnest(setup_internal.venue_cost_currencies(p_business_id,p_venue_id)) currency
  union all
  select p.currency from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id
 ) m where m.currency is not null $$;

-- The only place in this file that knows 0179. Both are null when not set.
create function list_internal.venue_terms(p_business_id uuid,p_venue_id uuid,out currency text,out time_zone text)
language sql stable security definer set search_path='' as $$
 select setup_internal.venue_currency(p_business_id,p_venue_id),
  (select s.time_zone from public.pilot_venue_settings s where s.owner_tenant_id=p_business_id and s.venue_id=p_venue_id) $$;

-- One line of a save: exactly these seven fields. amountMinor is text so no reader rounds it, and is null with its
-- tax basis when the wine is not sold this way.
create function list_internal.price_line_valid(p jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare uuid_text constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if p is null or jsonb_typeof(p)<>'object' then return false;end if;
 if not p ?& array['approvalId','serving','pourMl','expectedPriceId','amountMinor','taxBasis','startsAt'] or (select count(*) from jsonb_object_keys(p))<>7 then return false;end if;
 if jsonb_typeof(p->'approvalId')<>'string' or (p->>'approvalId') !~ uuid_text then return false;end if;
 if jsonb_typeof(p->'expectedPriceId')<>'null' and (jsonb_typeof(p->'expectedPriceId')<>'string' or (p->>'expectedPriceId') !~ uuid_text) then return false;end if;
 if p->'serving'='"bottle"'::jsonb then
  if jsonb_typeof(p->'pourMl')<>'null' then return false;end if;
 elsif p->'serving'='"glass"'::jsonb then
  if jsonb_typeof(p->'pourMl')<>'number' or (p->>'pourMl') !~ '^[1-9][0-9]{1,3}$' then return false;end if;
  if (p->>'pourMl')::integer>2000 then return false;end if;
 else return false;end if;
 if jsonb_typeof(p->'amountMinor')='null' then
  if jsonb_typeof(p->'taxBasis')<>'null' then return false;end if;
 elsif jsonb_typeof(p->'amountMinor')<>'string' or (p->>'amountMinor') !~ '^[1-9][0-9]{0,11}$'
  or jsonb_typeof(p->'taxBasis')<>'string' or (p->>'taxBasis') not in ('before_tax','includes_tax') then return false;end if;
 return jsonb_typeof(p->'startsAt')='null'
  or (jsonb_typeof(p->'startsAt')='string' and (p->>'startsAt') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]$');
end $$;

-- A wall-clock time at the venue as an instant. Refuses a day that does not exist and an hour the clocks skip.
create function list_internal.venue_instant(p_local text,p_zone text) returns timestamptz
language plpgsql stable set search_path='' as $$
declare wall timestamp;moment timestamptz;
begin
 begin wall:=p_local::timestamp;
 exception when datetime_field_overflow or invalid_datetime_format then raise exception using errcode='22023',message='LIST_START_INVALID';end;
 moment:=wall at time zone p_zone;
 if moment at time zone p_zone is distinct from wall then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
 return moment;
end $$;

-- The version of a price as the API gives it. The amount is text so that no reader rounds it.
create function list_internal.price_json(p_id uuid,p_amount bigint,p_currency text,p_tax_basis text,p_from timestamptz) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('priceId',p_id,'amountMinor',p_amount::text,'currency',p_currency,'taxBasis',p_tax_basis,
  'from',pg_catalog.to_char(p_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) $$;

-- Saves 1 to 100 prices together or none of them. p_currency is the currency the person saw on the page.
create function public.pilot_set_wine_prices(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_currency text,p_lines jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;terms record;line jsonb;approval record;head public.pilot_wine_prices%rowtype;at_time timestamptz;starts timestamptz;
 series_serving text;series_pour integer;amount bigint;outcome text;saved uuid;lines jsonb:='[]'::jsonb;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'currency',p_currency,'lines',p_lines);
 select * into s from list_internal.begin_write('set_prices',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 if jsonb_typeof(p_lines) is distinct from 'array' then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100
 or exists(select 1 from jsonb_array_elements(p_lines) x where not list_internal.price_line_valid(x.value))
 or (select count(distinct (x.value->>'approvalId',x.value->>'serving',x.value->>'pourMl')) from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 -- The tenant row is held, so the currency and time zone cannot change before this commits.
 select * into terms from list_internal.venue_terms(p_business_id,p_venue_id);
 if terms.currency is null then raise exception using errcode='55000',message='LIST_CURRENCY_NOT_SET';end if;
 if terms.currency is distinct from p_currency then raise exception using errcode='PT409',message='LIST_CURRENCY_CHANGED';end if;
 at_time:=clock_timestamp();
 for line in select value from jsonb_array_elements(p_lines) loop
  select a.package_id,k.volume_ml into approval from list_internal.lock_listed(p_business_id,p_venue_id,(line->>'approvalId')::uuid) a
   join public.pilot_packages k on k.id=a.package_id;
  series_serving:=line->>'serving';series_pour:=(line->>'pourMl')::integer;amount:=(line->>'amountMinor')::bigint;
  if series_pour>approval.volume_ml then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
  select * into head from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=approval.package_id
   and p.serving=series_serving and p.pour_ml is not distinct from series_pour order by p.ordinal desc limit 1;
  if head.id is distinct from (line->>'expectedPriceId')::uuid then raise exception using errcode='PT409',message='LIST_PRICE_STALE';end if;
  starts:=at_time;
  if line->>'startsAt' is not null then
   if terms.time_zone is null then raise exception using errcode='55000',message='LIST_TIME_ZONE_NOT_SET';end if;
   starts:=list_internal.venue_instant(line->>'startsAt',terms.time_zone);
   if starts<=at_time or starts>at_time+interval '366 days' then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
  end if;
  if line->>'startsAt' is null and (head.id is null or head.effective_from<=at_time)
  and (head.amount_minor,head.currency,head.tax_basis) is not distinct from (amount,case when amount is not null then terms.currency end,line->>'taxBasis') then
   outcome:='unchanged';saved:=head.id;
  else
   outcome:='saved';
   insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,
    effective_from,created_at,actor_id,request_key)
   values(p_business_id,p_venue_id,approval.package_id,series_serving,series_pour,coalesce(head.ordinal,0)+1,head.id,amount,
    case when amount is not null then terms.currency end,line->>'taxBasis',starts,at_time,s.actor,p_request_key) returning id into saved;
  end if;
  lines:=lines||jsonb_build_object('packageId',approval.package_id,'serving',series_serving,'pourMl',series_pour,'priceId',saved,'outcome',outcome);
 end loop;
 result_value:=jsonb_build_object('version',1,'kind','set_prices','businessId',p_business_id,'venueId',p_venue_id,'currency',terms.currency,'lines',lines);
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'set_prices',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

-- Prices of up to 200 wines at one venue: every series that has a price now, and for an owner also the newest row to
-- name in the next save and the next planned change. A wine with no row in "prices" has no price yet.
create function public.pilot_read_wine_prices(p_business_id uuid,p_venue_id uuid,p_package_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_reads boolean;at_time timestamptz:=clock_timestamp();terms record;found_prices jsonb;
begin
 perform list_internal.require_reader(p_business_id,p_venue_id);
 if p_package_ids is null or cardinality(p_package_ids)>200 or array_position(p_package_ids,null) is not null then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 owner_reads:=list_internal.reads_as_owner(p_business_id);
 select * into terms from list_internal.venue_terms(p_business_id,p_venue_id);
 with mine as (
  select p.* from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=any(p_package_ids)
 ), series as (
  select distinct on (m.package_id,m.serving,m.pour_ml) m.package_id,m.serving,m.pour_ml,m.id head_id from mine m
  order by m.package_id,m.serving,m.pour_ml,m.ordinal desc
 ), answer as (
  select x.*,
   (select list_internal.price_json(m.id,m.amount_minor,m.currency,m.tax_basis,m.effective_from) from mine m where m.package_id=x.package_id and m.serving=x.serving and m.pour_ml is not distinct from x.pour_ml
     and m.effective_from<=at_time order by m.ordinal desc limit 1) current_price,
   -- The next planned change: a later save that starts no later cancels it.
   (select list_internal.price_json(m.id,m.amount_minor,m.currency,m.tax_basis,m.effective_from) from mine m where owner_reads and m.package_id=x.package_id and m.serving=x.serving and m.pour_ml is not distinct from x.pour_ml
     and m.effective_from>at_time and not exists(select 1 from mine n where n.package_id=m.package_id and n.serving=m.serving
      and n.pour_ml is not distinct from m.pour_ml and n.ordinal>m.ordinal and n.effective_from<=m.effective_from)
     order by m.effective_from limit 1) next_price
  from series x
 )
 select coalesce(jsonb_agg(jsonb_build_object('packageId',a.package_id,'serving',a.serving,'pourMl',a.pour_ml,
   'newestPriceId',case when owner_reads then a.head_id end,'current',a.current_price,'next',a.next_price)
   order by a.package_id,a.serving,a.pour_ml),'[]'::jsonb) into found_prices
 from answer a where owner_reads or a.current_price->>'amountMinor' is not null;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'currency',terms.currency,'timeZone',terms.time_zone,
  'canEdit',owner_reads,'readAt',pg_catalog.to_char(at_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'prices',found_prices);
end $$;

revoke all on all functions in schema list_internal from public,anon,authenticated,service_role;
revoke all on function setup_internal.venue_money_currencies(uuid,uuid),setup_internal.venue_cost_currencies(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[]) to authenticated;

notify pgrst,'reload schema';
