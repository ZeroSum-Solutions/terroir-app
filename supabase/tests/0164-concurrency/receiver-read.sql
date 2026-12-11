-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Actual public private-read boundary. No cost body is emitted to stdout.
do $$declare f jsonb:=current_setting('terroir.c8.race')::jsonb;r jsonb;begin
 r:=public.pilot_read_receiving_cost_draft((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'privateRecordId')::uuid);
 if r is null or r->>'id' is distinct from f->>'privateRecordId' then raise exception 'C8_RACE_PRIVATE_RESULT_MISMATCH';end if;
end $$;
