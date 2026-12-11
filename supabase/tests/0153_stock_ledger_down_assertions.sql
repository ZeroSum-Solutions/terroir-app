-- Run after reviewed 0153 down on a fresh empty rehearsal target.
begin;
select plan(7);
select ok(to_regclass('public.stock_operations') is null,'stock operations removed');
select ok(to_regclass('public.stock_lots') is null,'stock lots removed');
select ok(to_regclass('public.stock_postings') is null,'stock postings removed');
select ok(to_regclass('public.stock_cellar') is null,'stock read projection removed');
select ok(to_regprocedure('public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)') is null,'stock mutation RPC removed');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='scope_grants' and column_name in('can_receive','can_correct','enter_cost')),'stock capabilities removed');
select ok(to_regclass('public.tenants') is not null and to_regclass('public.scope_grants') is not null,'canonical scope foundation preserved');
select * from finish();
rollback;
