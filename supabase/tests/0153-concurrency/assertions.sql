-- After A/B same-key commit: one success and one physical effect, never two.
begin;
select plan(4);
select is((select count(*) from public.stock_operations where operation_key='f1539000-0000-4000-8000-000000000001'),1::bigint,'same key commits once');
select is((select count(*) from public.receipts r join public.stock_operations o on o.id=r.operation_id where o.operation_key='f1539000-0000-4000-8000-000000000001'),1::bigint,'one receipt occurrence');
select is((select sum(b.quantity)::bigint from public.stock_balances b join public.stock_accounts a on a.id=b.account_id
 join public.stock_postings p on p.lot_id=b.lot_id and p.account_id=b.account_id join public.stock_movements m on m.id=p.movement_id
 join public.stock_operations o on o.id=m.operation_id where o.operation_key='f1539000-0000-4000-8000-000000000001' and a.kind='available_sealed'),2::bigint,'one physical quantity effect');
select ok(not exists(select 1 from public.stock_postings group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0),'concurrent effect conserves each lot');
select * from finish();
rollback;
