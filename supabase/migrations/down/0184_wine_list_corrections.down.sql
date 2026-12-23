-- Down 0184: puts back the functions of 0180 and 0181 word for word. Nothing is deleted.
-- FIRST put the application back on the version before 0184. 0180 and 0181 refuse the requests of the later one, and
-- their price reader gives anyone with catalog access the prices of wines that are off the list; the application leaves
-- those out itself, but a direct call to the function does not.
-- Refuses while a price took the place of an earlier planned change (0181 has no way to say that, and would bring the
-- earlier change back), and while a price was saved ahead of the server's clock (0181 would hide it until then).
-- An answer stored since 0184 no longer answers: the earlier application sends the same change without the new fields,
-- which 0180 and 0181 refuse as another use of the key (SETUP_KEY_CONFLICT). Nothing is saved twice.
do $$begin
 if not exists(select 1 from pg_catalog.pg_attribute where attrelid=to_regclass('public.pilot_wine_prices') and attname='replaces_planned' and not attisdropped) then
 raise exception using errcode='55000',message='WINE_LIST_CORRECTIONS_NOT_INSTALLED';end if;
end $$;
-- Each lock is waited for 5 seconds at most. If one is not free, nothing is changed: run it again.
do $$begin
 if (select x.setting::integer not between 1 and 5000 from pg_catalog.pg_settings x where x.name='lock_timeout') then
  perform set_config('lock_timeout','5s',true);end if;
 lock table public.pilot_list_requests,public.pilot_wine_prices,public.pilot_list_replacements in access exclusive mode;
end $$;
do $$begin
 if exists(select 1 from public.pilot_wine_prices where replaces_planned) then
 raise exception using errcode='55000',message='WINE_LIST_CORRECTIONS_DOWN_REQUIRES_NO_REPLACED_PLANS';end if;
end $$;
do $$begin
 if exists(select 1 from public.pilot_wine_prices where created_at>clock_timestamp()) then
 raise exception using errcode='55000',message='WINE_LIST_CORRECTIONS_DOWN_REQUIRES_CLOCK_CAUGHT_UP';end if;
end $$;

create or replace function list_internal.replay(p_actor uuid,p_kind text,p_key uuid,p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r public.pilot_list_requests%rowtype;
begin
 select * into r from public.pilot_list_requests x where x.actor_id=p_actor and x.kind=p_kind and x.request_key=p_key;
 if not found then return null;end if;
 if r.request is distinct from p_request then raise exception using errcode='23505',message='SETUP_KEY_CONFLICT';end if;
 return r.result||jsonb_build_object('replayed',true);
end $$;

create or replace function public.pilot_list_replace(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid,p_wine jsonb)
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

create or replace function public.pilot_read_wine_list(p_business_id uuid,p_venue_id uuid,p_view text,p_search text,p_after uuid,p_limit integer)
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

create or replace function list_internal.price_json(p_id uuid,p_amount bigint,p_currency text,p_tax_basis text,p_from timestamptz) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('priceId',p_id,'amountMinor',p_amount::text,'currency',p_currency,'taxBasis',p_tax_basis,
  'from',pg_catalog.to_char(p_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) $$;

create or replace function public.pilot_set_wine_prices(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_currency text,p_lines jsonb)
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

create or replace function public.pilot_read_wine_prices(p_business_id uuid,p_venue_id uuid,p_package_ids uuid[])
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

drop function list_internal.price_standing(uuid,uuid,uuid[],timestamptz);
drop function list_internal.named_bottle(uuid,uuid,jsonb,uuid);
create or replace function list_internal.fold(p text) returns text
language sql immutable set search_path='' as $$
 select setup_internal.norm(regexp_replace(normalize(coalesce(p,''),NFKD),'[\u0300-\u036f]','','g')) $$;

drop function list_internal.name_key(text);
drop function list_internal.answers_from_before_0184(public.pilot_list_requests,jsonb);
drop function list_internal.request_before_0184(jsonb);
drop function list_internal.target_valid(jsonb);
drop index public.pilot_wine_prices_standing_idx;
drop index public.pilot_wine_prices_previous_series_idx;
alter table public.pilot_wine_prices drop constraint pilot_wine_prices_previous_series_fkey,drop constraint pilot_wine_prices_series_key;
alter table public.pilot_wine_prices drop column pour_key,drop column replaces_planned;
drop trigger pilot_list_replacements_no_truncate on public.pilot_list_replacements;
drop index public.pilot_list_requests_key_idx;

notify pgrst,'reload schema';
