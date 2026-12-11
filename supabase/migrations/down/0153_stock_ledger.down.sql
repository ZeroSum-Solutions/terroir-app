-- Dedicated empty-target down rehearsal only. Never erase ledger/history.
do $$ begin
 if exists(select 1 from public.stock_operations) or exists(select 1 from public.receipts)
   or exists(select 1 from public.stock_lots) or exists(select 1 from public.stock_postings)
   or exists(select 1 from public.stock_balances) or exists(select 1 from public.receipt_money_components)
   or exists(select 1 from public.custody_locations) or exists(select 1 from public.stock_accounts) then
   raise exception using errcode='55000',message='STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION';
 end if;
end $$;
drop view public.stock_receipt_costs;
drop view public.stock_cellar;
drop function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb);
drop table public.receipt_money_components;
drop table public.stock_balances;
drop table public.stock_postings;
drop table public.stock_movements;
drop table public.stock_accounts;
drop table public.stock_lots;
drop table public.receipt_line_dispositions;
drop table public.receipt_lines;
drop table public.receipts;
drop table public.stock_operations;
drop table public.custody_locations;
drop function stock_internal.check_custody_kind();
drop function stock_internal.check_changed();
drop function stock_internal.check_operation(uuid);
drop function stock_internal.immutable_scope();
drop function stock_internal.immutable_history();
drop schema stock_internal;
alter table public.pilot_catalog_approvals drop constraint pilot_catalog_approvals_stock_identity_uq;
alter table public.scope_grants drop column can_receive,drop column can_correct,drop column enter_cost;
