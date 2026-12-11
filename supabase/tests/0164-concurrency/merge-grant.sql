-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Existing-key MERGE UPDATE is also admitted before target rows are processed.
merge into public.scope_grants g using (select (current_setting('terroir.c8.race')::jsonb->>'businessGrantId')::uuid id) source
on g.id=source.id when matched then update set enter_cost=g.enter_cost;
