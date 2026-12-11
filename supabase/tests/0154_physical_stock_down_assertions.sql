-- Run after 0159..0154 downs on the empty synthetic rehearsal target.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select plan(7);
select ok(to_regclass('public.physical_bottles') is null,'physical projection removed');
select ok(to_regclass('public.pilot_count_sessions') is null,'count sessions removed');
select ok(to_regclass('public.collection_photos') is null,'personal photo metadata removed');
select ok(to_regclass('public.pilot_pos_observations') is null,'POS observations removed');
select ok(to_regprocedure('public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)') is not null,'original receiving RPC restored');
select ok(to_regprocedure('stock_internal.check_operation(uuid)') is not null and to_regprocedure('stock_internal.check_receipt_v1(uuid)') is null,'v1 validator restored without alternate path');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='scope_grants' and column_name in('can_service','can_count','can_manage_collection','can_reconcile_pos')),'extension capabilities removed');
select * from finish();
rollback;
