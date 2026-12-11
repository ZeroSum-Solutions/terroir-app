-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Privileged blocker H for mutation-first actor disable/rebind schedules.
select id from public.actors where id=(current_setting('terroir.c8.race')::jsonb->>'actorId')::uuid for update;
