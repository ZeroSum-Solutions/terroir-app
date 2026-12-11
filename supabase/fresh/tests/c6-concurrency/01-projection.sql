-- Private deterministic C6 projection. The controller publishes only its SHA-256.
with selected_operations as (
  select * from public.stock_operations
  where operation_key::text like 'f1539000-0000-4000-8000-%'
), selected_receipts as (
  select r.* from public.receipts r join selected_operations o on o.id=r.operation_id
), selected_lines as (
  select l.* from public.receipt_lines l join selected_receipts r on r.id=l.receipt_id
), selected_dispositions as (
  select d.* from public.receipt_line_dispositions d join selected_lines l on l.id=d.receipt_line_id
), selected_lots as (
  select l.* from public.stock_lots l join selected_dispositions d on d.id=l.origin_disposition_id
), selected_movements as (
  select m.* from public.stock_movements m join selected_operations o on o.id=m.operation_id
), selected_postings as (
  select p.* from public.stock_postings p join selected_movements m on m.id=p.movement_id
), relevant_lots as (
  select id as lot_id from selected_lots
  union
  select lot_id from selected_postings
), posting_totals as (
  select p.lot_id,p.account_id,sum(p.quantity_delta)::bigint quantity,count(*)::bigint posting_version
  from public.stock_postings p join relevant_lots l on l.lot_id=p.lot_id
  group by p.lot_id,p.account_id
), balance_checks as (
  select coalesce(t.lot_id,b.lot_id) lot_id,coalesce(t.account_id,b.account_id) account_id,
    t.quantity expected_quantity,b.quantity actual_quantity,
    t.posting_version expected_posting_version,b.posting_version actual_posting_version,
    t.quantity is not distinct from b.quantity
      and t.posting_version is not distinct from b.posting_version matches
  from posting_totals t full join public.stock_balances b
    on b.lot_id=t.lot_id and b.account_id=t.account_id
  where t.lot_id is not null or b.lot_id in(select lot_id from relevant_lots)
)
select jsonb_build_object(
  'schema','c6-private-projection-v1',
  'rows',jsonb_build_object(
    'custody_locations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.custody_locations x),
    'stock_operations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.stock_operations x),
    'receipts',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.receipts x),
    'receipt_lines',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.receipt_lines x),
    'receipt_line_dispositions',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.receipt_line_dispositions x),
    'stock_lots',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.stock_lots x),
    'stock_accounts',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.stock_accounts x),
    'stock_movements',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.stock_movements x),
    'stock_postings',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.stock_postings x),
    'stock_balances',(select coalesce(jsonb_agg(to_jsonb(x) order by x.lot_id,x.account_id),'[]'::jsonb) from public.stock_balances x),
    'receipt_money_components',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.receipt_money_components x)
  ),
  'operation_effect_counts',(select coalesce(jsonb_agg(jsonb_build_object(
    'operation_key',o.operation_key,'kind',o.kind,'canonical_payload',o.canonical_payload,
    'payload_sha256',encode(o.payload_sha256,'hex'),'result',o.result,
    'receipts',(select count(*) from public.receipts r where r.operation_id=o.id),
    'lines',(select count(*) from public.receipt_lines l join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id),
    'dispositions',(select count(*) from public.receipt_line_dispositions d join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id),
    'lots',(select count(*) from public.stock_lots sl join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id),
    'movements',(select count(*) from public.stock_movements m where m.operation_id=o.id),
    'postings',(select count(*) from public.stock_postings p join public.stock_movements m on m.id=p.movement_id where m.operation_id=o.id),
    'balances',(select count(*) from public.stock_balances b join public.stock_lots sl on sl.id=b.lot_id join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id),
    'money',(select count(*) from public.receipt_money_components c join public.receipts r on r.id=c.receipt_id where r.operation_id=o.id)
  ) order by o.operation_key),'[]'::jsonb) from selected_operations o),
  'reversals',(select coalesce(jsonb_agg(jsonb_build_object(
    'movement_id',m.id,'reverses_movement_id',m.reverses_movement_id,
    'posting_multiset_exact',not exists(
      (select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=m.id
       except all
       select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=m.reverses_movement_id)
      union all
      (select lot_id,account_id,unit_kind,posting_ordinal,-quantity_delta from public.stock_postings where movement_id=m.reverses_movement_id
       except all
       select lot_id,account_id,unit_kind,posting_ordinal,quantity_delta from public.stock_postings where movement_id=m.id)
    )) order by m.id),'[]'::jsonb) from selected_movements m where m.kind='reverse'),
  'posting_sums',(select coalesce(jsonb_agg(to_jsonb(x) order by x.movement_id,x.lot_id,x.unit_kind),'[]'::jsonb) from (
    select p.movement_id,p.lot_id,p.unit_kind,sum(p.quantity_delta)::bigint quantity_sum
    from selected_postings p group by p.movement_id,p.lot_id,p.unit_kind
  ) x),
  'balance_checks',(select coalesce(jsonb_agg(to_jsonb(x) order by x.lot_id,x.account_id),'[]'::jsonb) from balance_checks x),
  'physical_quantities',(select coalesce(jsonb_agg(to_jsonb(x) order by x.lot_id,x.account_kind),'[]'::jsonb) from (
    select b.lot_id,a.kind account_kind,sum(b.quantity)::bigint quantity
    from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
    where b.lot_id in(select lot_id from relevant_lots)
    group by b.lot_id,a.kind
  ) x),
  'grants',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.scope_grants x where x.id::text like 'f1536000-%'),
  'approvals',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.pilot_catalog_approvals x where x.id::text like 'f1537400-%'),
  'global_invariants',jsonb_build_object(
    'no_negative_physical',not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind<>'external_receipt' and b.quantity<0),
    'no_duplicate_reversal_target',not exists(select 1 from public.stock_movements where reverses_movement_id is not null group by reverses_movement_id having count(*)>1),
    'no_duplicate_active_grant',not exists(select 1 from public.scope_grants where revoked_at is null group by actor_id,tenant_id,scope_kind,venue_id having count(*)>1),
    'no_duplicate_active_approval',not exists(select 1 from public.pilot_catalog_approvals where withdrawn_at is null group by package_id,venue_id having count(*)>1),
    'no_unbalanced_movement_lot',not exists(select 1 from public.stock_postings group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0),
    'no_balance_drift',not exists(select 1 from balance_checks where not matches),
    'no_incomplete_operation',not exists(select 1 from public.stock_operations o where
      (select count(*) from public.stock_movements m where m.operation_id=o.id)<>(case when o.kind='replace' then 2 else 1 end)
      or (select count(*) from public.receipts r where r.operation_id=o.id)<>(case when o.kind='reverse' then 0 else 1 end)
      or (select count(*) from public.receipt_lines l join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id)<>(case when o.kind='reverse' then 0 else 1 end)
      or (select count(*) from public.receipt_line_dispositions d join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id)<>(case when o.kind='reverse' then 0 else 1 end)
      or (select count(*) from public.stock_lots sl join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id)<>(case when o.kind='reverse' then 0 else 1 end)
      or (select count(*) from public.stock_postings p join public.stock_movements m on m.id=p.movement_id where m.operation_id=o.id)<>(case when o.kind='replace' then 4 else 2 end)
      or (select count(*) from public.stock_balances b join public.stock_lots sl on sl.id=b.lot_id join public.receipt_line_dispositions d on d.id=sl.origin_disposition_id join public.receipt_lines l on l.id=d.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.operation_id=o.id)<>(case when o.kind='reverse' then 0 else 2 end)
      or (select count(*) from public.receipt_money_components c join public.receipts r on r.id=c.receipt_id where r.operation_id=o.id)<>(case when o.kind<>'reverse' and o.canonical_payload#>'{4,cost}'<>'null'::jsonb then 1 else 0 end)
    )
  )
)::text;
