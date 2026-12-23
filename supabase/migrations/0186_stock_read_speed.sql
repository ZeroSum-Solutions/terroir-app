-- 0186: read a venue's live bottles with one access check per call, and an arrival lookup in the agent stock summary
-- that a venue without statistics cannot slow down.
-- Additive for data. Requires 0154 (bottle view), 0152 (scope helpers) and 0174 (summary). No table, view, policy or
-- index is changed. One function is added and pilot_stock_summary is replaced with the same signature, rows and grants.
--
-- 1. pilot_stock_live_bottles. The stock screen, Count and the export page through pilot_stock_bottles. That view runs
-- as the caller, so every bottle pays for the policies of five tables, about four scope checks each, and because the
-- view is also a barrier the planner joins every bottle after the cursor before it sorts and cuts the page. A venue with
-- 10,000 bottles took seconds a page. This function takes the page of bottles first, from physical_bottles_scope_idx,
-- and joins only those.
--
-- Who sees what is unchanged. SECURITY DEFINER, so row security does not run; the function applies the same rules
-- itself, by calling the same helpers the policies call, once per venue of the business instead of once per row:
--   physical_bottles_read          pilot_stock_scope_visible(bottle business, bottle venue): the caller check. Without
--                                  it the result is an empty page, as the view gives, never an error;
--   receipts_read                  scope_capability(receipt business, receipt venue, 'catalog');
--   receipts_personal_read         venue_id null, source_system manual_personal, pilot_stock_scope_visible(business,null);
--   custody_locations_read         active, venue_id not null, scope_visible(place business, place venue);
--   custody_locations_personal_read active, venue_id null, a personal context, pilot_stock_scope_visible(business,null);
--   stock_lots_read, receipt_dispositions_read, receipt_lines_read: the chain down to a receipt the caller may read.
-- The business of a lot, disposition, line, receipt and place is the bottle's own: composite foreign keys carry it. Their
-- venue is not tied that way, so it is tested on the receipt and on the place, each by its own column.
-- supabase/tests/0186_stock_read_speed.sql compares the function with the view for every kind of caller and fails if one
-- of these policies is reworded.
--
-- Paging. Keyset by bottle id. next is the last bottle LOOKED AT when more follow, so a page can be short or empty (its
-- bottles are at a place that is switched off) and still have a next. Only next = null ends the list. p_limit is 1 to
-- 1000. p_count_to, when given, also counts the bottles the caller may see, stopping one past it: 10,001 for 10,000
-- means "more than 10,000", at the same cost for any larger venue. Everything in one call is one moment.
--
-- 2. pilot_stock_summary. The only change is how it finds each lot's receipt: by its id alone, inside lotinfo, with the
-- business and venue compared afterwards. Before, the join also named the business; for a business the statistics did not
-- know yet, the planner expected one receipt, walked all of that business's receipts for every lot, and ran the receipt
-- policy on each. It still runs as the caller.
do $$begin
 if to_regclass('public.pilot_stock_bottles') is null or to_regclass('public.physical_bottles_scope_idx') is null
 or to_regprocedure('scope_internal.scope_visible(uuid,uuid)') is null
 or to_regprocedure('scope_internal.scope_capability(uuid,uuid,text)') is null
 or to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)') is null
 or to_regprocedure('public.pilot_stock_summary(uuid,uuid,text,integer)') is null then
 raise exception using errcode='55000',message='STOCK_READ_SPEED_REQUIRES_0174';end if;
end $$;

create function public.pilot_stock_live_bottles(p_business_id uuid,p_venue_id uuid,p_after uuid,p_limit integer,p_count_to integer)
returns jsonb language plpgsql stable security definer set search_path='' set plan_cache_mode='force_custom_plan' as $$
declare v_receipt_venues uuid[]; v_receipt_unplaced boolean; v_place_venues uuid[]; v_personal boolean;
 v_rows jsonb; v_next uuid; v_count bigint;
begin
 if p_business_id is null or p_venue_id is null or p_limit is null or p_limit < 1 or p_limit > 1000
 or p_count_to < 0 or p_count_to > 100000 then
  raise exception using errcode='22023',message='STOCK_LIVE_BOTTLES_INPUT_INVALID';
 end if;
 if not public.pilot_stock_scope_visible(p_business_id,p_venue_id) then
  return jsonb_build_object('rows','[]'::jsonb,'next',null,'count',case when p_count_to is not null then 0 end);
 end if;
 select coalesce(array_agg(v.id) filter (where scope_internal.scope_capability(p_business_id,v.id,'catalog')),'{}'),
  coalesce(array_agg(v.id) filter (where scope_internal.scope_visible(p_business_id,v.id)),'{}')
 into v_receipt_venues,v_place_venues from public.venues v where v.business_id=p_business_id;
 v_receipt_unplaced:=scope_internal.scope_capability(p_business_id,null,'catalog');
 v_personal:=exists(select 1 from public.personal_contexts pc where pc.id=p_business_id)
  and public.pilot_stock_scope_visible(p_business_id,null);

 if p_count_to is not null then
  select count(*) into v_count from (
   select 1 from public.physical_bottles b
   join public.stock_lots l on l.id=b.lot_id
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
   join public.receipt_lines rl on rl.id=d.receipt_line_id
   join public.receipts r on r.id=rl.receipt_id
   join public.custody_locations c on c.id=b.custody_location_id
   where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status in ('sealed','open')
    and (r.venue_id=any(v_receipt_venues) or (r.venue_id is null
     and (v_receipt_unplaced or (r.source_system='manual_personal' and v_personal))))
    and c.active and (c.venue_id=any(v_place_venues) or (c.venue_id is null and v_personal))
   limit p_count_to + 1
  ) counted;
 end if;

 with looked_at as materialized (
  select b.id,b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,b.captured_capacity_ml,b.remaining_ml,b.state_version,
   b.status,b.custody_location_id
  from public.physical_bottles b
  where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status in ('sealed','open')
   and b.id > coalesce(p_after,'00000000-0000-0000-0000-000000000000'::uuid)
  order by b.id limit p_limit + 1
 ), page as materialized (
  select * from looked_at order by id limit p_limit
 )
 select (select coalesce(jsonb_agg(jsonb_build_object('bottle_id',b.id,'owner_tenant_id',b.owner_tenant_id,
   'venue_id',b.venue_id,'lot_id',b.lot_id,'wine_id',b.wine_id,'package_id',l.package_id,
   'captured_capacity_ml',b.captured_capacity_ml,'remaining_ml',b.remaining_ml,'state_version',b.state_version,
   'status',b.status,'custody_location_id',b.custody_location_id,'location_label',c.name,
   'identity_snapshot',rl.identity_snapshot) order by b.id),'[]'::jsonb)
   from page b
   join public.stock_lots l on l.id=b.lot_id
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
   join public.receipt_lines rl on rl.id=d.receipt_line_id
   join public.receipts r on r.id=rl.receipt_id
   join public.custody_locations c on c.id=b.custody_location_id
   where (r.venue_id=any(v_receipt_venues) or (r.venue_id is null
     and (v_receipt_unplaced or (r.source_system='manual_personal' and v_personal))))
    and c.active and (c.venue_id=any(v_place_venues) or (c.venue_id is null and v_personal))),
  (select b.id from page b where (select count(*) from looked_at) > p_limit order by b.id desc limit 1)
 into v_rows,v_next;
 return jsonb_build_object('rows',v_rows,'next',v_next,'count',v_count);
end $$;

revoke all on function public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer) to authenticated;

comment on function public.pilot_stock_live_bottles(uuid,uuid,uuid,integer,integer) is
 'Live bottles (0186): the sealed and open rows of pilot_stock_bottles for one venue, with the same visibility checked '
 'once per call, in bottle id order after p_after, at most p_limit (1-1000) looked at. next = null ends the list; a '
 'page may be short or empty before that. count, asked for with p_count_to, stops one past it. 22023 invalid input.';

create or replace function public.pilot_stock_summary(p_business_id uuid,p_venue_id uuid,p_after text,p_limit integer)
returns jsonb language plpgsql stable security invoker set search_path='' set plan_cache_mode='force_custom_plan' as $$
declare v_total bigint; v_fingerprint text; v_rows jsonb; v_found integer; v_next text; v_drift bigint;
begin
 if p_business_id is null or p_venue_id is null or p_limit is null or p_limit < 1 or p_limit > 500
 or (p_after is not null and p_after !~ ('^(1:[0-9a-f-]{36}:[0-9a-f-]{36}|2:[0-9a-f-]{36}'
  || '|3:[0-9a-f-]{36}:[0-9a-f-]{36}:(sealed|closed))$')) then
  raise exception using errcode='22023',message='STOCK_SUMMARY_INPUT_INVALID';
 end if;
 with recursive places as materialized (
  select c.id,c.name from public.custody_locations c
  where c.tenant_id=p_business_id and c.venue_id=p_venue_id and c.active
 ), bal as materialized (
  select sb.lot_id,sb.account_id,sb.owner_tenant_id,sb.unit_kind,sb.quantity,sb.posting_version,a.kind,a.active,
   p.id as place_id,p.name as place_name
  from public.stock_balances sb
  join public.stock_accounts a on a.id=sb.account_id
  join places p on p.id=a.custody_location_id
  where sb.owner_tenant_id=p_business_id and a.owner_tenant_id=p_business_id and a.unit_kind='package'
   and a.kind in ('available_sealed','opened_packages')
 ), open_b as materialized (
  select b.id,b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,b.captured_capacity_ml,b.remaining_ml,b.state_version,
   b.status,b.custody_location_id,p.name as place_name
  from public.physical_bottles b
  join places p on p.id=b.custody_location_id
  where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status='open'
 ), lotinfo as materialized (
  -- Once per lot, not once per row: each lookup is by primary key. The receipt too: it is found by its id behind a
  -- fence (offset 0) and its business and venue are compared in lots, so no plan can walk a business's receipts here.
  select k.lot_id,li.*
  from (select lot_id from bal union select lot_id from open_b) k
  join lateral (
   select l.owner_tenant_id as lot_owner,l.package_id,l.package_volume_ml,d.owner_tenant_id as disposition_owner,
    rl.owner_tenant_id as line_owner,rl.venue_id as line_venue,rl.receipt_id,rl.received_package_id,
    rl.package_volume_ml as line_volume_ml,rl.identity_snapshot,r.id as found_receipt,r.owner_tenant_id as receipt_owner,
    r.venue_id as receipt_venue
   from public.stock_lots l
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
   join public.receipt_lines rl on rl.id=d.receipt_line_id
   left join lateral (select x.id,x.owner_tenant_id,x.venue_id from public.receipts x where x.id=rl.receipt_id offset 0) r on true
   where l.id=k.lot_id
  ) li on true
 ), lots as (
  select ('1:'||sb.lot_id::text||':'||sb.account_id::text) collate "C" as sort_key,
   sb.posting_version::text as version,
   jsonb_build_object('kind','lot','lot_id',sb.lot_id,'account_id',sb.account_id,'owner_tenant_id',sb.owner_tenant_id,
    'venue_id',p_venue_id,'custody_location_id',sb.place_id,'location_label',sb.place_name,'package_count',sb.quantity,
    'package_volume_ml',li.package_volume_ml,'posting_version',sb.posting_version::text,'lot_package_id',li.package_id,
    'line_package_id',li.received_package_id,'line_volume_ml',li.line_volume_ml,'identity_snapshot',li.identity_snapshot) as payload
  from bal sb
  join lotinfo li on li.lot_id=sb.lot_id
  where sb.kind='available_sealed' and sb.active and sb.unit_kind='package' and sb.quantity>=0
   and li.lot_owner=p_business_id and li.disposition_owner=p_business_id
   and li.line_owner=p_business_id and li.line_venue=p_venue_id
   and li.found_receipt is not null and li.receipt_owner=p_business_id and li.receipt_venue=p_venue_id
 ), opened as (
  select ('2:'||b.id::text) collate "C" as sort_key, b.state_version::text as version,
   jsonb_build_object('kind','open','bottle_id',b.id,'owner_tenant_id',b.owner_tenant_id,'venue_id',b.venue_id,
    'lot_id',b.lot_id,'wine_id',b.wine_id,'package_id',li.package_id,'captured_capacity_ml',b.captured_capacity_ml,
    'remaining_ml',b.remaining_ml,'state_version',b.state_version,'status',b.status,
    'custody_location_id',b.custody_location_id,'location_label',b.place_name,'identity_snapshot',li.identity_snapshot) as payload
  from open_b b
  join lotinfo li on li.lot_id=b.lot_id
 ), counted as (
  select sb.lot_id,sb.place_id,sb.place_name,sb.posting_version,
   case sb.kind when 'available_sealed' then 'sealed' else 'closed' end as status,
   sb.quantity - case when sb.kind='opened_packages' then coalesce(o.bottles,0) else 0 end as bottles
  from bal sb
  left join (select lot_id,custody_location_id,count(*) as bottles from open_b group by lot_id,custody_location_id) o
   on o.lot_id=sb.lot_id and o.custody_location_id=sb.place_id
 ), found(lot_id,place_id,status,id,owner_tenant_id,venue_id,wine_id,captured_capacity_ml,remaining_ml,state_version) as (
  -- Every (lot, place, status) that holds a sealed or closed bottle, with its lowest bottle: a loose index scan, one
  -- index probe per group. Every compared value is already of the column's type, and uuid and text comparison are
  -- leakproof, so each probe is an index condition ahead of the row policy (a cast would not be: it would run after
  -- the policy, on every bottle of the stack).
  (select r.lot_id,r.custody_location_id,r.status,r.id,r.owner_tenant_id,r.venue_id,r.wine_id,r.captured_capacity_ml,
    r.remaining_ml,r.state_version
   from public.physical_bottles r
   where r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id and not r.retired and r.status='sealed'
   order by r.lot_id,r.custody_location_id,r.status,r.id limit 1)
  union all
  (select r.lot_id,r.custody_location_id,r.status,r.id,r.owner_tenant_id,r.venue_id,r.wine_id,r.captured_capacity_ml,
    r.remaining_ml,r.state_version
   from public.physical_bottles r
   where r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id and not r.retired and r.status='closed'
   order by r.lot_id,r.custody_location_id,r.status,r.id limit 1)
  union all
  select n.* from found f
  cross join lateral (
   select r.lot_id,r.custody_location_id,r.status,r.id,r.owner_tenant_id,r.venue_id,r.wine_id,r.captured_capacity_ml,
    r.remaining_ml,r.state_version
   from public.physical_bottles r
   where r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id and not r.retired and r.status=f.status
    and (r.lot_id,r.custody_location_id) > (f.lot_id,f.place_id)
   order by r.lot_id,r.custody_location_id,r.status,r.id limit 1
  ) n
 ), seen as materialized (
  select f.* from found f join places p on p.id=f.place_id
 ), represented as materialized (
  -- Balances and bottles side by side. A group needs both; either one alone breaks the projection rule.
  select coalesce(x.lot_id,f.lot_id) as lot_id,coalesce(x.place_id,f.place_id) as place_id,coalesce(x.status,f.status) as status,
   x.place_name,x.posting_version,x.bottles,f.id as rep_id,f.owner_tenant_id as rep_owner,f.venue_id as rep_venue,f.wine_id,
   f.captured_capacity_ml,f.remaining_ml,f.state_version,
   (f.id is not null and (x.bottles is null or x.bottles<1))
   or (f.id is null and x.bottles<>0 and (exists(select 1 from seen s where s.lot_id=x.lot_id)
    or exists(select 1 from open_b o where o.lot_id=x.lot_id))) as unmatched
  from counted x
  full join seen f on f.lot_id=x.lot_id and f.place_id=x.place_id and f.status=x.status
 ), groups as (
  select ('3:'||g.lot_id::text||':'||g.place_id::text||':'||g.status) collate "C" as sort_key,
   g.bottles::text||'/'||g.posting_version::text||'/'||g.rep_id::text||':'||g.state_version::text as version,
   jsonb_build_object('kind','group','bottles',g.bottles,'bottle_id',g.rep_id,'owner_tenant_id',g.rep_owner,
    'venue_id',g.rep_venue,'lot_id',g.lot_id,'wine_id',g.wine_id,'package_id',li.package_id,
    'captured_capacity_ml',g.captured_capacity_ml,'remaining_ml',g.remaining_ml,'state_version',g.state_version,
    'status',g.status,'custody_location_id',g.place_id,'location_label',g.place_name,
    'identity_snapshot',li.identity_snapshot) as payload
  from represented g
  join lotinfo li on li.lot_id=g.lot_id
  where g.rep_id is not null and not g.unmatched
 ), summary as materialized (
  select * from lots union all select * from opened union all select * from groups
 ), page as (
  select sort_key,payload from summary where p_after is null or sort_key > (p_after collate "C")
  order by sort_key limit p_limit + 1
 )
 select (select count(*) from represented where unmatched),
  (select count(*) from summary),
  (select md5(coalesce(string_agg(sort_key||'='||version,'|' order by sort_key),'')) from summary),
  (select coalesce(jsonb_agg(payload || jsonb_build_object('key',sort_key) order by sort_key),'[]'::jsonb)
    from (select * from page order by sort_key limit p_limit) shown),
  (select count(*) from page),
  (select max(sort_key) from (select sort_key from page order by sort_key limit p_limit) shown)
 into v_drift,v_total,v_fingerprint,v_rows,v_found,v_next;
 if v_drift > 0 then
  raise exception using errcode='23514',message='STOCK_SUMMARY_PROJECTION_DRIFT';
 end if;
 return jsonb_build_object('rows',v_rows,'next',case when v_found > p_limit then v_next end,'total',v_total,
  'fingerprint',v_fingerprint);
end $$;

revoke all on function public.pilot_stock_summary(uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.pilot_stock_summary(uuid,uuid,text,integer) to authenticated;

comment on function public.pilot_stock_summary(uuid,uuid,text,integer) is
 'Agent stock summary (0174, 0186): under the caller''s row security, the venue''s sealed balances at active places, its '
 'open tracked bottles one each, and its sealed and closed tracked bottles by lot and place (counts from the '
 'projection-checked balances), in key order after p_after, at most p_limit (1-500), with the row total and a '
 'fingerprint of the whole result. 22023 invalid input; 23514 when balances and bottles disagree.';

notify pgrst,'reload schema';
