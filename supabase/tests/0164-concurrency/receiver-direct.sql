-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Actual public direct entry; exercise both null and non-null canonical cost.
do $$declare f jsonb:=current_setting('terroir.c8.race')::jsonb;r jsonb;begin
 r:=public.pilot_commit_receipt((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'operationKey')::uuid,f->'canonicalCommand');
 if r->>'operation_key' is distinct from f->>'operationKey' then raise exception 'C8_RACE_OPERATION_MISMATCH';end if;
end $$;
