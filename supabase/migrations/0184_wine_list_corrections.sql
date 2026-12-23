-- 0184: corrections to the wine list (0180) and its prices (0181), from two outside reviews. Requires both.
-- No recorded price, approval, replacement or answer is changed. 0180 and 0181 stay as applied.
--
-- Prices
--   One planned change per price. A save takes the place of every change still planned for that price, also one that
--   would have started earlier. Such a row says so itself (replaces_planned), so a row written by 0181 keeps the
--   meaning it had. Supersession is the one rule in list_internal.price_standing, used by the save and the read:
--     a row is superseded by a later one that starts no later, or by a later one with replaces_planned that was saved
--     before the row started. The price in effect is the highest number that has started and is not superseded.
--   A line names the price in effect that the person saw as well as the newest row, and the time zone of a later start.
--   An hour that happens twice is refused. A glass or bottle price never starts before the last save of that price,
--   even if the server's clock steps back.
--   Only a bottle takes a bottle price. A can's or a box's existing one can still be ended, now or later.
--   A caller who is not an owner reads the prices of wines on the list today only.
--   Times are given to the microsecond, as 0179 gives them.
-- Replace
--   The request says what the corrected wine was on this list when the person looked ("target"): new, listed or
--   removed, with the approval. Another state now is refused. The approval that results is checked to be in force.
--   The corrected wine is found by its names among this venue's own approvals, as the page finds it (name_key). The list's search and order (fold) use that rule too.
-- Requests
--   One key is one request, whatever the action. Answers already stored are kept, also where one key was used for two
--   actions: the same request gets its answer, and any other use of the key is refused.
--   A save stored before this file answers a request with the new fields only if what they say can be shown to be true
--   of that save. A page from before this file is told to reload.
-- Also: replacement history cannot be truncated, a price can only follow a price of its own series, the search
-- finds litres, and an approval that ended by its date is shown as removed from the day after, as a date.
--
-- Applying it: the price table is rewritten once (a stored column) while the three tables are locked. Each lock is
-- waited for 5 seconds at most, or less if the session already says less. A list or price request that is under way can
-- still cost one side a timeout or a deadlock; then nothing of this file is applied and it is run again. Best with
-- nobody saving. Undo with the down file only after the application is back on the version before this file.
--
-- Refusals (SQLSTATE, message), beside those of 0180 and 0181:
--   PT409 LIST_PLAN_SAME           exactly this change is already planned for this price
--   PT409 LIST_PAGE_OUTDATED       the request has the shape used before this file
--   PT409 LIST_TARGET_CHANGED      the corrected wine is no longer what the person saw
--   PT409 LIST_TIME_ZONE_CHANGED   the venue's time zone is not the one on the line
--   55000 LIST_BOTTLE_ONLY         a bottle price or a correction for something that is not a bottle
--   55000 LIST_PRICE_LIMIT         the price was changed 10,000 times
--   22023 LIST_START_REPEATED      the clocks go back and the hour happens twice
do $$begin
 if to_regclass('public.pilot_wine_prices') is null or to_regprocedure('list_internal.price_line_valid(jsonb)') is null then
  raise exception using errcode='55000',message='WINE_LIST_CORRECTIONS_REQUIRES_0181';end if;
end $$;
-- In a DO block, because the runner refuses a LOCK of its own; the locks are held to the end of the file's one transaction.
do $$begin
 if (select x.setting::integer not between 1 and 5000 from pg_catalog.pg_settings x where x.name='lock_timeout') then
  perform set_config('lock_timeout','5s',true);end if;
 lock table public.pilot_list_requests,public.pilot_wine_prices,public.pilot_list_replacements in access exclusive mode;
end $$;

-- One person's requests run one at a time (serialize_caller), so replay below keeps a key to one request.
create index pilot_list_requests_key_idx on public.pilot_list_requests(actor_id,request_key);
create trigger pilot_list_replacements_no_truncate before truncate on public.pilot_list_replacements
 for each statement execute function stock_internal.immutable_history();

-- pour_key is pour_ml with 0 for a bottle: a foreign key with a null in it is not checked.
alter table public.pilot_wine_prices
 add column replaces_planned boolean not null default false,
 add column pour_key integer not null generated always as (coalesce(pour_ml,0)) stored;
alter table public.pilot_wine_prices
 add constraint pilot_wine_prices_series_key unique(id,owner_tenant_id,venue_id,package_id,serving,pour_key),
 add constraint pilot_wine_prices_previous_series_fkey foreign key(previous_price_id,owner_tenant_id,venue_id,package_id,serving,pour_key)
  references public.pilot_wine_prices(id,owner_tenant_id,venue_id,package_id,serving,pour_key) on delete restrict;
-- What price_standing reads, in its order.
create index pilot_wine_prices_standing_idx on public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_key,ordinal desc)
 include(id,effective_from,created_at,replaces_planned);
create index pilot_wine_prices_previous_series_idx on public.pilot_wine_prices(previous_price_id,owner_tenant_id,venue_id,package_id,serving,pour_key);

-- What the person saw of the corrected wine: exactly one of these three shapes.
create function list_internal.target_valid(t jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(t) is distinct from 'object' then false when t='{"state":"new"}'::jsonb then true
  else coalesce(t-'approvalId' in ('{"state":"listed"}'::jsonb,'{"state":"removed"}'::jsonb) and jsonb_typeof(t->'approvalId')='string'
   and t->>'approvalId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false) end $$;

-- A request as it was stored before this file: without what the page now adds to it.
create function list_internal.request_before_0184(p jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p->'lines')='array' then jsonb_set(p,'{lines}',coalesce((select jsonb_agg(
    case when jsonb_typeof(x.value)='object' then x.value-'expectedCurrentPriceId'-'timeZone' else x.value end order by x.ordinality)
   from jsonb_array_elements(p->'lines') with ordinality x),'[]'::jsonb))
  when jsonb_typeof(p->'wine')='object' then jsonb_set(p,'{wine}',(p->'wine')-'target') else p end $$;

-- Whether an answer stored before this file is the answer to this request too. The old fields must be the same, the
-- request must be whole, and what its new fields say must be what the recorded history shows of that save.
create function list_internal.answers_from_before_0184(r public.pilot_list_requests,p jsonb) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare target jsonb;line jsonb;answer jsonb;saved public.pilot_wine_prices%rowtype;seen uuid;n integer:=0;
begin
 if r.request is distinct from list_internal.request_before_0184(p) then return false;end if;
 if r.kind='replace' then
  target:=p#>'{wine,target}';
  if not list_internal.target_valid(target) then return false;end if;
  if target->>'state'='listed' or r.result->>'outcome'='already_listed' then
   return coalesce(target->>'state'='listed' and r.result->>'outcome'='already_listed' and r.result->>'approvalId'=target->>'approvalId',false);end if;
  -- 0175 also says "added" of a wine that had been removed: the approval before the new one tells them apart.
  select x.id into seen from public.pilot_catalog_approvals x join public.pilot_catalog_approvals made on made.id=(r.result->>'approvalId')::uuid
   and x.package_id=made.package_id and x.business_id=made.business_id and x.venue_id=made.venue_id
   where x.id<>made.id and x.approved_at<=made.approved_at order by x.approved_at desc,x.id limit 1;
  return seen is not distinct from (target->>'approvalId')::uuid;
 elsif r.kind='set_prices' then
  for line in select x.value from jsonb_array_elements(p->'lines') with ordinality x order by x.ordinality loop
   if not list_internal.price_line_valid(line) then return false;end if;
   answer:=r.result->'lines'->n;n:=n+1;
   -- Without a change the newest price was the one in effect.
   seen:=(answer->>'priceId')::uuid;
   if answer->>'outcome' is distinct from 'unchanged' then
    select * into saved from public.pilot_wine_prices x where x.id=seen;
    if not found then return false;end if;
    -- The price in effect at that save, by the rule of 0181.
    seen:=(select x.id from public.pilot_wine_prices x where x.owner_tenant_id=saved.owner_tenant_id and x.venue_id=saved.venue_id and x.package_id=saved.package_id
     and x.serving=saved.serving and x.pour_key=saved.pour_key and x.ordinal<saved.ordinal and x.effective_from<=saved.created_at order by x.ordinal desc limit 1);
    if line->>'startsAt' is not null then
     begin
      if saved.effective_from at time zone (line->>'timeZone') is distinct from (line->>'startsAt')::timestamp then return false;end if;
     exception when invalid_parameter_value then return false;end;
    end if;
   end if;
   if seen is distinct from (line->>'expectedCurrentPriceId')::uuid then return false;end if;
  end loop;
  return true;
 end if;
 return false;
end $$;

-- The same request gets its stored answer. Any other use of a key this person has used is refused, whatever the action.
create or replace function list_internal.replay(p_actor uuid,p_kind text,p_key uuid,p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r public.pilot_list_requests%rowtype;
begin
 select * into r from public.pilot_list_requests x where x.actor_id=p_actor and x.kind=p_kind and x.request_key=p_key;
 if found then
  if r.request=p_request then return r.result||jsonb_build_object('replayed',true);end if;
  if list_internal.answers_from_before_0184(r,p_request) then return r.result||jsonb_build_object('replayed',true);end if;
 end if;
 if exists(select 1 from public.pilot_list_requests x where x.actor_id=p_actor and x.request_key=p_key) then
  raise exception using errcode='23505',message='SETUP_KEY_CONFLICT';end if;
 return null;
end $$;

-- A name as this list compares it: capitals and spacing are not part of it. Spaces are the ones a browser trims, taken
-- together before the ends are cut, so an imported name that ends in a tab is still found. Both spellings of a small
-- sigma and of a dotted i are one letter, because lower-casing differs there. The page has the same rule (answers.ts).
create function list_internal.name_key(p text) returns text
language sql immutable set search_path='' as $$
 select replace(replace(lower(btrim(regexp_replace(p,'[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+',' ','g'),' ')),
  chr(962),chr(963)),'i'||chr(775),'i') $$;

-- The search and the order of the list go through the same rule, so names that are one name here are found and sorted as
-- one by the page too. 0180 used setup_internal.norm, which keeps a last tab and tells the two small sigmas apart.
create or replace function list_internal.fold(p text) returns text
language sql immutable set search_path='' as $$
 select list_internal.name_key(regexp_replace(normalize(coalesce(p,''),NFKD),'[\u0300-\u036f]','','g')) $$;

-- What a named wine is on this list, by the page's own rule: a bottle of the same size and vintage whose producer and
-- wine have the same name_key. A listed one comes first. No row: it was never here. With p_only, whether it is that package.
create function list_internal.named_bottle(p_business_id uuid,p_venue_id uuid,p_wine jsonb,p_only uuid,out approval_id uuid,out package_id uuid,out listed boolean,out open boolean)
language sql stable security definer set search_path='' as $$
 select n.id,n.package_id,n.listed,n.open from (
  select distinct on (x.package_id) x.id,x.package_id,x.withdrawn_at is null open,
   x.withdrawn_at is null and x.effective_from<=current_date and (x.effective_to is null or x.effective_to>=current_date) listed
  from public.pilot_catalog_approvals x join public.pilot_packages k on k.id=x.package_id join public.pilot_releases r on r.id=k.release_id
  join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers pr on pr.id=w.producer_id
  where x.business_id=p_business_id and x.venue_id=p_venue_id and (p_only is null or x.package_id=p_only)
   and k.package_kind='bottle' and k.volume_ml=(p_wine->>'volumeMl')::integer
   and r.vintage_kind=p_wine->>'vintageKind' and coalesce(r.vintage_year,-1)=coalesce((p_wine->>'vintageYear')::integer,-1)
   and list_internal.name_key(pr.name)=list_internal.name_key(p_wine->>'producer') and list_internal.name_key(w.name)=list_internal.name_key(p_wine->>'wine')
  order by x.package_id,x.withdrawn_at desc nulls first,x.id
 ) n order by n.listed desc,n.package_id limit 1 $$;

create or replace function public.pilot_list_replace(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_approval_id uuid,p_wine jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;a public.pilot_catalog_approvals%rowtype;typed jsonb;target record;line jsonb;new_package uuid;new_approval uuid;outcome text;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'approvalId',p_approval_id,'wine',p_wine);
 select * into s from list_internal.begin_write('replace',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 -- A whole line without a target is the request of before this file.
 if setup_internal.wine_line_valid(p_wine) then raise exception using errcode='PT409',message='LIST_PAGE_OUTDATED';end if;
 if jsonb_typeof(p_wine) is distinct from 'object' then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 typed:=p_wine-'target';
 if not setup_internal.wine_line_valid(typed) or not list_internal.target_valid(p_wine->'target') then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 a:=list_internal.lock_listed(p_business_id,p_venue_id,p_approval_id);
 if not exists(select 1 from public.pilot_packages k where k.id=a.package_id and k.package_kind='bottle') then
  raise exception using errcode='55000',message='LIST_BOTTLE_ONLY';end if;
 -- The business is locked, so what is found here is what is there at the commit.
 if exists(select 1 from list_internal.named_bottle(p_business_id,p_venue_id,typed,a.package_id) same where same.package_id is not null) then
  raise exception using errcode='22023',message='LIST_SAME_WINE';end if;
 select * into target from list_internal.named_bottle(p_business_id,p_venue_id,typed,null);
 perform list_internal.refuse_open_use(a);
 if p_wine->'target' is distinct from (case when target.approval_id is null then jsonb_build_object('state','new')
  else jsonb_build_object('state',case when target.listed then 'listed' else 'removed' end,'approvalId',target.approval_id) end) then
  raise exception using errcode='PT409',message='LIST_TARGET_CHANGED';end if;
 if target.approval_id is null then
  -- 0175 checks the line and makes the wine. The key is derived from this one; whatever it answers is checked below.
  line:=public.pilot_setup_add_wines(md5('list-replace/'||p_request_key::text)::uuid,p_business_id,p_venue_id,jsonb_build_array(typed))#>'{wines,0}';
  new_package:=(line->>'packageId')::uuid;new_approval:=(line->>'approvalId')::uuid;outcome:=line->>'outcome';
 elsif target.listed then
  new_package:=target.package_id;new_approval:=target.approval_id;outcome:='already_listed';
 else
  if target.open then
   update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=target.approval_id;
  end if;
  insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
   values(target.package_id,p_business_id,p_venue_id,'owner_entry','Put back by the owner',auth.uid()) returning id into new_approval;
  new_package:=target.package_id;outcome:='listed_again';
 end if;
 update public.pilot_catalog_approvals set withdrawn_at=greatest(clock_timestamp(),approved_at),withdrawn_by=auth.uid() where id=a.id;
 perform 1 from public.pilot_catalog_approvals x where x.id=new_approval and x.package_id=new_package and x.package_id<>a.package_id
  and x.business_id=p_business_id and x.venue_id=p_venue_id and x.withdrawn_at is null and x.effective_from<=current_date
  and (x.effective_to is null or x.effective_to>=current_date) for update;
 if not found then raise exception using errcode='PT409',message='LIST_TARGET_CHANGED';end if;
 insert into public.pilot_list_replacements(business_id,venue_id,old_approval_id,old_package_id,new_approval_id,new_package_id,actor_id)
  values(p_business_id,p_venue_id,a.id,a.package_id,new_approval,new_package,s.actor);
 -- Names as stored: an earlier spelling of the same wine is the one the list shows.
 result_value:=jsonb_build_object('version',1,'kind','replace','businessId',p_business_id,'venueId',p_venue_id,'approvalId',new_approval,
  'wine',list_internal.wine(new_package),'replaced',list_internal.wine(a.package_id),'outcome',outcome);
 insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) values(s.actor,'replace',p_request_key,p_business_id,req,result_value);
 return result_value||jsonb_build_object('replayed',false);
end $$;

-- 0180's reader with two changes: litres in the searched text, and an ended approval removed from the day after its last,
-- given as a date (YYYY-MM-DD) because it is a day and not a moment.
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
    ||' '||k.volume_ml||' ml '||k.volume_ml||'ml'
    ||case when k.volume_ml>=1000 and k.volume_ml%100=0 then ' '||trim_scale(k.volume_ml/1000.0)||' l '||trim_scale(k.volume_ml/1000.0)||'l' else '' end) haystack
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
     case when c.effective_to<current_date then (c.effective_to+1)::text end) end,
    'replacedBy',case when owner_reads and not c.listed then (select list_internal.wine(x.new_package_id) from public.pilot_list_replacements x where x.old_approval_id=c.id) end,
    'replaces',case when owner_reads and c.listed then (select list_internal.wine(x.old_package_id) from public.pilot_list_replacements x where x.new_approval_id=c.id
     order by x.created_at desc,x.id limit 1) end) order by c.n) from numbered c where c.n<=p_limit),'[]'::jsonb)
  into total,more,page;
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'view',p_view,'canEdit',owner_reads,'total',total,
  'wines',page,'nextCursor',case when more then page->-1->>'packageId' end);
end $$;

-- One line of a save: exactly these nine fields. A time zone comes with a later start and only then.
create or replace function list_internal.price_line_valid(p jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare uuid_text constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if p is null or jsonb_typeof(p)<>'object' then return false;end if;
 if not p ?& array['approvalId','serving','pourMl','expectedPriceId','expectedCurrentPriceId','amountMinor','taxBasis','startsAt','timeZone']
 or (select count(*) from jsonb_object_keys(p))<>9 then return false;end if;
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
 if jsonb_typeof(p->'startsAt')='null' then return jsonb_typeof(p->'timeZone')='null';end if;
 return jsonb_typeof(p->'startsAt')='string' and (p->>'startsAt') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]$'
  and jsonb_typeof(p->'timeZone')='string' and char_length(p->>'timeZone') between 1 and 64;
end $$;

-- A wall-clock time at the venue as an instant. Every offset in use from a day before to a day after is tried: no match
-- is a day that does not exist or an hour the clocks skip, and two are an hour that happens twice. The page has the same rule.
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

create or replace function list_internal.price_json(p_id uuid,p_amount bigint,p_currency text,p_tax_basis text,p_from timestamptz) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('priceId',p_id,'amountMinor',p_amount::text,'currency',p_currency,'taxBasis',p_tax_basis,
  'from',pg_catalog.to_char(p_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) $$;

-- Each price of the given wines: its newest row, the one in effect and the next planned one. as_of is the moment they
-- hold for: now, or the last save of that price if the clock has stepped back behind it. The last save is the one with
-- the highest number: a save of 0181 made after a step back counts from its own time, not from an earlier row's later one.
-- Rows that stand start in the order of their numbers, so the next one is the lowest number still to start.
create function list_internal.price_standing(p_business_id uuid,p_venue_id uuid,p_package_ids uuid[],p_now timestamptz)
returns table(package_id uuid,serving text,pour_ml integer,as_of timestamptz,head_id uuid,head_ordinal integer,current_id uuid,next_id uuid,next_from timestamptz)
language sql stable security definer set search_path='' as $$
 with rows as (
  select p.package_id,p.serving,p.pour_key,p.ordinal,p.effective_from,
   greatest(p_now,first_value(p.created_at) over newest) as_of,
   min(p.effective_from) over later later_start,
   min(p.created_at) filter(where p.replaces_planned) over later later_replacing_save
  from public.pilot_wine_prices p where p.owner_tenant_id=p_business_id and p.venue_id=p_venue_id and p.package_id=any(p_package_ids)
  window newest as (partition by p.package_id,p.serving,p.pour_key order by p.ordinal desc),
   later as (partition by p.package_id,p.serving,p.pour_key order by p.ordinal desc rows between unbounded preceding and 1 preceding)
 ), standing as (
  select r.*,not coalesce(r.later_start<=r.effective_from,false) and not coalesce(r.later_replacing_save<r.effective_from,false) stands from rows r
 ), series as (
  select s.package_id,s.serving,s.pour_key,max(s.as_of) as_of,max(s.ordinal) head_ordinal,
   max(s.ordinal) filter(where s.stands and s.effective_from<=s.as_of) current_ordinal,
   min(s.ordinal) filter(where s.stands and s.effective_from>s.as_of) next_ordinal
  from standing s group by s.package_id,s.serving,s.pour_key
 )
 select x.package_id,x.serving,nullif(x.pour_key,0),x.as_of,h.id,x.head_ordinal,c.id,n.id,n.effective_from from series x
 join public.pilot_wine_prices h on h.owner_tenant_id=p_business_id and h.venue_id=p_venue_id and h.package_id=x.package_id and h.serving=x.serving and h.pour_key=x.pour_key and h.ordinal=x.head_ordinal
 left join public.pilot_wine_prices c on c.owner_tenant_id=p_business_id and c.venue_id=p_venue_id and c.package_id=x.package_id and c.serving=x.serving and c.pour_key=x.pour_key and c.ordinal=x.current_ordinal
 left join public.pilot_wine_prices n on n.owner_tenant_id=p_business_id and n.venue_id=p_venue_id and n.package_id=x.package_id and n.serving=x.serving and n.pour_key=x.pour_key and n.ordinal=x.next_ordinal $$;

create or replace function public.pilot_set_wine_prices(p_request_key uuid,p_business_id uuid,p_venue_id uuid,p_currency text,p_lines jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare s record;req jsonb;terms record;line jsonb;item record;packages uuid[]:='{}';head public.pilot_wine_prices%rowtype;now_time timestamptz;at_time timestamptz;starts timestamptz;
 series_serving text;series_pour integer;amount bigint;outcome text;saved uuid;lines jsonb:='[]'::jsonb;result_value jsonb;
begin
 req:=jsonb_build_object('businessId',p_business_id,'venueId',p_venue_id,'currency',p_currency,'lines',p_lines);
 select * into s from list_internal.begin_write('set_prices',p_request_key,p_business_id,p_venue_id,req);
 if s.prior is not null then return s.prior;end if;
 if jsonb_typeof(p_lines) is distinct from 'array' then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 -- Whole lines of before this file: valid once the two new fields are added.
 if not exists(select 1 from jsonb_array_elements(p_lines) x where jsonb_typeof(x.value)<>'object' or x.value ?| array['expectedCurrentPriceId','timeZone']
  or not list_internal.price_line_valid(x.value||jsonb_build_object('expectedCurrentPriceId',null,'timeZone',case when jsonb_typeof(x.value->'startsAt')='string' then 'UTC' end))) then
  raise exception using errcode='PT409',message='LIST_PAGE_OUTDATED';end if;
 if exists(select 1 from jsonb_array_elements(p_lines) x where not list_internal.price_line_valid(x.value))
 or (select count(distinct (x.value->>'approvalId',x.value->>'serving',x.value->>'pourMl')) from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 -- The tenant row is held, so the currency and time zone cannot change before this commits.
 select * into terms from list_internal.venue_terms(p_business_id,p_venue_id);
 if terms.currency is null then raise exception using errcode='55000',message='LIST_CURRENCY_NOT_SET';end if;
 if terms.currency is distinct from p_currency then raise exception using errcode='PT409',message='LIST_CURRENCY_CHANGED';end if;
 -- Every wine is locked first; then the prices of all of them are read once.
 for line in select x.value from jsonb_array_elements(p_lines) with ordinality x order by x.ordinality loop
  packages:=packages||(list_internal.lock_listed(p_business_id,p_venue_id,(line->>'approvalId')::uuid)).package_id;
 end loop;
 now_time:=clock_timestamp();
 for item in select x.value line,k.id package_id,k.volume_ml,k.package_kind,t.as_of,t.head_id,t.head_ordinal,t.current_id,t.next_id,t.next_from
  from jsonb_array_elements(p_lines) with ordinality x join public.pilot_packages k on k.id=packages[x.ordinality::integer]
  left join list_internal.price_standing(p_business_id,p_venue_id,packages,now_time) t
   on t.package_id=k.id and t.serving=x.value->>'serving' and t.pour_ml is not distinct from (x.value->>'pourMl')::integer
  order by x.ordinality loop
  line:=item.line;series_serving:=line->>'serving';series_pour:=(line->>'pourMl')::integer;amount:=(line->>'amountMinor')::bigint;
  if series_pour>item.volume_ml then raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
  if item.head_id is distinct from (line->>'expectedPriceId')::uuid or item.current_id is distinct from (line->>'expectedCurrentPriceId')::uuid then
   raise exception using errcode='PT409',message='LIST_PRICE_STALE';end if;
  if series_serving='bottle' and item.package_kind<>'bottle' and (amount is not null or item.head_id is null) then
   raise exception using errcode='55000',message='LIST_BOTTLE_ONLY';end if;
  select * into head from public.pilot_wine_prices p where p.id=item.head_id;
  at_time:=coalesce(item.as_of,now_time);starts:=at_time;
  if line->>'startsAt' is not null then
   if terms.time_zone is null then raise exception using errcode='55000',message='LIST_TIME_ZONE_NOT_SET';end if;
   if terms.time_zone is distinct from line->>'timeZone' then raise exception using errcode='PT409',message='LIST_TIME_ZONE_CHANGED';end if;
   starts:=list_internal.venue_instant(line->>'startsAt',terms.time_zone);
   if starts<=at_time or starts>at_time+interval '366 days' then raise exception using errcode='22023',message='LIST_START_INVALID';end if;
  end if;
  if line->>'startsAt' is not null and item.next_id=item.head_id and item.next_from=starts
  and (head.amount_minor,head.currency,head.tax_basis) is not distinct from (amount,case when amount is not null then terms.currency end,line->>'taxBasis') then
   raise exception using errcode='PT409',message='LIST_PLAN_SAME';end if;
  -- With nothing planned the newest row is the one in effect, or there is no row at all.
  if line->>'startsAt' is null and item.next_id is null
  and (head.amount_minor,head.currency,head.tax_basis) is not distinct from (amount,case when amount is not null then terms.currency end,line->>'taxBasis') then
   outcome:='unchanged';saved:=head.id;
  else
   if item.head_ordinal>=10000 then raise exception using errcode='55000',message='LIST_PRICE_LIMIT';end if;
   outcome:='saved';
   insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,
    effective_from,created_at,actor_id,request_key,replaces_planned)
   values(p_business_id,p_venue_id,item.package_id,series_serving,series_pour,coalesce(item.head_ordinal,0)+1,item.head_id,amount,
    case when amount is not null then terms.currency end,line->>'taxBasis',starts,at_time,s.actor,p_request_key,
    coalesce(item.next_from<starts,false)) returning id into saved;
  end if;
  lines:=lines||jsonb_build_object('packageId',item.package_id,'serving',series_serving,'pourMl',series_pour,'priceId',saved,'outcome',outcome);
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
 select coalesce(jsonb_agg(jsonb_build_object('packageId',t.package_id,'serving',t.serving,'pourMl',t.pour_ml,
   'newestPriceId',case when owner_reads then t.head_id end,
   'current',case when c.id is not null then list_internal.price_json(c.id,c.amount_minor,c.currency,c.tax_basis,c.effective_from) end,
   'next',case when owner_reads and n.id is not null then list_internal.price_json(n.id,n.amount_minor,n.currency,n.tax_basis,n.effective_from) end)
   order by t.package_id,t.serving,t.pour_ml),'[]'::jsonb) into found_prices
 from list_internal.price_standing(p_business_id,p_venue_id,p_package_ids,at_time) t
 left join public.pilot_wine_prices c on c.id=t.current_id left join public.pilot_wine_prices n on n.id=t.next_id
 where owner_reads or (c.amount_minor is not null and exists(select 1 from public.pilot_catalog_approvals a where a.package_id=t.package_id
  and a.business_id=p_business_id and a.venue_id=p_venue_id and a.withdrawn_at is null and a.effective_from<=current_date
  and (a.effective_to is null or a.effective_to>=current_date)));
 return jsonb_build_object('version',1,'businessId',p_business_id,'venueId',p_venue_id,'currency',terms.currency,'timeZone',terms.time_zone,
  'canEdit',owner_reads,'readAt',pg_catalog.to_char(at_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'prices',found_prices);
end $$;

-- The replaced functions keep their owner and their grants. The new ones have no caller from outside.
revoke all on function list_internal.named_bottle(uuid,uuid,jsonb,uuid),list_internal.name_key(text),list_internal.target_valid(jsonb),
 list_internal.price_standing(uuid,uuid,uuid[],timestamptz),list_internal.request_before_0184(jsonb),
 list_internal.answers_from_before_0184(public.pilot_list_requests,jsonb) from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
