-- SOURCE ONLY. Root persistent owner backend B, after A captured/locked account.
-- Register terroir.c10.account_race fixture {accountId}; value MUST be read from
-- A's actual private lot_account_bindings, not an invented UUID. Observer C must
-- prove pg_blocking_pids(B) includes A and show the tuple/transaction lock chain.
begin;
select pg_backend_pid() backend_pid,pg_current_xact_id() transaction_id;
update public.stock_accounts set active=false
 where id=(current_setting('terroir.c10.account_race')::jsonb->>'accountId')::uuid
 returning id,active;
-- Expected to wait while A holds SHARE; root rolls B back once A is released.
