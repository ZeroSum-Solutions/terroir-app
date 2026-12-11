-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
update public.actors set disabled_at=clock_timestamp()
where id=(current_setting('terroir.c8.race')::jsonb->>'actorId')::uuid;
