-- Fixed terminal-state assertions after S1-S11. Every returned value must be true.
with keyed as (
  select right(operation_key::text,12)::integer suffix,id,kind,result
  from public.stock_operations
  where operation_key::text like 'f1539000-0000-4000-8000-%'
), physical as (
  select o.operation_key,sum(b.quantity)::bigint quantity
  from public.stock_operations o
  join public.receipts r on r.operation_id=o.id
  join public.receipt_lines l on l.receipt_id=r.id
  join public.receipt_line_dispositions d on d.receipt_line_id=l.id
  join public.stock_lots sl on sl.origin_disposition_id=d.id
  join public.stock_balances b on b.lot_id=sl.id
  join public.stock_accounts a on a.id=b.account_id and a.kind='available_sealed'
  group by o.operation_key
)
select jsonb_build_object(
  's2_two_receives',(
    select count(*)=2 and count(distinct result)=2 from keyed where suffix in(2,3) and kind='receive'
  ) and (select coalesce(sum(quantity),0)=4 from physical where right(operation_key::text,12)::integer in(2,3)),
  's3_inverse_replacements',(
    select count(*)=2 from keyed where suffix in(4,5) and kind='replace'
  ) and (select count(*)=2 from public.stock_movements m join keyed o on o.id=m.operation_id where o.suffix in(4,5) and m.kind='reverse')
    and (select coalesce(sum(quantity),0)=4 from physical where right(operation_key::text,12)::integer in(4,5))
    and (select coalesce(sum(quantity),0)=0 from physical where right(operation_key::text,12)::integer in(10,11)),
  's4_replace_wins',exists(select 1 from keyed where suffix=6 and kind='replace')
    and not exists(select 1 from keyed where suffix=7)
    and (select count(*)=1 from public.stock_movements m join keyed o on o.id=m.operation_id where o.suffix=6 and m.kind='reverse')
    and (select quantity=2 from physical where right(operation_key::text,12)::integer=6),
  's5_reverse_wins',exists(select 1 from keyed where suffix=8 and kind='reverse')
    and not exists(select 1 from keyed where suffix=9)
    and (select quantity=0 from physical where right(operation_key::text,12)::integer=13),
  's6_approval_revoke_first',not exists(select 1 from keyed where suffix=20)
    and exists(select 1 from public.pilot_catalog_approvals where id='f1537400-0000-4000-8000-000000000003' and withdrawn_at is not null and withdrawn_by is not null),
  's7_command_first',exists(select 1 from keyed where suffix=21 and kind='receive')
    and not exists(select 1 from keyed where suffix=22)
    and exists(select 1 from public.pilot_catalog_approvals where id='f1537400-0000-4000-8000-000000000004' and withdrawn_at is not null and withdrawn_by is not null),
  's8_retry_once',(
    select count(*)=1 from keyed where suffix=23 and kind='receive'
  ),
  's9_lost_ack_once',(
    select count(*)=1 from keyed where suffix=24 and kind='receive'
  ),
  's10_grant_revoke_first',not exists(select 1 from keyed where suffix=25)
    and exists(select 1 from public.scope_grants where id='f1536000-0000-4000-8000-000000000001' and revoked_at is not null and revoked_by_actor_id is not null),
  's11_command_first',exists(select 1 from keyed where suffix=26 and kind='receive')
    and not exists(select 1 from keyed where suffix=27)
    and exists(select 1 from public.scope_grants where id='f1536000-0000-4000-8000-000000000002' and revoked_at is not null and revoked_by_actor_id is not null),
  'global_invariants',not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id where a.kind<>'external_receipt' and b.quantity<0)
    and not exists(select 1 from public.stock_movements where reverses_movement_id is not null group by reverses_movement_id having count(*)>1)
    and not exists(select 1 from public.stock_postings group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0)
    and not exists(select 1 from public.stock_balances b where b.quantity<>(select coalesce(sum(p.quantity_delta),0) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)
      or b.posting_version<>(select count(*) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id))
    and not exists(select 1 from public.scope_grants where revoked_at is null group by actor_id,tenant_id,scope_kind,venue_id having count(*)>1)
    and not exists(select 1 from public.pilot_catalog_approvals where withdrawn_at is null group by package_id,venue_id having count(*)>1)
)::text;
