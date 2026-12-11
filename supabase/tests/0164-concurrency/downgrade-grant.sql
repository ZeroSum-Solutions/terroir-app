-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
update public.scope_grants set enter_cost=false
where id=(current_setting('terroir.c8.race')::jsonb->>'businessGrantId')::uuid;
