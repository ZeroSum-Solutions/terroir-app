-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Root-owned persistent backend only, inside a newly begun transaction.
-- Root sets transaction-local terroir.c8.race JSON and authenticated claims.
-- Never use these fixture GUCs as application authorization or cached authority.
set local statement_timeout='15s';
set local lock_timeout='10s';
do $$declare f jsonb:=nullif(current_setting('terroir.c8.race',true),'')::jsonb;begin
 if f is null or not(f ?& array['actorUserId','actorId','tenantId','venueId','businessGrantId','candidateGrantId','operationKey']) then
 raise exception 'C8_RACE_FIXTURE_MISSING';end if;
 if auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid then raise exception 'C8_RACE_AUTH_MISSING';end if;
end $$;
select pg_backend_pid() as backend_pid,pg_current_xact_id()::text as transaction_id;
