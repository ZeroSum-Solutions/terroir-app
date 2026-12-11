-- SOURCE ONLY. Root persistent backend A, verified target + actual auth claims.
-- Register terroir.c10.fixture first. Stop after this file WITHOUT auto-commit;
-- root observer must record this backend/transaction and the captured account.
begin;
select pg_backend_pid() backend_pid,pg_current_xact_id() transaction_id;
select public.pilot_begin_count((current_setting('terroir.c10.fixture')::jsonb->>'tenantId')::uuid,
 (current_setting('terroir.c10.fixture')::jsonb->>'venueId')::uuid,gen_random_uuid(),current_setting('terroir.c10.fixture')::jsonb->'selector') retained_cutoff;
-- Parent root controller alone releases with ROLLBACK after blocker proof.
