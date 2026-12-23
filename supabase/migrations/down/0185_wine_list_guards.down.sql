-- Down 0185: refuse while any price save or replacement made through it is stored: the older functions cannot answer the
-- same request again. On a database without them the 0180 and 0181 functions return word for word, with two differences on
-- purpose, so that going back does not show removed wines again: pilot_read_wine_prices keeps to wines on the list now, for
-- owners too, and pilot_read_wine_list stays as 0185 left it, so a page cannot be asked for after a removed wine except by an
-- owner. It needs nothing else of 0185, and the down file of 0180 drops it. The other checks of 0185 are gone after this, so
-- the server code goes back with it.
-- The grant gate comes first, and the table after it, so a save in progress finishes first.
select scope_internal.grant_membership_gate(true);
lock table public.pilot_list_requests in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_list_requests where (kind='replace' and request ? 'target') or (kind='set_prices' and jsonb_path_exists(request,'$.lines[*].expectedCurrentPriceId'))) then
 raise exception using errcode='55000',message='WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean);
drop function public.pilot_set_wine_prices(uuid,uuid,uuid,text,text,jsonb);
drop function public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb);
drop function list_internal.targets(uuid,uuid,jsonb,date);
drop function list_internal.bottle_key(text,text,text,integer,integer);
drop function list_internal.same_name(text);
drop function list_internal.lock_listed_on(uuid,uuid,uuid,date);
drop function list_internal.target_valid(jsonb);

create or replace function list_internal.price_line_valid(p jsonb) returns boolean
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

create or replace function list_internal.venue_instant(p_local text,p_zone text) returns timestamptz
language plpgsql stable set search_path='' as $$
declare wall timestamp;moment timestamptz;
begin
 begin wall:=p_local::timestamp;
 exception when datetime_field_overflow or invalid_datetime_format then raise exception using errcode='22023',message='LIST_START_INVALID';end;
 moment:=wall at time zone p_zone;
 if moment at time zone p_zone is distinct from wall then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
 return moment;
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
   and exists(select 1 from public.pilot_catalog_approvals x where x.package_id=p.package_id and x.business_id=p_business_id and x.venue_id=p_venue_id
    and x.withdrawn_at is null and x.effective_from<=at_time::date and (x.effective_to is null or x.effective_to>=at_time::date))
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

revoke all on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[]),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[]),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb) to authenticated;

notify pgrst,'reload schema';
