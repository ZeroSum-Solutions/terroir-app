-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Privileged blocker H: SELECT row lock deliberately does not mutate membership.
select id from public.scope_grants where id=(current_setting('terroir.c8.race')::jsonb->>'businessGrantId')::uuid for update;
-- Root retains this transaction and releases it only after observer confirmation.
