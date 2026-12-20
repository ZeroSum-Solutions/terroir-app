-- 0174: agent stock summary in the database. The agent stock tools read a venue through the stock screen's reader,
-- which pages every tracked bottle and every sealed balance (and refuses above 10,000 of either). This function
-- returns the same facts in a bounded, grouped form, so a large venue answers without a row per sealed bottle.
-- Additive. Requires 0154 (physical bottles) and 0152 (scope helpers). No existing table, view, policy or function is
-- changed; two partial indexes are added to physical_bottles.
--
-- Rows. One ordered list of three kinds, each keyed by text in byte order (collation "C"):
--   1:<lot>:<account>              a sealed balance at a place, zero balances included: the lot x place grain the
--                                  stock reader returns (stock_balances -> account -> place, lot -> disposition ->
--                                  receipt line -> receipt), with the same predicates it sends;
--   2:<bottle>                     an open tracked bottle, one row each, with what is left in it;
--   3:<lot>:<place>:<sealed|closed> the sealed or closed tracked bottles of a lot at a place: how many, and the
--                                  lowest bottle id among them with its fields.
-- Bottles are grouped first and joined to lot, disposition, receipt line and place after: every bottle of a group has
-- the same lot and place, so each join keeps or drops a whole group exactly as the bottle view does for each bottle.
--
-- Active places. Both sides inner-join custody_locations, whose read policy shows only active places, as the bottle
-- view and the balance read do; the balance side also names active=true, as the balance read does.
--
-- Scope. SECURITY INVOKER: row security applies to every table read, as it does for the reader the tools used before.
-- A caller who cannot see the venue gets no rows, never an error. The business and venue are also named in every
-- predicate the reader names.
--
-- Paging. Keyset: rows after p_after, at most p_limit (1 to 500, otherwise 22023: never cut down silently), next is
-- the last key returned when more rows follow. Every page also carries the row total and a fingerprint of the WHOLE
-- result (keys with posting and bottle state versions); a reader that sees two fingerprints saw two moments.
--
-- Plans. Every call is planned for its own business and venue (plan_cache_mode): a cached generic plan can scan every
-- tracked bottle on the stack and run the row policy on each.
do $$begin
 if to_regclass('public.physical_bottles') is null or to_regclass('public.pilot_stock_bottles') is null
 or to_regclass('public.stock_balances') is null
 or to_regprocedure('scope_internal.scope_visible(uuid,uuid)') is null then
 raise exception using errcode='55000',message='AGENT_STOCK_SUMMARY_REQUIRES_0154';end if;
end $$;

create index physical_bottles_summary_idx on public.physical_bottles(owner_tenant_id,venue_id,lot_id,custody_location_id,status)
 include (id,state_version) where not retired;
create index physical_bottles_open_idx on public.physical_bottles(owner_tenant_id,venue_id,id) where not retired and status='open';

create function public.pilot_stock_summary(p_business_id uuid,p_venue_id uuid,p_after text,p_limit integer)
returns jsonb language plpgsql stable security invoker set search_path='' set plan_cache_mode='force_custom_plan' as $$
declare v_total bigint; v_fingerprint text; v_rows jsonb; v_found integer; v_next text;
begin
 if p_business_id is null or p_venue_id is null or p_limit is null or p_limit < 1 or p_limit > 500
 or (p_after is not null and p_after !~ ('^(1:[0-9a-f-]{36}:[0-9a-f-]{36}|2:[0-9a-f-]{36}'
  || '|3:[0-9a-f-]{36}:[0-9a-f-]{36}:(sealed|closed))$')) then
  raise exception using errcode='22023',message='STOCK_SUMMARY_INPUT_INVALID';
 end if;
 with lots as (
  select ('1:'||sb.lot_id::text||':'||sb.account_id::text) collate "C" as sort_key,
   sb.posting_version::text as version,
   jsonb_build_object('kind','lot','lot_id',sb.lot_id,'account_id',sb.account_id,'owner_tenant_id',sb.owner_tenant_id,
    'venue_id',c.venue_id,'custody_location_id',c.id,'location_label',c.name,'package_count',sb.quantity,
    'package_volume_ml',l.package_volume_ml,'posting_version',sb.posting_version::text,'lot_package_id',l.package_id,
    'line_package_id',rl.received_package_id,'line_volume_ml',rl.package_volume_ml,'identity_snapshot',rl.identity_snapshot) as payload
  from public.stock_balances sb
  join public.stock_accounts a on a.id=sb.account_id
  join public.custody_locations c on c.id=a.custody_location_id
  join public.stock_lots l on l.id=sb.lot_id
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id
  join public.receipts r on r.id=rl.receipt_id and r.owner_tenant_id=rl.owner_tenant_id and r.venue_id=rl.venue_id
  where sb.owner_tenant_id=p_business_id and sb.unit_kind='package' and sb.quantity>=0
   and a.owner_tenant_id=p_business_id and a.kind='available_sealed' and a.unit_kind='package' and a.active
   and c.tenant_id=p_business_id and c.venue_id=p_venue_id and c.active
   and l.owner_tenant_id=p_business_id and d.owner_tenant_id=p_business_id
   and rl.owner_tenant_id=p_business_id and rl.venue_id=p_venue_id
   and r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id
 ), opened as (
  select ('2:'||b.id::text) collate "C" as sort_key, b.state_version::text as version,
   jsonb_build_object('kind','open','bottle_id',b.id,'owner_tenant_id',b.owner_tenant_id,'venue_id',b.venue_id,
    'lot_id',b.lot_id,'wine_id',b.wine_id,'package_id',l.package_id,'captured_capacity_ml',b.captured_capacity_ml,
    'remaining_ml',b.remaining_ml,'state_version',b.state_version,'status',b.status,
    'custody_location_id',b.custody_location_id,'location_label',c.name,'identity_snapshot',rl.identity_snapshot) as payload
  from public.physical_bottles b
  join public.stock_lots l on l.id=b.lot_id
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id
  join public.custody_locations c on c.id=b.custody_location_id
  where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status='open'
 ), grouped as (
  select b.lot_id,b.custody_location_id,b.status,count(*) as bottles,min(b.id::text) as first_id,
   sum(b.state_version)::text as versions
  from public.physical_bottles b
  where b.owner_tenant_id=p_business_id and b.venue_id=p_venue_id and not b.retired and b.status in ('sealed','closed')
  group by b.lot_id,b.custody_location_id,b.status
 ), groups as (
  select ('3:'||g.lot_id::text||':'||g.custody_location_id::text||':'||g.status) collate "C" as sort_key,
   g.bottles::text||'/'||g.versions as version,
   jsonb_build_object('kind','group','bottles',g.bottles,'bottle_id',rep.id,'owner_tenant_id',rep.owner_tenant_id,
    'venue_id',rep.venue_id,'lot_id',g.lot_id,'wine_id',rep.wine_id,'package_id',l.package_id,
    'captured_capacity_ml',rep.captured_capacity_ml,'remaining_ml',rep.remaining_ml,'state_version',rep.state_version,
    'status',g.status,'custody_location_id',g.custody_location_id,'location_label',c.name,
    'identity_snapshot',rl.identity_snapshot) as payload
  from grouped g
  -- One indexed lookup per group: as a plain join the planner may scan every bottle and run the row policy on each.
  join lateral (select r.* from public.physical_bottles r where r.id=g.first_id::uuid limit 1) rep on true
  join public.stock_lots l on l.id=g.lot_id
  join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
  join public.receipt_lines rl on rl.id=d.receipt_line_id
  join public.custody_locations c on c.id=g.custody_location_id
 ), summary as materialized (
  select * from lots union all select * from opened union all select * from groups
 ), page as (
  select sort_key,payload from summary where p_after is null or sort_key > (p_after collate "C")
  order by sort_key limit p_limit + 1
 )
 select (select count(*) from summary),
  (select md5(coalesce(string_agg(sort_key||'='||version,'|' order by sort_key),'')) from summary),
  (select coalesce(jsonb_agg(payload || jsonb_build_object('key',sort_key) order by sort_key),'[]'::jsonb)
    from (select * from page order by sort_key limit p_limit) shown),
  (select count(*) from page),
  (select max(sort_key) from (select sort_key from page order by sort_key limit p_limit) shown)
 into v_total,v_fingerprint,v_rows,v_found,v_next;
 return jsonb_build_object('rows',v_rows,'next',case when v_found > p_limit then v_next end,'total',v_total,
  'fingerprint',v_fingerprint);
end $$;

revoke all on function public.pilot_stock_summary(uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.pilot_stock_summary(uuid,uuid,text,integer) to authenticated;

comment on function public.pilot_stock_summary(uuid,uuid,text,integer) is
 'Agent stock summary (0174): under the caller''s row security, the venue''s sealed balances at active places, its '
 'open tracked bottles one each, and its sealed and closed tracked bottles counted by lot and place, in key order '
 'after p_after, at most p_limit (1-500), with the row total and a fingerprint of the whole result. 22023 invalid input.';

notify pgrst,'reload schema';
