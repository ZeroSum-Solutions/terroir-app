-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Privileged blocker H; the gate is intentionally not acquired by this SELECT.
select id from public.tenants where id=(current_setting('terroir.c8.race')::jsonb->>'tenantId')::uuid for update;
