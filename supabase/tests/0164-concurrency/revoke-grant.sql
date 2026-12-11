-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=(current_setting('terroir.c8.race')::jsonb->>'actorId')::uuid
where id=(current_setting('terroir.c8.race')::jsonb->>'businessGrantId')::uuid;
