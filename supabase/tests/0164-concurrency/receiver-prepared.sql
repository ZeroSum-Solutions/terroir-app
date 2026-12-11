-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Actual nested private -> public -> preserved legacy writer path.
do $$declare f jsonb:=current_setting('terroir.c8.race')::jsonb;r jsonb;begin
 r:=public.pilot_commit_prepared_receiving_cost((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'privateRecordId')::uuid,
 (f->>'privateRevision')::integer,f->'canonicalSubmission');
 if r->>'operation_key' is distinct from f->>'operationKey' then raise exception 'C8_RACE_OPERATION_MISMATCH';end if;
end $$;
