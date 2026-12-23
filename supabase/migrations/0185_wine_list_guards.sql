-- 0185 wine list guards. 0180 and 0181 let a signed-in member call their functions directly, so what the server code
-- checked before a call did not count. The checks are now here, under the business lock where something is written:
--  * prices are read for wines on the list now; the history of the others is for an owner who asks for it;
--  * a price save names the price in force and, for a later start, the time zone the person saw;
--  * a price has one planned change at most, an hour that happens twice is refused, and only a bottle has a bottle price;
--  * a replacement names what the corrected wine was here, and is refused when this venue has or had it from any source, or
--    one that Receiving could not tell from it. Correcting the accents of the wine itself is allowed;
--  * a price that has reached the 10000 versions 0181 keeps answers LIST_PRICE_LIMIT;
--  * a list page that starts after a wine not on the list is refused for everyone but an owner, whether or not that wine was here.
-- The three functions with new parameters replace the old ones, which are dropped: no unguarded version can be called.
-- No row is changed. A request stored before this file has another shape. The same change sent again as the server code now
-- sends it answers SETUP_KEY_CONFLICT; an old price request sent as it was stored, with no time zone, gets its stored
-- answer. Neither saves anything twice.
-- The grant gate comes first: every write of 0180 and 0181 holds it, so none is halfway through the older functions while
-- they are replaced. A busy gate answers 40001 and this file is applied again. Nothing is changed before both checks.
select scope_internal.grant_membership_gate(true);
do $$begin
 if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='auth.users'::regclass and t.tgname='on_auth_account_unusable' and t.tgenabled<>'D') then
 raise exception using errcode='55000',message='WINE_LIST_GUARDS_REQUIRES_0182: apply 0182 first. Without it a deleted account still reads the list and its prices.';end if;
end $$;
do $$declare venue uuid;package uuid;begin
 select p.venue_id,p.package_id into venue,package from public.pilot_wine_prices p where p.effective_from>statement_timestamp()
  and not exists(select 1 from public.pilot_wine_prices n where n.owner_tenant_id=p.owner_tenant_id and n.venue_id=p.venue_id and n.package_id=p.package_id
   and n.serving=p.serving and n.pour_ml is not distinct from p.pour_ml and n.ordinal>p.ordinal and n.effective_from<=p.effective_from)
  group by p.owner_tenant_id,p.venue_id,p.package_id,p.serving,p.pour_ml having count(*)>1 limit 1;
 if found then raise exception using errcode='55000',message='WINE_LIST_GUARDS_REQUIRES_ONE_PLAN: a price has more than one planned change, and only the next one would be shown. Save that price again to start now, which cancels all of them, plan the one change to keep, then apply this file again. If the wine was removed from the list, put it back first and remove it again after.',
  detail=format('One of them: venue %s, package %s.',venue,package);end if;
end $$;
drop function public.pilot_read_wine_prices(uuid,uuid,uuid[]);
drop function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb);
drop function public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb);

-- One line of a save: exactly these eight fields, 0181's seven and expectedCurrentPriceId.
create or replace function list_internal.price_line_valid(p jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare uuid_text constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if p is null or jsonb_typeof(p)<>'object' then return false;end if;
 if not p ?& array['approvalId','serving','pourMl','expectedPriceId','expectedCurrentPriceId','amountMinor','taxBasis','startsAt'] or (select count(*) from jsonb_object_keys(p))<>8 then return false;end if;
 if jsonb_typeof(p->'approvalId')<>'string' or (p->>'approvalId') !~ uuid_text then return false;end if;
 if jsonb_typeof(p->'expectedPriceId')<>'null' and (jsonb_typeof(p->'expectedPriceId')<>'string' or (p->>'expectedPriceId') !~ uuid_text) then return false;end if;
 if jsonb_typeof(p->'expectedCurrentPriceId')<>'null' and (jsonb_typeof(p->'expectedCurrentPriceId')<>'string' or (p->>'expectedCurrentPriceId') !~ uuid_text) then return false;end if;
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

-- A wall-clock time at the venue as an instant. Every offset in use from a day before to a day after is tried: no match
-- is a day that does not exist or an hour the clocks skip, and two are an hour that happens twice.
create or replace function list_internal.venue_instant(p_local text,p_zone text) returns timestamptz
language plpgsql stable set search_path='' as $$
declare wall timestamp;moments timestamptz[];
begin
 begin wall:=p_local::timestamp;
 exception when datetime_field_overflow or invalid_datetime_format then raise exception using errcode='22023',message='LIST_START_INVALID';end;
 select array_agg(distinct c.moment) into moments from (
  select (wall-((near.ref at time zone p_zone)-(near.ref at time zone 'UTC'))) at time zone 'UTC' moment
  from (select (wall at time zone 'UTC')+d*interval '24 hours' ref from generate_series(-1,1) d) near
 ) c where c.moment at time zone p_zone=wall;
 if moments is null then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
 if cardinality(moments)>1 then raise exception using errcode='22023',message='LIST_START_REPEATED';end if;
 return moments[1];
end $$;

-- What the person saw of the corrected wine: exactly {"state":"new"}, or listed or removed with its approval.
-- CASE keeps every step that could raise behind the check of its type, as in 0175.
create function list_internal.target_valid(p jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case when p is null or jsonb_typeof(p)<>'object' then false when p='{"state":"new"}'::jsonb then true
  when not p ?& array['state','approvalId'] or p-'state'-'approvalId'<>'{}'::jsonb then false
  else p->'state' in ('"listed"'::jsonb,'"removed"'::jsonb) and jsonb_typeof(p->'approvalId')='string'
   and p->>'approvalId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' end $$;

-- A name for "the same wine": case, how an accent is stored and every kind of white space do not count. The spaces become one
-- before the ends are cut off. sameWine in src/domains/pilot/list/answers.ts is the same rule.
create function list_internal.same_name(p text) returns text
language sql immutable set search_path='' as $$
 select lower(btrim(regexp_replace(normalize(p,NFC),'[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+',' ','g'))) $$;

-- A wine as Receiving finds it (src/domains/pilot/receiving/lookup.ts): producer, name, vintage and size in one line, without
-- case or accents, digits apart from letters, and a space for every other character: punctuation, symbols, full-width forms of
-- them, ª, º and raised letters. Two that read the same here cannot be told apart there. Letters that do not reduce to a to z
-- (Greek, but also ø, æ or ß) are kept, unlike there: two wines with Greek names are not the same wine. One sigma. What is a
-- letter is asked of ICU, so the answer does not depend on the locale of the database.
create function list_internal.bottle_key(p_producer text,p_wine text,p_vintage_kind text,p_vintage_year integer,p_volume_ml integer) returns text
language sql immutable set search_path='' as $$
 select btrim(regexp_replace(regexp_replace(regexp_replace(
  replace(lower(regexp_replace(normalize((p_producer||' '||p_wine||' '||case p_vintage_kind when 'year' then p_vintage_year::text when 'non_vintage' then 'nv' else 'unknown' end
   ||' '||p_volume_ml::text||' ml') collate pg_catalog."und-x-icu",NFD),'[\u0300-\u036f]','','g')),chr(962),chr(963)),
  '([0-9])([a-z])','\1 \2','g'),'([a-z])([0-9])','\1 \2','g'),
  '([^[:alpha:]0-9]|[\u00aa\u00ba\u02b0-\u02ff])+',' ','g')) $$;

-- Every package that reads the same with an approval at the venue, from every source, past ones too, and what it is on that
-- day. Of any kind: Receiving does not look at it, so a keg and a bottle of one size are one wine there.
create function list_internal.targets(p_business_id uuid,p_venue_id uuid,p_wine jsonb,p_on date) returns table(package_id uuid,approval_id uuid,state text)
language sql stable security definer set search_path='' as $$
 select distinct on (x.package_id) x.package_id,x.id,
  case when x.withdrawn_at is null and x.effective_from<=p_on and (x.effective_to is null or x.effective_to>=p_on) then 'listed' else 'removed' end
 from public.pilot_catalog_approvals x join public.pilot_packages k on k.id=x.package_id join public.pilot_releases r on r.id=k.release_id
 join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers pr on pr.id=w.producer_id
 where x.business_id=p_business_id and x.venue_id=p_venue_id and k.volume_ml=(p_wine->>'volumeMl')::integer
  and list_internal.bottle_key(pr.name,w.name,r.vintage_kind,r.vintage_year::integer,k.volume_ml::integer)
   =list_internal.bottle_key(p_wine->>'producer',p_wine->>'wine',p_wine->>'vintageKind',(p_wine->>'vintageYear')::integer,(p_wine->>'volumeMl')::integer)
 order by x.package_id,x.withdrawn_at desc nulls first,x.id $$;

-- 0180's lock_listed on the day of the save. current_date is the day the request began, and a save can wait past midnight.
create function list_internal.lock_listed_on(p_business_id uuid,p_venue_id uuid,p_approval_id uuid,p_on date) returns public.pilot_catalog_approvals
language plpgsql volatile security definer set search_path='' as $$
declare a public.pilot_catalog_approvals%rowtype;
begin
 select * into a from public.pilot_catalog_approvals x where x.id=p_approval_id and x.business_id=p_business_id and x.venue_id=p_venue_id
  and x.withdrawn_at is null and x.effective_from<=p_on and (x.effective_to is null or x.effective_to>=p_on) for update;
 if not found then raise exception using errcode='PT409',message='LIST_CHANGED';end if;
 return a;
end $$;

-- p_target is what the corrected wine was at this venue when the person confirmed.
create function public.pilot_list_replace(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid,p_wine jsonb,p_target jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;a public.pilot_catalog_approvals%rowtype;line jsonb;new_package uuid;new_approval uuid;result_value jsonb;old jsonb;target_state text;target_approval uuid;at_time timestamptz;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'approvalId',p_approval_id,'wine',p_wine,'target',p_target);
 select * into s from list_internal.begin_write('replace',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 if setup_internal.wine_line_valid(p_wine) is not true or list_internal.target_valid(p_target) is not true then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 at_time:=clock_timestamp();
 a:=list_internal.lock_listed_on(p_business_id,p_venue_id,p_approval_id,at_time::date);
 old:=list_internal.wine(a.package_id);
 if old->>'packageKind'<>'bottle' then raise exception using errcode='55000',message='LIST_BOTTLE_ONLY';end if;
 -- An imported wine is not one 0175 would find again, so its name is compared here. Another way to store the same accent or
 -- space is no correction: it would leave the price behind on a wine that looks the same. Another accent is one, and goes on.
 if list_internal.same_name(old->>'producer')=list_internal.same_name(p_wine->>'producer') and list_internal.same_name(old->>'wine')=list_internal.same_name(p_wine->>'wine')
 and old->>'vintageKind'=p_wine->>'vintageKind' and old->>'vintageYear' is not distinct from p_wine->>'vintageYear' and old->>'volumeMl'=p_wine->>'volumeMl' then
  raise exception using errcode='22023',message='LIST_SAME_WINE';end if;
 -- Everything this venue lists or ever listed, from every source and of every kind. One that is here is never replaced into: the person
 -- removes the wrong wine instead. What they saw decides only which refusal they get.
 select t.state,t.approval_id into target_state,target_approval from list_internal.targets(p_business_id,p_venue_id,p_wine,at_time::date) t where t.package_id<>a.package_id
  order by (t.state=p_target->>'state' and t.approval_id::text=p_target->>'approvalId') desc nulls last limit 1;
 if p_target->>'state'<>'new' and (target_state,target_approval::text) is distinct from (p_target->>'state',p_target->>'approvalId') then
  raise exception using errcode='PT409',message='LIST_TARGET_CHANGED';end if;
 if target_state is not null then raise exception using errcode='PT409',message='LIST_TARGET_EXISTS';end if;
 perform list_internal.refuse_open_use(a);
 -- 0175 checks the line and finds or makes the wine. Its key is derived from this one, so the two never collide with
 -- a wine the same person adds; everything rolls back together if a later step refuses.
 line:=public.pilot_setup_add_wines(md5('list-replace/'||p_request_key::text)::uuid,p_business_id,p_venue_id,jsonb_build_array(p_wine))#>'{wines,0}';
 new_package:=(line->>'packageId')::uuid;new_approval:=(line->>'approvalId')::uuid;
 if new_package=a.package_id then raise exception using errcode='22023',message='LIST_SAME_WINE';end if;
 -- Whatever the names say: the corrected wine must be new here.
 if exists(select 1 from public.pilot_catalog_approvals x where x.package_id=new_package and x.business_id=p_business_id and x.venue_id=p_venue_id and x.id<>new_approval)
 or line->>'outcome'<>'added' then raise exception using errcode='PT409',message='LIST_TARGET_EXISTS';end if;
 update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=a.id;
 insert into public.pilot_list_replacements(business_id,venue_id,old_approval_id,old_package_id,new_approval_id,new_package_id,actor_id)
  values(p_business_id,p_venue_id,a.id,a.package_id,new_approval,new_package,s.actor);
 -- Names as stored: an earlier spelling of the same wine is the one the list shows.
 result_value:=jsonb_build_object('version',1,'kind','replace','businessId',p_business_id,'venueId',p_venue_id,'approvalId',new_approval,
  'wine',list_internal.wine(new_package),'replaced',list_internal.wine(a.package_id),'outcome',line->>'outcome');
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'replace',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

-- 0180's page of the list. Who may read comes first, and p_after must be a wine on the list for anyone but an owner. The day is
-- that of the statement, not of the transaction around it.
create or replace function public.pilot_read_wine_list(p_business_id uuid,p_venue_id uuid,p_view text,p_search text,p_after uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_reads boolean;on_day date:=statement_timestamp()::date;words text[];page jsonb;total bigint;more boolean;
begin
 perform list_internal.require_reader(p_business_id,p_venue_id);
 owner_reads:=list_internal.reads_as_owner(p_business_id);
 if p_view='removed' and not owner_reads then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 if p_view is null or p_view not in ('listed','removed') or p_limit is null or p_limit not between 1 and 100 or char_length(coalesce(p_search,''))>200
 or (p_after is not null and not exists(select 1 from public.pilot_catalog_approvals x where x.package_id=p_after and x.business_id=p_business_id and x.venue_id=p_venue_id
  and (owner_reads or (x.withdrawn_at is null and x.effective_from<=on_day and (x.effective_to is null or x.effective_to>=on_day))))) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 words:=array_remove(string_to_array(list_internal.fold(p_search),' '),'');
 with newest as (
  -- At most one approval per package and venue is not withdrawn (0151); it comes first, then the last one withdrawn.
  select distinct on (x.package_id) x.id,x.package_id,x.withdrawn_at,x.effective_to,
   x.withdrawn_at is null and x.effective_from<=on_day and (x.effective_to is null or x.effective_to>=on_day) listed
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
     case when c.effective_to<on_day then c.effective_to::text||'T00:00:00.000Z' end) end,
    'replacedBy',case when owner_reads and not c.listed then (select list_internal.wine(x.new_package_id) from public.pilot_list_replacements x where x.old_approval_id=c.id) end,
    'replaces',case when owner_reads and c.listed then (select list_internal.wine(x.old_package_id) from public.pilot_list_replacements x where x.new_approval_id=c.id
     order by x.created_at desc,x.id limit 1) end) order by c.n) from numbered c where c.n<=p_limit),'[]'::jsonb)
  into total,more,page;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'view',p_view,'canEdit',owner_reads,'total',total,
  'wines',page,'nextCursor',case when more then page->-1->>'packageId' end);
end $$;

-- p_currency and p_time_zone are what the person saw on the page. p_time_zone may be null when no line has a later start.
create function public.pilot_set_wine_prices(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_currency text,p_time_zone text,p_lines jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;terms record;line jsonb;approval record;head public.pilot_wine_prices%rowtype;planned public.pilot_wine_prices%rowtype;in_force uuid;at_time timestamptz;starts timestamptz;
 series_serving text;series_pour integer;amount bigint;outcome text;saved uuid;lines jsonb:='[]'::jsonb;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'currency',p_currency,'lines',p_lines)
  ||case when p_time_zone is null then '{}'::jsonb else jsonb_build_object('timeZone',p_time_zone) end;
 select * into s from list_internal.begin_write('set_prices',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 if jsonb_typeof(p_lines) is distinct from 'array' then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100
 or exists(select 1 from jsonb_array_elements(p_lines) x where not list_internal.price_line_valid(x.value))
 or (select count(distinct (x.value->>'approvalId',x.value->>'serving',x.value->>'pourMl')) from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines)
 or char_length(p_time_zone) not between 1 and 64
 or (p_time_zone is null and exists(select 1 from jsonb_array_elements(p_lines) x where x.value->>'startsAt' is not null)) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 -- The tenant row is held, so the currency and time zone cannot change before this commits.
 select * into terms from list_internal.venue_terms(p_business_id,p_venue_id);
 if terms.currency is null then raise exception using errcode='55000',message='LIST_CURRENCY_NOT_SET';end if;
 if terms.currency is distinct from p_currency then raise exception using errcode='PT409',message='LIST_CURRENCY_CHANGED';end if;
 -- One moment for the whole save: what is on the list, which price is in force, what is planned and when the new one starts.
 at_time:=clock_timestamp();
 for line in select value from jsonb_array_elements(p_lines) loop
  select a.package_id,k.package_kind,k.volume_ml into approval from list_internal.lock_listed_on(p_business_id,p_venue_id,(line->>'approvalId')::uuid,at_time::date) a
   join public.pilot_packages k on k.id=a.package_id;
  series_serving:=line->>'serving';series_pour:=(line->>'pourMl')::integer;amount:=(line->>'amountMinor')::bigint;
  if series_pour>approval.volume_ml then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
  if series_serving='bottle' and amount is not null and approval.package_kind<>'bottle' then
   raise exception using errcode='55000',message='LIST_BOTTLE_ONLY';end if;
  select * into head from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=approval.package_id
   and p.serving=series_serving and p.pour_ml is not distinct from series_pour order by p.ordinal desc limit 1;
  if head.id is distinct from (line->>'expectedPriceId')::uuid then raise exception using errcode='PT409',message='LIST_PRICE_STALE';end if;
  -- A planned price that started since the person looked leaves the newest row the same and changes only this one.
  in_force:=(select p.id from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=approval.package_id
   and p.serving=series_serving and p.pour_ml is not distinct from series_pour and p.effective_from<=at_time order by p.ordinal desc limit 1);
  if in_force is distinct from (line->>'expectedCurrentPriceId')::uuid then raise exception using errcode='PT409',message='LIST_PRICE_STALE';end if;
  starts:=at_time;
  if line->>'startsAt' is not null then
   if terms.time_zone is null then raise exception using errcode='55000',message='LIST_TIME_ZONE_NOT_SET';end if;
   if terms.time_zone is distinct from p_time_zone then raise exception using errcode='PT409',message='LIST_TIME_ZONE_CHANGED';end if;
   starts:=list_internal.venue_instant(line->>'startsAt',terms.time_zone);
   if starts<=at_time or starts>at_time+interval '366 days' then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
   -- The next planned change, as pilot_read_wine_prices gives it. An earlier start takes its place; a later one would be a second plan.
   select * into planned from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=approval.package_id
    and p.serving=series_serving and p.pour_ml is not distinct from series_pour and p.effective_from>at_time
    and not exists(select 1 from public.pilot_wine_prices n where n.owner_tenant_id=p.owner_tenant_id and n.venue_id=p.venue_id and n.package_id=p.package_id
     and n.serving=p.serving and n.pour_ml is not distinct from p.pour_ml and n.ordinal>p.ordinal and n.effective_from<=p.effective_from)
    order by p.effective_from limit 1;
   if planned.id is not null and starts>planned.effective_from then raise exception using errcode='PT409',message='LIST_PLAN_WAITING';end if;
   if planned.id is not null and starts=planned.effective_from
   and (planned.amount_minor,planned.currency,planned.tax_basis) is not distinct from (amount,case when amount is not null then terms.currency end,line->>'taxBasis') then
    raise exception using errcode='PT409',message='LIST_PLAN_SAME';end if;
  end if;
  if line->>'startsAt' is null and (head.id is null or head.effective_from<=at_time)
  and (head.amount_minor,head.currency,head.tax_basis) is not distinct from (amount,case when amount is not null then terms.currency end,line->>'taxBasis') then
   outcome:='unchanged';saved:=head.id;
  else
   -- The table keeps 10000 versions of one price (0181).
   if head.ordinal>=10000 then raise exception using errcode='55000',message='LIST_PRICE_LIMIT';end if;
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

-- 0181's prices, of the wines on the list now. p_off_list adds the others and is for owners only: their current price is the one
-- that would apply if the wine went back on now, not always one that was charged.
create function public.pilot_read_wine_prices(p_business_id uuid,p_venue_id uuid,p_package_ids uuid[],p_off_list boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_reads boolean;at_time timestamptz:=statement_timestamp();terms record;found_prices jsonb;
begin
 perform list_internal.require_reader(p_business_id,p_venue_id);
 owner_reads:=list_internal.reads_as_owner(p_business_id);
 if p_off_list and not owner_reads then raise exception using errcode='42501',message='SETUP_NOT_OWNER';end if;
 -- A list of lists comes first: array_position cannot read one.
 if array_ndims(p_package_ids)>1 then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if p_off_list is null or p_package_ids is null or cardinality(p_package_ids)>200 or array_position(p_package_ids,null) is not null then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 select * into terms from list_internal.venue_terms(p_business_id,p_venue_id);
 with mine as (
  select p.* from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=any(p_package_ids)
   and (p_off_list or exists(select 1 from public.pilot_catalog_approvals x where x.package_id=p.package_id and x.business_id=p_business_id and x.venue_id=p_venue_id
    and x.withdrawn_at is null and x.effective_from<=at_time::date and (x.effective_to is null or x.effective_to>=at_time::date)))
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
revoke all on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_set_wine_prices(uuid,uuid,uuid,text,text,jsonb),public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean),
 public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb) to authenticated;

notify pgrst,'reload schema';
